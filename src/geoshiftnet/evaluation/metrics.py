"""Independent classification, IoU, ECE calibration, Brier, NLL, and bootstrap metrics."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..config import CANONICAL_CLASSES, IGNORE_INDEX


@dataclass
class ClassificationReport:
    overall_accuracy: float
    balanced_accuracy: float
    macro_f1: float
    weighted_f1: float
    mean_iou: float
    ece: float
    brier_score: float
    nll: float
    support: Dict[str, int]
    per_class: Dict[str, Dict[str, float]]
    confusion_matrix: List[List[int]]
    num_valid_pixels: int

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def compute_confusion_matrix(
    y_true: np.ndarray,
    y_pred: np.ndarray,
    num_classes: int = 6,
) -> np.ndarray:
    valid = (y_true >= 0) & (y_true < num_classes) & (y_pred >= 0) & (y_pred < num_classes)
    yt = y_true[valid].astype(np.int64)
    yp = y_pred[valid].astype(np.int64)
    cm = np.zeros((num_classes, num_classes), dtype=np.int64)
    np.add.at(cm, (yt, yp), 1)
    return cm


def compute_ece(probs: np.ndarray, y_true: np.ndarray, n_bins: int = 10) -> float:
    """Computes Expected Calibration Error across valid pixels."""
    if probs.size == 0 or y_true.size == 0:
        return 0.0
    conf = np.max(probs, axis=-1)
    pred = np.argmax(probs, axis=-1)
    acc = (pred == y_true).astype(np.float64)

    bins = np.linspace(0.0, 1.0, n_bins + 1)
    ece = 0.0
    n = float(len(y_true))
    for i in range(n_bins):
        lo, hi = bins[i], bins[i + 1]
        in_bin = (conf >= lo) & (conf <= hi) if i == 0 else (conf > lo) & (conf <= hi)
        cnt = int(np.sum(in_bin))
        if cnt > 0:
            ece += (cnt / n) * abs(float(np.mean(acc[in_bin])) - float(np.mean(conf[in_bin])))
    return round(float(ece), 6)


def compute_classification_report(
    y_true: np.ndarray,
    probs: np.ndarray,
    accepted_mask: Optional[np.ndarray] = None,
    class_names: Tuple[str, ...] = CANONICAL_CLASSES,
) -> ClassificationReport:
    """Computes full confusion matrix, per-class P/R/F1/IoU, ECE, Brier, and NLL.

    Args:
        y_true: integer array (...,) where IGNORE_INDEX (-1) marks unlabeled/masked pixels.
        probs: probability array (..., C) aligned with y_true.
        accepted_mask: optional boolean mask selecting non-abstained valid pixels.
    """
    num_classes = len(class_names)
    yt_flat = y_true.reshape(-1)
    pr_flat = probs.reshape(-1, num_classes)

    valid = (yt_flat != IGNORE_INDEX) & (yt_flat >= 0) & (yt_flat < num_classes) & np.all(np.isfinite(pr_flat), axis=-1)
    if accepted_mask is not None:
        valid &= accepted_mask.reshape(-1).astype(bool)

    yt = yt_flat[valid].astype(np.int64)
    pr = pr_flat[valid].astype(np.float64)
    # Normalize rows safely
    row_sums = np.clip(pr.sum(axis=-1, keepdims=True), 1e-12, None)
    pr = pr / row_sums

    if yt.size == 0:
        empty_cm = [[0] * num_classes for _ in range(num_classes)]
        return ClassificationReport(
            overall_accuracy=0.0,
            balanced_accuracy=0.0,
            macro_f1=0.0,
            weighted_f1=0.0,
            mean_iou=0.0,
            ece=0.0,
            brier_score=0.0,
            nll=0.0,
            support={c: 0 for c in class_names},
            per_class={c: {"precision": 0.0, "recall": 0.0, "f1": 0.0, "iou": 0.0, "support": 0} for c in class_names},
            confusion_matrix=empty_cm,
            num_valid_pixels=0,
        )

    yp = np.argmax(pr, axis=-1)
    cm = compute_confusion_matrix(yt, yp, num_classes=num_classes)
    total = int(cm.sum())
    oa = float(np.trace(cm) / total) if total > 0 else 0.0

    per_class: Dict[str, Dict[str, float]] = {}
    support_dict: Dict[str, int] = {}
    recalls: List[float] = []
    f1s: List[float] = []
    ious: List[float] = []
    weights: List[int] = []

    for i, cname in enumerate(class_names):
        tp = float(cm[i, i])
        fp = float(cm[:, i].sum() - tp)
        fn = float(cm[i, :].sum() - tp)
        sup = int(cm[i, :].sum())
        support_dict[cname] = sup

        prec = tp / (tp + fp) if (tp + fp) > 0 else 0.0
        rec = tp / (tp + fn) if (tp + fn) > 0 else 0.0
        f1 = (2.0 * prec * rec / (prec + rec)) if (prec + rec) > 0 else 0.0
        union = tp + fp + fn
        iou = tp / union if union > 0 else 0.0

        per_class[cname] = {
            "precision": round(prec, 4),
            "recall": round(rec, 4),
            "f1": round(f1, 4),
            "iou": round(iou, 4),
            "support": sup,
        }
        if sup > 0:
            recalls.append(rec)
            f1s.append(f1)
            ious.append(iou)
            weights.append(sup)

    bal_acc = float(np.mean(recalls)) if recalls else 0.0
    macro_f1 = float(np.mean(f1s)) if f1s else 0.0
    weighted_f1 = float(np.average(f1s, weights=weights)) if weights else 0.0
    mean_iou = float(np.mean(ious)) if ious else 0.0

    # Multi-class Brier score & NLL
    one_hot = np.zeros_like(pr)
    one_hot[np.arange(yt.size), yt] = 1.0
    brier = float(np.mean(np.sum((pr - one_hot) ** 2, axis=-1)))
    p_true = np.clip(pr[np.arange(yt.size), yt], 1e-12, 1.0)
    nll = float(-np.mean(np.log(p_true)))
    ece = compute_ece(pr, yt)

    return ClassificationReport(
        overall_accuracy=round(oa, 4),
        balanced_accuracy=round(bal_acc, 4),
        macro_f1=round(macro_f1, 4),
        weighted_f1=round(weighted_f1, 4),
        mean_iou=round(mean_iou, 4),
        ece=ece,
        brier_score=round(brier, 6),
        nll=round(nll, 6),
        support=support_dict,
        per_class=per_class,
        confusion_matrix=cm.tolist(),
        num_valid_pixels=total,
    )


def geo_block_bootstrap_ci(
    block_y_true: Sequence[np.ndarray],
    block_probs: Sequence[np.ndarray],
    block_accepted: Optional[Sequence[np.ndarray]] = None,
    n_boot: int = 200,
    alpha: float = 0.05,
    seed: int = 42,
) -> Dict[str, Any]:
    """Computes confidence intervals by bootstrapping over geographically independent blocks/tiles.

    Avoids treating spatially autocorrelated pixels as independent samples.
    """
    m = len(block_y_true)
    if m < 2:
        return {
            "bootstrap_units": m,
            "note": "At least 2 independent geographic blocks/tiles are required for bootstrap CIs.",
        }

    rng = np.random.default_rng(seed)
    oas, mf1s = [], []
    for _ in range(n_boot):
        draw = rng.integers(0, m, size=m)
        yt = np.concatenate([block_y_true[i].reshape(-1) for i in draw])
        pr = np.concatenate([block_probs[i].reshape(-1, block_probs[i].shape[-1]) for i in draw], axis=0)
        acc = (
            np.concatenate([block_accepted[i].reshape(-1) for i in draw])
            if block_accepted is not None
            else None
        )
        rep = compute_classification_report(yt, pr, accepted_mask=acc)
        if rep.num_valid_pixels > 0:
            oas.append(rep.overall_accuracy)
            mf1s.append(rep.macro_f1)

    if not oas:
        return {"bootstrap_units": m, "note": "No valid pixels found in bootstrap blocks."}

    lo_q = 100.0 * (alpha / 2.0)
    hi_q = 100.0 * (1.0 - alpha / 2.0)
    return {
        "bootstrap_units": m,
        "n_boot": len(oas),
        "confidence_level": 1.0 - alpha,
        "overall_accuracy_ci": [round(float(np.percentile(oas, lo_q)), 4), round(float(np.percentile(oas, hi_q)), 4)],
        "macro_f1_ci": [round(float(np.percentile(mf1s, lo_q)), 4), round(float(np.percentile(mf1s, hi_q)), 4)],
    }
