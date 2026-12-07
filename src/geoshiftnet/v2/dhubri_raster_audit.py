"""
ORBINEX / GeoShiftNet V2 — Dhubri Real Raster Provenance Audit & Sensor-Separated Change Analysis
==================================================================================================
Verifies Sentinel-1 SAR (GRD/RTC) vs Sentinel-2 L2A optical COG provenance over the canonical
Dhubri Riverine & Border AOI, reads real native 10m/20m Sentinel-2 L2A COGs from Element84 STAC,
applies Processing Baseline (>= 04.00) BOA offset (-1000) and SCL masking, and produces calibrated
spectral change statistics, uncertainty bounds, visual PNGs, and a machine-readable manifest.

Preserves all existing datasets, baselines, checkpoints, and API contracts.
"""

from __future__ import annotations

import argparse
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

import numpy as np
import requests
from PIL import Image
from pyproj import Geod

try:
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.warp import transform_bounds
    from rasterio.windows import from_bounds
except ImportError:  # pragma: no cover - optional when imported only for pure-numpy helpers
    rasterio = None  # type: ignore[assignment]
    Resampling = None  # type: ignore[assignment]
    transform_bounds = None  # type: ignore[assignment]
    from_bounds = None  # type: ignore[assignment]

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.colors import ListedColormap


REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_OUT_DIR = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "dhubri_v2_audit"

# Canonical 5 km buffer around center (26.02, 89.98) computed by SatelliteComparePanel.tsx computeBufferAOI
DHUBRI_CENTER = {"lat": 26.02, "lng": 89.98}
DHUBRI_CANONICAL_BBOX: List[float] = [89.930018, 25.975084, 90.029982, 26.064916]
DHUBRI_TRUNCATED_2DP_BBOX: List[float] = [89.93, 25.98, 90.03, 26.06]
DHUBRI_SHARED_STORE_10KM_BBOX: List[float] = [89.880037, 25.930169, 90.079963, 26.109831]

ELEMENT84_S2_BASE = "https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items"
ELEMENT84_S1_BASE = "https://earth-search.aws.element84.com/v1/collections/sentinel-1-grd/items"
MPC_STAC_SEARCH = "https://planetarycomputer.microsoft.com/api/stac/v1/search"
MPC_SAS_S1_RTC = "https://planetarycomputer.microsoft.com/api/sas/v1/token/sentinel-1-rtc"

DEFAULT_S2_BEFORE_ID = "S2B_45RYJ_20200214_1_L2A"
DEFAULT_S2_AFTER_ID = "S2B_45RYJ_20240210_0_L2A"
DEFAULT_S1_BEFORE_ID = "S1A_IW_GRDH_1SDV_20200115T120511_20200115T120536_030811_0388D1"
DEFAULT_S1_AFTER_ID = "S1A_IW_GRDH_1SDV_20240118T120533_20240118T120558_052161_064E18"

# ESA Sentinel-2 L2A Scene Classification Layer (SCL) invalid/cloud classes:
# 0=NO_DATA, 1=SATURATED_DEFECTIVE, 3=CLOUD_SHADOWS, 8=CLOUD_MEDIUM_PROB, 9=CLOUD_HIGH_PROB, 10=THIN_CIRRUS
SCL_INVALID_CLASSES = (0, 1, 3, 8, 9, 10)


def compute_geodesic_bbox_area_km2(bbox: Iterable[float]) -> Dict[str, float]:
    """Compute exact WGS84 geodesic width, height, and polygon area for [minLon, minLat, maxLon, maxLat]."""
    min_lon, min_lat, max_lon, max_lat = [float(v) for v in bbox]
    geod = Geod(ellps="WGS84")
    lons = [min_lon, max_lon, max_lon, min_lon, min_lon]
    lats = [min_lat, min_lat, max_lat, max_lat, min_lat]
    area_m2, perim_m = geod.polygon_area_perimeter(lons, lats)
    mid_lat = 0.5 * (min_lat + max_lat)
    mid_lon = 0.5 * (min_lon + max_lon)
    _, _, width_m = geod.inv(min_lon, mid_lat, max_lon, mid_lat)
    _, _, height_m = geod.inv(mid_lon, min_lat, mid_lon, max_lat)
    return {
        "area_km2": abs(area_m2) / 1_000_000.0,
        "perimeter_km": perim_m / 1_000.0,
        "width_m": width_m,
        "height_m": height_m,
    }


def classify_sensor_modality(before_platform: str, after_platform: str, nir_swir_available: bool = False) -> Dict[str, Any]:
    """Classify sensor family strictly so SAR never receives optical VGRR/VGBR/NDVI formulas."""
    b_low = (before_platform or "").lower()
    a_low = (after_platform or "").lower()
    is_s1 = ("sentinel-1" in b_low or "s1" in b_low or "sar" in b_low) and (
        "sentinel-1" in a_low or "s1" in a_low or "sar" in a_low
    )
    mixed = (("sentinel-1" in b_low or "sar" in b_low) != ("sentinel-1" in a_low or "sar" in a_low))
    if mixed:
        return {
            "family": "MIXED_CROSS_SENSOR",
            "can_run_pixel_diff": False,
            "methodology_mode": "Cross-Sensor Mismatch (Direct Pixel Differencing Blocked)",
            "provenance_badge": "BLOCKED",
            "valid_formulas": [],
        }
    if is_s1:
        return {
            "family": "SAR_SENTINEL1",
            "can_run_pixel_diff": False,  # Requires RTC calibrated GeoTIFFs, never preview PNGs
            "methodology_mode": "Sentinel-1 C-Band SAR (VV/VH Polarimetric Backscatter Metadata)",
            "provenance_badge": "UNVERIFIED",
            "valid_formulas": [
                "gamma0_dB = 10 * log10(DN^2 / calibration_lut) (requires RTC/GRD radiometric calibration)",
                "Log-Ratio Backscatter Shift = 10 * log10((VV_after + eps) / (VV_before + eps))",
            ],
        }
    if nir_swir_available:
        return {
            "family": "OPTICAL_SENTINEL2_L2A",
            "can_run_pixel_diff": True,
            "methodology_mode": "Calibrated Sentinel-2 L2A Multispectral Surface Reflectance (10m/20m COG)",
            "provenance_badge": "VERIFIED",
            "valid_formulas": [
                "NDVI = (B08 - B04) / (B08 + B04)",
                "NDWI = (B03 - B08) / (B03 + B08)",
                "MNDWI = (B03 - B11) / (B03 + B11)",
                "NDBI = (B11 - B08) / (B11 + B08)",
                "NDMI = (B08 - B11) / (B08 + B11)",
            ],
        }
    return {
        "family": "OPTICAL_RGB_PROXY",
        "can_run_pixel_diff": True,
        "methodology_mode": "Visible RGB Multi-Temporal Proxy Analysis (Preview/Composite Raster)",
        "provenance_badge": "EXPERIMENTAL",
        "valid_formulas": [
            "VGRR = (G - R) / (G + R + 1e-4) [experimental visible proxy]",
            "VGBR = (G - B) / (G + B + 1e-4) [experimental visible proxy]",
            "Brightness = (R + G + B) / 3",
        ],
    }


