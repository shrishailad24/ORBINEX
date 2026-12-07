"""ORBINEX Phase 5 — Unified LandWatch Scientific Pipeline Runner.

Connects Sentinel-2 / Sentinel-1 scientific ingestion -> Co-registration gate ->
Resolution suitability & Heuristic Input Quality Score -> Verified Model Provenance & Inference ->
Honest LandWatch observation record (blocking inference when unsuitable & marking INCONCLUSIVE on alignment failure).
"""

from __future__ import annotations

import time
from typing import Any, Dict, List, Optional, Sequence

import numpy as np

from .coregistration import verify_and_coregister_arrays
from .model_benchmark import verify_model_input_contract
from .quality_assessment import build_scientific_quality_report
from .sentinel1_ingestion import assert_sar_optical_separation, compute_sar_backscatter_change, validate_s1_sar_metadata
from .sentinel2_ingestion import (
    CANONICAL_S2_BAND_ORDER,
    assemble_s2_l2a_multispectral_cube,
    compute_s2_scientific_indices,
)


def execute_landwatch_scientific_observation(
    *,
    property_area_m2: float,
    before_scene_id: str,
    after_scene_id: str,
    before_acquisition_date: Optional[str],
    after_acquisition_date: Optional[str],
    sensor: str,
    gsd_meters: float,
    before_crs: str,
    after_crs: str,
    before_bands: Dict[str, np.ndarray],
    after_bands: Dict[str, np.ndarray],
    before_scl: Optional[np.ndarray] = None,
    after_scl: Optional[np.ndarray] = None,
    raw_dn_input: bool = False,
    max_rmse_pixels: float = 1.0,
    min_reliable_pixels: float = 25.0,
    model_contract: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Executes the fail-closed Phase 5 LandWatch scientific pipeline cleanly.
    - Blocks expensive inference if parcel area fails resolution gate (e.g. 100 sq ft @ 10m S2)
    - Rejects CRS mismatches & co-registration failures as INCONCLUSIVE
    - Separates objective image metadata from 'Heuristic Input Quality Score'
    - Captures complete source scene IDs, resampling history, uncertainty, and model provenance
    """
    pixel_area_m2 = max(0.01, gsd_meters * gsd_meters)
    equivalent_pixels = round(property_area_m2 / pixel_area_m2, 4)

    # 1. Resolution Suitability Gate FIRST (do NOT run expensive inference when sub-pixel!)
    if equivalent_pixels < min_reliable_pixels and equivalent_pixels < 9.0:
        suitability_status = "UNSUITABLE_FOR_PROPERTY_ANALYSIS"
        return {
            "processing_status": "blocked_unsuitable",
            "lifecycle_status": "IMAGE_UNSUITABLE",
            "resolution_suitability": {
                "status": suitability_status,
                "property_area_m2": property_area_m2,
                "gsd_meters": gsd_meters,
                "equivalent_pixel_count": equivalent_pixels,
                "reason": (
                    f"Property area ({property_area_m2:.2f} m²) at {gsd_meters}m GSD equals {equivalent_pixels:.3f} pixel-equivalents "
                    f"(well below minimum observable parcel extent). Expensive model inference blocked."
                ),
            },
            "source_scene_ids": [before_scene_id, after_scene_id],
            "acquisition_dates": {"before": before_acquisition_date, "after": after_acquisition_date},
            "inference_executed": False,
            "alert_eligible": False,
        }

    # 2. Sensor-Separated Ingestion
    is_sar = "sentinel-1" in sensor.lower() or "sar" in sensor.lower()
    if is_sar:
        b_meta = validate_s1_sar_metadata({"id": before_scene_id, "acquisition_datetime": before_acquisition_date, "representation": "linear"})
        a_meta = validate_s1_sar_metadata({"id": after_scene_id, "acquisition_datetime": after_acquisition_date, "representation": "linear"})
        if "VV" not in before_bands or "VV" not in after_bands:
            return {
                "processing_status": "failed",
                "lifecycle_status": "INCONCLUSIVE",
                "reason": "Missing VV polarization array for Sentinel-1 SAR ingestion.",
                "inference_executed": False,
                "alert_eligible": False,
            }
        b_arr = np.asarray(before_bands["VV"], dtype=np.float32)[None, :, :]
        a_arr = np.asarray(after_bands["VV"], dtype=np.float32)[None, :, :]
        b_mask = np.isfinite(b_arr[0]) & (b_arr[0] > 0)
        a_mask = np.isfinite(a_arr[0]) & (a_arr[0] > 0)
        resampling_history: List[Dict[str, Any]] = [{"band": "VV", "native_gsd_m": gsd_meters, "target_gsd_m": gsd_meters, "was_resampled": False, "resampling_method": "native"}]
        cloud_pct = None
        shadow_pct = None
        band_order_used = ["VV"]
    else:
        band_order_used = [b for b in CANONICAL_S2_BAND_ORDER if b in before_bands and b in after_bands]
        b_ing = assemble_s2_l2a_multispectral_cube(
            before_bands,
            requested_order=band_order_used,
            target_gsd_m=gsd_meters,
            raw_dn_input=raw_dn_input,
            scl_array=before_scl,
        )
        a_ing = assemble_s2_l2a_multispectral_cube(
            after_bands,
            requested_order=band_order_used,
            target_gsd_m=gsd_meters,
            raw_dn_input=raw_dn_input,
            scl_array=after_scl,
        )
        b_arr, a_arr = b_ing["cube"], a_ing["cube"]
        b_mask, a_mask = b_ing["valid_mask"], a_ing["valid_mask"]
        resampling_history = a_ing["resampling_history"]
        cloud_pct = a_ing["mask_summary"]["cloud_pct"]
        shadow_pct = a_ing["mask_summary"]["shadow_pct"]

    # 3. Scientific Co-Registration & Rejection Gate
    coreg = verify_and_coregister_arrays(
        b_arr,
        a_arr,
        before_crs=before_crs,
        after_crs=after_crs,
        before_valid_mask=b_mask,
        after_valid_mask=a_mask,
        gsd_meters=gsd_meters,
        max_rmse_pixels=max_rmse_pixels,
    )

    if not coreg["ok"] or not coreg["can_compute_change_mask"]:
        quality = build_scientific_quality_report(
            sensor=sensor,
            before_acquisition_date=before_acquisition_date,
            after_acquisition_date=after_acquisition_date,
            native_gsd_m=gsd_meters,
            target_gsd_m=gsd_meters,
            cloud_cover_pct=cloud_pct,
            cloud_shadow_mask_pct=shadow_pct,
            valid_pixel_pct=coreg.get("valid_overlap_pct") or 0.0,
            spatial_overlap_pct=coreg.get("valid_overlap_pct") or 0.0,
            coregistration_rmse_px=coreg.get("rmse_pixels"),
            resampling_history=resampling_history,
            can_run_analysis=False,
        )
        return {
            "processing_status": "inconclusive_alignment",
            "lifecycle_status": "INCONCLUSIVE",
            "source_scene_ids": [before_scene_id, after_scene_id],
            "acquisition_dates": {"before": before_acquisition_date, "after": after_acquisition_date},
            "coregistration_diagnostics": {k: v for k, v in coreg.items() if k not in ("before_aligned", "after_aligned", "valid_overlap_mask")},
            "quality_assessment": quality,
            "inference_executed": False,
            "alert_eligible": False,
            "reason": coreg.get("reason", "Alignment rejected"),
        }

    # 4. Model Compatibility Check if model_contract requested
    if model_contract is not None:
        compat = verify_model_input_contract(
            model_id=model_contract["model_id"],
            expected_channels=model_contract["expected_channels"],
            expected_band_order=model_contract["expected_band_order"],
            expected_sensor=model_contract["expected_sensor"],
            supplied_channels=len(band_order_used),
            supplied_band_order=band_order_used,
            supplied_sensor=sensor,
            checkpoint_path=model_contract.get("checkpoint_path"),
        )
        if not compat["compatible"]:
            return {
                "processing_status": "inconclusive_model_mismatch",
                "lifecycle_status": "INCONCLUSIVE",
                "model_provenance": compat,
                "inference_executed": False,
                "alert_eligible": False,
                "reason": compat["reason"],
            }

    # 5. Calibrated Scientific Change Analysis (SAR vs Optical separated)
    valid_overlap = coreg["valid_overlap_mask"]
    n_valid = max(1, int(np.sum(valid_overlap)))
    if is_sar:
        sar_chg = compute_sar_backscatter_change(
            before_bands["VV"],
            after_bands["VV"],
            before_meta=b_meta,
            after_meta=a_meta,
        )
        changed_pct = round(sar_chg.get("specular_drop_pct", 0.0) + sar_chg.get("roughness_gain_pct", 0.0), 2)
        predictions = sar_chg
        uncertainty = round(min(1.0, max(0.15, (100.0 - coreg["valid_overlap_pct"]) / 100.0 + (coreg["rmse_pixels"] or 0.0) * 0.2)), 3)
    else:
        b_clean = coreg["before_aligned"]
        a_clean = coreg["after_aligned"]
        if len(band_order_used) >= 5 and all(req in band_order_used for req in ("B03", "B04", "B08", "B11", "B12")):
            idx_b = compute_s2_scientific_indices(b_clean, band_order_used, valid_mask=valid_overlap)
            idx_a = compute_s2_scientific_indices(a_clean, band_order_used, valid_mask=valid_overlap)
            d_ndvi = idx_a["NDVI"] - idx_b["NDVI"]
            d_ndbi = idx_a["NDBI"] - idx_b["NDBI"]
            d_mndwi = idx_a["MNDWI"] - idx_b["MNDWI"]
            sig_mask = valid_overlap & ((np.abs(d_ndvi) > 0.15) | (np.abs(d_ndbi) > 0.12) | (np.abs(d_mndwi) > 0.15))
            changed_pct = round(float(np.sum(sig_mask)) / n_valid * 100.0, 2)
            predictions = {
                "method": "Calibrated Sentinel-2 L2A Multispectral Spectral Indices",
                "mean_delta_ndvi": round(float(np.nanmean(d_ndvi[valid_overlap])), 4),
                "mean_delta_ndbi": round(float(np.nanmean(d_ndbi[valid_overlap])), 4),
                "mean_delta_mndwi": round(float(np.nanmean(d_mndwi[valid_overlap])), 4),
                "changed_pct": changed_pct,
            }
        else:
            diff_l1 = np.nanmean(np.abs(a_clean - b_clean), axis=0)
            sig_mask = valid_overlap & (diff_l1 > 0.05)
            changed_pct = round(float(np.sum(sig_mask)) / n_valid * 100.0, 2)
            predictions = {"method": "Surface Reflectance Band Delta", "changed_pct": changed_pct}

        uncertainty = round(min(1.0, max(0.10, (1.0 - coreg["correlation_confidence"]) * 0.5 + (coreg["rmse_pixels"] or 0.0) * 0.25)), 3)

    quality = build_scientific_quality_report(
        sensor=sensor,
        before_acquisition_date=before_acquisition_date,
        after_acquisition_date=after_acquisition_date,
        native_gsd_m=gsd_meters,
        target_gsd_m=gsd_meters,
        cloud_cover_pct=cloud_pct,
        cloud_shadow_mask_pct=shadow_pct,
        valid_pixel_pct=coreg["valid_overlap_pct"],
        spatial_overlap_pct=coreg["valid_overlap_pct"],
        coregistration_rmse_px=coreg["rmse_pixels"],
        resampling_history=resampling_history,
        can_run_analysis=True,
    )

    suitability_status = "SUITABLE" if equivalent_pixels >= min_reliable_pixels and coreg["valid_overlap_pct"] >= 80.0 else "CONDITIONALLY_SUITABLE"
    lifecycle = "POSSIBLE_CHANGE" if (changed_pct >= 5.0 and uncertainty <= 0.45) else "ANALYSIS_COMPLETE"

    return {
        "processing_status": "completed",
        "lifecycle_status": lifecycle,
        "inference_executed": True,
        "alert_eligible": suitability_status == "SUITABLE" and lifecycle == "POSSIBLE_CHANGE",
        "source_scene_ids": [before_scene_id, after_scene_id],
        "acquisition_dates": {"before": before_acquisition_date, "after": after_acquisition_date},
        "resolution_suitability": {
            "status": suitability_status,
            "property_area_m2": property_area_m2,
            "gsd_meters": gsd_meters,
            "equivalent_pixel_count": equivalent_pixels,
        },
        "coregistration_diagnostics": {k: v for k, v in coreg.items() if k not in ("before_aligned", "after_aligned", "valid_overlap_mask")},
        "quality_assessment": quality,
        "model_provenance": model_contract or {"model_id": f"{sensor}_scientific_radiometric_pipeline", "band_order": band_order_used},
        "predictions": predictions,
        "uncertainty": uncertainty,
    }
