"""Configurable multi-objective training losses with explicit justification hooks."""

from __future__ import annotations

from typing import Dict, Optional

import torch
import torch.nn as nn
import torch.nn.functional as F

from ..config import IGNORE_INDEX


def temporal_consistency_loss(
    spatial_seq_logits: torch.Tensor,
    valid_mask: Optional[torch.Tensor] = None,
) -> torch.Tensor:
    """Encourages smooth latent predictions across clear consecutive steps without suppressing real shifts."""
    if spatial_seq_logits.shape[1] < 2:
        return spatial_seq_logits.new_tensor(0.0)
    probs = F.softmax(spatial_seq_logits, dim=2)  # (B, T, C, H, W)
    diff = (probs[:, 1:] - probs[:, :-1]) ** 2
    if valid_mask is not None:
        pair_valid = (valid_mask[:, 1:] & valid_mask[:, :-1]).unsqueeze(2).float()
        denom = pair_valid.sum().clamp(min=1.0) * probs.shape[2]
        return (diff * pair_valid).sum() / denom
    return diff.mean()


def spatial_tv_consistency_loss(probs: torch.Tensor, valid_mask: Optional[torch.Tensor] = None) -> torch.Tensor:
    """Edge-preserving gentle local spatial smoothness over predicted class probabilities `(B, C, H, W)`."""
    dy = torch.abs(probs[:, :, 1:, :] - probs[:, :, :-1, :])
    dx = torch.abs(probs[:, :, :, 1:] - probs[:, :, :, :-1])
    if valid_mask is not None:
        vy = (valid_mask[:, 1:, :] & valid_mask[:, :-1, :]).unsqueeze(1).float()
        vx = (valid_mask[:, :, 1:] & valid_mask[:, :, :-1]).unsqueeze(1).float()
        ly = (dy * vy).sum() / (vy.sum().clamp(min=1.0) * probs.shape[1])
        lx = (dx * vx).sum() / (vx.sum().clamp(min=1.0) * probs.shape[1])
        return ly + lx
    return dy.mean() + dx.mean()


def confidence_entropy_regularizer(logits: torch.Tensor, valid_mask: Optional[torch.Tensor] = None) -> torch.Tensor:
    """Light confidence penalty preventing extreme overconfident logit collapse (`(B, C, H, W)`)."""
    probs = F.softmax(logits, dim=1)
    log_p = F.log_softmax(logits, dim=1)
    neg_ent = torch.sum(probs * log_p, dim=1)  # negative entropy; minimizing penalizes zero-entropy collapse
    if valid_mask is not None:
        m = valid_mask.float()
        return (neg_ent * m).sum() / m.sum().clamp(min=1.0)
    return neg_ent.mean()


class GeoShiftLoss(nn.Module):
    """L_total = L_cls + l1 L_temporal + l2 L_domain + l3 L_uncertainty + l4 L_consistency."""

    def __init__(
        self,
        lambda_temporal: float = 0.05,
        lambda_domain: float = 0.25,
        lambda_uncertainty: float = 0.02,
        lambda_consistency: float = 0.05,
        class_weights: Optional[torch.Tensor] = None,
    ) -> None:
        super().__init__()
        self.lambda_temporal = lambda_temporal
        self.lambda_domain = lambda_domain
        self.lambda_uncertainty = lambda_uncertainty
        self.lambda_consistency = lambda_consistency
        self.ce = nn.CrossEntropyLoss(weight=class_weights, ignore_index=IGNORE_INDEX)

    def forward(
        self,
        logits: torch.Tensor,
        labels: torch.Tensor,
        valid_mask: torch.Tensor,
        domain_loss: Optional[torch.Tensor] = None,
        seq_logits: Optional[torch.Tensor] = None,
        seq_mask: Optional[torch.Tensor] = None,
    ) -> Dict[str, torch.Tensor]:
        l_cls = self.ce(logits, labels)
        l_dom = domain_loss if domain_loss is not None else logits.new_tensor(0.0)
        l_temp = (
            temporal_consistency_loss(seq_logits, seq_mask)
            if seq_logits is not None and self.lambda_temporal > 0
            else logits.new_tensor(0.0)
        )
        l_unc = confidence_entropy_regularizer(logits, valid_mask) if self.lambda_uncertainty > 0 else logits.new_tensor(0.0)
        l_cons = spatial_tv_consistency_loss(F.softmax(logits, dim=1), valid_mask) if self.lambda_consistency > 0 else logits.new_tensor(0.0)

        total = (
            l_cls
            + self.lambda_temporal * l_temp
            + self.lambda_domain * l_dom
            + self.lambda_uncertainty * l_unc
            + self.lambda_consistency * l_cons
        )
        return {
            "total": total,
            "l_cls": l_cls.detach(),
            "l_temporal": l_temp.detach(),
            "l_domain": l_dom.detach(),
            "l_uncertainty": l_unc.detach(),
            "l_consistency": l_cons.detach(),
        }