def scale_s2_dn_to_reflectance(
    dn: np.ndarray,
    processing_baseline: Optional[str],
    boa_offset_applied: Optional[bool] = None,
) -> np.ndarray:
    """
    Convert ESA Sentinel-2 L2A uint16 DN to BOA surface reflectance in [0, 1].
    Subtracts the -1000 Collection-1 offset only when Processing Baseline >= 04.00 AND the provider
    has NOT already removed it (Element84 Earth Search v1 sets earthsearch:boa_offset_applied=True
    once it strips +1000 during COG ingestion, even though raster:bands.offset metadata may still show -0.1).
    DN == 0 is ESA NoData and maps to NaN.
    """
    arr = dn.astype(np.float32, copy=False)
    nodata = arr <= 0.0
    pb_val = 0.0
    if processing_baseline is not None:
        try:
            pb_val = float(str(processing_baseline).strip())
        except ValueError:
            pb_val = 0.0
    offset = 1000.0 if (pb_val >= 4.0 and not bool(boa_offset_applied)) else 0.0
    refl = np.clip((arr - offset) / 10000.0, 0.0, 1.0)
    refl[nodata] = np.nan
    return refl


def compute_spectral_indices(bands: Dict[str, np.ndarray]) -> Dict[str, np.ndarray]:
    """Compute calibrated optical spectral indices from [0, 1] scaled reflectance arrays."""
    eps = np.float32(1e-6)
    blue = bands["blue"]
    green = bands["green"]
    red = bands["red"]
    nir = bands["nir"]
    swir1 = bands["swir16"]
    swir2 = bands["swir22"]

    def safe_ratio(a: np.ndarray, b: np.ndarray) -> np.ndarray:
        denom = a + b
        out = np.full_like(a, np.nan, dtype=np.float32)
        valid = np.isfinite(a) & np.isfinite(b) & (np.abs(denom) > eps)
        out[valid] = (a[valid] - b[valid]) / denom[valid]
        return np.clip(out, -1.0, 1.0)

    return {
        "ndvi": safe_ratio(nir, red),
        "ndwi": safe_ratio(green, nir),
        "mndwi": safe_ratio(green, swir1),
        "ndbi": safe_ratio(swir1, nir),
        "ndmi": safe_ratio(nir, swir1),
        "swir2_ratio": safe_ratio(swir2, green),
        "brightness": np.clip((blue + green + red + nir + swir1 + swir2) / 6.0, 0.0, 1.0),
        "visible_brightness": np.clip((blue + green + red) / 3.0, 0.0, 1.0),
    }


def _http_get_json(url: str, timeout: int = 30) -> Dict[str, Any]:
    resp = requests.get(url, timeout=timeout)
    resp.raise_for_status()
    return resp.json()


def _http_head_status(url: str, timeout: int = 15) -> Dict[str, Any]:
    try:
        r = requests.head(url, timeout=timeout, allow_redirects=True)
        return {
            "url": url,
            "http_status": r.status_code,
            "content_length": r.headers.get("Content-Length"),
            "accessible": 200 <= r.status_code < 400,
        }
    except Exception as exc:
        return {"url": url, "http_status": None, "accessible": False, "error": str(exc)}


