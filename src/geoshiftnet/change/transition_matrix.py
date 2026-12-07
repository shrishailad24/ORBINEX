"""Phase 7 Uncertainty-Aware Class-to-Class Land-Cover Transition Intelligence."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Tuple

import numpy as np

from ..config import CANONICAL_CLASSES
from ..models.selective_prediction import GATE_ACCEPTED, GATE_GEOGRAPHIC_SHIFT, GATE_INVALID_INPUT


@dataclass
class ChangeAnalysisResult:
    valid_overlap_pct: float
    accepted_overlap_pct: float
    pixel_area_km2: float
    transition_matrix_pixels: List[List[int]]
    transition_matrix_km2: List[List[float]]
    notable_transitions: List[Dict[str, Any]]
    reliability_breakdown_pct: Dict[str, float]
    changed_accepted_pct: float
    changed_accepted_km2: float
    limitations: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def compute_uncertainty_aware_change(
    *,
    before_pred: np.ndarray,
    before_gate_status: np.ndarray,
    before_valid: np.ndarray,
    after_pred: np.ndarray,
    after_gate_status: np.ndarray,
    after_valid: np.ndarray,
    aoi_area_km2: float,
    class_names: Tuple[str, ...] = CANONICAL_CLASSES,
) -> ChangeAnalysisResult:
    """Computes 6x6 class transitions propagating invalid, low-confidence, and OOD shift masks.

    Never computes change percentages over unobserved or cloud-masked pixels.
    """
    if before_pred.shape != after_pred.shape:
        raise ValueError(f"Before shape {before_pred.shape} != After shape {after_pred.shape}")

    total_pixels = max(1, before_pred.size)
    pixel_area_km2 = float(aoi_area_km2) / float(total_pixels)

    both_valid = before_valid.astype(bool) & after_valid.astype(bool)
    valid_count = int(np.sum(both_valid))
    valid_overlap_pct = round((valid_count / float(total_pixels)) * 100.0, 2)

    both_accepted = both_valid & (before_gate_status == GATE_ACCEPTED) & (after_gate_status == GATE_ACCEPTED)
    accepted_count = int(np.sum(both_accepted))
    accepted_overlap_pct = round((accepted_count / float(total_pixels)) * 100.0, 2)

    any_shifted = both_valid & ((before_gate_status == GATE_GEOGRAPHIC_SHIFT) | (after_gate_status == GATE_GEOGRAPHIC_SHIFT)) & (~both_accepted)
    low_conf = both_valid & (~both_accepted) & (~any_shifted)
    invalid_obs = ~both_valid

    b_acc = before_pred[both_accepted]
    a_acc = after_pred[both_accepted]

    nc = len(class_names)
    tm_px = np.zeros((nc, nc), dtype=np.int64)
    if b_acc.size > 0:
        np.add.at(tm_px, (b_acc.astype(np.int64), a_acc.astype(np.int64)), 1)

    tm_km2 = np.round(tm_px.astype(np.float64) * pixel_area_km2, 4)

    changed_mask_acc = both_accepted & (before_pred != after_pred)
    changed_px = int(np.sum(changed_mask_acc))
    changed_pct = round((changed_px / float(max(1, accepted_count))) * 100.0, 2) if accepted_count > 0 else 0.0
    changed_km2 = round(changed_px * pixel_area_km2, 4)

    notable: List[Dict[str, Any]] = []
    for i in range(nc):
        for j in range(nc):
            if i != j and tm_px[i, j] > 0:
                notable.append(
                    {
                        "from": class_names[i],
                        "to": class_names[j],
                        "pixels": int(tm_px[i, j]),
                        "area_km2": round(float(tm_km2[i, j]), 4),
                        "pct_of_accepted_overlap": round(float(tm_px[i, j] / max(1, accepted_count) * 100.0), 2),
                    }
                )
    notable.sort(key=lambda r: r["pixels"], reverse=True)

    reliability = {
        "accepted_transition_or_stable_pct": accepted_overlap_pct,
        "low_confidence_abstained_pct": round(float(np.sum(low_conf) / total_pixels * 100.0), 2),
        "geographic_shifted_abstained_pct": round(float(np.sum(any_shifted) / total_pixels * 100.0), 2),
        "invalid_or_cloud_masked_pct": round(float(np.sum(invalid_obs) / total_pixels * 100.0), 2),
    }

    return ChangeAnalysisResult(
        valid_overlap_pct=valid_overlap_pct,
        accepted_overlap_pct=accepted_overlap_pct,
        pixel_area_km2=round(pixel_area_km2, 6),
        transition_matrix_pixels=tm_px.tolist(),
        transition_matrix_km2=tm_km2.tolist(),
        notable_transitions=notable[:15],
        reliability_breakdown_pct=reliability,
        changed_accepted_pct=changed_pct,
        changed_accepted_km2=changed_km2,
        limitations=(
            "Transitions are computed strictly across valid, unmasked pixels that passed BOTH Gate 1 (Uncertainty) and Gate 2 (AOA Applicability). "
            "Seasonal hydrology or sediment exposure can induce valid spectral class transitions without confirmed anthropogenic construction."
        ),
    )
