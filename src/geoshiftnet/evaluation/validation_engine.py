"""Phase 6 Independent Scientific Validation Engine with Strict Quality Gates."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List, Optional, Sequence

import numpy as np

from ..config import CANONICAL_CLASSES
from .metrics import ClassificationReport, compute_classification_report, geo_block_bootstrap_ci

VALIDATION_STATUSES = (
    "VALIDATED",
    "BELOW_TARGET",
    "INSUFFICIENT_VALIDATION_DATA",
    "DATA_QUALITY_FAILURE",
    "GEOGRAPHIC_SHIFT_DETECTED",
    "TEMPORAL_SHIFT_DETECTED",
    "LIVE_DATA_NOT_VERIFIED",
)


@dataclass
class ValidationGateCriteria:
    target_overall_accuracy: float = 0.95
    target_macro_f1: float = 0.95
    min_class_f1: float = 0.70
    max_ece: float = 0.12
    min_total_valid_pixels: int = 500
    min_samples_per_present_class: int = 20
    min_valid_overlap_pct: float = 50.0
    max_shift_abstention_pct: float = 25.0
    require_real_satellite_data: bool = True
    require_independent_split: bool = True


@dataclass
class ValidationGateOutcome:
    status: str
    passed: bool
    reasons: List[str]
    metrics_all: Dict[str, Any]
    metrics_selective: Optional[Dict[str, Any]]
    bootstrap_ci: Dict[str, Any]
    gate_criteria: Dict[str, Any]
    degradation_summary: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def run_validation_gates(
    *,
    y_true_blocks: Sequence[np.ndarray],
    probs_blocks: Sequence[np.ndarray],
    accepted_blocks: Optional[Sequence[np.ndarray]] = None,
    valid_overlap_pct: float = 100.0,
    shift_detected: bool = False,
    temporal_shift_detected: bool = False,
    data_source_type: str = "real_stac",
    split_strategy: str = "geographic_block",
    spatial_leakage_violations: Sequence[str] = (),
    temporal_leakage_violations: Sequence[str] = (),
    in_domain_macro_f1: Optional[float] = None,
    criteria: Optional[ValidationGateCriteria] = None,
) -> ValidationGateOutcome:
    """Evaluates multi-dimensional scientific acceptance criteria honestly.

    Never returns `VALIDATED` on synthetic test fixtures, leaked splits, insufficient
    sample support, uncalibrated outputs, or when per-class/macro targets fail.
    """
    cfg = criteria or ValidationGateCriteria()
    reasons: List[str] = []

    if len(y_true_blocks) == 0:
        return ValidationGateOutcome(
            status="INSUFFICIENT_VALIDATION_DATA",
            passed=False,
            reasons=["No validation blocks supplied."],
            metrics_all={},
            metrics_selective=None,
            bootstrap_ci={},
            gate_criteria=asdict(cfg),
        )

    y_cat = np.concatenate([b.reshape(-1) for b in y_true_blocks])
    p_cat = np.concatenate([b.reshape(-1, len(CANONICAL_CLASSES)) for b in probs_blocks], axis=0)
    acc_cat = (
        np.concatenate([b.reshape(-1) for b in accepted_blocks])
        if accepted_blocks is not None
        else None
    )

    rep_all: ClassificationReport = compute_classification_report(y_cat, p_cat)
    rep_sel: Optional[ClassificationReport] = (
        compute_classification_report(y_cat, p_cat, accepted_mask=acc_cat)
        if acc_cat is not None
        else None
    )
    ci = geo_block_bootstrap_ci(y_true_blocks, probs_blocks, accepted_blocks, n_boot=100, seed=42)

    degradation: Dict[str, Any] = {}
    if in_domain_macro_f1 is not None:
        degradation["in_domain_macro_f1"] = round(in_domain_macro_f1, 4)
        degradation["out_of_domain_macro_f1"] = rep_all.macro_f1
        degradation["macro_f1_drop"] = round(in_domain_macro_f1 - rep_all.macro_f1, 4)

    # Evaluate failure / blocker hierarchy carefully
    if spatial_leakage_violations or temporal_leakage_violations or split_strategy == "random_baseline":
        reasons.extend(list(spatial_leakage_violations) or list(temporal_leakage_violations) or ["Split strategy 'random_baseline' lacks geographic independence."])
        if cfg.require_independent_split:
            return ValidationGateOutcome(
                status="DATA_QUALITY_FAILURE",
                passed=False,
                reasons=reasons,
                metrics_all=rep_all.to_dict(),
                metrics_selective=rep_sel.to_dict() if rep_sel else None,
                bootstrap_ci=ci,
                gate_criteria=asdict(cfg),
                degradation_summary=degradation,
            )

    if valid_overlap_pct < cfg.min_valid_overlap_pct:
        reasons.append(f"Valid observation coverage ({valid_overlap_pct:.2f}%) < required {cfg.min_valid_overlap_pct:.1f}%.")
        return ValidationGateOutcome(
            status="DATA_QUALITY_FAILURE",
            passed=False,
            reasons=reasons,
            metrics_all=rep_all.to_dict(),
            metrics_selective=rep_sel.to_dict() if rep_sel else None,
            bootstrap_ci=ci,
            gate_criteria=asdict(cfg),
            degradation_summary=degradation,
        )

    if rep_all.num_valid_pixels < cfg.min_total_valid_pixels:
        reasons.append(f"Valid reference pixel count ({rep_all.num_valid_pixels}) < minimum {cfg.min_total_valid_pixels}.")
        return ValidationGateOutcome(
            status="INSUFFICIENT_VALIDATION_DATA",
            passed=False,
            reasons=reasons,
            metrics_all=rep_all.to_dict(),
            metrics_selective=rep_sel.to_dict() if rep_sel else None,
            bootstrap_ci=ci,
            gate_criteria=asdict(cfg),
            degradation_summary=degradation,
        )

    low_support_classes = [c for c, n in rep_all.support.items() if 0 < n < cfg.min_samples_per_present_class]
    if low_support_classes:
        reasons.append(f"Insufficient reference samples (<{cfg.min_samples_per_present_class} px) for class(es): {', '.join(low_support_classes)}.")
        return ValidationGateOutcome(
            status="INSUFFICIENT_VALIDATION_DATA",
            passed=False,
            reasons=reasons,
            metrics_all=rep_all.to_dict(),
            metrics_selective=rep_sel.to_dict() if rep_sel else None,
            bootstrap_ci=ci,
            gate_criteria=asdict(cfg),
            degradation_summary=degradation,
        )

    if cfg.require_real_satellite_data and data_source_type == "synthetic_test_fixture":
        reasons.append("Evaluation ran on clearly labelled synthetic test fixtures; real GEE/STAC reference validation required.")
        return ValidationGateOutcome(
            status="LIVE_DATA_NOT_VERIFIED",
            passed=False,
            reasons=reasons,
            metrics_all=rep_all.to_dict(),
            metrics_selective=rep_sel.to_dict() if rep_sel else None,
            bootstrap_ci=ci,
            gate_criteria=asdict(cfg),
            degradation_summary=degradation,
        )

    if shift_detected:
        reasons.append("Geographic distribution shift exceeded calibrated drift/AOA threshold.")
        return ValidationGateOutcome(
            status="GEOGRAPHIC_SHIFT_DETECTED",
            passed=False,
            reasons=reasons,
            metrics_all=rep_all.to_dict(),
            metrics_selective=rep_sel.to_dict() if rep_sel else None,
            bootstrap_ci=ci,
            gate_criteria=asdict(cfg),
            degradation_summary=degradation,
        )

    if temporal_shift_detected:
        reasons.append("Temporal distribution shift exceeded calibrated threshold across periods.")
        return ValidationGateOutcome(
            status="TEMPORAL_SHIFT_DETECTED",
            passed=False,
            reasons=reasons,
            metrics_all=rep_all.to_dict(),
            metrics_selective=rep_sel.to_dict() if rep_sel else None,
            bootstrap_ci=ci,
            gate_criteria=asdict(cfg),
            degradation_summary=degradation,
        )

    # Check quantitative accuracy, Macro F1, class-wise F1, and ECE targets
    below_reasons: List[str] = []
    if rep_all.overall_accuracy < cfg.target_overall_accuracy:
        below_reasons.append(f"Overall accuracy {rep_all.overall_accuracy:.4f} < target {cfg.target_overall_accuracy:.4f}.")
    if rep_all.macro_f1 < cfg.target_macro_f1:
        below_reasons.append(f"Macro F1 {rep_all.macro_f1:.4f} < target {cfg.target_macro_f1:.4f}.")
    weak_classes = [c for c, m in rep_all.per_class.items() if m["support"] > 0 and m["f1"] < cfg.min_class_f1]
    if weak_classes:
        below_reasons.append(f"Class F1 below minimum {cfg.min_class_f1:.2f} for: {', '.join(weak_classes)}.")
    if rep_all.ece > cfg.max_ece:
        below_reasons.append(f"Calibration ECE {rep_all.ece:.4f} exceeds max {cfg.max_ece:.4f}.")

    if below_reasons:
        return ValidationGateOutcome(
            status="BELOW_TARGET",
            passed=False,
            reasons=below_reasons,
            metrics_all=rep_all.to_dict(),
            metrics_selective=rep_sel.to_dict() if rep_sel else None,
            bootstrap_ci=ci,
            gate_criteria=asdict(cfg),
            degradation_summary=degradation,
        )

    return ValidationGateOutcome(
        status="VALIDATED",
        passed=True,
        reasons=["All spatial independence, sample support, calibration, and accuracy criteria met."],
        metrics_all=rep_all.to_dict(),
        metrics_selective=rep_sel.to_dict() if rep_sel else None,
        bootstrap_ci=ci,
        gate_criteria=asdict(cfg),
        degradation_summary=degradation,
    )
