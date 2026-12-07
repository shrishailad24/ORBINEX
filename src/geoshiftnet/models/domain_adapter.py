"""Mask-aware Class-Conditional CORAL & MMD geographic domain adaptation losses."""

from __future__ import annotations

from typing import Optional

import torch
import torch.nn as nn


def coral_loss(source: torch.Tensor, target: torch.Tensor) -> torch.Tensor:
    """Computes Deep CORAL covariance alignment loss (Sun & Saenko 2016) between `(Ns, D)` and `(Nt, D)`."""
    if source.shape[0] < 2 or target.shape[0] < 2:
        return source.new_tensor(0.0)
    d = source.shape[1]
    s_mean = source.mean(dim=0, keepdim=True)
    t_mean = target.mean(dim=0, keepdim=True)
    s_c = source - s_mean
    t_c = target - t_mean

    cov_s = (s_c.t() @ s_c) / max(1, source.shape[0] - 1)
    cov_t = (t_c.t() @ t_c) / max(1, target.shape[0] - 1)
    # Match both second-order covariance and first-order class centroid shift cleanly
    mean_diff = torch.mean((s_mean - t_mean) ** 2)
    cov_diff = torch.sum((cov_s - cov_t) ** 2) / (4.0 * d * d)
    return cov_diff + 0.1 * mean_diff


def rbf_mmd_loss(source: torch.Tensor, target: torch.Tensor, sigma: float = 1.0) -> torch.Tensor:
    """Computes unbiased linear-bandwidth RBF Maximum Mean Discrepancy between `(Ns, D)` and `(Nt, D)`."""
    if source.shape[0] < 2 or target.shape[0] < 2:
        return source.new_tensor(0.0)
    # Cap sample count for quadratic kernel stability on CPU/GPU
    if source.shape[0] > 256:
        source = source[:256]
    if target.shape[0] > 256:
        target = target[:256]

    def _k(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
        dist_sq = torch.cdist(a, b, p=2) ** 2
        return torch.exp(-dist_sq / (2.0 * sigma * sigma))

    k_ss = _k(source, source).mean()
    k_tt = _k(target, target).mean()
    k_st = _k(source, target).mean()
    return torch.clamp(k_ss + k_tt - 2.0 * k_st, min=0.0)


class ClassConditionalDomainAdapter(nn.Module):
    """Aligns valid pixel embeddings across geographic domains conditioned on land-cover classes."""

    def __init__(self, num_classes: int = 6, mode: str = "class_coral", pseudo_thresh: float = 0.7) -> None:
        super().__init__()
        if mode not in ("class_coral", "class_mmd", "global_mmd", "none"):
            raise ValueError(f"Unsupported domain adaptation mode '{mode}'")
        self.num_classes = num_classes
        self.mode = mode
        self.pseudo_thresh = pseudo_thresh

    def forward(
        self,
        src_emb: torch.Tensor,
        src_labels: torch.Tensor,
        src_valid: torch.Tensor,
        tgt_emb: torch.Tensor,
        tgt_probs: torch.Tensor,
        tgt_valid: torch.Tensor,
    ) -> torch.Tensor:
        """Args:
            src_emb: `(Bs, D, H, W)`, `src_labels`: `(Bs, H, W)`, `src_valid`: `(Bs, H, W)`
            tgt_emb: `(Bt, D, H, W)`, `tgt_probs`: `(Bt, C, H, W)`, `tgt_valid`: `(Bt, H, W)`
        """
        if self.mode == "none":
            return src_emb.new_tensor(0.0)

        d = src_emb.shape[1]
        s_flat = src_emb.permute(0, 2, 3, 1).reshape(-1, d)
        y_flat = src_labels.reshape(-1)
        sv_flat = src_valid.reshape(-1).bool() & (y_flat >= 0) & (y_flat < self.num_classes)

        t_flat = tgt_emb.permute(0, 2, 3, 1).reshape(-1, d)
        tp_flat = tgt_probs.permute(0, 2, 3, 1).reshape(-1, self.num_classes)
        tv_flat = tgt_valid.reshape(-1).bool()

        s_pts = s_flat[sv_flat]
        t_pts = t_flat[tv_flat]
        if s_pts.shape[0] < 4 or t_pts.shape[0] < 4:
            return src_emb.new_tensor(0.0)

        if self.mode == "global_mmd":
            return rbf_mmd_loss(s_pts, t_pts)

        # Confidence-gated target pseudo-labels so uncertain target pixels do not cause negative transfer
        t_conf, t_pred = torch.max(tp_flat[tv_flat], dim=-1)
        confident = t_conf >= self.pseudo_thresh
        y_s_valid = y_flat[sv_flat]

        total = src_emb.new_tensor(0.0)
        matched_classes = 0
        align_fn = coral_loss if self.mode == "class_coral" else rbf_mmd_loss

        for cls_id in range(self.num_classes):
            s_c = s_pts[y_s_valid == cls_id]
            t_c = t_pts[confident & (t_pred == cls_id)]
            if s_c.shape[0] >= 4 and t_c.shape[0] >= 4:
                total = total + align_fn(s_c, t_c)
                matched_classes += 1

        if matched_classes == 0:
            # Gentle global covariance alignment warm-start before class prototypes populate
            return 0.25 * (coral_loss(s_pts[:256], t_pts[:256]) if self.mode == "class_coral" else rbf_mmd_loss(s_pts, t_pts))
        return total / float(matched_classes)
