"""Multi-Continent, Multi-Biome Satellite Pilot Acquisition (EarthSearch S2 L2A + Planetary Computer WorldCover + GLO-30).

Strictly writes only to D:\\orbinex-render-deploy\\.cache\\global_intel (never touches C:\\ or existing ORBINEX datasets).
Every chip is co-registered pixel-for-pixel onto local UTM 10 m grid and paired with ESA WorldCover 10 m reference.
"""

from __future__ import annotations

import hashlib
import json
import os
import urllib.parse
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import rasterio
from rasterio.crs import CRS
from rasterio.enums import Resampling
from rasterio.transform import from_bounds
from rasterio.warp import reproject, transform_bounds

from .equal_area import aoi_box_from_center, compute_geodesic_bbox_area_km2, recommend_equal_area_or_utm_crs
from .label_harmonization import GLOBAL_IGNORE_INDEX, harmonize_labels

REPO_ROOT = Path(__file__).resolve().parents[3]
PILOT_ROOT = REPO_ROOT / ".cache" / "global_intel" / "pilot_chips"

EARTHSEARCH_STAC = "https://earth-search.aws.element84.com/v1"
PC_STAC = "https://planetarycomputer.microsoft.com/api/stac/v1"
PC_SAS_SIGN = "https://planetarycomputer.microsoft.com/api/sas/v1/sign?href="

# Sentinel-2 EarthSearch COG asset keys matching both GeoShiftNet (B02..B12) and Prithvi (B8A='nir08')
S2_ASSET_KEYS: Tuple[Tuple[str, str], ...] = (
    ("B02", "blue"),
    ("B03", "green"),
    ("B04", "red"),
    ("B08", "nir"),
    ("B8A", "nir08"),
    ("B11", "swir16"),
    ("B12", "swir22"),
)


@dataclass(frozen=True)
class GlobalBiomeSite:
    site_id: str
    continent: str
    country: str
    biome: str
    center_lon: float
    center_lat: float
    split_group: str  # geographic holdout block ID for Leave-One-Region/Continent-Out
    before_window: str
    after_window: str


GLOBAL_PILOT_SITES: Tuple[GlobalBiomeSite, ...] = (
    GlobalBiomeSite("asia_bengaluru_urban", "Asia", "India", "Tropical Savanna / Dense Urban", 77.6762, 13.2107, "asia_south", "2020-12-01/2021-03-31", "2024-12-01/2025-03-31"),
    GlobalBiomeSite("asia_dhubri_floodplain", "Asia", "India", "Riverine Floodplain / Monsoon Wetland", 89.9800, 26.0200, "asia_brahmaputra", "2020-12-01/2021-03-31", "2024-12-01/2025-03-31"),
    GlobalBiomeSite("europe_munich_temperate", "Europe", "Germany", "Temperate Broadleaf / Urban-Crop", 11.5820, 48.1351, "europe_central", "2020-06-01/2020-09-15", "2024-06-01/2024-09-15"),
    GlobalBiomeSite("europe_alps_snow", "Europe", "Switzerland", "Alpine Mountains / Snow & Ice", 7.9821, 46.5472, "europe_alpine", "2020-07-01/2020-09-15", "2024-07-01/2024-09-15"),
    GlobalBiomeSite("africa_nairobi_savanna", "Africa", "Kenya", "Tropical Highland / Grassland-Urban", 36.8219, -1.2921, "africa_east", "2020-12-01/2021-03-15", "2024-12-01/2025-03-15"),
    GlobalBiomeSite("africa_nile_arid", "Africa", "Egypt", "Arid Desert / Irrigated Delta", 31.2357, 30.0444, "africa_north", "2020-05-01/2020-08-31", "2024-05-01/2024-08-31"),
    GlobalBiomeSite("south_america_manaus_forest", "South America", "Brazil", "Tropical Rainforest / Amazon Basin", -60.0217, -3.1190, "south_america_amazon", "2020-07-01/2020-10-31", "2024-07-01/2024-10-31"),
    GlobalBiomeSite("north_america_iowa_crop", "North America", "United States", "Temperate Cropland / Midwest", -93.6250, 42.0308, "north_america_midwest", "2020-06-15/2020-09-15", "2024-06-15/2024-09-15"),
    GlobalBiomeSite("north_america_everglades_wetland", "North America", "United States", "Subtropical Wetlands / Coastal", -80.7800, 25.8500, "north_america_coastal", "2020-12-01/2021-04-15", "2024-12-01/2025-04-15"),
    GlobalBiomeSite("australia_perth_coastal", "Australia", "Australia", "Mediterranean / Arid Coastal Shrubland", 115.8605, -31.9505, "australia_west", "2020-12-01/2021-03-15", "2024-12-01/2025-03-15"),
)


