"""
ORBINEX — Official Python Google Earth Engine (GEE) Service Worker

Implements strictly optional, credential-gated Earth Engine operations over
Copernicus Sentinel-2 Surface Reflectance (`COPERNICUS/S2_SR_HARMONIZED`):
- Credentialed initialization (Service Account JSON or local interactive ADC)
- Graceful structured reporting when credentials or project ID are unavailable
- AOI & date-range Sentinel-2 filtering
- QA60 + SCL cloud & cloud-shadow masking
- Cloud-masked median composites
- True multispectral NDVI `(B8 - B4) / (B8 + B4)` and McFeeters NDWI `(B3 - B8) / (B3 + B8)`
- Multi-temporal before/after comparison & GeoTIFF download URL generation

No synthetic metrics, fake scenes, or fabricated accuracy scores are ever returned.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import sys
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

S2_SR_COLLECTION = "COPERNICUS/S2_SR_HARMONIZED"
NDVI_FORMULA = "(B8 - B4) / (B8 + B4)"
NDWI_MCFEETERS_FORMULA = "(B3 - B8) / (B3 + B8)"
SCL_MASK_CLASSES = (3, 8, 9, 10)  # Cloud shadow (3), medium/high cloud (8, 9), thin cirrus (10)


def compute_ndvi_array(b8: np.ndarray, b4: np.ndarray) -> np.ndarray:
    """Computes Sentinel-2 NDVI = (B8 - B4) / (B8 + B4), returning NaN where denominator is 0."""
    b8_f = np.asarray(b8, dtype=np.float64)
    b4_f = np.asarray(b4, dtype=np.float64)
    denom = b8_f + b4_f
    with np.errstate(divide="ignore", invalid="ignore"):
        out = np.where(np.abs(denom) > 1e-12, (b8_f - b4_f) / denom, np.nan)
    return out


def compute_mcfeeters_ndwi_array(b3: np.ndarray, b8: np.ndarray) -> np.ndarray:
    """Computes McFeeters NDWI = (B3 - B8) / (B3 + B8), returning NaN where denominator is 0."""
    b3_f = np.asarray(b3, dtype=np.float64)
    b8_f = np.asarray(b8, dtype=np.float64)
    denom = b3_f + b8_f
    with np.errstate(divide="ignore", invalid="ignore"):
        out = np.where(np.abs(denom) > 1e-12, (b3_f - b8_f) / denom, np.nan)
    return out


def is_s2_pixel_clear(qa60_val: int, scl_val: Optional[int] = None) -> bool:
    """Evaluates QA60 bits (10=opaque cloud, 11=cirrus) and SCL shadow/cloud classes."""
    cloud_bit = 1 << 10
    cirrus_bit = 1 << 11
    if (int(qa60_val) & cloud_bit) != 0 or (int(qa60_val) & cirrus_bit) != 0:
        return False
    if scl_val is not None and int(scl_val) in SCL_MASK_CLASSES:
        return False
    return True


def parse_service_account_key_data(raw_value: str) -> str:
    """Resolves GEE_PRIVATE_KEY_JSON from raw JSON, base64-encoded JSON, or a readable file path."""
    cleaned = raw_value.strip()
    if cleaned.startswith("{"):
        parsed = json.loads(cleaned)
        if "client_email" not in parsed and "private_key" not in parsed:
            raise ValueError("Service account JSON missing required key fields")
        return cleaned

    if os.path.isfile(cleaned):
        with open(cleaned, "r", encoding="utf-8") as f:
            content = f.read().strip()
        json.loads(content)
        return content

    try:
        decoded = base64.b64decode(cleaned, validate=True).decode("utf-8").strip()
        if decoded.startswith("{"):
            json.loads(decoded)
            return decoded
    except Exception as exc:
        raise ValueError(f"Unrecognized GEE_PRIVATE_KEY_JSON format: {exc}") from exc

    raise ValueError("GEE_PRIVATE_KEY_JSON is neither valid JSON, base64 JSON, nor a readable file path")


def get_config_status() -> Dict[str, Any]:
    """Checks Earth Engine library availability and environment configuration without raising."""
    try:
        import ee  # type: ignore
        ee_installed = True
        ee_version = getattr(ee, "__version__", "unknown")
    except Exception:
        ee_installed = False
        ee_version = None

    project_id = os.environ.get("GEE_PROJECT_ID", "").strip()
    sa_email = os.environ.get("GEE_SERVICE_ACCOUNT_EMAIL", "").strip()
    sa_key_present = bool(os.environ.get("GEE_PRIVATE_KEY_JSON", "").strip())
    adc_path = os.environ.get("GOOGLE_APPLICATION_CREDENTIALS", "").strip()
    interactive_enabled = os.environ.get("GEE_USE_INTERACTIVE_AUTH", "").strip().lower() in ("1", "true", "yes")

    default_creds_exists = os.path.exists(os.path.expanduser("~/.config/earthengine/credentials"))

    if sa_email and sa_key_present:
        auth_mode = "service_account_env"
    elif adc_path and os.path.exists(adc_path):
        auth_mode = "google_application_credentials"
    elif interactive_enabled or default_creds_exists:
        auth_mode = "interactive_local_credentials"
    else:
        auth_mode = "none"

    return {
        "ee_installed": ee_installed,
        "ee_version": ee_version,
        "project_id_configured": bool(project_id),
        "project_id": project_id if project_id else None,
        "service_account_configured": bool(sa_email and sa_key_present),
        "auth_mode": auth_mode,
        "ready_to_attempt_init": ee_installed and bool(project_id) and auth_mode != "none",
    }


def setup_requirements_list() -> List[str]:
    return [
        "1. Register a Google Cloud project for Earth Engine (https://code.earthengine.google.com/register) and enable the Earth Engine API.",
        "2. Set GEE_PROJECT_ID to your registered Google Cloud Project ID.",
        "3. For server/Render deployment: create a Service Account with Earth Engine Viewer/User permissions and set GEE_SERVICE_ACCOUNT_EMAIL + GEE_PRIVATE_KEY_JSON.",
        "4. For local interactive development only: run `earthengine authenticate` and set GEE_USE_INTERACTIVE_AUTH=true.",
    ]


def initialize_ee() -> Tuple[Optional[Any], Dict[str, Any]]:
    """Attempts to initialize official `ee` module safely. Never leaks private credentials."""
    cfg = get_config_status()
    if not cfg["ee_installed"]:
        return None, {
            "ok": False,
            "configured": False,
            "code": "EE_NOT_INSTALLED",
            "message": "Official `earthengine-api` Python package is not installed in this environment.",
            "config": cfg,
            "setup_requirements": setup_requirements_list(),
        }

    if not cfg["project_id_configured"]:
        return None, {
            "ok": False,
            "configured": False,
            "code": "GEE_NOT_CONFIGURED",
            "message": "GEE_PROJECT_ID is not set. Earth Engine requires an authorized Google Cloud project.",
            "config": cfg,
            "setup_requirements": setup_requirements_list(),
        }

    if cfg["auth_mode"] == "none":
        return None, {
            "ok": False,
            "configured": False,
            "code": "GEE_NOT_CONFIGURED",
            "message": "Earth Engine credentials are not configured (set GEE_SERVICE_ACCOUNT_EMAIL + GEE_PRIVATE_KEY_JSON or run local `earthengine authenticate`).",
            "config": cfg,
            "setup_requirements": setup_requirements_list(),
        }

    import ee  # type: ignore

    project_id = cfg["project_id"]
    try:
        if cfg["auth_mode"] == "service_account_env":
            email = os.environ["GEE_SERVICE_ACCOUNT_EMAIL"].strip()
            key_json = parse_service_account_key_data(os.environ["GEE_PRIVATE_KEY_JSON"])
            creds = ee.ServiceAccountCredentials(email=email, key_data=key_json)
            ee.Initialize(credentials=creds, project=project_id)
        else:
            ee.Initialize(project=project_id)
        return ee, {
            "ok": True,
            "configured": True,
            "code": "GEE_INITIALIZED",
            "message": "Google Earth Engine initialized cleanly.",
            "config": cfg,
        }
    except Exception as exc:
        return None, {
            "ok": False,
            "configured": True,
            "code": "GEE_AUTH_FAILED",
            "message": f"Google Earth Engine initialization/authentication failed: {type(exc).__name__}",
            "config": cfg,
            "setup_requirements": setup_requirements_list(),
        }


def _aoi_geometry(ee: Any, payload: Dict[str, Any]) -> Any:
    geojson = payload.get("geojson")
    if isinstance(geojson, dict) and geojson.get("type") == "Polygon":
        return ee.Geometry.Polygon(geojson["coordinates"])
    bbox = payload.get("bbox")
    if isinstance(bbox, list) and len(bbox) == 4:
        return ee.Geometry.Rectangle([float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])])
    raise ValueError("Missing valid geojson Polygon or bbox")


def _mask_s2_sr(ee: Any, image: Any) -> Any:
    qa = image.select("QA60")
    cloud_bit = 1 << 10
    cirrus_bit = 1 << 11
    qa_clear = qa.bitwiseAnd(cloud_bit).eq(0).And(qa.bitwiseAnd(cirrus_bit).eq(0))

    scl = image.select("SCL")
    scl_clear = (
        scl.neq(3)
        .And(scl.neq(8))
        .And(scl.neq(9))
        .And(scl.neq(10))
    )
    mask = qa_clear.And(scl_clear)
    scaled_optical = image.select(["B2", "B3", "B4", "B8", "B11", "B12"]).multiply(0.0001)
    return scaled_optical.updateMask(mask).copyProperties(image, ["system:time_start", "system:index", "CLOUDY_PIXEL_PERCENTAGE", "MGRS_TILE"])


def _filter_collection(ee: Any, geom: Any, start: str, end: str, max_cloud: float) -> Any:
    return (
        ee.ImageCollection(S2_SR_COLLECTION)
        .filterBounds(geom)
        .filterDate(start, end)
        .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", float(max_cloud)))
    )


def _extract_scene_records(collection: Any, limit: int = 20) -> List[Dict[str, Any]]:
    limited = collection.sort("system:time_start").limit(limit)
    info = limited.getInfo() or {}
    features = info.get("features") or []
    scenes: List[Dict[str, Any]] = []
    for feat in features:
        props = feat.get("properties") or {}
        ts_ms = props.get("system:time_start")
        iso_date = None
        if isinstance(ts_ms, (int, float)):
            import datetime
            iso_date = datetime.datetime.fromtimestamp(ts_ms / 1000.0, tz=datetime.timezone.utc).isoformat()
        scenes.append({
            "scene_id": feat.get("id") or props.get("system:index"),
            "system_index": props.get("system:index"),
            "datetime": iso_date,
            "cloud_cover_pct": props.get("CLOUDY_PIXEL_PERCENTAGE"),
            "mgrs_tile": props.get("MGRS_TILE"),
            "collection_id": S2_SR_COLLECTION,
        })
    return scenes


def _safe_geotiff_url(image: Any, geom: Any, bands: List[str], scale: int = 20) -> Optional[str]:
    try:
        return image.select(bands).clip(geom).getDownloadURL({
            "name": "orbinex_gee_export",
            "scale": scale,
            "region": geom,
            "format": "GEO_TIFF",
            "crs": "EPSG:4326",
        })
    except Exception:
        return None


def _tile_url_from_map_id(map_id_dict: Dict[str, Any]) -> Optional[str]:
    try:
        return map_id_dict["tile_fetcher"].url_format
    except Exception:
        return None


def action_health() -> Dict[str, Any]:
    ee, status = initialize_ee()
    if not ee:
        return status
    try:
        ping = ee.Number(1).getInfo()
        return {
            **status,
            "ok": ping == 1,
            "connected": ping == 1,
            "collection_supported": S2_SR_COLLECTION,
            "message": "Authenticated Google Earth Engine session verified.",
        }
    except Exception as exc:
        return {
            "ok": False,
            "configured": True,
            "code": "GEE_CONNECTION_ERROR",
            "message": f"Earth Engine API call failed: {type(exc).__name__}",
            "config": status.get("config"),
            "setup_requirements": setup_requirements_list(),
        }


def action_search(payload: Dict[str, Any]) -> Dict[str, Any]:
    ee, status = initialize_ee()
    if not ee:
        return status

    geom = _aoi_geometry(ee, payload)
    start = payload["startDate"]
    end = payload["endDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))

    col = _filter_collection(ee, geom, start, end, max_cloud)
    total_count = int(col.size().getInfo() or 0)
    scenes = _extract_scene_records(col, limit=int(payload.get("limit", 25))) if total_count > 0 else []

    return {
        "ok": True,
        "status": "success" if total_count > 0 else "empty",
        "total_scenes": total_count,
        "scenes": scenes,
        "provenance": {
            "collection_id": S2_SR_COLLECTION,
            "date_window": {"start": start, "end": end},
            "max_cloud_cover_pct": max_cloud,
            "crs": "EPSG:4326",
            "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
        },
    }


def action_composite(payload: Dict[str, Any]) -> Dict[str, Any]:
    ee, status = initialize_ee()
    if not ee:
        return status

    geom = _aoi_geometry(ee, payload)
    start = payload["startDate"]
    end = payload["endDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))

    raw_col = _filter_collection(ee, geom, start, end, max_cloud)
    scene_count = int(raw_col.size().getInfo() or 0)
    if scene_count == 0:
        return {
            "ok": False,
            "code": "NO_IMAGERY_FOUND",
            "message": f"No {S2_SR_COLLECTION} scenes matched AOI between {start} and {end} with cloud <= {max_cloud}%.",
        }

    scenes = _extract_scene_records(raw_col, limit=25)
    masked_col = raw_col.map(lambda img: _mask_s2_sr(ee, img))
    composite = masked_col.median().clip(geom)

    rgb_tile_url = _tile_url_from_map_id(composite.getMapId({"bands": ["B4", "B3", "B2"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
    geotiff_url = _safe_geotiff_url(composite, geom, ["B4", "B3", "B2", "B8"], scale=20)

    return {
        "ok": True,
        "status": "success",
        "scene_count": scene_count,
        "scenes": scenes,
        "layers": {
            "rgb_composite": {
                "tile_url": rgb_tile_url,
                "bands": ["B4", "B3", "B2"],
                "vis": {"min": 0.02, "max": 0.30, "gamma": 1.1},
            },
        },
        "exports": {
            "geotiff_url": geotiff_url,
            "format": "GEO_TIFF",
            "scale_meters": 20,
        },
        "provenance": {
            "collection_id": S2_SR_COLLECTION,
            "composite_method": "median",
            "cloud_mask": "QA60 (bits 10,11) + SCL classes (3,8,9,10)",
            "date_window": {"start": start, "end": end},
            "max_cloud_cover_pct": max_cloud,
            "scene_dates": [s["datetime"] for s in scenes if s.get("datetime")],
            "crs": "EPSG:4326",
            "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
        },
    }


def action_indices(payload: Dict[str, Any]) -> Dict[str, Any]:
    ee, status = initialize_ee()
    if not ee:
        return status

    geom = _aoi_geometry(ee, payload)
    start = payload["startDate"]
    end = payload["endDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))

    raw_col = _filter_collection(ee, geom, start, end, max_cloud)
    scene_count = int(raw_col.size().getInfo() or 0)
    if scene_count == 0:
        return {
            "ok": False,
            "code": "NO_IMAGERY_FOUND",
            "message": f"No {S2_SR_COLLECTION} scenes available to compute NDVI/NDWI between {start} and {end}.",
        }

    scenes = _extract_scene_records(raw_col, limit=25)
    composite = raw_col.map(lambda img: _mask_s2_sr(ee, img)).median().clip(geom)
    ndvi = composite.normalizedDifference(["B8", "B4"]).rename("NDVI")
    ndwi = composite.normalizedDifference(["B3", "B8"]).rename("NDWI")
    stacked = composite.addBands([ndvi, ndwi])

    stats = stacked.select(["NDVI", "NDWI"]).reduceRegion(
        reducer=ee.Reducer.mean().combine(ee.Reducer.minMax(), "", True),
        geometry=geom,
        scale=20,
        maxPixels=int(1e8),
        bestEffort=True,
    ).getInfo() or {}

    if stats.get("NDVI_mean") is None or stats.get("NDWI_mean") is None:
        return {
            "ok": False,
            "code": "NO_VALID_PIXELS",
            "message": "All pixels in the AOI were masked by clouds/nodata after filtering.",
        }

    rgb_tile = _tile_url_from_map_id(composite.getMapId({"bands": ["B4", "B3", "B2"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
    ndvi_tile = _tile_url_from_map_id(ndvi.getMapId({"min": -0.2, "max": 0.8, "palette": ["#8b4513", "#facc15", "#22c55e", "#065f46"]}))
    ndwi_tile = _tile_url_from_map_id(ndwi.getMapId({"min": -0.5, "max": 0.5, "palette": ["#a16207", "#e5e7eb", "#38bdf8", "#1d4ed8"]}))
    geotiff_url = _safe_geotiff_url(stacked, geom, ["NDVI", "NDWI"], scale=20)

    return {
        "ok": True,
        "status": "success",
        "scene_count": scene_count,
        "scenes": scenes,
        "metrics": {
            "ndvi": {
                "formula": NDVI_FORMULA,
                "bands": ["B8", "B4"],
                "mean": round(float(stats["NDVI_mean"]), 4),
                "min": round(float(stats["NDVI_min"]), 4) if stats.get("NDVI_min") is not None else None,
                "max": round(float(stats["NDVI_max"]), 4) if stats.get("NDVI_max") is not None else None,
            },
            "ndwi": {
                "formula": NDWI_MCFEETERS_FORMULA,
                "bands": ["B3", "B8"],
                "mean": round(float(stats["NDWI_mean"]), 4),
                "min": round(float(stats["NDWI_min"]), 4) if stats.get("NDWI_min") is not None else None,
                "max": round(float(stats["NDWI_max"]), 4) if stats.get("NDWI_max") is not None else None,
            },
        },
        "layers": {
            "rgb_composite": {"tile_url": rgb_tile},
            "ndvi": {"tile_url": ndvi_tile},
            "ndwi": {"tile_url": ndwi_tile},
        },
        "exports": {
            "geotiff_url": geotiff_url,
            "bands": ["NDVI", "NDWI"],
            "scale_meters": 20,
            "format": "GEO_TIFF",
        },
        "provenance": {
            "collection_id": S2_SR_COLLECTION,
            "composite_method": "median",
            "cloud_mask": "QA60 (bits 10,11) + SCL classes (3,8,9,10)",
            "scale_meters": 20,
            "date_window": {"start": start, "end": end},
            "scene_dates": [s["datetime"] for s in scenes if s.get("datetime")],
            "crs": "EPSG:4326",
            "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
        },
    }


def action_change(payload: Dict[str, Any]) -> Dict[str, Any]:
    ee, status = initialize_ee()
    if not ee:
        return status

    geom = _aoi_geometry(ee, payload)
    b_start = payload["beforeStartDate"]
    b_end = payload["beforeEndDate"]
    a_start = payload["afterStartDate"]
    a_end = payload["afterEndDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))

    b_raw = _filter_collection(ee, geom, b_start, b_end, max_cloud)
    a_raw = _filter_collection(ee, geom, a_start, a_end, max_cloud)
    b_count = int(b_raw.size().getInfo() or 0)
    a_count = int(a_raw.size().getInfo() or 0)

    if b_count == 0 or a_count == 0:
        return {
            "ok": False,
            "code": "NO_IMAGERY_FOUND",
            "message": f"Missing valid Sentinel-2 imagery for comparison window (before scenes: {b_count}, after scenes: {a_count}).",
        }

    b_scenes = _extract_scene_records(b_raw, limit=20)
    a_scenes = _extract_scene_records(a_raw, limit=20)

    b_comp = b_raw.map(lambda img: _mask_s2_sr(ee, img)).median().clip(geom)
    a_comp = a_raw.map(lambda img: _mask_s2_sr(ee, img)).median().clip(geom)

    b_ndvi = b_comp.normalizedDifference(["B8", "B4"]).rename("before_NDVI")
    a_ndvi = a_comp.normalizedDifference(["B8", "B4"]).rename("after_NDVI")
    d_ndvi = a_ndvi.subtract(b_ndvi).rename("dNDVI")

    b_ndwi = b_comp.normalizedDifference(["B3", "B8"]).rename("before_NDWI")
    a_ndwi = a_comp.normalizedDifference(["B3", "B8"]).rename("after_NDWI")
    d_ndwi = a_ndwi.subtract(b_ndwi).rename("dNDWI")

    veg_loss_mask = d_ndvi.lt(-0.15).rename("veg_loss_mask")
    veg_gain_mask = d_ndvi.gt(0.15).rename("veg_gain_mask")
    water_gain_mask = d_ndwi.gt(0.15).rename("water_gain_mask")
    water_loss_mask = d_ndwi.lt(-0.15).rename("water_loss_mask")

    stack = ee.Image.cat([b_ndvi, a_ndvi, d_ndvi, b_ndwi, a_ndwi, d_ndwi, veg_loss_mask, veg_gain_mask, water_gain_mask, water_loss_mask])
    stats = stack.reduceRegion(
        reducer=ee.Reducer.mean(),
        geometry=geom,
        scale=20,
        maxPixels=int(1e8),
        bestEffort=True,
    ).getInfo() or {}

    if stats.get("dNDVI") is None:
        return {
            "ok": False,
            "code": "NO_VALID_OVERLAP",
            "message": "Before and after composites have no overlapping cloud-free pixels in this AOI.",
        }

    before_rgb_tile = _tile_url_from_map_id(b_comp.getMapId({"bands": ["B4", "B3", "B2"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
    after_rgb_tile = _tile_url_from_map_id(a_comp.getMapId({"bands": ["B4", "B3", "B2"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
    dndvi_tile = _tile_url_from_map_id(d_ndvi.getMapId({"min": -0.4, "max": 0.4, "palette": ["#dc2626", "#f8fafc", "#16a34a"]}))
    dndwi_tile = _tile_url_from_map_id(d_ndwi.getMapId({"min": -0.4, "max": 0.4, "palette": ["#d97706", "#f8fafc", "#0284c7"]}))
    geotiff_url = _safe_geotiff_url(ee.Image.cat([d_ndvi, d_ndwi]), geom, ["dNDVI", "dNDWI"], scale=20)

    return {
        "ok": True,
        "status": "success",
        "before_scene_count": b_count,
        "after_scene_count": a_count,
        "before_scenes": b_scenes,
        "after_scenes": a_scenes,
        "comparison": {
            "before_ndvi_mean": round(float(stats["before_NDVI"]), 4) if stats.get("before_NDVI") is not None else None,
            "after_ndvi_mean": round(float(stats["after_NDVI"]), 4) if stats.get("after_NDVI") is not None else None,
            "dndvi_mean": round(float(stats["dNDVI"]), 4) if stats.get("dNDVI") is not None else None,
            "before_ndwi_mean": round(float(stats["before_NDWI"]), 4) if stats.get("before_NDWI") is not None else None,
            "after_ndwi_mean": round(float(stats["after_NDWI"]), 4) if stats.get("after_NDWI") is not None else None,
            "dndwi_mean": round(float(stats["dNDWI"]), 4) if stats.get("dNDWI") is not None else None,
            "veg_loss_pct": round(float(stats.get("veg_loss_mask", 0.0)) * 100.0, 2),
            "veg_gain_pct": round(float(stats.get("veg_gain_mask", 0.0)) * 100.0, 2),
            "water_gain_pct": round(float(stats.get("water_gain_mask", 0.0)) * 100.0, 2),
            "water_loss_pct": round(float(stats.get("water_loss_mask", 0.0)) * 100.0, 2),
            "threshold_delta": 0.15,
        },
        "layers": {
            "before_rgb": {"tile_url": before_rgb_tile},
            "after_rgb": {"tile_url": after_rgb_tile},
            "dndvi": {"tile_url": dndvi_tile},
            "dndwi": {"tile_url": dndwi_tile},
        },
        "exports": {
            "geotiff_url": geotiff_url,
            "bands": ["dNDVI", "dNDWI"],
            "scale_meters": 20,
            "format": "GEO_TIFF",
        },
        "provenance": {
            "collection_id": S2_SR_COLLECTION,
            "cloud_mask": "QA60 (bits 10,11) + SCL classes (3,8,9,10)",
            "ndvi_formula": NDVI_FORMULA,
            "ndwi_formula": NDWI_MCFEETERS_FORMULA,
            "before_window": {"start": b_start, "end": b_end},
            "after_window": {"start": a_start, "end": a_end},
            "crs": "EPSG:4326",
            "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
        },
    }


def main():
    parser = argparse.ArgumentParser(description="ORBINEX Google Earth Engine Service Worker")
    parser.add_argument("--action", required=True, choices=["health", "search", "composite", "indices", "change"])
    parser.add_argument("--input-json", required=False, help="Path to JSON payload for action parameters")
    args = parser.parse_args()

    payload: Dict[str, Any] = {}
    if args.input_json:
        with open(args.input_json, "r", encoding="utf-8") as f:
            payload = json.load(f)

    if args.action == "health":
        out = action_health()
    elif args.action == "search":
        out = action_search(payload)
    elif args.action == "composite":
        out = action_composite(payload)
    elif args.action == "indices":
        out = action_indices(payload)
    elif args.action == "change":
        out = action_change(payload)
    else:
        out = {"ok": False, "code": "INVALID_ACTION", "message": f"Unsupported action: {args.action}"}

    print(json.dumps(out))


if __name__ == "__main__":
    main()
