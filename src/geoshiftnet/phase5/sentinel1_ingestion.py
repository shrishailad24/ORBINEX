"""ORBINEX Phase 5 — Independent Sentinel-1 SAR Processing Adapter.

Strictly separates SAR C-band physics (orbit, thermal noise, calibration, Lee speckle filter,
terrain correction metadata, incidence angle, VV/VH linear vs dB) from optical Sentinel-2 pipelines.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, Iterable, List, Optional, Tuple

import numpy as np

OPTICAL_ONLY_FORMULAS = {"ndvi", "ndwi", "mndwi", "ndbi", "ndmi", "nbr", "vgrr", "vgbr"}


@dataclass
class S1SarProductMetadata:
    scene_id: str
    product_type: str  # GRD or RTC
    instrument_mode: str
    polarizations: List[str]
    orbit_state: str
    relative_orbit: Optional[int]
    acquisition_datetime: Optional[str]
    incidence_angle_deg: Optional[float]
    orbit_corrected: bool
    thermal_noise_removed: bool
    radiometric_calibration: str  # sigma0 | gamma0 | uncalibrated_dn
    terrain_corrected: bool
    representation: str  # linear | db
    nodata_value: float
    native_gsd_m: float


def assert_sar_optical_separation(sensor_family: str, requested_formula: str) -> None:
    """Enforces hard separation: optical vegetation/water/RGB formulas cannot run on Sentinel-1 SAR."""
    s_low = (sensor_family or "").lower()
    f_low = (requested_formula or "").lower()
    if ("sar" in s_low or "sentinel-1" in s_low or "s1" in s_low) and f_low in OPTICAL_ONLY_FORMULAS:
        raise ValueError(
            f"SENSOR_SEPARATION_VIOLATION: Optical index '{requested_formula}' cannot be applied to Sentinel-1 SAR imagery."
        )


def validate_s1_sar_metadata(meta: Dict[str, Any]) -> S1SarProductMetadata:
    """Validates Sentinel-1 GRD/RTC product metadata and calibration flags."""
    props = meta.get("properties") or meta
    pols = props.get("sar:polarizations") or meta.get("polarizations") or ["VV", "VH"]
    if isinstance(pols, str):
        pols = [pols]
    rep = str(meta.get("representation") or props.get("sar:representation") or "linear").lower()
    if rep not in ("linear", "db"):
        raise ValueError(f"Unsupported SAR representation '{rep}'. Expected 'linear' or 'db'.")

    cal = str(meta.get("radiometric_calibration") or props.get("sar:calibration") or "gamma0").lower()
    return S1SarProductMetadata(
        scene_id=str(meta.get("id") or meta.get("scene_id") or props.get("s1:product_identifier") or "UNKNOWN_S1"),
        product_type=str(meta.get("product_type") or ("RTC" if "rtc" in str(meta.get("collection", "")).lower() else "GRD")),
        instrument_mode=str(props.get("sar:instrument_mode") or meta.get("instrument_mode") or "IW"),
        polarizations=[str(p).upper() for p in pols],
        orbit_state=str(props.get("sat:orbit_state") or meta.get("orbit_state") or "unknown").lower(),
        relative_orbit=props.get("sat:relative_orbit") or meta.get("relative_orbit"),
        acquisition_datetime=props.get("datetime") or meta.get("acquisition_datetime"),
        incidence_angle_deg=(
            float(props["view:incidence_angle"])
            if props.get("view:incidence_angle") is not None
            else (float(meta["incidence_angle_deg"]) if meta.get("incidence_angle_deg") is not None else None)
        ),
        orbit_corrected=bool(meta.get("orbit_corrected", True)),
        thermal_noise_removed=bool(meta.get("thermal_noise_removed", True)),
        radiometric_calibration=cal,
        terrain_corrected=bool(meta.get("terrain_corrected", cal == "gamma0")),
        representation=rep,
        nodata_value=float(meta.get("nodata_value", 0.0)),
        native_gsd_m=float(meta.get("native_gsd_m", 10.0)),
    )


def linear_to_db(arr: np.ndarray, min_power: float = 1e-6) -> np.ndarray:
    """Converts linear backscatter power sigma0/gamma0 cleanly to decibels while preserving NaNs."""
    data = np.asarray(arr, dtype=np.float32)
    valid = np.isfinite(data) & (data > 0.0)
    out = np.full(data.shape, np.nan, dtype=np.float32)
    out[valid] = 10.0 * np.log10(np.clip(data[valid], min_power, None))
    return out


def db_to_linear(arr_db: np.ndarray) -> np.ndarray:
    """Converts backscatter in dB cleanly back to linear power while preserving NaNs."""
    data = np.asarray(arr_db, dtype=np.float32)
    valid = np.isfinite(data)
    out = np.full(data.shape, np.nan, dtype=np.float32)
    out[valid] = np.power(10.0, data[valid] / 10.0)
    return out


def apply_sar_lee_speckle_filter(arr_linear: np.ndarray, window_size: int = 5, num_looks: float = 4.4) -> np.ndarray:
    """
    Applies a configurable Lee multiplicative speckle filter on linear SAR intensity/amplitude data.
    Never applies spatial smoothing across NaN boundaries blindly; restores original NaN NoData masks.
    """
    if window_size < 3 or window_size % 2 == 0:
        raise ValueError("Lee speckle filter window_size must be an odd integer >= 3.")
    data = np.asarray(arr_linear, dtype=np.float32)
    valid = np.isfinite(data) & (data > 0.0)
    if not np.any(valid):
        return np.full(data.shape, np.nan, dtype=np.float32)

    sigma_v2 = 1.0 / max(1.0, float(num_looks))
    pad = window_size // 2
    padded = np.pad(np.where(valid, data, 0.0), pad_width=pad, mode="reflect")
    padded_mask = np.pad(valid.astype(np.float32), pad_width=pad, mode="constant", constant_values=0.0)

    # Integral images for exact O(HW) sliding window local mean and variance
    h, w = data.shape
    sum_x = np.zeros_like(data, dtype=np.float64)
    sum_x2 = np.zeros_like(data, dtype=np.float64)
    cnt = np.zeros_like(data, dtype=np.float64)
    for dy in range(window_size):
        for dx in range(window_size):
            sl = padded[dy : dy + h, dx : dx + w]
            ms = padded_mask[dy : dy + h, dx : dx + w]
            sum_x += sl
            sum_x2 += sl * sl
            cnt += ms

    cnt_safe = np.maximum(cnt, 1.0)
    local_mean = sum_x / cnt_safe
    local_var = np.maximum(0.0, (sum_x2 / cnt_safe) - (local_mean * local_mean))

    var_noise = (local_mean * local_mean) * sigma_v2
    denom = np.maximum(local_var + 1e-12, 1e-12)
    weight = np.clip((local_var - var_noise) / denom, 0.0, 1.0)
    filtered = local_mean + weight * (data - local_mean)

    out = np.full(data.shape, np.nan, dtype=np.float32)
    out[valid] = np.clip(filtered[valid], 1e-6, None).astype(np.float32)
    return out


def calibrate_sar_backscatter(
    raw: np.ndarray,
    *,
    meta: S1SarProductMetadata,
    calibration_factor: float = 1.0,
    target_representation: str = "db",
    speckle_window: int = 5,
    speckle_looks: float = 4.4,
) -> Dict[str, Any]:
    """
    Calibrates raw SAR array to linear power or dB with configurable speckle filtering,
    incidence-angle gamma0 cosine correction (when sigma0 + incidence angle provided), and NoData handling.
    """
    if target_representation not in ("linear", "db"):
        raise ValueError("target_representation must be 'linear' or 'db'.")

    arr = np.asarray(raw, dtype=np.float32)
    if meta.representation == "linear":
        nodata = (~np.isfinite(arr)) | (arr == meta.nodata_value) | (arr <= 0.0)
        lin = np.where(nodata, np.nan, (arr / max(1e-8, float(calibration_factor))).astype(np.float32))
    else:
        nodata = (~np.isfinite(arr)) | (arr == meta.nodata_value) | (arr < -60.0)
        lin = db_to_linear(np.where(nodata, np.nan, arr))

    # Optional incidence-angle cosine normalization sigma0 -> gamma0 when explicitly flagged
    gamma0_angle_applied = False
    if meta.radiometric_calibration == "sigma0" and meta.incidence_angle_deg is not None and 10.0 <= meta.incidence_angle_deg <= 65.0:
        cos_inc = float(np.cos(np.deg2rad(meta.incidence_angle_deg)))
        lin = lin / max(0.1, cos_inc)
        gamma0_angle_applied = True

    speckle_applied = False
    if speckle_window >= 3:
        lin = apply_sar_lee_speckle_filter(lin, window_size=speckle_window, num_looks=speckle_looks)
        speckle_applied = True

    out = lin if target_representation == "linear" else linear_to_db(lin)
    valid = np.isfinite(out)
    valid_vals = out[valid]

    return {
        "data": out,
        "valid_mask": valid,
        "valid_pixel_pct": round(float(np.mean(valid)) * 100.0, 2),
        "representation": target_representation,
        "speckle_filter_applied": speckle_applied,
        "speckle_window": speckle_window,
        "speckle_looks": speckle_looks,
        "gamma0_incidence_normalized": gamma0_angle_applied,
        "median_value": round(float(np.median(valid_vals)), 3) if valid_vals.size > 0 else None,
        "metadata": asdict(meta),
    }


def compute_sar_backscatter_change(
    before_arr: np.ndarray,
    after_arr: np.ndarray,
    *,
    before_meta: S1SarProductMetadata,
    after_meta: S1SarProductMetadata,
    db_threshold: float = 3.0,
) -> Dict[str, Any]:
    """
    Computes calibrated Sentinel-1 SAR change indicators strictly in dB log-ratio domain.
    Rejects mixing different orbit states by warning & enforces unit normalization cleanly.
    """
    if before_meta.representation != after_meta.representation and not (
        before_meta.representation in ("linear", "db") and after_meta.representation in ("linear", "db")
    ):
        raise ValueError("Incompatible SAR representations between before and after scenes.")

    b_cal = calibrate_sar_backscatter(before_arr, meta=before_meta, target_representation="db")
    a_cal = calibrate_sar_backscatter(after_arr, meta=after_meta, target_representation="db")

    valid = b_cal["valid_mask"] & a_cal["valid_mask"]
    valid_pct = round(float(np.mean(valid)) * 100.0, 2)
    if valid_pct < 25.0:
        return {
            "status": "INSUFFICIENT_VALID_OVERLAP",
            "valid_overlap_pct": valid_pct,
            "can_compute_change": False,
        }

    delta_db = a_cal["data"] - b_cal["data"]
    drop_mask = valid & (delta_db <= -abs(db_threshold))
    rise_mask = valid & (delta_db >= abs(db_threshold))
    orbit_mismatch = (
        before_meta.orbit_state != "unknown"
        and after_meta.orbit_state != "unknown"
        and before_meta.orbit_state != after_meta.orbit_state
    )

    n_valid = max(1, int(np.sum(valid)))
    return {
        "status": "CALIBRATED_SAR_CHANGE_READY",
        "can_compute_change": True,
        "representation": "db",
        "db_threshold": float(db_threshold),
        "valid_overlap_pct": valid_pct,
        "orbit_mismatch_warning": orbit_mismatch,
        "specular_drop_pct": round(float(np.sum(drop_mask)) / n_valid * 100.0, 2),
        "roughness_gain_pct": round(float(np.sum(rise_mask)) / n_valid * 100.0, 2),
        "delta_db_mean": round(float(np.mean(delta_db[valid])), 3),
        "before_median_db": b_cal["median_value"],
        "after_median_db": a_cal["median_value"],
    }
