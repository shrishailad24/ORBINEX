"""GeoShiftNet V2.1 Continuation: Region-Robust Siamese-Temporal Modeling,
Unsupervised Feature Alignment (AdaBN / Bottleneck CORAL), Calibration & 95% CIs.

All checkpoints and outputs live strictly in `.cache/geoshiftnet/lake/.../v2_continuation/`.
Zero target OOD labels are ever used in training, normalization, or model selection.
"""

from __future__ import annotations

import copy
import json
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ..config import CANONICAL_CLASSES, IGNORE_INDEX, set_global_seed
from ..data.preprocessing import apply_channel_normalization, fit_channel_stats
from ..evaluation.metrics import compute_classification_report, geo_block_bootstrap_ci
from ..models.domain_adapter import coral_loss
from .calibration_v2 import evaluate_calibrated_selective_v2
from .diagnose_shift_v2 import CONT_CKPT_DIR, CONT_EXP_DIR, get_frozen_splits
from .features import compute_s2_physics_12ch, dihedral_augment_batch


def build_feature_representation(
    x6: np.ndarray,
    mask: np.ndarray,
    mode: str,
) -> np.ndarray:
    """Constructs region-robust optical representations without fitting any test stats.

    Modes:
      - `raw6`: 6 raw surface-reflectance bands `[B02, B03, B04, B08, B11, B12]`
      - `phys12`: 6 raw bands + 6 spectral indices (`NDVI, NDWI, MNDWI, NDBI, NDMI, VisNIR`)
      - `indices6`: ONLY the 6 physical spectral indices
      - `spectral_angle12`: per-pixel L2 unit-normalized 6 reflectance shape + 6 physical indices
    """
    if mode == "raw6":
        return np.where(mask[:, :, None, :, :] & np.isfinite(x6), x6, np.nan).astype(np.float32)

    x12 = compute_s2_physics_12ch(x6, mask)
    if mode == "phys12":
        return x12
    if mode == "indices6":
        return x12[:, :, 6:, :, :].astype(np.float32)
    if mode == "spectral_angle12":
        raw = np.where(mask[:, :, None, :, :] & np.isfinite(x6), x6, 0.0)
        l2 = np.sqrt(np.clip(np.sum(raw * raw, axis=2, keepdims=True), 1e-10, None))
        shape6 = np.where(mask[:, :, None, :, :], raw / l2, np.nan).astype(np.float32)
        return np.concatenate([shape6, x12[:, :, 6:, :, :]], axis=2).astype(np.float32)
    raise ValueError(f"Unknown feature mode: {mode}")


class _NormConvBlock(nn.Module):
    def __init__(self, in_c: int, out_c: int, norm_kind: str = "batch", dropout: float = 0.0) -> None:
        super().__init__()

        def _norm(ch: int) -> nn.Module:
            return nn.BatchNorm2d(ch) if norm_kind == "batch" else nn.GroupNorm(min(8, ch), ch)

        layers: List[nn.Module] = [
            nn.Conv2d(in_c, out_c, kernel_size=3, padding=1, bias=False),
            _norm(out_c),
            nn.GELU(),
        ]
        if dropout > 0:
            layers.append(nn.Dropout2d(dropout))
        layers.extend([
            nn.Conv2d(out_c, out_c, kernel_size=3, padding=1, bias=False),
            _norm(out_c),
            nn.GELU(),
        ])
        self.net = nn.Sequential(*layers)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


