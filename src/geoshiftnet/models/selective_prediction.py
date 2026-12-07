"""Dual-Gate Selective Prediction combining Gate 1 (Uncertainty) & Gate 2 (Geographic AOA)."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Dict, List, Optional

import numpy as np

from ..config import CANONICAL_CLASSES, IGNORE_INDEX

GATE_ACCEPTED = 0
GATE_LOW_CONFIDENCE = 1
GATE_GEOGRAPHIC_SHIFT = 2
GATE_BOTH_FAILED = 3
GATE_INVALID_INPUT = 4

GATE_STATUS_LABELS: Dict[int, str] = {
    GATE_ACCEPTED: "ACCEPTED",
    GATE_LOW_CONFIDENCE: "LOW_CONFIDENCE_REQUIRES_REVIEW",
    GATE_GEOGRAPHIC_SHIFT: "GEOGRAPHIC_SHIFT_DETECTED",
    GATE_BOTH_FAILED: "INSUFFICIENT_EVIDENCE_BOTH_GATES_FAILED",
    GATE_INVALID_INPUT: "INVALID_OR_MASKED_OBSERVATION",
}


@dataclass
class SelectivePredictionResult:
    predicted_class: np.ndarray     # (B, H, W)
    confidence: np.ndarray          # (B, H, W)
    entropy: np.ndarray             # (B, H, W)
    dissimilarity_index: np.ndarray # (B, H, W)
    gate_status: np.ndarray         # (B, H, W) uint8 enum above
    accepted_mask: np.ndarray       # (B, H, W) bool
    abstention_rate: float
    coverage_rate: float
    status_breakdown_pct: Dict[str, float]

    def summary_dict(self) -> Dict[str, object]:
        return {
            "coverage_rate": round(self.coverage_rate, 4),
            "abstention_rate": round(self.abstention_rate, 4),
            "status_breakdown_pct": self.status_breakdown_pct,
        }


def apply_dual_gate_abstention(
    probs: np.ndarray,
    entropy: np.ndarray,
    dissimilarity_index: np.ndarray,
    valid_mask: np.ndarray,
    uncertainty_threshold: float = 0.55,
    aoa_threshold: float = 1.0,
) -> SelectivePredictionResult:
    """Applies Gate 1 (predictive uncertainty) and Gate 2 (geographic applicability DI)."""
    pred_cls = np.argmax(probs, axis=-1).astype(np.int64)
    conf = np.max(probs, axis=-1).astype(np.float32)
    valid = valid_mask.astype(bool)

    gate1_ok = entropy <= uncertainty_threshold
    gate2_ok = dissimilarity_index <= aoa_threshold

    status = np.full(pred_cls.shape, GATE_INVALID_INPUT, dtype=np.uint8)
    status[valid & gate1_ok & gate2_ok] = GATE_ACCEPTED
    status[valid & (~gate1_ok) & gate2_ok] = GATE_LOW_CONFIDENCE
    status[valid & gate1_ok & (~gate2_ok)] = GATE_GEOGRAPHIC_SHIFT
    status[valid & (~gate1_ok) & (~gate2_ok)] = GATE_BOTH_FAILED

    accepted = status == GATE_ACCEPTED
    valid_count = max(1, int(np.sum(valid)))
    cov = float(np.sum(accepted) / valid_count)
    abst = 1.0 - cov

    breakdown = {
        label: round(float(np.sum(status == code) / max(1, status.size) * 100.0), 2)
        for code, label in GATE_STATUS_LABELS.items()
    }

    return SelectivePredictionResult(
        predicted_class=pred_cls,
        confidence=conf,
        entropy=entropy.astype(np.float32),
        dissimilarity_index=dissimilarity_index.astype(np.float32),
        gate_status=status,
        accepted_mask=accepted,
        abstention_rate=round(abst, 4),
        coverage_rate=round(cov, 4),
        status_breakdown_pct=breakdown,
    )


def calibrate_dual_gate_thresholds(
    val_entropy: np.ndarray,
    val_di: np.ndarray,
    val_valid_mask: np.ndarray,
    val_y_true: Optional[np.ndarray] = None,
    val_y_pred: Optional[np.ndarray] = None,
    target_in_domain_coverage: float = 0.85,
    aoa_quantile: float = 0.95,
) -> Dict[str, float]:
    """Calibrates Gate 1 (entropy) and Gate 2 (AOA DI) strictly on validation split only."""
    valid = val_valid_mask.reshape(-1).astype(bool)
    ent = val_entropy.reshape(-1)
    di = val_di.reshape(-1)
    if np.sum(valid) < 10:
        return {"uncertainty_threshold": 0.72, "aoa_threshold": 1.25}

    q_cov = float(np.clip(target_in_domain_coverage, 0.5, 0.98))
    if val_y_true is not None and val_y_pred is not None:
        yt = val_y_true.reshape(-1)
        yp = val_y_pred.reshape(-1)
        correct = valid & (yt != IGNORE_INDEX) & (yt == yp)
        if np.sum(correct) >= 20:
            u_th = float(np.quantile(ent[correct], min(0.95, q_cov + 0.05)))
        else:
            u_th = float(np.quantile(ent[valid], q_cov))
    else:
        u_th = float(np.quantile(ent[valid], q_cov))

    # Keep threshold cleanly bounded away from degenerate 0 or 1
    u_th = round(float(np.clip(u_th, 0.25, 0.92)), 4)
    a_th = round(float(max(0.5, np.quantile(di[valid], float(np.clip(aoa_quantile, 0.80, 0.99))))), 4)
    return {"uncertainty_threshold": u_th, "aoa_threshold": a_th}


def compute_aurc(curve: List[Dict[str, float]]) -> float:
    """Computes normalized Area Under the Risk-Coverage Curve (lower is better)."""
    if len(curve) < 2:
        return float(curve[0]["risk"]) if curve else 1.0
    pts = sorted(curve, key=lambda r: float(r["coverage"]))
    covs = np.array([float(r["coverage"]) for r in pts], dtype=np.float64)
    risks = np.array([float(r["risk"]) for r in pts], dtype=np.float64)
    span = max(1e-6, float(covs[-1] - covs[0]))
    auc = float(np.trapezoid(risks, covs) if hasattr(np, "trapezoid") else np.trapz(risks, covs))
    return round(auc / span, 6)


def compute_risk_coverage_curve(
    y_true: np.ndarray,
    probs: np.ndarray,
    entropy: np.ndarray,
    dissimilarity_index: np.ndarray,
    valid_mask: np.ndarray,
    mode: str = "dual_gate",
    steps: int = 10,
) -> List[Dict[str, float]]:
    """Sweeps acceptance thresholds to compare Risk-Coverage across abstention modes.

    `mode`: `'uncertainty_only'`, `'applicability_only'`, or `'dual_gate'`.
    """
    valid = valid_mask.reshape(-1).astype(bool) & (y_true.reshape(-1) != IGNORE_INDEX)
    if np.sum(valid) == 0:
        return []

    yt = y_true.reshape(-1)[valid]
    yp = np.argmax(probs.reshape(-1, len(CANONICAL_CLASSES))[valid], axis=-1)
    ent = entropy.reshape(-1)[valid]
    di = dissimilarity_index.reshape(-1)[valid]

    # Combined risk score in [0, 1] scale (rank-normalized)
    if mode == "uncertainty_only":
        score = ent
    elif mode == "applicability_only":
        score = di
    elif mode == "dual_gate":
        r_ent = np.argsort(np.argsort(ent)) / float(len(ent))
        r_di = np.argsort(np.argsort(di)) / float(len(di))
        score = np.maximum(r_ent, r_di)
    else:
        raise ValueError(f"Unsupported risk-coverage mode '{mode}'")

    curve: List[Dict[str, float]] = []
    for q in np.linspace(0.2, 1.0, steps):
        thresh = float(np.quantile(score, q))
        sel = score <= thresh
        if np.sum(sel) == 0:
            continue
        acc = float(np.mean(yp[sel] == yt[sel]))
        risk = 1.0 - acc
        curve.append(
            {
                "coverage": round(float(np.mean(sel)), 4),
                "selective_accuracy": round(acc, 4),
                "risk": round(risk, 4),
            }
        )
    return curve
