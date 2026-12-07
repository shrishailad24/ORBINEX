"""ORBINEX Global Intelligence — Modular Multi-Task System (Models A-G) & Compatibility Router.

Enforces strict separation between tasks, sensors, and resolutions:
- Model A: 10-Class Global Land Cover (pluggable PyTorch/Prithvi/Spectral backends)
- Model B: Vegetation (calibrated NDVI, EVI, extent, gain/loss, seasonal warning)
- Model C: Water & Flood Extent (NDWI, MNDWI, SAR VV threshold, expansion/reduction)
- Model D: Built-up Areas (NDBI, resolution gate blocking sub-10m small building claims)
- Model E: Change Detection & Multi-Date Persistence (SAM, index deltas, persistent vs temporary)
- Model F: Disaster Context (dNBR burn severity, SAR flood extent, DEM slope exposure)
- Model G: Uncertainty, OOD Detection, Calibration & Reliability Decision Engine (Abstention)
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from .label_harmonization import GLOBAL_LULC_CLASSES, GLOBAL_NUM_CLASSES


@dataclass(frozen=True)
class ModelRouteDecision:
    objective: str
    sensor: str
    gsd_m: float
    selected_models: List[str]
    blocked_capabilities: Dict[str, str]
    compatible: bool
    warnings: List[str]

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def select_compatible_models(
    *,
    objective: str,
    sensor: str,
    available_bands: Sequence[str],
    gsd_m: float,
    valid_overlap_pct: float,
    cloud_pct: Optional[float] = None,
    coreg_rmse_px: Optional[float] = None,
) -> ModelRouteDecision:
    """Routes analysis strictly to compatible models based on bands, resolution, and QC metrics."""
    bands_upper = {b.strip().upper() for b in available_bands}
    is_sar = "SENTINEL-1" in sensor.upper() or ("VV" in bands_upper and "B04" not in bands_upper)

    selected: List[str] = []
    blocked: Dict[str, str] = {}
    warnings: List[str] = []

    if valid_overlap_pct < 25.0:
        blocked["all_change_models"] = f"Valid overlapping pixels ({valid_overlap_pct:.1f}%) below 25.0% minimum gate."
        return ModelRouteDecision(
            objective=objective,
            sensor=sensor,
            gsd_m=gsd_m,
            selected_models=[],
            blocked_capabilities=blocked,
            compatible=False,
            warnings=blocked_messages(blocked),
        )

    if coreg_rmse_px is not None and coreg_rmse_px > 1.5:
        blocked["pixel_change_models"] = f"Co-registration RMSE ({coreg_rmse_px:.2f} px) exceeds 1.5 px threshold."

    if cloud_pct is not None and cloud_pct > 50.0:
        warnings.append(f"High cloud fraction ({cloud_pct:.1f}%) degrades optical reliability; consider Sentinel-1 SAR.")

    # Resolution & sensor capability gates
    if gsd_m > 2.5:
        blocked["building_footprint_extraction"] = (
            f"Requested imagery at {gsd_m:.1f}m GSD cannot reliably resolve individual small buildings (requires <= 2.5m VHR)."
        )

    if is_sar:
        blocked["optical_vegetation_ndvi_evi"] = "Optical NDVI/EVI indices are strictly invalid on Sentinel-1 C-band radar."
        blocked["optical_10class_lulc"] = "Sentinel-2 10-class LULC optical model cannot run on radar-only input."
        if "VV" in bands_upper:
            selected.extend(["Model_C_SAR_Water_Backscatter", "Model_E_SAR_LogRatio_Change", "Model_G_Uncertainty_Engine"])
            if objective in ("disaster", "disaster_impact", "flood"):
                selected.append("Model_F_SAR_Flood_Impact")
        else:
            blocked["sar_analysis"] = "Missing required VV polarization."
    else:
        has_rgb = {"B02", "B03", "B04"}.issubset(bands_upper)
        has_nir = "B08" in bands_upper or "B8A" in bands_upper
        has_swir = "B11" in bands_upper and "B12" in bands_upper

        if not (has_rgb and has_nir):
            blocked["multispectral_lulc"] = "Missing calibrated Red/NIR (B04/B08) bands; RGB-only proxies cannot substitute."
            return ModelRouteDecision(
                objective=objective,
                sensor=sensor,
                gsd_m=gsd_m,
                selected_models=[],
                blocked_capabilities=blocked,
                compatible=False,
                warnings=list(blocked.values()) + warnings,
            )

        selected.append("Model_A_Global_LandCover_10Class")
        if objective in ("vegetation", "general", "land_cover"):
            selected.append("Model_B_Vegetation_NDVI_EVI")
        if objective in ("water", "flood", "general", "land_cover"):
            if has_swir:
                selected.append("Model_C_Water_NDWI_MNDWI")
            else:
                selected.append("Model_C_Water_NDWI_Only")
                warnings.append("SWIR1 (B11) missing; using NDWI without MNDWI increases turbid urban sediment confusion.")
        if objective in ("built_up", "urban", "general", "land_cover"):
            if has_swir:
                selected.append("Model_D_BuiltUp_NDBI_ResolutionGated")
            else:
                blocked["built_up_ndbi"] = "NDBI requires SWIR1 (B11)."
        if "pixel_change_models" not in blocked:
            selected.append("Model_E_Temporal_Change_Persistence")
        if objective in ("disaster", "disaster_impact", "burn", "flood"):
            if has_swir:
                selected.append("Model_F_Disaster_dNBR_Flood")
            else:
                blocked["burn_severity_dnbr"] = "Burn severity dNBR requires SWIR2 (B12)."
        if "B8A" not in bands_upper:
            blocked["prithvi_eo_2_0_native"] = "Narrow NIR (B8A / 865nm) absent; Prithvi native 6-band HLS stem blocked."
        selected.append("Model_G_Uncertainty_Engine")

    return ModelRouteDecision(
        objective=objective,
        sensor=sensor,
        gsd_m=gsd_m,
        selected_models=sorted(set(selected)),
        blocked_capabilities=blocked,
        compatible=len(selected) > 0 and "pixel_change_models" not in blocked,
        warnings=warnings,
    )


def blocked_messages(blocked: Dict[str, str]) -> List[str]:
    return [f"{k}: {v}" for k, v in blocked.items()]


def _safe_norm_diff(a: np.ndarray, b: np.ndarray, valid: np.ndarray) -> np.ndarray:
    out = np.full(a.shape, np.nan, dtype=np.float32)
    denom = a + b
    ok = valid & (np.abs(denom) > 1e-6)
    out[ok] = (a[ok] - b[ok]) / denom[ok]
    return np.clip(out, -1.0, 1.0)


def run_model_b_vegetation(
    before_bands: Dict[str, np.ndarray],
    after_bands: Dict[str, np.ndarray],
    valid_mask: np.ndarray,
    *,
    pixel_area_km2: float,
    date_gap_days: Optional[int] = None,
) -> Dict[str, Any]:
    """Model B — Calibrated Vegetation Monitoring (NDVI + EVI + seasonal shift guard)."""
    nir_key = "B08" if "B08" in before_bands and "B08" in after_bands else "B8A"
    b_nir, b_red, b_blue = before_bands[nir_key], before_bands["B04"], before_bands["B02"]
    a_nir, a_red, a_blue = after_bands[nir_key], after_bands["B04"], after_bands["B02"]

    ndvi_b = _safe_norm_diff(b_nir, b_red, valid_mask)
    ndvi_a = _safe_norm_diff(a_nir, a_red, valid_mask)
    dndvi = ndvi_a - ndvi_b

    # EVI = 2.5 * (NIR - Red) / (NIR + 6*Red - 7.5*Blue + 1)
    def calc_evi(nir, red, blue):
        denom = nir + 6.0 * red - 7.5 * blue + 1.0
        evi = np.full(nir.shape, np.nan, dtype=np.float32)
        ok = valid_mask & (np.abs(denom) > 1e-4)
        evi[ok] = 2.5 * (nir[ok] - red[ok]) / denom[ok]
        return np.clip(evi, -1.0, 1.0)

    evi_b = calc_evi(b_nir, b_red, b_blue)
    evi_a = calc_evi(a_nir, a_red, a_blue)

    veg_loss = valid_mask & (dndvi <= -0.15) & (ndvi_b >= 0.20)
    veg_gain = valid_mask & (dndvi >= 0.15) & (ndvi_a >= 0.25)

    n_valid = max(1, int(np.sum(valid_mask)))
    loss_px = int(np.sum(veg_loss))
    gain_px = int(np.sum(veg_gain))

    warnings = []
    if date_gap_days is not None and 45 <= (date_gap_days % 365) <= 320:
        warnings.append("Before/after acquisition day-of-year differs; vegetation delta may reflect seasonal phenology unless multi-date persistence confirms.")

    return {
        "model_id": "Model_B_Vegetation_NDVI_EVI",
        "nir_band_used": nir_key,
        "observed_mean_ndvi_before": round(float(np.nanmean(ndvi_b[valid_mask])), 4),
        "observed_mean_ndvi_after": round(float(np.nanmean(ndvi_a[valid_mask])), 4),
        "observed_mean_evi_before": round(float(np.nanmean(evi_b[valid_mask])), 4),
        "observed_mean_evi_after": round(float(np.nanmean(evi_a[valid_mask])), 4),
        "estimated_vegetation_loss_pct": round(100.0 * loss_px / n_valid, 2),
        "estimated_vegetation_loss_km2": round(loss_px * pixel_area_km2, 5),
        "estimated_vegetation_gain_pct": round(100.0 * gain_px / n_valid, 2),
        "estimated_vegetation_gain_km2": round(gain_px * pixel_area_km2, 5),
        "loss_mask": veg_loss,
        "gain_mask": veg_gain,
        "limitations": warnings,
    }


def run_model_c_water(
    before_bands: Dict[str, np.ndarray],
    after_bands: Dict[str, np.ndarray],
    valid_mask: np.ndarray,
    *,
    pixel_area_km2: float,
    is_sar: bool = False,
) -> Dict[str, Any]:
    """Model C — Calibrated Water & Flood Extent (Optical NDWI/MNDWI or SAR VV backscatter)."""
    n_valid = max(1, int(np.sum(valid_mask)))
    if is_sar:
        # Sentinel-1 linear amplitude/gamma0 or dB handling
        vv_b = before_bands["VV"].astype(np.float32)
        vv_a = after_bands["VV"].astype(np.float32)
        # Convert positive linear backscatter to dB cleanly if median > 0
        if float(np.nanmedian(vv_b[valid_mask])) > 0:
            vv_b = 10.0 * np.log10(np.clip(vv_b, 1e-6, None))
            vv_a = 10.0 * np.log10(np.clip(vv_a, 1e-6, None))
        w_b = valid_mask & (vv_b < -16.0)
        w_a = valid_mask & (vv_a < -16.0)
        exp_mask = w_a & (~w_b) & ((vv_a - vv_b) < -2.5)
        red_mask = w_b & (~w_a) & ((vv_a - vv_b) > 2.5)
        method = "Sentinel-1 VV Backscatter (< -16 dB + >=2.5 dB shift)"
    else:
        b03_b, b03_a = before_bands["B03"], after_bands["B03"]
        nir_key = "B08" if "B08" in before_bands else "B8A"
        ndwi_b = _safe_norm_diff(b03_b, before_bands[nir_key], valid_mask)
        ndwi_a = _safe_norm_diff(b03_a, after_bands[nir_key], valid_mask)
        has_swir = "B11" in before_bands and "B11" in after_bands
        if has_swir:
            mndwi_b = _safe_norm_diff(b03_b, before_bands["B11"], valid_mask)
            mndwi_a = _safe_norm_diff(b03_a, after_bands["B11"], valid_mask)
            # Require MNDWI > 0.0 AND NDWI > -0.05 to avoid bright built-up shadow false positives
            w_b = valid_mask & (mndwi_b > 0.05) & (ndwi_b > -0.05)
            w_a = valid_mask & (mndwi_a > 0.05) & (ndwi_a > -0.05)
            method = "Joint MNDWI + NDWI Optical Water Gate"
        else:
            w_b = valid_mask & (ndwi_b > 0.10)
            w_a = valid_mask & (ndwi_a > 0.10)
            method = "NDWI Optical Water Gate (no SWIR)"
        exp_mask = w_a & (~w_b)
        red_mask = w_b & (~w_a)

    return {
        "model_id": "Model_C_Water_Extent",
        "method": method,
        "estimated_water_before_km2": round(int(np.sum(w_b)) * pixel_area_km2, 5),
        "estimated_water_after_km2": round(int(np.sum(w_a)) * pixel_area_km2, 5),
        "estimated_water_expansion_km2": round(int(np.sum(exp_mask)) * pixel_area_km2, 5),
        "estimated_water_reduction_km2": round(int(np.sum(red_mask)) * pixel_area_km2, 5),
        "estimated_water_expansion_pct": round(100.0 * int(np.sum(exp_mask)) / n_valid, 2),
        "expansion_mask": exp_mask,
        "reduction_mask": red_mask,
    }


def run_model_d_builtup(
    before_bands: Dict[str, np.ndarray],
    after_bands: Dict[str, np.ndarray],
    valid_mask: np.ndarray,
    *,
    pixel_area_km2: float,
    gsd_m: float,
) -> Dict[str, Any]:
    """Model D — Built-Up Surface Proxy (NDBI + NDVI vegetation exclusion, explicitly resolution-gated)."""
    nir_key = "B08" if "B08" in before_bands else "B8A"
    ndbi_b = _safe_norm_diff(before_bands["B11"], before_bands[nir_key], valid_mask)
    ndbi_a = _safe_norm_diff(after_bands["B11"], after_bands[nir_key], valid_mask)
    ndvi_a = _safe_norm_diff(after_bands[nir_key], after_bands["B04"], valid_mask)

    # Guard against dry soil / turbid sediment: require positive dNDBI >= 0.14 & negative vegetation NDVI_after < 0.25
    dndbi = ndbi_a - ndbi_b
    built_gain = valid_mask & (dndbi >= 0.14) & (ndbi_a > -0.02) & (ndvi_a < 0.25)
    n_valid = max(1, int(np.sum(valid_mask)))
    gain_px = int(np.sum(built_gain))

    return {
        "model_id": "Model_D_BuiltUp_NDBI_ResolutionGated",
        "individual_building_footprints_supported": gsd_m <= 2.5,
        "estimated_impervious_increase_pct": round(100.0 * gain_px / n_valid, 2),
        "estimated_impervious_increase_km2": round(gain_px * pixel_area_km2, 5),
        "gain_mask": built_gain,
        "limitations": [
            (
                f"At {gsd_m:.1f}m spatial resolution, NDBI expansion tracks broad impervious/bare clearing clusters "
                "and must NOT be reported as confirmed individual building construction without VHR (<=2.5m) verification."
            )
        ],
    }


def run_model_f_disaster(
    before_bands: Dict[str, np.ndarray],
    after_bands: Dict[str, np.ndarray],
    valid_mask: np.ndarray,
    *,
    pixel_area_km2: float,
    dem_slope_deg: Optional[np.ndarray] = None,
) -> Dict[str, Any]:
    """Model F — Disaster Impact (Burn Scar dNBR + Steep Slope Context; never fused into ordinary LULC)."""
    nir_key = "B8A" if "B8A" in before_bands and "B8A" in after_bands else "B08"
    nbr_b = _safe_norm_diff(before_bands[nir_key], before_bands["B12"], valid_mask)
    nbr_a = _safe_norm_diff(after_bands[nir_key], after_bands["B12"], valid_mask)
    dnbr = nbr_b - nbr_a
    # Moderate-high burn severity dNBR >= 0.27 with drop in NIR
    burn_mask = valid_mask & (dnbr >= 0.27) & (nbr_b > 0.10)
    n_valid = max(1, int(np.sum(valid_mask)))
    steep_pct = (
        round(100.0 * float(np.mean((dem_slope_deg > 15.0)[valid_mask])), 2)
        if dem_slope_deg is not None
        else None
    )
    return {
        "model_id": "Model_F_Disaster_Burn_Slope",
        "estimated_moderate_high_burn_pct": round(100.0 * int(np.sum(burn_mask)) / n_valid, 2),
        "estimated_moderate_high_burn_km2": round(int(np.sum(burn_mask)) * pixel_area_km2, 5),
        "steep_terrain_gt15deg_pct": steep_pct,
        "burn_mask": burn_mask,
        "limitations": [
            "dNBR signals burn-like char + canopy loss; confirm against active thermal hotspots (e.g., NASA FIRMS VIIRS) before asserting wildfire causality."
        ],
    }


def run_model_g_uncertainty_and_decision(
    *,
    class_probs_before: Optional[np.ndarray],
    class_probs_after: Optional[np.ndarray],
    ensemble_probs_list: Optional[List[np.ndarray]],
    valid_mask: np.ndarray,
    valid_overlap_pct: float,
    coreg_rmse_px: Optional[float],
    temporal_consistency: str,  # CONFIRMED_PERSISTENT | SEASONAL_OR_SINGLE_PAIR | CONTRADICTED | UNAVAILABLE
    independent_reference_status: str,  # MATCHED | DISAGREEMENT | UNAVAILABLE
    multisensor_status: str,  # AGREED | DISAGREED | SINGLE_SENSOR_ONLY
    route_decision: ModelRouteDecision,
    ood_spectral_z: Optional[float] = None,
) -> Dict[str, Any]:
    """Model G — Uncertainty, Disagreement, Abstention & Strict Reliability Decision Engine.

    Keeps Image Quality, Model Confidence, Independent Validation, and Geographic Suitability strictly SEPARATE.
    """
    entropy_mean = None
    max_conf_mean = None
    abstention_rate_pct = None
    if class_probs_after is not None and np.any(valid_mask):
        p = np.clip(class_probs_after[valid_mask], 1e-7, 1.0)
        ent = -np.sum(p * np.log(p), axis=-1) / np.log(float(p.shape[-1]))
        mc = np.max(p, axis=-1)
        entropy_mean = round(float(np.mean(ent)), 4)
        max_conf_mean = round(float(np.mean(mc)), 4)
        abstained = (ent > 0.78) | (mc < 0.42)
        abstention_rate_pct = round(100.0 * float(np.mean(abstained)), 2)

    ensemble_disagreement = None
    if ensemble_probs_list and len(ensemble_probs_list) >= 2 and np.any(valid_mask):
        diffs = []
        for i in range(len(ensemble_probs_list)):
            for j in range(i + 1, len(ensemble_probs_list)):
                tv = 0.5 * np.sum(np.abs(ensemble_probs_list[i][valid_mask] - ensemble_probs_list[j][valid_mask]), axis=-1)
                diffs.append(float(np.mean(tv)))
        ensemble_disagreement = round(float(np.mean(diffs)), 4)

    # Separate objective scorecard pillars (NEVER collapse into a fake combined percentage!)
    image_quality = (
        "REJECTED"
        if valid_overlap_pct < 25.0 or not route_decision.compatible
        else ("DEGRADED" if (valid_overlap_pct < 70.0 or any("cloud" in w.lower() for w in route_decision.warnings)) else "GOOD")
    )
    alignment_state = (
        "UNAVAILABLE"
        if coreg_rmse_px is None
        else ("POOR" if coreg_rmse_px > 1.5 else ("MODERATE" if coreg_rmse_px > 0.75 else "GOOD"))
    )
    geo_suitability = (
        "OUT_OF_DOMAIN_HIGH_UNCERTAINTY"
        if (ood_spectral_z is not None and ood_spectral_z > 3.2) or (abstention_rate_pct is not None and abstention_rate_pct > 55.0)
        else ("MODERATE_MULTI_BIOME" if (ood_spectral_z is not None and ood_spectral_z > 1.8) else "SUPPORTED")
    )

    # Reliability Decision Engine
    if not route_decision.compatible or image_quality == "REJECTED" or alignment_state == "POOR":
        decision_state = "REJECTED"
        rationale = "Input data failed pre-inference quality, sensor compatibility, or co-registration gates."
    elif (
        multisensor_status == "DISAGREED"
        or independent_reference_status == "DISAGREEMENT"
        or geo_suitability == "OUT_OF_DOMAIN_HIGH_UNCERTAINTY"
        or (ensemble_disagreement is not None and ensemble_disagreement > 0.35)
    ):
        decision_state = "INCONCLUSIVE"
        rationale = (
            "Sensor disagreement, high spectral OOD uncertainty, ensemble conflict, or reference mismatch "
            "prevents a reliable physical conclusion. Abstaining rather than guessing."
        )
    elif independent_reference_status == "MATCHED" and temporal_consistency == "CONFIRMED_PERSISTENT" and image_quality == "GOOD":
        decision_state = "VALIDATED"
        rationale = "Image quality, alignment, multi-date persistence, and independent reference evidence all agree."
    else:
        decision_state = "PRELIMINARY"
        rationale = (
            "Observed spectral/model change candidate passes quality and alignment gates, but independent reference "
            "validation or multi-date persistence confirmation is still incomplete."
        )

    return {
        "model_id": "Model_G_Uncertainty_And_Reliability_Decision",
        "decision_state": decision_state,  # VALIDATED | PRELIMINARY | INCONCLUSIVE | REJECTED
        "rationale": rationale,
        "evidence_scorecard": {
            "image_quality": image_quality,
            "image_alignment": alignment_state,
            "temporal_consistency": temporal_consistency,
            "multisensor_verification": multisensor_status,
            "independent_validation": independent_reference_status,
            "model_geographic_suitability": geo_suitability,
        },
        "uncertainty_metrics": {
            "valid_overlap_pct": valid_overlap_pct,
            "mean_prediction_entropy": entropy_mean,
            "mean_top_probability_not_accuracy": max_conf_mean,
            "abstention_rate_pct": abstention_rate_pct,
            "ensemble_tv_disagreement": ensemble_disagreement,
            "ood_spectral_zscore": round(ood_spectral_z, 3) if ood_spectral_z is not None else None,
        },
    }
