"""ORBINEX Phase 5 — Scientific Image Quality Metadata vs Heuristic Input Quality Score.

Strictly separates verifiable satellite metadata from heuristic scores so heuristic estimates
are never presented as calibrated probabilities or model accuracy.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional


PROCESSING_SOFTWARE_VERSION = "ORBINEX-Scientific-Pipeline/5.0"


def _parse_iso_hours_diff(before_iso: Optional[str], after_iso: Optional[str]) -> Optional[float]:
    if not before_iso or not after_iso:
        return None
    try:
        t1 = datetime.fromisoformat(str(before_iso).replace("Z", "+00:00"))
        t2 = datetime.fromisoformat(str(after_iso).replace("Z", "+00:00"))
        return round(abs((t2 - t1).total_seconds()) / 3600.0, 2)
    except Exception:
        return None


def build_scientific_quality_report(
    *,
    sensor: str,
    before_acquisition_date: Optional[str],
    after_acquisition_date: Optional[str],
    native_gsd_m: float,
    target_gsd_m: float,
    cloud_cover_pct: Optional[float],
    cloud_shadow_mask_pct: Optional[float],
    valid_pixel_pct: float,
    spatial_overlap_pct: float,
    coregistration_rmse_px: Optional[float],
    resampling_history: List[Dict[str, Any]],
    can_run_analysis: bool,
) -> Dict[str, Any]:
    """
    Produces two clearly demarcated sections:
    1) `measured_image_metadata`: objective observable raster/STAC measurements
    2) `heuristic_assessment`: explicitly non-calibrated 'Heuristic Input Quality Score' [0..100]
    """
    temporal_hours = _parse_iso_hours_diff(before_acquisition_date, after_acquisition_date)

    # Heuristic Input Quality Score (NEVER presented as classification accuracy or calibrated probability)
    if not can_run_analysis or valid_pixel_pct < 25.0 or spatial_overlap_pct < 25.0:
        score = 0
        tier = "INSUFFICIENT"
    else:
        score_f = 95.0
        if cloud_cover_pct is not None and cloud_cover_pct > 10.0:
            score_f -= min(40.0, (cloud_cover_pct - 10.0) * 1.1)
        if cloud_shadow_mask_pct is not None and cloud_shadow_mask_pct > 2.0:
            score_f -= min(15.0, cloud_shadow_mask_pct * 0.8)
        if valid_pixel_pct < 85.0:
            score_f -= min(25.0, (85.0 - valid_pixel_pct) * 0.6)
        if coregistration_rmse_px is not None and coregistration_rmse_px > 0.5:
            score_f -= min(25.0, (coregistration_rmse_px - 0.5) * 20.0)
        if any(bool(r.get("was_resampled")) for r in resampling_history):
            score_f -= 3.0  # minor explicit penalty when 20m/native bands were resampled onto 10m grid
        score = max(0, min(98, int(round(score_f))))
        tier = "HIGH" if score >= 80 else "MODERATE" if score >= 55 else "LOW"

    return {
        "measured_image_metadata": {
            "sensor": sensor,
            "before_acquisition_date": before_acquisition_date,
            "after_acquisition_date": after_acquisition_date,
            "temporal_interval_hours": temporal_hours,
            "native_gsd_m": native_gsd_m,
            "target_gsd_m": target_gsd_m,
            "cloud_cover_pct": cloud_cover_pct,
            "cloud_shadow_mask_pct": cloud_shadow_mask_pct,
            "valid_pixel_pct": round(float(valid_pixel_pct), 2),
            "spatial_overlap_pct": round(float(spatial_overlap_pct), 2),
            "coregistration_rmse_px": coregistration_rmse_px,
            "resampling_history": resampling_history,
            "processing_software_version": PROCESSING_SOFTWARE_VERSION,
        },
        "heuristic_assessment": {
            "score_label": "Heuristic Input Quality Score",
            "heuristic_input_quality_score": score,
            "tier": tier,
            "is_calibrated_probability": False,
            "is_ground_truth_accuracy": False,
            "definition": (
                "Heuristic Input Quality Score aggregates clear-pixel coverage, cloud/shadow masking, "
                "co-registration RMSE, and resampling penalties. It is NOT model accuracy or prediction confidence."
            ),
        },
    }
