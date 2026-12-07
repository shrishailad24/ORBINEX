"""Sensor-aware radiometric scaling, masked normalization, and calibrated spectral indices."""

from __future__ import annotations

from typing import Dict, Optional, Tuple

import numpy as np


def scale_sentinel2_sr(
    raw: np.ndarray,
    processing_baseline: Optional[str] = None,
    nodata: float = 0.0,
) -> Tuple[np.ndarray, np.ndarray]:
    """Scales Sentinel-2 L2A DN integers to surface reflectance [0, 1] with validity mask.

    Accounts for ESA PB >= 04.00 +1000 BOA offset shift when baseline >= 4.0.
    Never converts missing/nodata pixels silently to zero in valid_mask.
    """
    arr = np.asarray(raw, dtype=np.float32)
    valid_dn = np.isfinite(arr) & (arr != nodata)

    offset = 0.0
    if processing_baseline:
        try:
            pb_num = float(str(processing_baseline).strip().lstrip("N"))
            if pb_num >= 4.0:
                offset = -1000.0
        except ValueError:
            pass

    sr = (arr + offset) / 10000.0
    # Under ESA PB >= 04.00 (+1000 BOA offset), valid dark water pixels can produce DN < 1000 (-0.10 <= SR < 0.0)
    min_sr = -0.10 if offset < 0.0 else 0.0
    in_bounds = (sr >= min_sr) & (sr <= 1.2)
    sr = np.where(valid_dn & in_bounds, np.clip(sr, 0.0, 1.0), np.nan)
    valid_mask = np.all(valid_dn & in_bounds, axis=-3)
    return sr.astype(np.float32), valid_mask


def scale_landsat_c2_l2(raw: np.ndarray, nodata: float = 0.0) -> Tuple[np.ndarray, np.ndarray]:
    """Scales Landsat Collection 2 Level-2 SR DN via USGS formula: DN * 0.0000275 - 0.2."""
    arr = np.asarray(raw, dtype=np.float32)
    valid_dn = np.isfinite(arr) & (arr != nodata)
    sr = arr * 0.0000275 - 0.2
    in_bounds = (sr >= 0.0) & (sr <= 1.0)
    sr = np.where(valid_dn & in_bounds, sr, np.nan)
    valid_mask = np.all(valid_dn & in_bounds, axis=-3)
    return sr.astype(np.float32), valid_mask


def scale_sentinel1_db(linear_intensity: np.ndarray, valid_floor: float = 1e-6) -> Tuple[np.ndarray, np.ndarray]:
    """Converts linear SAR intensity/amplitude power to decibels (dB) with positivity mask."""
    arr = np.asarray(linear_intensity, dtype=np.float32)
    pos = np.isfinite(arr) & (arr > valid_floor)
    db = np.where(pos, 10.0 * np.log10(np.maximum(arr, valid_floor)), np.nan)
    valid_mask = np.all(pos, axis=-3)
    return db.astype(np.float32), valid_mask


def _safe_norm_diff(a: np.ndarray, b: np.ndarray, valid: Optional[np.ndarray] = None) -> np.ndarray:
    a_f = np.asarray(a, dtype=np.float64)
    b_f = np.asarray(b, dtype=np.float64)
    denom = a_f + b_f
    ok = np.isfinite(a_f) & np.isfinite(b_f) & (np.abs(denom) > 1e-12)
    if valid is not None:
        ok &= np.asarray(valid, dtype=bool)
    with np.errstate(divide="ignore", invalid="ignore"):
        out = np.where(ok, (a_f - b_f) / denom, np.nan)
    return out.astype(np.float32)