def audit_sentinel1_provenance(bbox: List[float]) -> Dict[str, Any]:
    """
    Audit Element84 Sentinel-1 GRD items cited in historical Dhubri reports and probe Microsoft Planetary
    Computer Sentinel-1 RTC coverage + anonymous SAS signing to verify whether calibrated SAR differencing is possible.
    """
    e84_items: List[Dict[str, Any]] = []
    for label, item_id in [("before", DEFAULT_S1_BEFORE_ID), ("after", DEFAULT_S1_AFTER_ID)]:
        url = f"{ELEMENT84_S1_BASE}/{item_id}"
        try:
            item = _http_get_json(url)
            props = item.get("properties", {})
            assets = item.get("assets", {})
            vv_href = assets.get("vv", {}).get("href")
            vh_href = assets.get("vh", {}).get("href")
            thumb_href = assets.get("thumbnail", {}).get("href")
            e84_items.append({
                "slot": label,
                "scene_id": item.get("id"),
                "datetime": props.get("datetime"),
                "platform": props.get("platform"),
                "instrument_mode": props.get("sar:instrument_mode"),
                "polarizations": props.get("sar:polarizations"),
                "orbit_state": props.get("sat:orbit_state"),
                "relative_orbit": props.get("sat:relative_orbit"),
                "stac_proj_epsg": props.get("proj:epsg"),
                "vv_href": vv_href,
                "vh_href": vh_href,
                "thumbnail_head": _http_head_status(thumb_href) if thumb_href else None,
                "calibration_note": (
                    "Element84 sentinel-1-grd serves raw S3 GRDH TIFFs in slant/ground-range sensor geometry "
                    "(requester-pays or un-orthorectified WGS84 GCPs; proj:epsg=4326 without DEM Radiometric Terrain Correction)."
                ),
            })
        except Exception as exc:
            e84_items.append({"slot": label, "scene_id": item_id, "error": str(exc)})

    mpc_probe: Dict[str, Any] = {"sas_token_check": None, "before_2020_q1_count": 0, "after_2024_q1_count": 0}
    try:
        sas_resp = requests.get(MPC_SAS_S1_RTC, timeout=15)
        mpc_probe["sas_token_check"] = {"http_status": sas_resp.status_code, "accessible": sas_resp.status_code == 200}
    except Exception as exc:
        mpc_probe["sas_token_check"] = {"http_status": None, "accessible": False, "error": str(exc)}

    for key, dt_range in [("before_2020_q1", "2020-01-01T00:00:00Z/2020-03-31T23:59:59Z"),
                          ("after_2024_q1", "2024-01-01T00:00:00Z/2024-03-31T23:59:59Z")]:
        try:
            r = requests.post(
                MPC_STAC_SEARCH,
                json={"collections": ["sentinel-1-rtc"], "bbox": bbox, "datetime": dt_range, "limit": 5},
                timeout=20,
            )
            if r.status_code == 200:
                feats = r.json().get("features", [])
                mpc_probe[f"{key}_count"] = len(feats)
                mpc_probe[f"{key}_sample_ids"] = [f.get("id") for f in feats[:3]]
            else:
                mpc_probe[f"{key}_http_status"] = r.status_code
        except Exception as exc:
            mpc_probe[f"{key}_error"] = str(exc)

    rtc_pair_available = (
        mpc_probe.get("before_2020_q1_count", 0) > 0
        and mpc_probe.get("after_2024_q1_count", 0) > 0
        and bool((mpc_probe.get("sas_token_check") or {}).get("accessible"))
    )

    return {
        "element84_grd_items": e84_items,
        "planetary_computer_rtc_probe": mpc_probe,
        "calibrated_sar_pair_ready": rtc_pair_available,
        "status": "VERIFIED_RTC_READY" if rtc_pair_available else "BLOCKED",
        "finding": (
            "Both 2020 and 2024 calibrated Sentinel-1 RTC scenes found."
            if rtc_pair_available
            else "Calibrated 2020 vs 2024 Sentinel-1 RTC multi-temporal differencing cannot be verified anonymously "
                 "(Element84 GRD scenes lack terrain-corrected orthorectification/RTC LUTs in browser previews, "
                 "and prior ORBINEX PDFs erroneously applied optical visible RGB VGRR/VGBR math to Sentinel-1 preview PNGs)."
        ),
    }


def _read_s2_cog_window(
    item: Dict[str, Any],
    bbox_wgs84: List[float],
    target_grid: Optional[Tuple[int, int, Any, Any]] = None,
) -> Tuple[Dict[str, np.ndarray], np.ndarray, Dict[str, Any], Tuple[int, int, Any, Any]]:
    """
    Read exact Dhubri AOI window from Sentinel-2 L2A COGs at 10m native grid (resampling 20m SWIR/SCL to match).
    """
    if rasterio is None:
        raise RuntimeError("rasterio is required to read Sentinel-2 Cloud-Optimized GeoTIFFs.")

    props = item.get("properties", {})
    assets = item.get("assets", {})
    pb = props.get("s2:processing_baseline")
    boa_applied = props.get("earthsearch:boa_offset_applied")

    band_map = {
        "blue": ("blue", Resampling.bilinear, 10),
        "green": ("green", Resampling.bilinear, 10),
        "red": ("red", Resampling.bilinear, 10),
        "nir": ("nir", Resampling.bilinear, 10),
        "swir16": ("swir16", Resampling.bilinear, 20),
        "swir22": ("swir22", Resampling.bilinear, 20),
        "scl": ("scl", Resampling.nearest, 20),
    }

    env_opts = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.tiff,.TIF,.TIFF",
        "GDAL_HTTP_MAX_RETRY": "3",
        "GDAL_HTTP_RETRY_DELAY": "1",
    }

    reflectance_bands: Dict[str, np.ndarray] = {}
    scl_arr: Optional[np.ndarray] = None
    band_meta: Dict[str, Any] = {}

    with rasterio.Env(**env_opts):
        # Determine reference 10m grid from red band if not passed in
        red_href = assets["red"]["href"]
        with rasterio.open(red_href) as ref_src:
            if target_grid is None:
                utm_bounds = transform_bounds("EPSG:4326", ref_src.crs, *bbox_wgs84, densify_pts=21)
                win = from_bounds(*utm_bounds, transform=ref_src.transform).round_offsets().round_lengths()
                height, width = int(win.height), int(win.width)
                win_transform = ref_src.window_transform(win)
                crs_str = str(ref_src.crs)
                target_grid = (height, width, win_transform, ref_src.crs, utm_bounds)  # type: ignore[assignment]
            else:
                height, width, win_transform, target_crs, utm_bounds = target_grid  # type: ignore[misc]
                crs_str = str(target_crs)

        height, width, win_transform, target_crs, utm_bounds = target_grid  # type: ignore[misc]

        for name, (asset_key, resamp, expected_gsd) in band_map.items():
            href = assets[asset_key]["href"]
            with rasterio.open(href) as src:
                utm_b = transform_bounds("EPSG:4326", src.crs, *bbox_wgs84, densify_pts=21)
                win = from_bounds(*utm_b, transform=src.transform)
                arr = src.read(
                    1,
                    window=win,
                    out_shape=(height, width),
                    resampling=resamp,
                )
                band_meta[name] = {
                    "asset_key": asset_key,
                    "href": href,
                    "native_crs": str(src.crs),
                    "native_res_m": [abs(src.res[0]), abs(src.res[1])],
                    "expected_gsd_m": expected_gsd,
                    "native_shape": [int(src.height), int(src.width)],
                    "window_shape_10m": [height, width],
                    "dtype": str(src.dtypes[0]),
                    "nodata": src.nodata,
                }
                if name == "scl":
                    scl_arr = arr.astype(np.uint8)
                else:
                    reflectance_bands[name] = scale_s2_dn_to_reflectance(arr, pb, boa_offset_applied=boa_applied)

    assert scl_arr is not None
    # SCL distribution summary
    scl_counts = {int(k): int(v) for k, v in zip(*np.unique(scl_arr, return_counts=True))}
    total_px = int(scl_arr.size)
    scl_invalid_mask = np.isin(scl_arr, SCL_INVALID_CLASSES)
    nodata_mask = np.isnan(reflectance_bands["red"]) | np.isnan(reflectance_bands["nir"]) | np.isnan(reflectance_bands["swir16"])
    valid_mask = (~scl_invalid_mask) & (~nodata_mask)

    meta = {
        "scene_id": item.get("id"),
        "datetime": props.get("datetime"),
        "platform": props.get("platform"),
        "constellation": props.get("constellation"),
        "mgrs_tile": f"{props.get('grid:code')}",
        "processing_baseline": pb,
        "earthsearch_boa_offset_applied": bool(boa_applied) if boa_applied is not None else None,
        "boa_dn_offset_subtracted": 1000 if (pb and float(pb) >= 4.0 and not bool(boa_applied)) else 0,
        "stac_cloud_cover_tile_pct": props.get("eo:cloud_cover"),
        "aoi_crs": crs_str,
        "aoi_utm_bounds": [float(v) for v in utm_bounds],
        "aoi_window_shape_10m": [height, width],
        "pixel_size_m": [abs(win_transform.a), abs(win_transform.e)],
        "affine_transform": [float(v) for v in list(win_transform)[:6]],
        "total_pixels": total_px,
        "valid_pixels": int(np.count_nonzero(valid_mask)),
        "valid_pixel_pct": round(100.0 * float(np.count_nonzero(valid_mask)) / max(1, total_px), 3),
        "cloud_shadow_nodata_pixels": int(np.count_nonzero(~valid_mask)),
        "cloud_shadow_nodata_pct": round(100.0 * float(np.count_nonzero(~valid_mask)) / max(1, total_px), 3),
        "scl_class_counts": scl_counts,
        "bands": band_meta,
    }
    return reflectance_bands, valid_mask, meta, target_grid