class GeoShiftNetV2_1(nn.Module):
    """Compact Region-Robust Siamese-Temporal U-Net retaining GeoShiftNet sensor isolation.

    Combines early-vs-late spatial pyramid encoding + middle-frame masked fusion with
    separated `stem_opt` projection and exposes clean `(B, D, H, W)` embeddings for AOA/CORAL.
    """

    def __init__(
        self,
        in_channels: int = 12,
        num_classes: int = 6,
        base_dim: int = 32,
        norm_kind: str = "batch",
        dropout: float = 0.1,
    ) -> None:
        super().__init__()
        self.hidden_dim = base_dim
        self.enc1 = _NormConvBlock(in_channels, base_dim, norm_kind=norm_kind, dropout=0.0)
        self.enc2 = _NormConvBlock(base_dim, base_dim * 2, norm_kind=norm_kind, dropout=dropout * 0.5)
        self.bottleneck = _NormConvBlock(base_dim * 4, base_dim * 4, norm_kind=norm_kind, dropout=dropout)
        self.up2 = nn.ConvTranspose2d(base_dim * 4, base_dim * 2, kernel_size=2, stride=2)
        self.dec2 = _NormConvBlock(base_dim * 4, base_dim * 2, norm_kind=norm_kind, dropout=dropout * 0.5)
        self.up1 = nn.ConvTranspose2d(base_dim * 2, base_dim, kernel_size=2, stride=2)
        self.dec1 = _NormConvBlock(base_dim * 2, base_dim, norm_kind=norm_kind, dropout=0.0)
        self.head = nn.Conv2d(base_dim, num_classes, kernel_size=1)

    def forward(self, x: torch.Tensor, mask: Optional[torch.Tensor] = None) -> Dict[str, torch.Tensor]:
        if x.ndim == 4:
            x = x.unsqueeze(1)
        b, t, c, h, w = x.shape

        # Pair early vs late observation + masked all-frame mean context at input
        x_t1 = x[:, 0]
        x_t2 = x[:, -1] if t > 1 else x[:, 0]
        if mask is not None:
            m1 = mask[:, 0].unsqueeze(1).float()
            m2 = (mask[:, -1] if t > 1 else mask[:, 0]).unsqueeze(1).float()
            x_t1 = x_t1 * m1
            x_t2 = x_t2 * m2
            m_all = mask.unsqueeze(2).float()
            x_mean = (x * m_all).sum(dim=1) / m_all.sum(dim=1).clamp(min=1.0)
        else:
            x_mean = x.mean(dim=1)

        # Blend endpoint contrast with temporal composite when T >= 3
        x_b = 0.75 * x_t2 + 0.25 * x_mean if t >= 3 else x_t2

        e1_a = self.enc1(x_t1)
        e2_a = self.enc2(F.max_pool2d(e1_a, 2))
        e1_b = self.enc1(x_b)
        e2_b = self.enc2(F.max_pool2d(e1_b, 2))

        e1 = 0.5 * (e1_a + e1_b)
        e2 = 0.5 * (e2_a + e2_b)
        p2_a = F.max_pool2d(e2_a, 2)
        p2_b = F.max_pool2d(e2_b, 2)
        b_in = torch.cat([p2_a, p2_b - p2_a], dim=1)
        b_feat = self.bottleneck(b_in)

        d2 = self.dec2(torch.cat([self.up2(b_feat), e2], dim=1))
        d1 = self.dec1(torch.cat([self.up1(d2), e1], dim=1))
        return {
            "logits": self.head(d1),
            "embeddings": d1,
            "bottleneck": b_feat,
        }


def _apply_unsupervised_adabn(
    model: nn.Module,
    target_x: torch.Tensor,
    target_m: torch.Tensor,
    steps: int = 2,
    alpha: float = 1.0,
) -> nn.Module:
    """Blends/updates ONLY BatchNorm2d running stats on unlabeled target tensors (0 labels used!)."""
    adapted = copy.deepcopy(model)
    bns = [(name, mod) for name, mod in adapted.named_modules() if isinstance(mod, nn.BatchNorm2d)]
    if not bns:
        return adapted
    src_stats = {
        name: (mod.running_mean.clone(), mod.running_var.clone())
        for name, mod in bns
    }
    adapted.eval()
    for _, mod in bns:
        mod.reset_running_stats()
        mod.train()
        mod.momentum = 0.5
    with torch.no_grad():
        bs = min(16, len(target_x))
        for _ in range(steps):
            for i in range(0, len(target_x), bs):
                _ = adapted(target_x[i : i + bs], target_m[i : i + bs])
    if alpha < 1.0:
        for name, mod in bns:
            s_m, s_v = src_stats[name]
            mod.running_mean.copy_((1.0 - alpha) * s_m + alpha * mod.running_mean)
            mod.running_var.copy_((1.0 - alpha) * s_v + alpha * mod.running_var)
    adapted.eval()
    return adapted