def compute_multispectral_indices(
    sr_cube: np.ndarray,
    band_order: Tuple[str, ...] = ("B02", "B03", "B04", "B08", "B11", "B12"),
    valid_mask: Optional[np.ndarray] = None,
) -> Dict[str, np.ndarray]:
    """Computes calibrated NDVI, NDWI, MNDWI, NDBI, EVI, and NDMI from reflectance bands.

    Expects channel dimension -3 matching `band_order` (Blue, Green, Red, NIR, SWIR1, SWIR2).
    Invalid/zero-denominator pixels remain NaN (never silently zeroed).
    """
    idx_map = {b: i for i, b in enumerate(band_order)}
    blue = np.take(sr_cube, idx_map.get("B02", idx_map.get("SR_B2", 0)), axis=-3)
    green = np.take(sr_cube, idx_map.get("B03", idx_map.get("SR_B3", 1)), axis=-3)
    red = np.take(sr_cube, idx_map.get("B04", idx_map.get("SR_B4", 2)), axis=-3)
    nir = np.take(sr_cube, idx_map.get("B08", idx_map.get("SR_B5", 3)), axis=-3)
    swir1 = np.take(sr_cube, idx_map.get("B11", idx_map.get("SR_B6", 4)), axis=-3)

    evi_denom = nir.astype(np.float64) + 6.0 * red.astype(np.float64) - 7.5 * blue.astype(np.float64) + 1.0
    evi_ok = np.isfinite(evi_denom) & (np.abs(evi_denom) > 1e-12)
    if valid_mask is not None:
        evi_ok &= np.asarray(valid_mask, dtype=bool)
    with np.errstate(divide="ignore", invalid="ignore"):
        evi = np.where(evi_ok, 2.5 * (nir - red) / evi_denom, np.nan).astype(np.float32)

    return {
        "NDVI": _safe_norm_diff(nir, red, valid_mask),
        "NDWI": _safe_norm_diff(green, nir, valid_mask),
        "MNDWI": _safe_norm_diff(green, swir1, valid_mask),
        "NDBI": _safe_norm_diff(swir1, nir, valid_mask),
        "NDMI": _safe_norm_diff(nir, swir1, valid_mask),
        "EVI": evi,
    }


def fit_channel_stats(
    train_cube: np.ndarray,
    train_valid_mask: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray]:
    """Fits per-channel mean/std strictly on valid pixels of the training split only."""
    arr = np.asarray(train_cube, dtype=np.float64)
    mask = np.asarray(train_valid_mask, dtype=bool)
    if arr.ndim == 4:
        # (N, C, H, W) or (T, C, H, W)
        c = arr.shape[1]
        means = np.zeros(c, dtype=np.float32)
        stds = np.ones(c, dtype=np.float32)
        for ch in range(c):
            vals = arr[:, ch][mask & np.isfinite(arr[:, ch])]
            if vals.size > 0:
                means[ch] = float(np.mean(vals))
                s = float(np.std(vals))
                stds[ch] = s if s > 1e-6 else 1.0
        return means, stds
    if arr.ndim == 5:
        # (N, T, C, H, W)
        c = arr.shape[2]
        means = np.zeros(c, dtype=np.float32)
        stds = np.ones(c, dtype=np.float32)
        for ch in range(c):
            vals = arr[:, :, ch][mask & np.isfinite(arr[:, :, ch])]
            if vals.size > 0:
                means[ch] = float(np.mean(vals))
                s = float(np.std(vals))
                stds[ch] = s if s > 1e-6 else 1.0
        return means, stds
    raise ValueError(f"Expected 4D or 5D cube for channel stats, got shape {arr.shape}")


def apply_channel_normalization(
    cube: np.ndarray,
    valid_mask: np.ndarray,
    mean: np.ndarray,
    std: np.ndarray,
    fill_invalid: float = 0.0,
) -> np.ndarray:
    """Applies fitted z-score normalization while keeping invalid masked locations neutral."""
    arr = np.asarray(cube, dtype=np.float32)
    mask = np.asarray(valid_mask, dtype=bool)
    if arr.ndim == 4:
        m = mean.reshape(1, -1, 1, 1)
        s = std.reshape(1, -1, 1, 1)
        exp_mask = mask[:, None, :, :]
    elif arr.ndim == 5:
        m = mean.reshape(1, 1, -1, 1, 1)
        s = std.reshape(1, 1, -1, 1, 1)
        exp_mask = mask[:, :, None, :, :]
    else:
        raise ValueError(f"Expected 4D or 5D cube, got shape {arr.shape}")
    normed = np.where(exp_mask & np.isfinite(arr), (arr - m) / s, fill_invalid)
    return normed.astype(np.float32)