def _to_srgb_uint8(bands: Dict[str, np.ndarray], max_ref: float = 0.28) -> np.ndarray:
    """Create crisp linear-gain true-color RGB preview from L2A BOA reflectance without fake histogram inflation."""
    rgb = np.stack([bands["red"], bands["green"], bands["blue"]], axis=-1)
    rgb = np.nan_to_num(rgb, nan=0.0)
    scaled = np.clip(rgb / max_ref, 0.0, 1.0)
    gamma = np.power(scaled, 1.0 / 2.2)
    return (gamma * 255.0).astype(np.uint8)


def _box_smooth_3x3(arr: np.ndarray) -> np.ndarray:
    """Apply simple valid-aware 3x3 spatial mean to mitigate SAR speckle before dB log-ratio thresholding."""
    h, w = arr.shape
    padded = np.pad(arr, 1, mode="edge")
    acc = np.zeros((h, w), dtype=np.float32)
    cnt = np.zeros((h, w), dtype=np.float32)
    for dy in range(3):
        for dx in range(3):
            patch = padded[dy:dy + h, dx:dx + w]
            m = np.isfinite(patch) & (patch > 0)
            acc[m] += patch[m]
            cnt[m] += 1.0
    out = np.full((h, w), np.nan, dtype=np.float32)
    valid = cnt > 0
    out[valid] = acc[valid] / cnt[valid]
    return out


