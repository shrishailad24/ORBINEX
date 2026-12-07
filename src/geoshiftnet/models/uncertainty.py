"""Class-aware epistemic/aleatoric uncertainty estimation via MC Dropout & temperature scaling."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Optional

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F


@dataclass
class UncertaintyOutputs:
    mean_probs: np.ndarray        # (B, H, W, C)
    predictive_entropy: np.ndarray  # (B, H, W) normalized [0, 1]
    epistemic_mi: np.ndarray      # (B, H, W) mutual information [0, 1]
    confidence: np.ndarray        # (B, H, W) max class prob
    predicted_class: np.ndarray   # (B, H, W) int64


def _enable_mc_dropout(module: nn.Module) -> None:
    """Sets Dropout layers to train mode while preserving BatchNorm/LayerNorm eval stats."""
    module.eval()
    for m in module.modules():
        if isinstance(m, (nn.Dropout, nn.Dropout2d, nn.Dropout3d)):
            m.train()


@torch.no_grad()
def predict_with_mc_dropout(
    model: nn.Module,
    x: torch.Tensor,
    valid_mask: Optional[torch.Tensor] = None,
    mc_samples: int = 8,
    temperature: float = 1.0,
) -> UncertaintyOutputs:
    """Runs `mc_samples` stochastic forward passes and separates epistemic MI from entropy."""
    was_training = model.training
    _enable_mc_dropout(model)
    temp = max(0.05, float(temperature))

    prob_samples = []
    num_classes = None
    for _ in range(max(1, mc_samples)):
        out = model(x, valid_mask)
        logits = out["logits"] if isinstance(out, dict) else out
        probs = F.softmax(logits / temp, dim=1)  # (B, C, H, W)
        num_classes = probs.shape[1]
        prob_samples.append(probs.permute(0, 2, 3, 1).cpu().numpy())

    model.train(was_training)

    stack = np.stack(prob_samples, axis=0)  # (S, B, H, W, C)
    mean_probs = np.mean(stack, axis=0)
    eps = 1e-12
    max_ent = math.log(float(num_classes or 6))

    # Total predictive entropy H[E_p(y|x,w)]
    total_ent = -np.sum(mean_probs * np.log(np.clip(mean_probs, eps, 1.0)), axis=-1) / max_ent
    # Aleatoric E[H(y|x,w)]
    per_sample_ent = -np.sum(stack * np.log(np.clip(stack, eps, 1.0)), axis=-1) / max_ent
    aleatoric = np.mean(per_sample_ent, axis=0)
    epistemic_mi = np.clip(total_ent - aleatoric, 0.0, 1.0)

    confidence = np.max(mean_probs, axis=-1)
    pred_cls = np.argmax(mean_probs, axis=-1).astype(np.int64)

    return UncertaintyOutputs(
        mean_probs=mean_probs.astype(np.float32),
        predictive_entropy=np.clip(total_ent, 0.0, 1.0).astype(np.float32),
        epistemic_mi=epistemic_mi.astype(np.float32),
        confidence=confidence.astype(np.float32),
        predicted_class=pred_cls,
    )


def fit_temperature_scaling(val_logits: np.ndarray, val_labels: np.ndarray) -> float:
    """Fits a bounded scalar temperature `T in [0.5, 4.0]` minimizing validation NLL.

    Falls back to 1.0 if validation set is too sparse or scaling does not strictly improve NLL,
    preventing temperature blow-up (uniform softmax collapse -> 100% abstention).
    """
    valid = (val_labels >= 0) & np.all(np.isfinite(val_logits), axis=-1)
    if np.sum(valid) < 25:
        return 1.0
    logits_t = torch.tensor(val_logits[valid], dtype=torch.float32)
    labels_t = torch.tensor(val_labels[valid], dtype=torch.long)

    loss_fn = nn.CrossEntropyLoss()
    with torch.no_grad():
        base_nll = float(loss_fn(logits_t, labels_t).item())

    log_t = nn.Parameter(torch.zeros(1))
    opt = torch.optim.LBFGS([log_t], lr=0.1, max_iter=25)

    def _step():
        opt.zero_grad()
        t = torch.exp(log_t).clamp(min=0.5, max=4.0)
        loss = loss_fn(logits_t / t, labels_t)
        loss.backward()
        return loss

    opt.step(_step)
    fitted_t = float(torch.exp(log_t).clamp(min=0.5, max=4.0).item())
    with torch.no_grad():
        new_nll = float(loss_fn(logits_t / fitted_t, labels_t).item())
    if new_nll >= base_nll:
        return 1.0
    return round(fitted_t, 4)