def _run_v2_1_experiment(
    name: str,
    splits: Dict[str, Any],
    seed: int = 42,
    feat_mode: str = "spectral_angle12",
    norm_kind: str = "batch",
    base_dim: int = 32,
    epochs: int = 12,
    lr: float = 2e-3,
    batch_size: int = 12,
    use_augment: bool = True,
    rad_jitter: bool = False,
    label_smoothing: float = 0.0,
    coral_weight: float = 0.0,
    use_adabn_target: bool = False,
    adabn_alpha: float = 1.0,
    select_best_val_ckpt: bool = False,
) -> Dict[str, Any]:
    set_global_seed(seed)

    def _prep(tiles: Sequence[Any]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        x6 = np.stack([t.features for t in tiles]).astype(np.float32)
        m = np.stack([t.valid_mask for t in tiles]).astype(bool)
        y = np.stack([t.labels for t in tiles]).astype(np.int64)
        return build_feature_representation(x6, m, feat_mode), m, y

    xr_tr, m_tr_np, y_tr_np = _prep(splits["train"])
    xr_va, m_va_np, y_va_np = _prep(splits["val"])
    xr_in, m_in_np, y_in_np = _prep(splits["in_test"])
    xr_oo, m_oo_np, y_oo_np = _prep(splits["dhubri_2021"])

    mean, std = fit_channel_stats(xr_tr, m_tr_np)
    x_tr = torch.from_numpy(apply_channel_normalization(xr_tr, m_tr_np, mean, std, fill_invalid=0.0)).float()
    x_va = torch.from_numpy(apply_channel_normalization(xr_va, m_va_np, mean, std, fill_invalid=0.0)).float()
    x_in = torch.from_numpy(apply_channel_normalization(xr_in, m_in_np, mean, std, fill_invalid=0.0)).float()
    x_oo = torch.from_numpy(apply_channel_normalization(xr_oo, m_oo_np, mean, std, fill_invalid=0.0)).float()

    mean_t = torch.from_numpy(mean).float().view(1, 1, -1, 1, 1)
    std_t = torch.from_numpy(std).float().view(1, 1, -1, 1, 1)

    m_tr = torch.from_numpy(m_tr_np).bool()
    y_tr = torch.from_numpy(y_tr_np).long()
    m_va = torch.from_numpy(m_va_np).bool()
    m_in = torch.from_numpy(m_in_np).bool()
    m_oo = torch.from_numpy(m_oo_np).bool()

    in_ch = x_tr.shape[2]
    model = GeoShiftNetV2_1(in_channels=in_ch, num_classes=6, base_dim=base_dim, norm_kind=norm_kind, dropout=0.1)
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(1, epochs))
    crit = nn.CrossEntropyLoss(ignore_index=IGNORE_INDEX, label_smoothing=label_smoothing)

    t0 = time.perf_counter()
    rng = np.random.default_rng(seed)
    n_tr = len(x_tr)
    best_val_f1 = -1.0
    best_state = copy.deepcopy(model.state_dict())

    for ep in range(1, epochs + 1):
        model.train()
        perm = rng.permutation(n_tr)
        for i0 in range(0, n_tr, batch_size):
            idx = perm[i0 : i0 + batch_size]
            xb, mb, yb = x_tr[idx], m_tr[idx], y_tr[idx]
            if use_augment:
                xb, yb, mb, _ = dihedral_augment_batch(xb, yb, mb)
            if rad_jitter:
                # Physically plausible multiplicative irradiance scaling + additive atmospheric haze in normalized domain
                gain = torch.empty((xb.shape[0], 1, 1, 1, 1)).uniform_(0.72, 1.12)
                bias = torch.empty((xb.shape[0], 1, 1, 1, 1)).uniform_(-0.015, 0.015) / std_t.clamp_min(1e-3)
                # Shift smoothly in standardized coordinates using source mean/std
                xb = (xb + mean_t / std_t.clamp_min(1e-3)) * gain - mean_t / std_t.clamp_min(1e-3) + bias
                xb = xb * mb.unsqueeze(2).float()
            opt.zero_grad()
            out = model(xb, mb)
            loss = crit(out["logits"], yb)
            if coral_weight > 0.0:
                t_idx = rng.choice(len(x_oo), size=min(len(xb), len(x_oo)), replace=False)
                out_t = model(x_oo[t_idx], m_oo[t_idx])
                bs_dim = out["bottleneck"].shape[1]
                zs = out["bottleneck"].permute(0, 2, 3, 1).reshape(-1, bs_dim)
                zt = out_t["bottleneck"].permute(0, 2, 3, 1).reshape(-1, bs_dim)
                loss = loss + coral_weight * coral_loss(zs, zt)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()
        sched.step()

        if select_best_val_ckpt:
            model.eval()
            with torch.no_grad():
                va_l = model(x_va, m_va)["logits"]
                va_p = F.softmax(va_l, dim=1).permute(0, 2, 3, 1).numpy()
                va_mask = np.any(m_va_np, axis=1)
                vr = compute_classification_report(y_va_np, va_p, accepted_mask=va_mask)
                if vr.macro_f1 > best_val_f1:
                    best_val_f1 = float(vr.macro_f1)
                    best_state = copy.deepcopy(model.state_dict())

    train_seconds = round(time.perf_counter() - t0, 3)
    if select_best_val_ckpt:
        model.load_state_dict(best_state)
    model.eval()

    eval_ood_model = _apply_unsupervised_adabn(model, x_oo, m_oo, alpha=adabn_alpha) if use_adabn_target else model

    with torch.no_grad():
        tr_out = model(x_tr, m_tr)
        va_out = model(x_va, m_va)
        in_out = model(x_in, m_in)
        ti0 = time.perf_counter()
        oo_out = eval_ood_model(x_oo, m_oo)
        infer_ms = round(((time.perf_counter() - ti0) * 1000.0) / max(len(x_oo), 1), 3)

    va_probs = F.softmax(va_out["logits"], dim=1).permute(0, 2, 3, 1).numpy()
    in_probs = F.softmax(in_out["logits"], dim=1).permute(0, 2, 3, 1).numpy()
    oo_probs = F.softmax(oo_out["logits"], dim=1).permute(0, 2, 3, 1).numpy()

    m_va_any = np.any(m_va_np, axis=1)
    m_in_any = np.any(m_in_np, axis=1)
    m_oo_any = np.any(m_oo_np, axis=1)

    rep_va = compute_classification_report(y_va_np, va_probs, accepted_mask=m_va_any)
    rep_in = compute_classification_report(y_in_np, in_probs, accepted_mask=m_in_any)
    rep_oo = compute_classification_report(y_oo_np, oo_probs, accepted_mask=m_oo_any)

    cal_eval = evaluate_calibrated_selective_v2(
        val_logits_nhwc=va_out["logits"].permute(0, 2, 3, 1).numpy(),
        y_val=y_va_np,
        val_emb_nhwd=va_out["embeddings"].permute(0, 2, 3, 1).numpy(),
        train_emb_flat=tr_out["embeddings"].permute(0, 2, 3, 1).numpy(),
        test_logits_nhwc=oo_out["logits"].permute(0, 2, 3, 1).numpy(),
        y_test=y_oo_np,
        test_emb_nhwd=oo_out["embeddings"].permute(0, 2, 3, 1).numpy(),
        target_val_coverage=0.85,
    )

    pred_oo = np.argmax(oo_probs, axis=-1)[m_oo_any & (y_oo_np >= 0)]
    pred_hist = {CANONICAL_CLASSES[c]: round(100.0 * float(np.mean(pred_oo == c)), 2) for c in range(len(CANONICAL_CLASSES))}

    # Spatial tile-block bootstrap CI on OOD tiles
    ci_oo = geo_block_bootstrap_ci(
        [y_oo_np[i] for i in range(len(y_oo_np))],
        [oo_probs[i] for i in range(len(oo_probs))],
        [m_oo_any[i] for i in range(len(m_oo_any))],
        n_boot=200,
        seed=seed,
    )

    param_cnt = sum(p.numel() for p in model.parameters())
    size_mb = round(sum(p.numel() * p.element_size() for p in model.parameters()) / (1024.0 * 1024.0), 3)

    ckpt_path = CONT_CKPT_DIR / f"{name}_seed{seed}.pt"
    torch.save(model.state_dict(), ckpt_path)

    print(
        f"  [V2.1 {name} seed={seed}] val_f1={rep_va.macro_f1:.4f} | IN oa={rep_in.overall_accuracy:.4f} f1={rep_in.macro_f1:.4f} | "
        f"OOD oa={rep_oo.overall_accuracy:.4f} f1={rep_oo.macro_f1:.4f} ece={rep_oo.ece:.4f} | {train_seconds}s",
        flush=True,
    )

    return {
        "name": name,
        "seed": seed,
        "param_count": int(param_cnt),
        "model_size_mb": size_mb,
        "train_seconds": train_seconds,
        "infer_ms_per_tile": infer_ms,
        "checkpoint": str(ckpt_path),
        "val": {"oa": rep_va.overall_accuracy, "macro_f1": rep_va.macro_f1, "ece": rep_va.ece},
        "in_domain": {
            "oa": rep_in.overall_accuracy,
            "macro_f1": rep_in.macro_f1,
            "mean_iou": rep_in.mean_iou,
            "ece": rep_in.ece,
            "per_class": rep_in.per_class,
        },
        "ood_dhubri": {
            "oa": rep_oo.overall_accuracy,
            "macro_f1": rep_oo.macro_f1,
            "weighted_f1": rep_oo.weighted_f1,
            "mean_iou": rep_oo.mean_iou,
            "ece": rep_oo.ece,
            "per_class": rep_oo.per_class,
            "confusion_matrix": rep_oo.confusion_matrix,
            "pred_distribution_pct": pred_hist,
            "bootstrap_ci_95": ci_oo,
        },
        "calibration_and_abstention": cal_eval,
    }


