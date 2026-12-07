"""Worldwide WGS84 Equal-Area & Pixel Geometry Utilities.

Never relies on raw image pixels or fixed latitude approximations; computes geodesic area
on WGS84 at any latitude (tropics, mid-latitudes, polar) using pyproj.Geod.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List, Optional, Sequence, Tuple
from pyproj import CRS, Geod, Transformer

WGS84_GEOD = Geod(ellps="WGS84")


def compute_geodesic_polygon_area_m2(lon_lat_ring: Sequence[Tuple[float, float]]) -> float:
    """Computes exact ellipsoidal geodesic area in m² for a WGS84 polygon ring [(lon, lat), ...]."""
    if len(lon_lat_ring) < 3:
        return 0.0
    lons = [float(p[0]) for p in lon_lat_ring]
    lats = [float(p[1]) for p in lon_lat_ring]
    area_m2, _perimeter = WGS84_GEOD.polygon_area_perimeter(lons, lats)
    return abs(float(area_m2))


def compute_geodesic_bbox_area_km2(min_lon: float, min_lat: float, max_lon: float, max_lat: float) -> float:
    ring = [
        (min_lon, min_lat),
        (max_lon, min_lat),
        (max_lon, max_lat),
        (min_lon, max_lat),
        (min_lon, min_lat),
    ]
    return round(compute_geodesic_polygon_area_m2(ring) / 1_000_000.0, 6)


def recommend_equal_area_or_utm_crs(lon: float, lat: float) -> str:
    """Returns local UTM EPSG code (or polar/Albers fallback at extreme latitudes) for equal-area rasters."""
    if lat >= 84.0:
        return "EPSG:3413"   # NSIDC Sea Ice Polar Stereographic North
    if lat <= -80.0:
        return "EPSG:3031"   # Antarctic Polar Stereographic
    zone = int(math.floor((lon + 180.0) / 6.0)) + 1
    zone = max(1, min(60, zone))
    return f"EPSG:{32600 + zone if lat >= 0 else 32700 + zone}"


def compute_raster_pixel_area_m2(
    crs_str: str,
    transform_tuple: Sequence[float],
    height: int,
    width: int,
) -> float:
    """Computes mean ground pixel area (m²) using exact geodesic transform of the raster boundary."""
    src_crs = CRS.from_user_input(crs_str)
    # transform_tuple: Affine(a, b, c, d, e, f) as 6 numbers
    a, b, c, d, e, f = [float(v) for v in transform_tuple[:6]]
    x0, y0 = c, f
    x1, y1 = c + a * width + b * height, f + d * width + e * height
    corners_xy = [
        (c, f),
        (c + a * width, f + d * width),
        (x1, y1),
        (c + b * height, f + e * height),
    ]
    if not src_crs.is_geographic:
        tf = Transformer.from_crs(src_crs, "EPSG:4326", always_xy=True)
        ring = [tf.transform(x, y) for x, y in corners_xy]
    else:
        ring = corners_xy
    total_m2 = compute_geodesic_polygon_area_m2(ring)
    n_px = max(1, int(height) * int(width))
    return float(total_m2 / n_px)


def aoi_box_from_center(lon: float, lat: float, half_size_meters: float = 480.0) -> Tuple[float, float, float, float]:
    """Builds exact WGS84 bbox around (lon, lat) in metric ground radius via WGS84 inverse/fwd."""
    lon_w, _, _ = WGS84_GEOD.fwd(lon, lat, 270.0, half_size_meters)
    lon_e, _, _ = WGS84_GEOD.fwd(lon, lat, 90.0, half_size_meters)
    _, lat_s, _ = WGS84_GEOD.fwd(lon, lat, 180.0, half_size_meters)
    _, lat_n, _ = WGS84_GEOD.fwd(lon, lat, 0.0, half_size_meters)
    return (round(lon_w, 6), round(lat_s, 6), round(lon_e, 6), round(lat_n, 6))