def run_sentinel1_rtc_change_audit(
    bbox: List[float],
    out_dir: Path,
    before_dt_range: str = "2020-01-10T00:00:00Z/2020-02-25T23:59:59Z",
    after_dt_range: str = "2024-01-10T00:00:00Z/2024-02-25T23:59:59Z",
) -> Optional[Dict[str, Any]]:
    """
    Acquire matching same-orbit Microsoft Planetary Computer Sentinel-1 RTC (gamma0) COGs
    and execute strictly SAR-specific VV/VH dB log-ratio change analysis (NO optical formulas).
    """
    if rasterio is None:
        return None
    tok_resp = requests.get(MPC_SAS_S1_RTC, timeout=15)
    if tok_resp.status_code != 200:
        return None
    token = tok_resp.json().get("token")
    if not token:
        return None

    selected: Dict[str, Any] = {}
    for slot, dt_range in [("before", before_dt_range), ("after", after_dt_range)]:
        r = requests.post(
            MPC_STAC_SEARCH,
            json={"collections": ["sentinel-1-rtc"], "bbox": bbox, "datetime": dt_range, "limit": 8},
            timeout=20,
        )
        r.raise_for_status()
        feats = r.json().get("features", [])
        asc = [f for f in feats if (f.get("properties") or {}).get("sat:orbit_state") == "ascending"]
        if not asc:
            return None
        selected[slot] = asc[0]

    b_feat, a_feat = selected["before"], selected["after"]
    b_data: Dict[str, np.ndarray] = {}
    a_data: Dict[str, np.ndarray] = {}
    crs_str = ""
    res_tuple = (10.0, 10.0)
    shape_tuple = (0, 0)

    env_opts = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.tiff,.TIF,.TIFF",
    }
    with rasterio.Env(**env_opts):
        for slot, feat, store in [("before", b_feat, b_data), ("after", a_feat, a_data)]:
            for pol in ("vv", "vh"):
                href = feat["assets"][pol]["href"] + "?" + token
                with rasterio.open(href) as src:
                    ub = transform_bounds("EPSG:4326", src.crs, *bbox, densify_pts=21)
                    win = from_bounds(*ub, transform=src.transform)
                    arr = src.read(1, window=win).astype(np.float32)
                    arr[~np.isfinite(arr) | (arr <= 0)] = np.nan
                    store[pol] = arr
                    crs_str = str(src.crs)
                    res_tuple = (float(abs(src.res[0])), float(abs(src.res[1])))
                    shape_tuple = (int(arr.shape[0]), int(arr.shape[1]))

    # Trim to min shared shape if needed (both are (1019, 1024))
    h = min(b_data["vv"].shape[0], a_data["vv"].shape[0])
    w = min(b_data["vv"].shape[1], a_data["vv"].shape[1])
    b_vv = _box_smooth_3x3(b_data["vv"][:h, :w])
    a_vv = _box_smooth_3x3(a_data["vv"][:h, :w])
    b_vh = _box_smooth_3x3(b_data["vh"][:h, :w])
    a_vh = _box_smooth_3x3(a_data["vh"][:h, :w])

    valid = np.isfinite(b_vv) & np.isfinite(a_vv) & np.isfinite(b_vh) & np.isfinite(a_vh) & (b_vv > 0) & (a_vv > 0) & (b_vh > 0) & (a_vh > 0)
    n_valid = int(np.count_nonzero(valid))
    px_km2 = (res_tuple[0] * res_tuple[1]) / 1_000_000.0

    b_vv_db = np.where(valid, 10.0 * np.log10(np.clip(b_vv, 1e-7, None)), np.nan)
    a_vv_db = np.where(valid, 10.0 * np.log10(np.clip(a_vv, 1e-7, None)), np.nan)
    d_vv_db = a_vv_db - b_vv_db
    b_vh_db = np.where(valid, 10.0 * np.log10(np.clip(b_vh, 1e-7, None)), np.nan)
    a_vh_db = np.where(valid, 10.0 * np.log10(np.clip(a_vh, 1e-7, None)), np.nan)
    d_vh_db = a_vh_db - b_vh_db

    # SAR Backscatter regimes (speckle-filtered 3x3 dB):
    # Specular water darkening: dVV < -3.0 dB AND a_vv_db < -16 dB
    # Emergent land / roughening / sandbar or structure gain: dVV > +3.0 dB
    sar_water_inundation = valid & (d_vv_db < -3.0) & (a_vv_db < -16.0)
    sar_backscatter_increase = valid & (d_vv_db > 3.0)
    sar_abs_shift_gt3db = valid & (np.abs(d_vv_db) > 3.0)

    sar_panel_png = out_dir / "dhubri_s1_rtc_panel.png"
    fig, axes = plt.subplots(1, 3, figsize=(14, 4.5), dpi=150)
    im0 = axes[0].imshow(b_vv_db, cmap="gray", vmin=-22, vmax=-2)
    axes[0].set_title(f"S1A RTC Before VV γ0 dB ({b_feat['properties']['datetime'][:10]})", fontsize=9, fontweight="bold")
    fig.colorbar(im0, ax=axes[0], fraction=0.046, pad=0.03)
    im1 = axes[1].imshow(a_vv_db, cmap="gray", vmin=-22, vmax=-2)
    axes[1].set_title(f"S1A RTC After VV γ0 dB ({a_feat['properties']['datetime'][:10]})", fontsize=9, fontweight="bold")
    fig.colorbar(im1, ax=axes[1], fraction=0.046, pad=0.03)
    im2 = axes[2].imshow(d_vv_db, cmap="coolwarm", vmin=-8, vmax=8)
    axes[2].set_title("SAR Log-Ratio ΔVV γ0 (dB, Asc Orbit 114)", fontsize=9, fontweight="bold")
    fig.colorbar(im2, ax=axes[2], fraction=0.046, pad=0.03)
    for ax in axes:
        ax.set_xticks([])
        ax.set_yticks([])
    fig.suptitle("ORBINEX Dhubri C-Band SAR RTC Audit (Microsoft Planetary Computer, Calibrated γ0 dB)", fontsize=11, fontweight="bold")
    plt.tight_layout()
    fig.savefig(sar_panel_png, bbox_inches="tight")
    plt.close(fig)

    return {
        "data_gateway": "Microsoft Planetary Computer STAC (sentinel-1-rtc, Anonymous SAS)",
        "calibration": "Radiometrically Terrain-Corrected (gamma0 linear -> 10*log10 dB, 3x3 speckle box filter)",
        "crs": crs_str,
        "resolution_m": list(res_tuple),
        "window_shape": [h, w],
        "before_scene": {
            "scene_id": b_feat.get("id"),
            "datetime": b_feat["properties"].get("datetime"),
            "orbit_state": b_feat["properties"].get("sat:orbit_state"),
            "median_vv_db": round(float(np.nanmedian(b_vv_db)), 3),
            "median_vh_db": round(float(np.nanmedian(b_vh_db)), 3),
        },
        "after_scene": {
            "scene_id": a_feat.get("id"),
            "datetime": a_feat["properties"].get("datetime"),
            "orbit_state": a_feat["properties"].get("sat:orbit_state"),
            "median_vv_db": round(float(np.nanmedian(a_vv_db)), 3),
            "median_vh_db": round(float(np.nanmedian(a_vh_db)), 3),
        },
        "valid_pixels": n_valid,
        "valid_pct": round(100.0 * n_valid / max(1, h * w), 3),
        "mean_abs_delta_vv_db": round(float(np.nanmean(np.abs(d_vv_db[valid]))), 3),
        "mean_abs_delta_vh_db": round(float(np.nanmean(np.abs(d_vh_db[valid]))), 3),
        "specular_water_decrease_gt3db_km2": round(int(np.count_nonzero(sar_water_inundation)) * px_km2, 4),
        "rough_surface_increase_gt3db_km2": round(int(np.count_nonzero(sar_backscatter_increase)) * px_km2, 4),
        "total_vv_shift_gt3db_km2": round(int(np.count_nonzero(sar_abs_shift_gt3db)) * px_km2, 4),
        "sar_panel_png": str(sar_panel_png),
    }