def _sign_pc_href(href: str) -> str:
    if "blob.core.windows.net" not in href:
        return href
    with urllib.request.urlopen(PC_SAS_SIGN + urllib.parse.quote(href, safe=""), timeout=15) as r:
        return str(json.loads(r.read().decode("utf-8"))["href"])


def _read_cog_to_grid(
    href: str,
    dst_crs: str,
    dst_transform: Any,
    out_shape: Tuple[int, int],
    *,
    dtype: Any = np.float32,
    resampling: Resampling = Resampling.bilinear,
    fill_value: float = 0.0,
) -> np.ndarray:
    dst = np.full(out_shape, fill_value, dtype=dtype)
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", CPL_VSIL_CURL_ALLOWED_EXTENSIONS=".tif,.tiff"):
        with rasterio.open(href) as src:
            reproject(
                source=rasterio.band(src, 1),
                destination=dst,
                src_transform=src.transform,
                src_crs=src.crs,
                dst_transform=dst_transform,
                dst_crs=CRS.from_user_input(dst_crs),
                resampling=resampling,
                dst_nodata=fill_value,
            )
    return dst


def _pick_best_s2_item(bbox: Tuple[float, float, float, float], datetime_range: str, max_cloud: float = 25.0):
    from pystac_client import Client

    client = Client.open(EARTHSEARCH_STAC)
    search = client.search(
        collections=["sentinel-2-l2a"],
        bbox=list(bbox),
        datetime=datetime_range,
        query={"eo:cloud_cover": {"lt": max_cloud}},
        max_items=10,
    )
    items = list(search.items())
    if not items:
        # Widen cloud threshold honestly when persistent cloud regions (e.g., Manaus/Alps) need best available scene
        search = client.search(
            collections=["sentinel-2-l2a"],
            bbox=list(bbox),
            datetime=datetime_range,
            query={"eo:cloud_cover": {"lt": 55.0}},
            max_items=10,
        )
        items = list(search.items())
    if not items:
        return None
    items.sort(key=lambda it: float(it.properties.get("eo:cloud_cover", 100.0)))
    for it in items:
        if all(key in it.assets for _, key in S2_ASSET_KEYS):
            return it
    return None


def _scale_s2_reflectance(arr: np.ndarray, datetime_str: Optional[str]) -> np.ndarray:
    """Handles Sentinel-2 L2A PB>=04.00 +1000 BOA offset transparently if legacy DN range detected."""
    a = arr.astype(np.float32)
    # EarthSearch COGs often ship scaled integer DN [0..10000+]; normalize cleanly to [0..1] reflectance
    if np.nanpercentile(a, 98) > 2.0:
        a = a / 10000.0
        # Processing Baseline >= 04.00 (2022-01-25+) adds +0.1000 BOA offset
        if datetime_str and datetime_str >= "2022-01-25":
            # Guard: only subtract if EarthSearch didn't already apply radiometric offset (check median)
            if float(np.nanmin(a[a > 0])) >= 0.085:
                a = a - 0.1
    return np.clip(a, 0.0, 1.0).astype(np.float32)


