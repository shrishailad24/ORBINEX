"""ORBINEX Phase 5 — Sentinel-2 Level-2A Optical Ingestion, SCL Cloud/Shadow Masking & Resolution Tracking."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..v2.dhubri_raster_audit import scale_s2_dn_to_reflectance

# Canonical Sentinel-2 L2A band specifications (native spatial resolution preserved explicitly)
S2_L2A_BAND_SPECS: Dict[str, Dict[str, Any]] = {
    "B02": {"stac_key": "blue", "name": "Blue (490 nm)", "native_gsd_m": 10.0},
    "B03": {"stac_key": "green", "name": "Green (560 nm)", "native_gsd_m": 10.0},
    "B04": {"stac_key": "red", "name": "Red (665 nm)", "native_gsd_m": 10.0},
    "B08": {"stac_key": "nir", "name": "NIR Broad (842 nm)", "native_gsd_m": 10.0},
    "B8A": {"stac_key": "nir08", "name": "NIR Narrow (865 nm)", "native_gsd_m": 20.0},
    "B11": {"stac_key": "swir16", "name": "SWIR-1 (1610 nm)", "native_gsd_m": 20.0},
    "B12": {"stac_key": "swir22", "name": "SWIR-2 (2190 nm)", "native_gsd_m": 20.0},
    "SCL": {"stac_key": "scl", "name": "Scene Classification Layer", "native_gsd_m": 20.0},
}

CANONICAL_S2_BAND_ORDER: Tuple[str, ...] = ("B02", "B03", "B04", "B08", "B8A", "B11", "B12")
GEOSHIFT_S2_6BAND_ORDER: Tuple[str, ...] = ("B02", "B03", "B04", "B08", "B11", "B12")

# ESA Sentinel-2 L2A Scene Classification Layer (SCL) codes
SCL_NO_DATA = 0
SCL_SATURATED_DEFECTIVE = 1
SCL_DARK_AREA = 2
SCL_CLOUD_SHADOW = 3
SCL_VEGETATION = 4
SCL_BARE_SOIL = 5
SCL_WATER = 6
SCL_UNCLASSIFIED = 7
SCL_CLOUD_MEDIUM_PROB = 8
SCL_CLOUD_HIGH_PROB = 9
SCL_THIN_CIRRUS = 10
SCL_SNOW_ICE = 11


@dataclass
class S2BandResamplingRecord:
    band: str
    native_gsd_m: float
    target_gsd_m: float
    was_resampled: bool
    resampling_method: str
    shape: Tuple[int, int]


@dataclass
class S2SclMaskSummary:
    clear_valid_mask: np.ndarray
    cloud_mask: np.ndarray
    cloud_shadow_mask: np.ndarray
    snow_mask: np.ndarray
    invalid_mask: np.ndarray
    cloud_pct: float
    shadow_pct: float
    snow_pct: float
    invalid_pct: float
    valid_clear_pct: float


def parse_stac_s2_l2a_metadata(stac_item: Dict[str, Any]) -> Dict[str, Any]:
    """Extracts verified Sentinel-2 L2A acquisition, tile, baseline, BOA-offset, and per-band resolution metadata."""
    props = stac_item.get("properties") or {}
    assets = stac_item.get("assets") or {}
    grid_code = props.get("grid:code") or ""
    mgrs_tile = props.get("s2:mgrs_tile") or (
        f"{props.get('mgrs:utm_zone', '')}{props.get('mgrs:latitude_band', '')}{props.get('mgrs:grid_square', '')}"
        or (str(grid_code).split("-")[-1] if "MGRS-" in str(grid_code) else "UNKNOWN")
    )

    available_bands: List[str] = []
    band_resolution_map: Dict[str, float] = {}
    for band_code, spec in S2_L2A_BAND_SPECS.items():
        if spec["stac_key"] in assets or band_code in assets or band_code.lower() in assets:
            available_bands.append(band_code)
            band_resolution_map[band_code] = float(spec["native_gsd_m"])

    return {
        "scene_id": stac_item.get("id") or props.get("s2:product_uri") or "UNKNOWN_SCENE",
        "collection": stac_item.get("collection") or "sentinel-2-l2a",
        "platform": props.get("platform") or "sentinel-2",
        "acquisition_datetime": props.get("datetime"),
        "mgrs_tile": mgrs_tile,
        "cloud_cover_metadata_pct": props.get("eo:cloud_cover"),
        "processing_baseline": props.get("s2:processing_baseline"),
        "boa_offset_applied": bool(props.get("earthsearch:boa_offset_applied", False)),
        "proj_epsg": props.get("proj:epsg"),
        "bbox": stac_item.get("bbox"),
        "available_bands": available_bands,
        "native_band_gsd_m": band_resolution_map,
    }


def mask_s2_scl_pixels(
    scl: np.ndarray,
    *,
    mask_clouds: bool = True,
    mask_shadows: bool = True,
    mask_snow: bool = True,
    nodata_mask: Optional[np.ndarray] = None,
) -> S2SclMaskSummary:
    """Computes explicit Sentinel-2 SCL masks for cloud, cloud shadow, snow, and invalid/NoData pixels."""
    scl_int = np.asarray(scl).astype(np.int32)
    invalid = (scl_int == SCL_NO_DATA) | (scl_int == SCL_SATURATED_DEFECTIVE)
    if nodata_mask is not None:
        invalid = invalid | np.asarray(nodata_mask, dtype=bool)
    cloud = (scl_int == SCL_CLOUD_MEDIUM_PROB) | (scl_int == SCL_CLOUD_HIGH_PROB) | (scl_int == SCL_THIN_CIRRUS)
    shadow = scl_int == SCL_CLOUD_SHADOW
    snow = scl_int == SCL_SNOW_ICE

    blocked = invalid.copy()
    if mask_clouds:
        blocked |= cloud
    if mask_shadows:
        blocked |= shadow
    if mask_snow:
        blocked |= snow

    clear_valid = ~blocked
    total = float(max(1, scl_int.size))
    return S2SclMaskSummary(
        clear_valid_mask=clear_valid,
        cloud_mask=cloud,
        cloud_shadow_mask=shadow,
        snow_mask=snow,
        invalid_mask=invalid,
        cloud_pct=round(float(np.sum(cloud)) / total * 100.0, 2),
        shadow_pct=round(float(np.sum(shadow)) / total * 100.0, 2),
        snow_pct=round(float(np.sum(snow)) / total * 100.0, 2),
        invalid_pct=round(float(np.sum(invalid)) / total * 100.0, 2),
        valid_clear_pct=round(float(np.sum(clear_valid)) / total * 100.0, 2),
    )


def _resize_band_explicit(arr: np.ndarray, target_hw: Tuple[int, int], *, is_categorical: bool = False) -> np.ndarray:
    if arr.shape == target_hw:
        return arr
    from PIL import Image

    mode = "I" if is_categorical else "F"
    pil_in = Image.fromarray(arr.astype(np.int32 if is_categorical else np.float32), mode=mode)
    resample = Image.Resampling.NEAREST if is_categorical else Image.Resampling.BILINEAR
    resized = pil_in.resize((target_hw[1], target_hw[0]), resample=resample)
    return np.array(resized, dtype=np.int32 if is_categorical else np.float32)


def assemble_s2_l2a_multispectral_cube(
    raw_bands: Dict[str, np.ndarray],
    *,
    requested_order: Sequence[str] = CANONICAL_S2_BAND_ORDER,
    target_gsd_m: float = 10.0,
    processing_baseline: Optional[str] = None,
    boa_offset_applied: Optional[bool] = None,
    raw_dn_input: bool = True,
    scl_array: Optional[np.ndarray] = None,
) -> Dict[str, Any]:
    """
    Assembles Sentinel-2 L2A bands in deterministic canonical order, applies BOA reflectance scaling
    and SCL cloud/shadow/snow masking, and records exact per-band native resolution & resampling history.
    Never claims 20m SWIR/Red-Edge bands were acquired at native 10m resolution.
    """
    missing = [b for b in requested_order if b not in raw_bands]
    if missing:
        raise ValueError(f"Missing required Sentinel-2 L2A bands: {missing}")

    # Reference spatial grid comes from highest-resolution band in selection (prefer B02/B04 10m if present)
    ref_band = "B02" if "B02" in raw_bands else requested_order[0]
    ref_shape = tuple(np.asarray(raw_bands[ref_band]).shape[:2])

    resampling_records: List[Dict[str, Any]] = []
    stacked_channels: List[np.ndarray] = []
    combined_nodata = np.zeros(ref_shape, dtype=bool)

    for b_code in requested_order:
        if b_code not in S2_L2A_BAND_SPECS:
            raise ValueError(f"Unsupported Sentinel-2 band code '{b_code}'.")
        native_gsd = float(S2_L2A_BAND_SPECS[b_code]["native_gsd_m"])
        raw = np.asarray(raw_bands[b_code])
        if raw.ndim != 2:
            raise ValueError(f"Band {b_code} must be 2D (H, W), got shape {raw.shape}.")

        scaled = (
            scale_s2_dn_to_reflectance(raw, processing_baseline=processing_baseline, boa_offset_applied=boa_offset_applied)
            if raw_dn_input
            else raw.astype(np.float32, copy=True)
        )
        scaled[~np.isfinite(scaled) | (scaled < 0.0)] = np.nan

        was_resampled = scaled.shape != ref_shape or abs(native_gsd - target_gsd_m) > 1e-3
        method = "bilinear" if scaled.shape != ref_shape else ("native" if not was_resampled else f"aligned_{target_gsd_m}m")
        if scaled.shape != ref_shape:
            # Propagate NaNs cleanly around resampled pixels
            nan_src = ~np.isfinite(scaled)
            filled = np.where(nan_src, 0.0, scaled)
            scaled = _resize_band_explicit(filled, ref_shape, is_categorical=False)
            resampled_bad = _resize_band_explicit(nan_src.astype(np.int32), ref_shape, is_categorical=True) > 0
            scaled[resampled_bad] = np.nan

        combined_nodata |= ~np.isfinite(scaled)
        stacked_channels.append(scaled.astype(np.float32))
        resampling_records.append(
            asdict(
                S2BandResamplingRecord(
                    band=b_code,
                    native_gsd_m=native_gsd,
                    target_gsd_m=float(target_gsd_m),
                    was_resampled=was_resampled,
                    resampling_method=method,
                    shape=ref_shape,
                )
            )
        )

    cube = np.stack(stacked_channels, axis=0)  # (C, H, W)
    scl_used = scl_array if scl_array is not None else raw_bands.get("SCL")

    if scl_used is not None:
        scl_arr = _resize_band_explicit(np.asarray(scl_used), ref_shape, is_categorical=True)
        scl_summary = mask_s2_scl_pixels(scl_arr, nodata_mask=combined_nodata)
        if scl_used is not None and np.asarray(scl_used).shape != ref_shape:
            resampling_records.append(
                asdict(
                    S2BandResamplingRecord(
                        band="SCL",
                        native_gsd_m=20.0,
                        target_gsd_m=float(target_gsd_m),
                        was_resampled=True,
                        resampling_method="nearest",
                        shape=ref_shape,
                    )
                )
            )
        clear_mask = scl_summary.clear_valid_mask
        mask_meta = {
            "scl_applied": True,
            "cloud_pct": scl_summary.cloud_pct,
            "shadow_pct": scl_summary.shadow_pct,
            "snow_pct": scl_summary.snow_pct,
            "invalid_pct": scl_summary.invalid_pct,
            "valid_clear_pct": scl_summary.valid_clear_pct,
        }
    else:
        clear_mask = ~combined_nodata
        valid_pct = round(float(np.mean(clear_mask)) * 100.0, 2)
        mask_meta = {
            "scl_applied": False,
            "cloud_pct": None,
            "shadow_pct": None,
            "snow_pct": None,
            "invalid_pct": round(100.0 - valid_pct, 2),
            "valid_clear_pct": valid_pct,
        }

    # Mask blocked pixels in reflectance cube cleanly to NaN
    cube[:, ~clear_mask] = np.nan

    return {
        "cube": cube,
        "band_order": list(requested_order),
        "valid_mask": clear_mask,
        "mask_summary": mask_meta,
        "resampling_history": resampling_records,
        "shape_hw": ref_shape,
        "target_gsd_m": float(target_gsd_m),
    }


def compute_s2_scientific_indices(
    cube: np.ndarray,
    band_order: Sequence[str],
    valid_mask: Optional[np.ndarray] = None,
) -> Dict[str, np.ndarray]:
    """
    Computes calibrated optical spectral indices (NDVI, NDWI, MNDWI, NDBI, NDMI, NBR)
    handling zero denominators and NaN/SCL masks safely. Indices are physical indicators, not proof of change.
    """
    idx_map = {b: i for i, b in enumerate(band_order)}
    required = ("B03", "B04", "B08", "B11", "B12")
    missing = [b for b in required if b not in idx_map]
    if missing:
        raise ValueError(f"Scientific S2 indices require {required}; missing {missing}.")

    b03 = cube[idx_map["B03"]].astype(np.float32)
    b04 = cube[idx_map["B04"]].astype(np.float32)
    b08 = cube[idx_map["B08"]].astype(np.float32)
    b11 = cube[idx_map["B11"]].astype(np.float32)
    b12 = cube[idx_map["B12"]].astype(np.float32)

    eps = 1e-6

    def _ratio(num_a: np.ndarray, num_b: np.ndarray) -> np.ndarray:
        denom = num_a + num_b
        ok = np.isfinite(num_a) & np.isfinite(num_b) & (np.abs(denom) > eps)
        if valid_mask is not None:
            ok &= valid_mask
        out = np.full(num_a.shape, np.nan, dtype=np.float32)
        out[ok] = np.clip((num_a[ok] - num_b[ok]) / denom[ok], -1.0, 1.0)
        return out

    return {
        "NDVI": _ratio(b08, b04),
        "NDWI": _ratio(b03, b08),
        "MNDWI": _ratio(b03, b11),
        "NDBI": _ratio(b11, b08),
        "NDMI": _ratio(b08, b11),
        "NBR": _ratio(b08, b12),
    }
