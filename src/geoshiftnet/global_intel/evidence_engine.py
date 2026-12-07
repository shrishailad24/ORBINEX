"""ORBINEX Global Multi-Source Evidence, Time-Series Persistence & Reliability Engine.

Distinguishes strictly between:
- OBSERVED: Direct sensor measurements & raster deltas (never fabricated from visual-only images)
- PREDICTED: Multi-task AI outputs + calibrated uncertainty
- REFERENCE: ESA WorldCover / Dynamic World / independent labels (limitations documented)
- ESTIMATED: Equal-area geodesic km² & stratified confidence bounds
- UNCERTAIN: Regions failing quality, OOD, alignment, or multi-sensor agreement gates
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence, Tuple
import numpy as np

from .equal_area import compute_raster_pixel_area_m2, recommend_equal_area_or_utm_crs
from .multitask_router import (
    run_model_b_vegetation,
    run_model_c_water,
    run_model_d_builtup,
    run_model_f_disaster,
    run_model_g_uncertainty_and_decision,
    select_compatible_models,
)


def _parse_iso_days(d1: Optional[str], d2: Optional[str]) -> Optional[int]:
    if not d1 or not d2:
        return None
    try:
        t1 = datetime.fromisoformat(d1[:10])
        t2 = datetime.fromisoformat(d2[:10])
        return abs((t2 - t1).days)
    except Exception:
        return None


def analyze_temporal_persistence(
    *,
    timestamps: Sequence[str],
    ndvi_series: Optional[Sequence[np.ndarray]] = None,
    water_masks: Optional[Sequence[np.ndarray]] = None,
    valid_masks: Sequence[np.ndarray],
    pixel_area_km2: float,
) -> Dict[str, Any]:
    """Separates persistent multi-date transitions from single-date/seasonal anomalies.

    Never interpolates missing dates and presents them as measured evidence.
    """
    n_dates = len(timestamps)
    if n_dates < 3 or len(valid_masks) != n_dates:
        return {
            "status": "SEASONAL_OR_SINGLE_PAIR",
            "measured_observation_count": n_dates,
            "interpolated_observations": 0,
            "persistent_change_km2": None,
            "temporary_anomaly_km2": None,
            "note": (
                f"Only {n_dates} measured acquisition(s) provided; separating persistent change from "
                "seasonal variation requires >= 3 valid non-interpolated acquisitions."
            ),
        }

    common_valid = np.logical_and.reduce([np.asarray(m, dtype=bool) for m in valid_masks])
    n_valid = max(1, int(np.sum(common_valid)))

    persistent_mask = np.zeros(common_valid.shape, dtype=bool)
    temporary_mask = np.zeros(common_valid.shape, dtype=bool)

    if ndvi_series is not None and len(ndvi_series) == n_dates:
        base_ndvi = np.asarray(ndvi_series[0], dtype=np.float32)
        post_flags = [
            common_valid & ((np.asarray(ndvi_series[i], dtype=np.float32) - base_ndvi) <= -0.15)
            for i in range(1, n_dates)
        ]
        count_changed = np.sum(np.stack(post_flags, axis=0), axis=0)
        # Persistent: change appears in ALL subsequent observations (>= 2 consecutive later dates)
        persistent_mask |= common_valid & (count_changed == (n_dates - 1))
        # Temporary/seasonal: appears in exactly 1 intermediate image but recovers by final image
        temporary_mask |= common_valid & (count_changed > 0) & (~post_flags[-1])

    if water_masks is not None and len(water_masks) == n_dates:
        base_w = np.asarray(water_masks[0], dtype=bool)
        post_w = [common_valid & np.asarray(water_masks[i], dtype=bool) & (~base_w) for i in range(1, n_dates)]
        count_w = np.sum(np.stack(post_w, axis=0), axis=0)
        persistent_mask |= common_valid & (count_w == (n_dates - 1))
        temporary_mask |= common_valid & (count_w > 0) & (~post_w[-1])

    status = "CONFIRMED_PERSISTENT" if int(np.sum(persistent_mask)) > 0 else "NO_PERSISTENT_TREND"
    return {
        "status": status,
        "measured_observation_count": n_dates,
        "interpolated_observations": 0,
        "observation_dates": list(timestamps),
        "persistent_change_pct": round(100.0 * int(np.sum(persistent_mask)) / n_valid, 2),
        "persistent_change_km2": round(int(np.sum(persistent_mask)) * pixel_area_km2, 5),
        "temporary_or_seasonal_pct": round(100.0 * int(np.sum(temporary_mask)) / n_valid, 2),
        "temporary_or_seasonal_km2": round(int(np.sum(temporary_mask)) * pixel_area_km2, 5),
        "note": "Derived strictly from measured cloud-free overlapping dates without temporal interpolation.",
    }


def evaluate_global_evidence_bundle(
    *,
    location_name: str,
    country: str,
    continent: str,
    biome: str,
    center_lon: float,
    center_lat: float,
    before_date: Optional[str],
    after_date: Optional[str],
    sensor: str,
    gsd_m: float,
    crs_str: str,
    transform_tuple: Sequence[float],
    before_bands: Dict[str, np.ndarray],
    after_bands: Dict[str, np.ndarray],
    valid_mask: np.ndarray,
    objective: str = "general",
    cloud_pct: Optional[float] = None,
    coreg_rmse_px: Optional[float] = 0.0,
    sar_before: Optional[Dict[str, np.ndarray]] = None,
    sar_after: Optional[Dict[str, np.ndarray]] = None,
    reference_labels: Optional[np.ndarray] = None,
    class_probs_before: Optional[np.ndarray] = None,
    class_probs_after: Optional[np.ndarray] = None,
    ensemble_probs_list: Optional[List[np.ndarray]] = None,
    ood_spectral_z: Optional[float] = None,
    temporal_series_timestamps: Optional[Sequence[str]] = None,
    temporal_series_ndvi: Optional[Sequence[np.ndarray]] = None,
    temporal_series_valid: Optional[Sequence[np.ndarray]] = None,
) -> Dict[str, Any]:
    """Builds a complete traceability-first Global LandWatch Evidence Report separating OBSERVED/PREDICTED/REFERENCE/ESTIMATED/UNCERTAIN."""
    shape_h, shape_w = valid_mask.shape
    valid_overlap_pct = round(100.0 * float(np.mean(valid_mask)), 2)
    pixel_area_m2 = compute_raster_pixel_area_m2(crs_str, transform_tuple, shape_h, shape_w)
    pixel_area_km2 = pixel_area_m2 / 1_000_000.0
    aoi_area_km2 = round(shape_h * shape_w * pixel_area_km2, 5)
    date_gap_days = _parse_iso_days(before_date, after_date)

    available_bands = sorted(set(before_bands.keys()) & set(after_bands.keys()))
    is_sar = "SENTINEL-1" in sensor.upper() or ("VV" in available_bands and "B04" not in available_bands)

    route = select_compatible_models(
        objective=objective,
        sensor=sensor,
        available_bands=available_bands,
        gsd_m=gsd_m,
        valid_overlap_pct=valid_overlap_pct,
        cloud_pct=cloud_pct,
        coreg_rmse_px=coreg_rmse_px,
    )

    observed: Dict[str, Any] = {
        "valid_overlap_pct": valid_overlap_pct,
        "pixel_area_m2": round(pixel_area_m2, 3),
        "geodesic_aoi_area_km2": aoi_area_km2,
        "recommended_equal_area_crs": recommend_equal_area_or_utm_crs(center_lon, center_lat),
        "source_crs": crs_str,
        "spectral_bands_measured": available_bands,
    }
    predicted: Dict[str, Any] = {}
    estimated: Dict[str, Any] = {}
    limitations: List[str] = list(route.warnings)

    if route.compatible:
        if "Model_B_Vegetation_NDVI_EVI" in route.selected_models:
            veg = run_model_b_vegetation(
                before_bands, after_bands, valid_mask, pixel_area_km2=pixel_area_km2, date_gap_days=date_gap_days
            )
            observed["ndvi_before_mean"] = veg["observed_mean_ndvi_before"]
            observed["ndvi_after_mean"] = veg["observed_mean_ndvi_after"]
            observed["evi_before_mean"] = veg["observed_mean_evi_before"]
            observed["evi_after_mean"] = veg["observed_mean_evi_after"]
            estimated["vegetation_loss_km2"] = veg["estimated_vegetation_loss_km2"]
            estimated["vegetation_loss_pct"] = veg["estimated_vegetation_loss_pct"]
            estimated["vegetation_gain_km2"] = veg["estimated_vegetation_gain_km2"]
            limitations.extend(veg["limitations"])

        if "Model_C_Water_NDWI_MNDWI" in route.selected_models or "Model_C_Water_NDWI_Only" in route.selected_models or "Model_C_SAR_Water_Backscatter" in route.selected_models:
            wat = run_model_c_water(
                before_bands, after_bands, valid_mask, pixel_area_km2=pixel_area_km2, is_sar=is_sar
            )
            estimated["water_before_km2"] = wat["estimated_water_before_km2"]
            estimated["water_after_km2"] = wat["estimated_water_after_km2"]
            estimated["water_expansion_km2"] = wat["estimated_water_expansion_km2"]
            estimated["water_reduction_km2"] = wat["estimated_water_reduction_km2"]
            predicted["water_method"] = wat["method"]

        if "Model_D_BuiltUp_NDBI_ResolutionGated" in route.selected_models:
            blt = run_model_d_builtup(
                before_bands, after_bands, valid_mask, pixel_area_km2=pixel_area_km2, gsd_m=gsd_m
            )
            estimated["impervious_increase_km2"] = blt["estimated_impervious_increase_km2"]
            estimated["impervious_increase_pct"] = blt["estimated_impervious_increase_pct"]
            limitations.extend(blt["limitations"])

        if "Model_F_Disaster_dNBR_Flood" in route.selected_models:
            dis = run_model_f_disaster(before_bands, after_bands, valid_mask, pixel_area_km2=pixel_area_km2)
            estimated["burn_scar_km2"] = dis["estimated_moderate_high_burn_km2"]
            limitations.extend(dis["limitations"])

    # Multi-sensor cross-verification (never hide disagreements!)
    multisensor_status = "SINGLE_SENSOR_ONLY"
    if not is_sar and sar_before and sar_after and "VV" in sar_before and "VV" in sar_after:
        sar_wat = run_model_c_water(sar_before, sar_after, valid_mask, pixel_area_km2=pixel_area_km2, is_sar=True)
        opt_exp = float(estimated.get("water_expansion_km2", 0.0))
        sar_exp = float(sar_wat.get("estimated_water_expansion_km2", 0.0))
        denom = max(0.001, opt_exp + sar_exp)
        if abs(opt_exp - sar_exp) / denom > 0.65 and (opt_exp > 0.005 or sar_exp > 0.005):
            multisensor_status = "DISAGREED"
            limitations.append(
                f"Multi-sensor disagreement: Optical water expansion ({opt_exp:.4f} km²) differs sharply from Sentinel-1 SAR ({sar_exp:.4f} km²)."
            )
        else:
            multisensor_status = "AGREED"
        observed["sar_cross_check_water_expansion_km2"] = sar_exp

    # Temporal Persistence Check
    if temporal_series_timestamps and temporal_series_ndvi and temporal_series_valid:
        persistence = analyze_temporal_persistence(
            timestamps=temporal_series_timestamps,
            ndvi_series=temporal_series_ndvi,
            valid_masks=temporal_series_valid,
            pixel_area_km2=pixel_area_km2,
        )
    else:
        persistence = {
            "status": "SEASONAL_OR_SINGLE_PAIR",
            "measured_observation_count": 2 if before_date and after_date else 0,
            "interpolated_observations": 0,
            "note": "Two-date comparison only; confirm persistent change using additional dates.",
        }

    # Reference Validation Section
    reference: Dict[str, Any] = {
        "status": "UNAVAILABLE",
        "source_product": None,
        "provenance_note": "No independent field verification present in request; reference products are treated strictly as contextual evidence.",
    }
    ref_status = "UNAVAILABLE"
    if reference_labels is not None and class_probs_after is not None:
        valid_ref = valid_mask & (reference_labels >= 0) & (reference_labels < class_probs_after.shape[-1])
        if np.any(valid_ref):
            pred_cls = np.argmax(class_probs_after, axis=-1)
            ref_agreement = round(float(np.mean(pred_cls[valid_ref] == reference_labels[valid_ref])), 4)
            ref_status = "MATCHED" if ref_agreement >= 0.55 else "DISAGREEMENT"
            reference = {
                "status": ref_status,
                "source_product": "ESA WorldCover 10m Reference Map (not ground truth)",
                "reference_agreement_ratio": ref_agreement,
                "valid_compared_pixels": int(np.sum(valid_ref)),
            }

    unc = run_model_g_uncertainty_and_decision(
        class_probs_before=class_probs_before,
        class_probs_after=class_probs_after,
        ensemble_probs_list=ensemble_probs_list,
        valid_mask=valid_mask,
        valid_overlap_pct=valid_overlap_pct,
        coreg_rmse_px=coreg_rmse_px,
        temporal_consistency=persistence["status"] if persistence["status"] in ("CONFIRMED_PERSISTENT", "SEASONAL_OR_SINGLE_PAIR") else "UNAVAILABLE",
        independent_reference_status=ref_status,
        multisensor_status=multisensor_status,
        route_decision=route,
        ood_spectral_z=ood_spectral_z,
    )

    return {
        "report_version": "ORBINEX-Global-Evidence-v1",
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "location": {
            "name": location_name,
            "country": country,
            "continent": continent,
            "biome": biome,
            "center": [center_lon, center_lat],
        },
        "acquisitions": {
            "before_date": before_date,
            "after_date": after_date,
            "date_gap_days": date_gap_days,
            "sensor": sensor,
            "gsd_m": gsd_m,
            "cloud_cover_pct": cloud_pct,
            "coregistration_rmse_px": coreg_rmse_px,
        },
        "model_routing": route.to_dict(),
        "validation_state": unc["decision_state"],
        "decision_rationale": unc["rationale"],
        "evidence_scorecard": unc["evidence_scorecard"],
        "OBSERVED": observed,
        "PREDICTED": predicted,
        "REFERENCE": reference,
        "ESTIMATED": estimated,
        "TEMPORAL_PERSISTENCE": persistence,
        "UNCERTAIN": {
            **unc["uncertainty_metrics"],
            "blocked_capabilities": route.blocked_capabilities,
        },
        "LIMITATIONS": sorted(set(limitations)),
    }
