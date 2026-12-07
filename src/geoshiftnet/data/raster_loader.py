"""RasterIO-backed GeoTIFF / COG loader with AOI clipping, reprojection, and SHA-256 provenance."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

import numpy as np
import rasterio
from rasterio.enums import Resampling
from rasterio.mask import mask as rio_mask
from rasterio.warp import calculate_default_transform, reproject, transform_bounds

from .provenance import ImageProvenance, compute_array_sha256, compute_file_sha256


@dataclass
class LoadedRaster:
    array: np.ndarray  # (C, H, W) float32
    crs: str
    bounds: Tuple[float, float, float, float]
    nodata: Optional[float]
    transform: Any
    resolution_m: float
    provenance: Optional[ImageProvenance] = None


from typing import Any  # noqa: E402


def load_geotiff(
    path: str | Path,
    target_crs: Optional[str] = None,
    aoi_geojson: Optional[Dict[str, Any]] = None,
    aoi_crs: str = "EPSG:4326",
    resampling: str = "bilinear",
    band_names: Optional[Tuple[str, ...]] = None,
    sensor: str = "sentinel-2",
    acquisition_date: str = "1970-01-01",
    item_id: Optional[str] = None,
    collection: str = "local-geotiff",
    license_name: str = "Copernicus Open Access",
    source_type: str = "real_stac",
) -> LoadedRaster:
    """Loads a local GeoTIFF with optional AOI clipping, reprojection, and full provenance."""
    p = Path(path)
    resamp_enum = Resampling.nearest if resampling == "nearest" else Resampling.bilinear

    with rasterio.open(p) as src:
        src_crs_str = str(src.crs or "EPSG:4326")
        nodata = float(src.nodata) if src.nodata is not None else None

        if aoi_geojson is not None:
            geom_to_clip = aoi_geojson
            if src_crs_str != aoi_crs:
                # Reproject geometry bounds via shapely + rasterio.warp.transform_geom
                from rasterio.warp import transform_geom

                geom_to_clip = transform_geom(aoi_crs, src_crs_str, aoi_geojson)
            data, out_transform = rio_mask(src, [geom_to_clip], crop=True, filled=False)
            data_arr = np.ma.filled(data, np.nan).astype(np.float32)
            out_crs = src_crs_str
            h, w = data_arr.shape[1], data_arr.shape[2]
            out_bounds = rasterio.transform.array_bounds(h, w, out_transform)
        else:
            data_arr = src.read(out_dtype=np.float32)
            if nodata is not None and not np.isnan(nodata):
                data_arr = np.where(np.isclose(data_arr, nodata), np.nan, data_arr)
            out_transform = src.transform
            out_crs = src_crs_str
            out_bounds = (src.bounds.left, src.bounds.bottom, src.bounds.right, src.bounds.top)

        if target_crs and target_crs != out_crs:
            h0, w0 = data_arr.shape[1], data_arr.shape[2]
            dst_transform, dst_w, dst_h = calculate_default_transform(
                out_crs,
                target_crs,
                w0,
                h0,
                *out_bounds,
            )
            dst = np.full((data_arr.shape[0], dst_h, dst_w), np.nan, dtype=np.float32)
            for b_idx in range(data_arr.shape[0]):
                reproject(
                    source=data_arr[b_idx],
                    destination=dst[b_idx],
                    src_transform=out_transform,
                    src_crs=out_crs,
                    dst_transform=dst_transform,
                    dst_crs=target_crs,
                    resampling=resamp_enum,
                    src_nodata=np.nan,
                    dst_nodata=np.nan,
                )
            data_arr = dst
            out_transform = dst_transform
            out_crs = target_crs
            out_bounds = rasterio.transform.array_bounds(dst_h, dst_w, dst_transform)

        bnames = band_names or tuple(f"B{i+1}" for i in range(data_arr.shape[0]))
        approx_res = float(abs(out_transform.a)) if hasattr(out_transform, "a") else 10.0

    prov = ImageProvenance(
        stac_collection=collection,
        item_id=item_id or p.stem,
        item_url=None,
        asset_urls={"raster": p.name},
        platform=sensor,
        sensor=sensor,
        acquisition_date=acquisition_date,
        processing_baseline=None,
        band_names=bnames,
        native_resolution_m=approx_res,
        crs=out_crs,
        nodata_value=nodata,
        cloud_cover_pct=None,
        resampling_method=resampling,
        license=license_name,
        sha256_checksum=compute_file_sha256(p) if p.exists() else compute_array_sha256(data_arr),
        is_calibrated_multispectral=True,
        source_type=source_type,
        processing_history=[
            f"loaded_geotiff:{p.name}",
            *(["clipped_to_aoi"] if aoi_geojson is not None else []),
            *([f"reprojected:{target_crs}"] if target_crs else []),
        ],
    )

    return LoadedRaster(
        array=data_arr,
        crs=out_crs,
        bounds=(float(out_bounds[0]), float(out_bounds[1]), float(out_bounds[2]), float(out_bounds[3])),
        nodata=nodata,
        transform=out_transform,
        resolution_m=approx_res,
        provenance=prov,
    )


def harmonise_raster_pair(
    source: LoadedRaster,
    reference: LoadedRaster,
    resampling: str = "bilinear",
) -> LoadedRaster:
    """Reprojects & resamples `source` onto exact grid/CRS/transform of `reference`."""
    resamp_enum = Resampling.nearest if resampling == "nearest" else Resampling.bilinear
    ref_h, ref_w = reference.array.shape[1], reference.array.shape[2]
    out = np.full((source.array.shape[0], ref_h, ref_w), np.nan, dtype=np.float32)

    for idx in range(source.array.shape[0]):
        reproject(
            source=source.array[idx],
            destination=out[idx],
            src_transform=source.transform,
            src_crs=source.crs,
            dst_transform=reference.transform,
            dst_crs=reference.crs,
            resampling=resamp_enum,
            src_nodata=np.nan,
            dst_nodata=np.nan,
        )

    return LoadedRaster(
        array=out,
        crs=reference.crs,
        bounds=reference.bounds,
        nodata=source.nodata,
        transform=reference.transform,
        resolution_m=reference.resolution_m,
        provenance=source.provenance,
    )


def bounds_to_wgs84(bounds: Tuple[float, float, float, float], src_crs: str) -> Tuple[float, float, float, float]:
    if src_crs.upper() in ("EPSG:4326", "OGC:CRS84"):
        return bounds
    return transform_bounds(src_crs, "EPSG:4326", *bounds)