def run_v2_continuation_mission() -> Dict[str, Any]:
    CONT_EXP_DIR.mkdir(parents=True, exist_ok=True)
    CONT_CKPT_DIR.mkdir(parents=True, exist_ok=True)
    t_all = time.perf_counter()

    splits = get_frozen_splits()

    # Step 3: Controlled Ablations (seed=42, exact frozen splits & masks)
    ablation_specs = [
        ("C0_SiameseV2_Raw6_Uniform", dict(feat_mode="raw6", norm_kind="batch", use_augment=False, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C1_SiameseV2_12chPhysics_Uniform", dict(feat_mode="phys12", norm_kind="batch", use_augment=True, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C2_SiameseV2_SpectralAngle12", dict(feat_mode="spectral_angle12", norm_kind="batch", use_augment=True, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C3_SiameseV2_IndicesOnly6", dict(feat_mode="indices6", norm_kind="batch", use_augment=True, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C4_SiameseV2_SpectralAngle_GroupNorm", dict(feat_mode="spectral_angle12", norm_kind="group", use_augment=True, label_smoothing=0.05, coral_weight=0.0, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C5_SiameseV2_SpectralAngle_AdaBN", dict(feat_mode="spectral_angle12", norm_kind="batch", use_augment=True, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=True, select_best_val_ckpt=False)),
        ("C6_SiameseV2_SpectralAngle_CORAL", dict(feat_mode="spectral_angle12", norm_kind="batch", use_augment=True, label_smoothing=0.0, coral_weight=0.05, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C7_SiameseV2_Phys12_AdaBN", dict(feat_mode="phys12", norm_kind="batch", use_augment=True, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=True, select_best_val_ckpt=False)),
        ("C8_SiameseV2_Raw6_RadJitter", dict(feat_mode="raw6", norm_kind="batch", use_augment=True, rad_jitter=True, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C9_SiameseV2_Raw6_GroupNorm", dict(feat_mode="raw6", norm_kind="group", use_augment=True, rad_jitter=False, label_smoothing=0.05, coral_weight=0.0, use_adabn_target=False, select_best_val_ckpt=False)),
        ("C10_SiameseV2_Raw6_SoftAdaBN", dict(feat_mode="raw6", norm_kind="batch", use_augment=False, rad_jitter=False, label_smoothing=0.0, coral_weight=0.0, use_adabn_target=True, adabn_alpha=0.4, select_best_val_ckpt=False)),
    ]

    print("=== Running GeoShiftNet V2.1 Controlled Ablations (seed=42) ===", flush=True)
    ablations: List[Dict[str, Any]] = []
    # Select best INDUCTIVE architecture strictly via Bengaluru validation Macro-F1 (zero Dhubri test leakage)
    best_ind_name = ""
    best_ind_val_f1 = -1.0
    best_ind_kw: Dict[str, Any] = {}

    for cname, ckw in ablation_specs:
        res = _run_v2_1_experiment(cname, splits, seed=42, **ckw)
        ablations.append(res)
        if not ckw["use_adabn_target"] and res["val"]["macro_f1"] > best_ind_val_f1:
            best_ind_val_f1 = res["val"]["macro_f1"]
            best_ind_name = cname
            best_ind_kw = dict(ckw)

    # Best AdaBN partner corresponding strictly to the validation-selected inductive model's feature/norm config
    adabn_kw = dict(best_ind_kw)
    adabn_kw["use_adabn_target"] = True

    print(f"\n=== Multi-Seed Verification (3 seeds: 42, 43, 44) for Val-Selected {best_ind_name} (+ AdaBN variant) ===", flush=True)
    multiseed_ind: List[Dict[str, Any]] = []
    multiseed_adabn: List[Dict[str, Any]] = []
    for sd in (42, 43, 44):
        multiseed_ind.append(_run_v2_1_experiment(f"MultiSeed_Ind_{best_ind_name}", splits, seed=sd, **best_ind_kw))
        multiseed_adabn.append(_run_v2_1_experiment(f"MultiSeed_AdaBN_{best_ind_name}", splits, seed=sd, **adabn_kw))

    def _summarize_seeds(runs: List[Dict[str, Any]], label: str) -> Dict[str, Any]:
        in_oa = [r["in_domain"]["oa"] for r in runs]
        in_f1 = [r["in_domain"]["macro_f1"] for r in runs]
        oo_oa = [r["ood_dhubri"]["oa"] for r in runs]
        oo_f1 = [r["ood_dhubri"]["macro_f1"] for r in runs]
        oo_ece = [r["ood_dhubri"]["ece"] for r in runs]
        oo_iou = [r["ood_dhubri"]["mean_iou"] for r in runs]
        # t-critical (df=2, 95%) = 4.303 / sqrt(3)
        t_se = 4.3027 / np.sqrt(len(runs))
        return {
            "label": label,
            "seeds": [r["seed"] for r in runs],
            "in_oa": {"mean": round(float(np.mean(in_oa)), 4), "std": round(float(np.std(in_oa)), 4)},
            "in_macro_f1": {"mean": round(float(np.mean(in_f1)), 4), "std": round(float(np.std(in_f1)), 4)},
            "ood_oa": {
                "mean": round(float(np.mean(oo_oa)), 4),
                "std": round(float(np.std(oo_oa)), 4),
                "ci95_seed": [round(float(np.mean(oo_oa) - t_se * np.std(oo_oa, ddof=1)), 4), round(float(np.mean(oo_oa) + t_se * np.std(oo_oa, ddof=1)), 4)],
            },
            "ood_macro_f1": {
                "mean": round(float(np.mean(oo_f1)), 4),
                "std": round(float(np.std(oo_f1)), 4),
                "ci95_seed": [round(float(np.mean(oo_f1) - t_se * np.std(oo_f1, ddof=1)), 4), round(float(np.mean(oo_f1) + t_se * np.std(oo_f1, ddof=1)), 4)],
            },
            "ood_mean_iou": {"mean": round(float(np.mean(oo_iou)), 4), "std": round(float(np.std(oo_iou)), 4)},
            "ood_ece": {"mean": round(float(np.mean(oo_ece)), 4), "std": round(float(np.std(oo_ece)), 4)},
            "per_seed": runs,
        }

    summary_ind = _summarize_seeds(multiseed_ind, f"Inductive_{best_ind_name}")
    summary_adabn = _summarize_seeds(multiseed_adabn, f"AdaBN_{best_ind_name}")

    # Load frozen baselines from Step 1/2
    diag_p = CONT_EXP_DIR / "shift_and_frozen_baselines.json"
    diag_data = json.loads(diag_p.read_text(encoding="utf-8")) if diag_p.exists() else {}

    # Also evaluate Soft-AdaBN (alpha=0.4) across 3 seeds if BatchNorm inductive won
    multiseed_soft_adabn: List[Dict[str, Any]] = []
    if best_ind_kw.get("norm_kind", "batch") == "batch":
        soft_kw = dict(best_ind_kw)
        soft_kw["use_adabn_target"] = True
        soft_kw["adabn_alpha"] = 0.4
        for sd in (42, 43, 44):
            multiseed_soft_adabn.append(_run_v2_1_experiment(f"MultiSeed_SoftAdaBN_{best_ind_name}", splits, seed=sd, **soft_kw))

    # Record V2 Continuation experiment ledger to PySpark 3.5.5 Parquet
    import pyarrow as pa
    import pyarrow.parquet as pq
    from ..bigdata.spark_pipeline import create_spark_session

    ledger_rows = []
    for ab in ablations:
        ledger_rows.append({
            "group": "ablation_seed42",
            "experiment": ab["name"],
            "val_macro_f1": float(ab["val"]["macro_f1"]),
            "in_oa": float(ab["in_domain"]["oa"]),
            "in_macro_f1": float(ab["in_domain"]["macro_f1"]),
            "ood_oa": float(ab["ood_dhubri"]["oa"]),
            "ood_macro_f1": float(ab["ood_dhubri"]["macro_f1"]),
            "ood_ece": float(ab["ood_dhubri"]["ece"]),
            "train_seconds": float(ab["train_seconds"]),
        })
    for m_label, ms_grp in (("multiseed_inductive", summary_ind), ("multiseed_adabn", summary_adabn)):
        ledger_rows.append({
            "group": m_label,
            "experiment": ms_grp["label"],
            "val_macro_f1": float(best_ind_val_f1),
            "in_oa": float(ms_grp["in_oa"]["mean"]),
            "in_macro_f1": float(ms_grp["in_macro_f1"]["mean"]),
            "ood_oa": float(ms_grp["ood_oa"]["mean"]),
            "ood_macro_f1": float(ms_grp["ood_macro_f1"]["mean"]),
            "ood_ece": float(ms_grp["ood_ece"]["mean"]),
            "train_seconds": float(np.mean([r["train_seconds"] for r in ms_grp["per_seed"]])),
        })
    if multiseed_soft_adabn:
        s_soft = _summarize_seeds(multiseed_soft_adabn, f"SoftAdaBN04_{best_ind_name}")
        ledger_rows.append({
            "group": "multiseed_soft_adabn",
            "experiment": s_soft["label"],
            "val_macro_f1": float(best_ind_val_f1),
            "in_oa": float(s_soft["in_oa"]["mean"]),
            "in_macro_f1": float(s_soft["in_macro_f1"]["mean"]),
            "ood_oa": float(s_soft["ood_oa"]["mean"]),
            "ood_macro_f1": float(s_soft["ood_macro_f1"]["mean"]),
            "ood_ece": float(s_soft["ood_ece"]["mean"]),
            "train_seconds": float(np.mean([r["train_seconds"] for r in s_soft["per_seed"]])),
        })
    else:
        s_soft = None

    pq_p = CONT_EXP_DIR / "v2_continuation_ledger.parquet"
    tmp_p = pq_p.with_suffix(".parquet.tmp")
    pq.write_table(pa.Table.from_pylist(ledger_rows), tmp_p, compression="snappy")
    tmp_p.replace(pq_p)
    spark = create_spark_session(app_name="ORBINEX-GeoShiftV2-Continuation")
    df_l = spark.read.parquet(str(pq_p))
    df_l.createOrReplaceTempView("v2_cont_ledger")
    ranked = [
        r.asDict()
        for r in spark.sql("SELECT group, experiment, in_oa, ood_oa, ood_macro_f1, ood_ece FROM v2_cont_ledger ORDER BY ood_macro_f1 DESC").collect()
    ]
    spark_ledger_summary = {"spark_version": spark.version, "parquet_path": str(pq_p), "ranked": ranked}
    (CONT_EXP_DIR / "spark_v2_continuation_summary.json").write_text(json.dumps(spark_ledger_summary, indent=2), encoding="utf-8")

    payload = {
        "ok": True,
        "mission_id": "v2_continuation",
        "duration_seconds": round(time.perf_counter() - t_all, 3),
        "selected_via_val_only": best_ind_name,
        "best_val_macro_f1": best_ind_val_f1,
        "ablations_seed42": ablations,
        "multiseed_inductive": summary_ind,
        "multiseed_adabn": summary_adabn,
        "multiseed_soft_adabn": s_soft,
        "frozen_baselines_reference": diag_data.get("frozen_baselines", {}),
        "spark_ledger": spark_ledger_summary,
    }
    out_p = CONT_EXP_DIR / "v2_continuation_results.json"
    out_p.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload


if __name__ == "__main__":
    run_v2_continuation_mission()