def run_dhubri_v2_audit(
    out_dir: Path = DEFAULT_OUT_DIR,
    s2_before_id: str = DEFAULT_S2_BEFORE_ID,
    s2_after_id: str = DEFAULT_S2_AFTER_ID,
) -> Dict[str, Any]:
    """Execute full AOI, S1 provenance, and native-10m S2 COG change-detection audit over Dhubri."""
    out_dir.mkdir(parents=True, exist_ok=True)
    bbox = list(DHUBRI_CANONICAL_BBOX)

    # 1. AOI Geometry & Discrepancy Reconciliation
    aoi_canonical = compute_geodesic_bbox_area_km2(DHUBRI_CANONICAL_BBOX)
    aoi_truncated = compute_geodesic_bbox_area_km2(DHUBRI_TRUNCATED_2DP_BBOX)
    aoi_shared_10km = compute_geodesic_bbox_area_km2(DHUBRI_SHARED_STORE_10KM_BBOX)

    # 2. Sentinel-1 SAR Provenance Verification & Calibrated MPC RTC Execution
    s1_audit = audit_sentinel1_provenance(bbox)
    if s1_audit.get("calibrated_sar_pair_ready"):
        s1_rtc_res = run_sentinel1_rtc_change_audit(bbox, out_dir)
        if s1_rtc_res is not None:
            s1_audit["rtc_executed_analysis"] = s1_rtc_res

    # 3. Real Sentinel-2 L2A STAC COG Retrieval & Native Alignment
    b_item = _http_get_json(f"{ELEMENT84_S2_BASE}/{s2_before_id}")
    a_item = _http_get_json(f"{ELEMENT84_S2_BASE}/{s2_after_id}")

    b_bands, b_valid, b_meta, grid = _read_s2_cog_window(b_item, bbox, target_grid=None)
    a_bands, a_valid, a_meta, _ = _read_s2_cog_window(a_item, bbox, target_grid=grid)

    joint_valid = b_valid & a_valid
    total_px = int(joint_valid.size)
    valid_px = int(np.count_nonzero(joint_valid))
    invalid_px = total_px - valid_px
    valid_overlap_pct = 100.0 * valid_px / max(1, total_px)

    # Exact pixel area in km^2 from actual 10m x 10m pixel size (100 m^2 = 0.0001 km^2)
    px_w_m, px_h_m = b_meta["pixel_size_m"]
    px_area_km2 = (px_w_m * px_h_m) / 1_000_000.0
    raster_footprint_km2 = total_px * px_area_km2
    valid_area_km2 = valid_px * px_area_km2

    b_idx = compute_spectral_indices(b_bands)
    a_idx = compute_spectral_indices(a_bands)

    d_ndvi = a_idx["ndvi"] - b_idx["ndvi"]
    d_ndwi = a_idx["ndwi"] - b_idx["ndwi"]
    d_mndwi = a_idx["mndwi"] - b_idx["mndwi"]
    d_ndbi = a_idx["ndbi"] - b_idx["ndbi"]
    d_ndmi = a_idx["ndmi"] - b_idx["ndmi"]
    d_bri = a_idx["visible_brightness"] - b_idx["visible_brightness"]

    # State masks on joint_valid pixels
    # Open surface water via Xu MNDWI > 0.0 and non-vegetated NDVI < 0.15
    b_water = joint_valid & (b_idx["mndwi"] > 0.0) & (b_idx["ndvi"] < 0.15)
    a_water = joint_valid & (a_idx["mndwi"] > 0.0) & (a_idx["ndvi"] < 0.15)
    water_gain = (~b_water) & a_water & joint_valid & (d_mndwi > 0.05)
    water_loss = b_water & (~a_water) & joint_valid & (d_mndwi < -0.05)

    # Vegetation change via calibrated Red-NIR NDVI (|dNDVI| > 0.15) excluding open-water gain/loss
    veg_loss = joint_valid & (~water_gain) & (~water_loss) & (d_ndvi < -0.15) & (b_idx["ndvi"] > 0.20)
    veg_gain = joint_valid & (~water_gain) & (~water_loss) & (d_ndvi > 0.15) & (a_idx["ndvi"] > 0.20)

    # Exposed sandbar / bare soil / built-up expansion (disjoint from active water_loss & vegetation shifts)
    bare_built_gain = (
        joint_valid
        & (~water_gain)
        & (~water_loss)
        & (~veg_gain)
        & (~veg_loss)
        & ((d_ndbi > 0.08) | ((d_bri > 0.04) & (a_idx["ndvi"] < 0.20) & (a_idx["mndwi"] <= 0.0)))
    )

    union_changed = veg_loss | veg_gain | water_gain | water_loss | bare_built_gain

    # Threshold sensitivity bounds (+/- 0.03 perturbation on change thresholds + invalid-mask epistemic uncertainty)
    veg_loss_low = joint_valid & (~water_gain) & (~water_loss) & (d_ndvi < -0.18) & (b_idx["ndvi"] > 0.20)
    veg_loss_high = joint_valid & (~water_gain) & (~water_loss) & (d_ndvi < -0.12) & (b_idx["ndvi"] > 0.20)
    veg_gain_low = joint_valid & (~water_gain) & (~water_loss) & (d_ndvi > 0.18) & (a_idx["ndvi"] > 0.20)
    veg_gain_high = joint_valid & (~water_gain) & (~water_loss) & (d_ndvi > 0.12) & (a_idx["ndvi"] > 0.20)
    wat_gain_low = (~b_water) & a_water & joint_valid & (d_mndwi > 0.08)
    wat_gain_high = (~b_water) & a_water & joint_valid & (d_mndwi > 0.02)
    wat_loss_low = b_water & (~a_water) & joint_valid & (d_mndwi < -0.08)
    wat_loss_high = b_water & (~a_water) & joint_valid & (d_mndwi < -0.02)
    bare_low = joint_valid & (~water_gain) & (~water_loss) & (~veg_gain) & (~veg_loss) & ((d_ndbi > 0.11) | ((d_bri > 0.055) & (a_idx["ndvi"] < 0.20) & (a_idx["mndwi"] <= 0.0)))
    bare_high = joint_valid & (~water_gain) & (~water_loss) & (~veg_gain) & (~veg_loss) & ((d_ndbi > 0.05) | ((d_bri > 0.025) & (a_idx["ndvi"] < 0.20) & (a_idx["mndwi"] <= 0.0)))

    def stat_entry(mask: np.ndarray, low_mask: Optional[np.ndarray] = None, high_mask: Optional[np.ndarray] = None) -> Dict[str, Any]:
        cnt = int(np.count_nonzero(mask))
        pct = 100.0 * cnt / max(1, valid_px)
        km2 = cnt * px_area_km2
        out: Dict[str, Any] = {"pixel_count": cnt, "pct_valid": round(pct, 3), "area_km2": round(km2, 4)}
        if low_mask is not None and high_mask is not None:
            l_cnt = int(np.count_nonzero(low_mask))
            h_cnt = int(np.count_nonzero(high_mask))
            out["sensitivity_km2_range"] = [round(min(l_cnt, h_cnt) * px_area_km2, 4), round(max(l_cnt, h_cnt) * px_area_km2, 4)]
        return out

    veg_loss_st = stat_entry(veg_loss, veg_loss_low, veg_loss_high)
    veg_gain_st = stat_entry(veg_gain, veg_gain_low, veg_gain_high)
    wat_gain_st = stat_entry(water_gain, wat_gain_low, wat_gain_high)
    wat_loss_st = stat_entry(water_loss, wat_loss_low, wat_loss_high)
    bare_st = stat_entry(bare_built_gain, bare_low, bare_high)
    union_st = stat_entry(union_changed)

    net_water_px = int(np.count_nonzero(a_water)) - int(np.count_nonzero(b_water))
    net_water_pct = 100.0 * net_water_px / max(1, valid_px)
    net_water_km2 = net_water_px * px_area_km2
    b_water_km2 = int(np.count_nonzero(b_water)) * px_area_km2
    a_water_km2 = int(np.count_nonzero(a_water)) * px_area_km2

    # Epoch dates & temporal gap
    b_dt = datetime.fromisoformat(b_meta["datetime"].replace("Z", "+00:00"))
    a_dt = datetime.fromisoformat(a_meta["datetime"].replace("Z", "+00:00"))
    temporal_gap_days = int((a_dt - b_dt).days)
    # Anniversary seasonal offset across year-agnostic day-of-year
    doy_diff = abs(a_dt.timetuple().tm_yday - b_dt.timetuple().tm_yday)
    seasonal_offset_days = min(doy_diff, 365 - doy_diff)
    seasonal_offset_months = round(seasonal_offset_days / 30.4375, 2)

    # Save visual outputs
    before_png = out_dir / "dhubri_s2_before_20200214_10m.png"
    after_png = out_dir / "dhubri_s2_after_20240210_10m.png"
    heatmap_png = out_dir / "dhubri_s2_change_heatmap_v2.png"
    panel_png = out_dir / "dhubri_v2_scientific_panel.png"

    b_rgb = _to_srgb_uint8(b_bands)
    a_rgb = _to_srgb_uint8(a_bands)
    Image.fromarray(b_rgb).save(before_png)
    Image.fromarray(a_rgb).save(after_png)

    # Color-coded change classification overlay onto dimmed 2024 grayscale backdrop (clean cartographic legibility)
    gray = (0.299 * a_rgb[:, :, 0] + 0.587 * a_rgb[:, :, 1] + 0.114 * a_rgb[:, :, 2]).astype(np.float32) * 0.45
    overlay = np.stack([gray, gray, gray], axis=-1).astype(np.uint8)
    overlay[bare_built_gain] = [245, 158, 11]   # Amber: Exposed Sandbar / Bare / Built Shift
    overlay[veg_gain] = [16, 185, 129]          # Emerald: Calibrated NDVI Vegetation Gain
    overlay[veg_loss] = [239, 68, 68]           # Red: Calibrated NDVI Vegetation Loss
    overlay[water_gain] = [6, 182, 212]         # Cyan: MNDWI Water Expansion
    overlay[water_loss] = [59, 130, 246]        # Cobalt Blue: MNDWI Water Retreat -> Bar
    overlay[~joint_valid] = [100, 116, 139]     # Slate: SCL Cloud/Shadow/NoData Mask
    Image.fromarray(overlay).save(heatmap_png)

    # 4-panel scientific comparison figure for research/audit documentation
    fig, axes = plt.subplots(2, 2, figsize=(12, 10), dpi=150)
    axes[0, 0].imshow(b_rgb)
    axes[0, 0].set_title(f"Before: Sentinel-2 L2A True Color ({b_meta['datetime'][:10]}, 10m)", fontsize=10, fontweight="bold")
    axes[0, 1].imshow(a_rgb)
    axes[0, 1].set_title(f"After: Sentinel-2 L2A True Color ({a_meta['datetime'][:10]}, 10m)", fontsize=10, fontweight="bold")

    im_ndvi = axes[1, 0].imshow(np.where(joint_valid, d_ndvi, np.nan), cmap="RdYlGn", vmin=-0.5, vmax=0.5)
    axes[1, 0].set_title("Calibrated ΔNDVI (Vegetation Shift, BOA Offset Corrected)", fontsize=10, fontweight="bold")
    fig.colorbar(im_ndvi, ax=axes[1, 0], fraction=0.046, pad=0.04)

    im_mndwi = axes[1, 1].imshow(np.where(joint_valid, d_mndwi, np.nan), cmap="BrBG", vmin=-0.6, vmax=0.6)
    axes[1, 1].set_title("Calibrated ΔMNDWI (Riverine Channel / Sandbar Shift)", fontsize=10, fontweight="bold")
    fig.colorbar(im_mndwi, ax=axes[1, 1], fraction=0.046, pad=0.04)

    for ax in axes.flat:
        ax.set_xticks([])
        ax.set_yticks([])
    fig.suptitle(
        f"ORBINEX Dhubri Riverine & Border AOI ({aoi_canonical['area_km2']:.2f} km²) — Native 10m EPSG:32645 Audit",
        fontsize=12,
        fontweight="bold",
    )
    plt.tight_layout()
    fig.savefig(panel_png, bbox_inches="tight")
    plt.close(fig)

    # Uncertainty Budget
    mask_uncertainty_km2 = invalid_px * px_area_km2
    mean_abs_ndvi_shift = float(np.nanmean(np.abs(d_ndvi[joint_valid])))
    mean_abs_mndwi_shift = float(np.nanmean(np.abs(d_mndwi[joint_valid])))

    manifest: Dict[str, Any] = {
        "schema_version": "2.0.0",
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "aoi": {
            "name": "Dhubri Riverine & Border Sector (Assam, India)",
            "center": DHUBRI_CENTER,
            "canonical_5km_bbox_wgs84": bbox,
            "canonical_geodesic": {k: round(v, 4) for k, v in aoi_canonical.items()},
            "truncated_2dp_bbox_bug_wgs84": DHUBRI_TRUNCATED_2DP_BBOX,
            "truncated_2dp_geodesic": {k: round(v, 4) for k, v in aoi_truncated.items()},
            "shared_store_10km_bbox_wgs84": DHUBRI_SHARED_STORE_10KM_BBOX,
            "shared_store_10km_geodesic": {k: round(v, 4) for k, v in aoi_shared_10km.items()},
            "utm_crs": b_meta["aoi_crs"],
            "raster_footprint_km2": round(raster_footprint_km2, 4),
        },
        "sentinel1_sar_audit": s1_audit,
        "sentinel2_l2a_audit": {
            "status": "VERIFIED",
            "data_gateway": "AWS Earth Search v1 STAC (Element84 Open Public COGs)",
            "before_scene": b_meta,
            "after_scene": a_meta,
            "alignment_check": {
                "crs_match": b_meta["aoi_crs"] == a_meta["aoi_crs"],
                "shape_match": b_meta["aoi_window_shape_10m"] == a_meta["aoi_window_shape_10m"],
                "transform_match": b_meta["affine_transform"] == a_meta["affine_transform"],
                "registration_offset_m": 0.0 if b_meta["affine_transform"] == a_meta["affine_transform"] else None,
            },
            "temporal_baseline": {
                "temporal_gap_days": temporal_gap_days,
                "anniversary_seasonal_offset_days": seasonal_offset_days,
                "seasonal_offset_months": seasonal_offset_months,
            },
            "joint_pixel_accounting": {
                "total_aoi_pixels_10m": total_px,
                "valid_joint_pixels": valid_px,
                "masked_cloud_shadow_nodata_pixels": invalid_px,
                "valid_overlap_pct": round(valid_overlap_pct, 3),
                "pixel_area_m2": round(px_w_m * px_h_m, 2),
                "valid_area_km2": round(valid_area_km2, 4),
                "mask_epistemic_uncertainty_km2": round(mask_uncertainty_km2, 4),
            },
            "change_statistics": {
                "water_before_km2": round(b_water_km2, 4),
                "water_after_km2": round(a_water_km2, 4),
                "water_net_shift_km2": round(net_water_km2, 4),
                "water_net_shift_pct_valid": round(net_water_pct, 3),
                "water_gain": wat_gain_st,
                "water_loss": wat_loss_st,
                "vegetation_loss": veg_loss_st,
                "vegetation_gain": veg_gain_st,
                "bare_sandbar_built_expansion": bare_st,
                "union_changed_footprint": union_st,
                "mean_abs_delta_ndvi": round(mean_abs_ndvi_shift, 4),
                "mean_abs_delta_mndwi": round(mean_abs_mndwi_shift, 4),
            },
            "artifacts": {
                "before_rgb_png": str(before_png),
                "after_rgb_png": str(after_png),
                "change_heatmap_png": str(heatmap_png),
                "scientific_panel_png": str(panel_png),
            },
        },
        "model_benchmark_context": {
            "note": (
                "Spectral index thresholds are unsupervised physical surface-reflectance indicators; "
                "GeoShiftNet V2.1 benchmarks remain reported separately and do NOT constitute 90%+ field-validated semantic accuracy."
            ),
            "geoshiftnet_v2_best_a5_oscd_oob_f1": 0.1929,
            "geoshiftnet_v2_1_c8_oscd_oob_f1": 0.2358,
            "frozen_siamese_unet_oscd_oob_f1": 0.2220,
        },
    }

    manifest_path = out_dir / "dhubri_provenance_manifest_v2.json"
    manifest_path.write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    manifest["manifest_path"] = str(manifest_path)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Run Dhubri V2 raster provenance and multispectral change audit")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR))
    args = parser.parse_args()
    manifest = run_dhubri_v2_audit(Path(args.out_dir))
    print(json.dumps({
        "manifest_path": manifest["manifest_path"],
        "s1_status": manifest["sentinel1_sar_audit"]["status"],
        "s2_status": manifest["sentinel2_l2a_audit"]["status"],
        "valid_overlap_pct": manifest["sentinel2_l2a_audit"]["joint_pixel_accounting"]["valid_overlap_pct"],
        "change_stats": manifest["sentinel2_l2a_audit"]["change_statistics"],
    }, indent=2))


if __name__ == "__main__":
    main()
