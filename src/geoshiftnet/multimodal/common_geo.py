"""Common Geospatial Data Foundation: CRS handling, COG AOI clipping, vector rasterization,
no-data masking, resolution preservation metadata, and normalization utilities.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from rasterio.warp import calculate_default_transform, reproject
from rasterio.windows import from_bounds as window_from_bounds
from shapely.geometry import shape
from shapely.ops import transform as shapely_transform
import pyproj


@dataclass(frozen=True)
class GeoRasterMetadata:
    dataset_id: str
    crs: str
    bounds_wgs84: Tuple[float, float, float, float]
    native_resolution_m: float
    target_resolution_m: Optional[float]
    width: int
    height: int
    bands: int
    nodata: Optional[float]


def clip_remote_cog_to_bbox(
    cog_url: str,
    bbox_wgs84: Tuple[float, float, float, float],
    out_shape: Tuple[int, int] = (256, 256),
    resampling: Resampling = Resampling.bilinear,
) -> Tuple[np.ndarray, Dict[str, Any]]:
    """Clips a Cloud-Optimized GeoTIFF cleanly by WGS-84 bbox without downloading the whole scene."""
    min_lng, min_lat, max_lng, max_lat = bbox_wgs84
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif,.tiff"):
        with rasterio.open(cog_url) as src:
            dst_crs = "EPSG:4326"
            if src.crs and str(src.crs).upper() != "EPSG:4326":
                transformer = pyproj.Transformer.from_crs("EPSG:4326", src.crs, always_xy=True)
                xs = [min_lng, max_lng, max_lng, min_lng]
                ys = [min_lat, min_lat, max_lat, max_lat]
                tx, ty = transformer.transform(xs, ys)
                s_bounds = (min(tx), min(ty), max(tx), max(ty))
            else:
                s_bounds = (min_lng, min_lat, max_lng, max_lat)

            win = window_from_bounds(*s_bounds, transform=src.transform)
            arr = src.read(
                out_shape=(src.count, out_shape[0], out_shape[1]),
                window=win,
                boundless=True,
                fill_value=src.nodata if src.nodata is not None else 0,
                resampling=resampling,
            ).astype(np.float32)

            if src.nodata is not None:
                valid = np.all(arr != src.nodata, axis=0) & np.all(np.isfinite(arr), axis=0)
            else:
                valid = np.all(np.isfinite(arr), axis=0)

            meta = {
                "source_url": cog_url,
                "source_crs": str(src.crs),
                "native_res": src.res,
                "bbox_wgs84": list(bbox_wgs84),
                "shape": list(arr.shape),
                "nodata": src.nodata,
                "valid_fraction": float(np.mean(valid)),
            }
            return arr, {"valid_mask": valid, "metadata": meta}


def rasterize_geojson_features(
    geojson_dict: Dict[str, Any],
    out_shape: Tuple[int, int],
    raster_transform: Any,
    raster_crs: str,
    buffer_meters: float = 0.0,
) -> np.ndarray:
    """Rasterizes building polygons or road LineStrings onto exact raster pixel coordinates."""
    feats = geojson_dict.get("features", [])
    if not feats:
        return np.zeros(out_shape, dtype=np.uint8)

    shapes_to_burn = []
    # Reproject EPSG:4326 GeoJSON geometries to the GeoTIFF CRS when needed.
    reproject_needed = raster_crs and str(raster_crs).upper() != "EPSG:4326"
    transformer = (
        pyproj.Transformer.from_crs("EPSG:4326", raster_crs, always_xy=True)
        if reproject_needed
        else None
    )

    for feat in feats:
        geom_raw = feat.get("geometry")
        if not geom_raw:
            continue
        geom = shape(geom_raw)
        if geom.is_empty:
            continue
        if transformer is not None:
            geom = shapely_transform(transformer.transform, geom)
        if buffer_meters > 0.0 and geom.geom_type in ("LineString", "MultiLineString"):
            # If CRS is geographic degrees, approximate meter -> deg; UTM uses exact meters.
            buf_dist = buffer_meters / 111320.0 if "4326" in str(raster_crs) else buffer_meters
            geom = geom.buffer(buf_dist)
        shapes_to_burn.append((geom, 1))

    if not shapes_to_burn:
        return np.zeros(out_shape, dtype=np.uint8)

    mask = rasterize(
        shapes=shapes_to_burn,
        out_shape=out_shape,
        transform=raster_transform,
        fill=0,
        dtype=np.uint8,
        all_touched=True,
    )
    return mask


def normalize_channel_cube(
    arr: np.ndarray,
    valid_mask: Optional[np.ndarray] = None,
    clip_percentiles: Tuple[float, float] = (1.0, 99.0),
) -> np.ndarray:
    """Robust per-channel normalization ignoring invalid/cloud pixels."""
    out = np.zeros_like(arr, dtype=np.float32)
    c = arr.shape[0]
    for idx in range(c):
        ch = arr[idx].astype(np.float32)
        if valid_mask is not None and np.any(valid_mask):
            vals = ch[valid_mask]
        else:
            vals = ch[np.isfinite(ch)]
        if vals.size == 0:
            continue
        lo, hi = np.percentile(vals, clip_percentiles)
        if hi <= lo:
            std = float(np.std(vals))
            mean = float(np.mean(vals))
            out[idx] = np.clip((ch - mean) / max(std, 1e-5), -5.0, 5.0)
        else:
            clipped = np.clip(ch, lo, hi)
            mean = float(np.mean(clipped[valid_mask] if valid_mask is not None and np.any(valid_mask) else clipped))
            std = float(np.std(clipped[valid_mask] if valid_mask is not None and np.any(valid_mask) else clipped))
            out[idx] = (clipped - mean) / max(std, 1e-5)
    return np.nan_to_num(out, nan=0.0, posinf=0.0, neginf=0.0)


def downsample_preserve_aspect(
    img: np.ndarray,
    mask: Optional[np.ndarray],
    target_hw: Tuple[int, int],
    is_label: bool = False,
) -> Tuple[np.ndarray, Optional[np.ndarray]]:
    """Explicit resolution-aware resizing using nearest-neighbor for labels and area/bilinear for imagery."""
    import torch
    import torch.nn.functional as F

    th, tw = target_hw
    t = torch.from_numpy(img.astype(np.float32))
    if t.ndim == 2:
        t = t.unsqueeze(0).unsqueeze(0)
        mode = "nearest" if is_label else "bilinear"
        out = F.interpolate(t, size=(th, tw), mode=mode, align_corners=False if mode == "bilinear" else None)
        res = out.squeeze(0).squeeze(0).numpy()
    else:
        t = t.unsqueeze(0)
        mode = "nearest" if is_label else "area" if (t.shape[-2] > th and t.shape[-1] > tw) else "bilinear"
        out = F.interpolate(t, size=(th, tw), mode=mode, align_corners=False if mode == "bilinear" else None)
        res = out.squeeze(0).numpy()

    out_mask = None
    if mask is not None:
        mt = torch.from_numpy(mask.astype(np.float32)).unsqueeze(0).unsqueeze(0)
        out_mask = F.interpolate(mt, size=(th, tw), mode="nearest").squeeze(0).squeeze(0).numpy() > 0.5
    return res, out_mask