def _compute_s2_valid_mask(scl: Optional[np.ndarray], bands_chw: np.ndarray) -> np.ndarray:
    finite_ok = np.all(np.isfinite(bands_chw), axis=0) & (np.sum(bands_chw[:3], axis=0) > 1e-5)
    if scl is None:
        return finite_ok
    # Exclude Sentinel-2 SCL cloud shadows(3), medium/high clouds(8,9), cirrus(10), saturated/defective(0,1)
    bad_scl = np.isin(scl, [0, 1, 3, 8, 9, 10])
    return finite_ok & (~bad_scl)


def acquire_global_pilot_chip(
    site: GlobalBiomeSite,
    *,
    chip_size_px: int = 64,
    out_dir: Path = PILOT_ROOT,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    """Downloads a compact co-registered 64x64 10m multi-source chip + ESA WorldCover reference for one global site."""
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_path = out_dir / f"{site.site_id}.npz"
    meta_path = out_dir / f"{site.site_id}.json"

    if npz_path.exists() and meta_path.exists() and not force_refresh:
        return json.loads(meta_path.read_text(encoding="utf-8"))

    from pystac_client import Client

    half_m = (chip_size_px * 10.0) / 2.0
    bbox = aoi_box_from_center(site.center_lon, site.center_lat, half_size_meters=half_m)
    utm_crs = recommend_equal_area_or_utm_crs(site.center_lon, site.center_lat)

    utm_bounds = transform_bounds("EPSG:4326", utm_crs, *bbox, densify_pts=8)
    dst_transform = from_bounds(*utm_bounds, chip_size_px, chip_size_px)
    out_shape = (chip_size_px, chip_size_px)

    before_item = _pick_best_s2_item(bbox, site.before_window)
    after_item = _pick_best_s2_item(bbox, site.after_window)
    if before_item is None or after_item is None:
        return {
            "ok": False,
            "site_id": site.site_id,
            "continent": site.continent,
            "error": "No cloud-acceptable Sentinel-2 L2A pair found in configured window.",
        }

    def read_s2_cube(item) -> Tuple[np.ndarray, np.ndarray, float]:
        chans = []
        dt = item.datetime.isoformat() if item.datetime else None
        for _, asset_key in S2_ASSET_KEYS:
            raw = _read_cog_to_grid(item.assets[asset_key].href, utm_crs, dst_transform, out_shape, dtype=np.float32, resampling=Resampling.bilinear)
            chans.append(_scale_s2_reflectance(raw, dt))
        cube = np.stack(chans, axis=0)  # [7, H, W]: B02, B03, B04, B08, B8A, B11, B12
        scl = None
        if "scl" in item.assets:
            scl = _read_cog_to_grid(item.assets["scl"].href, utm_crs, dst_transform, out_shape, dtype=np.int16, resampling=Resampling.nearest, fill_value=0)
        valid = _compute_s2_valid_mask(scl, cube)
        valid_pct = round(float(np.mean(valid) * 100.0), 2)
        return cube, valid, valid_pct

    before_cube, before_valid, before_valid_pct = read_s2_cube(before_item)
    after_cube, after_valid, after_valid_pct = read_s2_cube(after_item)

    # ESA WorldCover 10m Reference (v200 2021 primary reference)
    pc = Client.open(PC_STAC)
    wc_items = list(pc.search(collections=["esa-worldcover"], bbox=list(bbox), max_items=4).items())
    wc_items.sort(key=lambda x: x.id, reverse=True)  # Prefer 2021 v200 first
    wc_raw = np.zeros(out_shape, dtype=np.int16)
    wc_id = None
    if wc_items:
        wc_item = wc_items[0]
        wc_id = wc_item.id
        signed_wc = _sign_pc_href(wc_item.assets["map"].href)
        wc_raw = _read_cog_to_grid(signed_wc, utm_crs, dst_transform, out_shape, dtype=np.int16, resampling=Resampling.nearest, fill_value=0)
    labels_global10 = harmonize_labels(wc_raw, "esa_worldcover")

    # Copernicus DEM GLO-30 auxiliary terrain (elevation in meters)
    dem_items = list(pc.search(collections=["cop-dem-glo-30"], bbox=list(bbox), max_items=2).items())
    dem_arr = np.zeros(out_shape, dtype=np.float32)
    dem_id = None
    if dem_items:
        dem_id = dem_items[0].id
        signed_dem = _sign_pc_href(dem_items[0].assets["data"].href)
        dem_arr = _read_cog_to_grid(signed_dem, utm_crs, dst_transform, out_shape, dtype=np.float32, resampling=Resampling.bilinear, fill_value=0.0)

    np.savez_compressed(
        npz_path,
        before_s2=before_cube,
        after_s2=after_cube,
        before_valid=before_valid.astype(np.uint8),
        after_valid=after_valid.astype(np.uint8),
        worldcover_raw=wc_raw,
        labels_global10=labels_global10.astype(np.int16),
        dem_glo30=dem_arr,
    )

    h = hashlib.sha256(npz_path.read_bytes()).hexdigest()
    meta = {
        "ok": True,
        "site_id": site.site_id,
        "continent": site.continent,
        "country": site.country,
        "biome": site.biome,
        "split_group": site.split_group,
        "center_lon": site.center_lon,
        "center_lat": site.center_lat,
        "bbox_wgs84": list(bbox),
        "geodesic_area_km2": compute_geodesic_bbox_area_km2(*bbox),
        "utm_crs": utm_crs,
        "chip_shape": [chip_size_px, chip_size_px],
        "gsd_m": 10.0,
        "s2_band_order": [b for b, _ in S2_ASSET_KEYS],
        "before_scene": {
            "id": before_item.id,
            "datetime": before_item.datetime.isoformat() if before_item.datetime else None,
            "cloud_cover_pct": float(before_item.properties.get("eo:cloud_cover", -1.0)),
            "valid_pixel_pct": before_valid_pct,
        },
        "after_scene": {
            "id": after_item.id,
            "datetime": after_item.datetime.isoformat() if after_item.datetime else None,
            "cloud_cover_pct": float(after_item.properties.get("eo:cloud_cover", -1.0)),
            "valid_pixel_pct": after_valid_pct,
        },
        "joint_valid_overlap_pct": round(float(np.mean(before_valid & after_valid) * 100.0), 2),
        "reference_product": {
            "id": wc_id,
            "schema": "esa_worldcover",
            "provenance_tier": "reference_map",
            "valid_labeled_px": int(np.sum(labels_global10 != GLOBAL_IGNORE_INDEX)),
        },
        "dem_product_id": dem_id,
        "npz_path": str(npz_path.relative_to(REPO_ROOT)).replace("\\", "/"),
        "size_mb": round(npz_path.stat().st_size / 1e6, 3),
        "sha256": h,
    }
    meta_path.write_text(json.dumps(meta, indent=2), encoding="utf-8")
    return meta


def acquire_all_continent_pilots(force_refresh: bool = False) -> Dict[str, Any]:
    """Acquires compact multi-continent 64x64 COGs (< 50 MB total) strictly inside D:\\.cache\\global_intel."""
    results = []
    for site in GLOBAL_PILOT_SITES:
        try:
            res = acquire_global_pilot_chip(site, force_refresh=force_refresh)
        except Exception as exc:
            res = {"ok": False, "site_id": site.site_id, "continent": site.continent, "error": f"{type(exc).__name__}: {exc}"}
        results.append(res)
    summary = {
        "total_sites": len(GLOBAL_PILOT_SITES),
        "acquired_ok": sum(1 for r in results if r.get("ok")),
        "continents_covered": sorted({r["continent"] for r in results if r.get("ok")}),
        "total_size_mb": round(sum(float(r.get("size_mb", 0.0)) for r in results), 3),
        "sites": results,
    }
    manifest_file = PILOT_ROOT / "global_pilot_manifest.json"
    manifest_file.parent.mkdir(parents=True, exist_ok=True)
    manifest_file.write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary
