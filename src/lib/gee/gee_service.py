"""
ORBINEX — Official Python Google Earth Engine (GEE) Multi-Sensor Service Worker

Implements strictly optional, credential-gated Earth Engine operations across:
- Sentinel-2 Surface Reflectance (`COPERNICUS/S2_SR_HARMONIZED`) — 10m/20m optical + QA60/SCL cloud masking
- Sentinel-1 SAR GRD (`COPERNICUS/S1_GRD`) — 10m C-band VV/VH IW radar + orbit direction metadata
- Landsat 8/9 Collection 2 Level-2 (`LANDSAT/LC09/C02/T1_L2` + `LC08`) — 30m optical + QA_PIXEL masking

No synthetic imagery, fake scene IDs, or fabricated change/accuracy metrics are ever returned.
"""

from __future__ import annotations

import argparse
import base64
import datetime
import json
import os
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

S2_SR_COLLECTION = "COPERNICUS/S2_SR_HARMONIZED"
S1_GRD_COLLECTION = "COPERNICUS/S1_GRD"
L9_SR_COLLECTION = "LANDSAT/LC09/C02/T1_L2"
L8_SR_COLLECTION = "LANDSAT/LC08/C02/T1_L2"

NDVI_FORMULA = "(NIR - RED) / (NIR + RED)"
NDWI_MCFEETERS_FORMULA = "(GREEN - NIR) / (GREEN + NIR)"
MNDWI_XU_FORMULA = "(GREEN - SWIR1) / (GREEN + SWIR1)"
SCL_MASK_CLASSES = (3, 8, 9, 10)  # Cloud shadow (3), medium/high cloud (8, 9), thin cirrus (10)

SENSOR_SPECS: Dict[str, Dict[str, Any]] = {
    "sentinel-2": {
        "provider": "sentinel-2",
        "collection_id": S2_SR_COLLECTION,
        "modality": "Optical Surface Reflectance",
        "native_resolution_m": 10,
        "swir_resolution_m": 20,
        "bands": {"BLUE": "B2", "GREEN": "B3", "RED": "B4", "NIR": "B8", "SWIR1": "B11", "SWIR2": "B12"},
        "supports_optical_indices": True,
        "supports_cloud_filter": True,
    },
    "sentinel-1": {
        "provider": "sentinel-1",
        "collection_id": S1_GRD_COLLECTION,
        "modality": "C-Band SAR Backscatter (dB)",
        "native_resolution_m": 10,
        "polarizations": ["VV", "VH"],
        "supports_optical_indices": False,
        "supports_cloud_filter": False,
    },
    "landsat": {
        "provider": "landsat",
        "collection_id": f"{L9_SR_COLLECTION} + {L8_SR_COLLECTION}",
        "modality": "Optical Surface Reflectance (Collection 2 L2)",
        "native_resolution_m": 30,
        "bands": {"BLUE": "SR_B2", "GREEN": "SR_B3", "RED": "SR_B4", "NIR": "SR_B5", "SWIR1": "SR_B6", "SWIR2": "SR_B7"},
        "supports_optical_indices": True,
        "supports_cloud_filter": True,
    },
}


def get_sensor_spec(provider: Optional[str]) -> Dict[str, Any]:
    key = (provider or "sentinel-2").strip().lower()
    if key not in SENSOR_SPECS:
        raise ValueError(f"Unsupported GEE provider '{provider}'. Supported: {', '.join(SENSOR_SPECS.keys())}")
    return SENSOR_SPECS[key]


def compute_ndvi_array(nir: np.ndarray, red: np.ndarray) -> np.ndarray:
    """Computes NDVI = (NIR - RED) / (NIR + RED), returning NaN where denominator is 0."""
    nir_f = np.asarray(nir, dtype=np.float64)
    red_f = np.asarray(red, dtype=np.float64)
    denom = nir_f + red_f
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(np.abs(denom) > 1e-12, (nir_f - red_f) / denom, np.nan)


def compute_mcfeeters_ndwi_array(green: np.ndarray, nir: np.ndarray) -> np.ndarray:
    """Computes McFeeters NDWI = (GREEN - NIR) / (GREEN + NIR), returning NaN where denominator is 0."""
    green_f = np.asarray(green, dtype=np.float64)
    nir_f = np.asarray(nir, dtype=np.float64)
    denom = green_f + nir_f
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(np.abs(denom) > 1e-12, (green_f - nir_f) / denom, np.nan)


def compute_mndwi_array(green: np.ndarray, swir1: np.ndarray) -> np.ndarray:
    """Computes Xu (2006) MNDWI = (GREEN - SWIR1) / (GREEN + SWIR1), returning NaN where denominator is 0."""
    green_f = np.asarray(green, dtype=np.float64)
    swir_f = np.asarray(swir1, dtype=np.float64)
    denom = green_f + swir_f
    with np.errstate(divide="ignore", invalid="ignore"):
        return np.where(np.abs(denom) > 1e-12, (green_f - swir_f) / denom, np.nan)


def is_s2_pixel_clear(qa60_val: int, scl_val: Optional[int] = None) -> bool:
    """Evaluates Sentinel-2 QA60 bits (10=opaque cloud, 11=cirrus) and SCL shadow/cloud classes."""
    if (int(qa60_val) & (1 << 10)) != 0 or (int(qa60_val) & (1 << 11)) != 0:
        return False
    if scl_val is not None and int(scl_val) in SCL_MASK_CLASSES:
        return False
    return True


def is_landsat_pixel_clear(qa_pixel_val: int) -> bool:
    """Evaluates Landsat C2 QA_PIXEL bits (3=cloud, 4=cloud shadow)."""
    return (int(qa_pixel_val) & (1 << 3)) == 0 and (int(qa_pixel_val) & (1 << 4)) == 0


def compute_valid_overlap_pct(
    before_valid_mask: np.ndarray,
    after_valid_mask: np.ndarray,
    aoi_mask: Optional[np.ndarray] = None,
) -> float:
    """Computes percentage of AOI pixels with valid (non-cloud, non-nodata) overlap across both windows."""
    b = np.asarray(before_valid_mask, dtype=bool)
    a = np.asarray(after_valid_mask, dtype=bool)
    if b.shape != a.shape:
        raise ValueError("Before and after validity masks must have identical shapes")
    if aoi_mask is not None:
        aoi = np.asarray(aoi_mask, dtype=bool)
        if aoi.shape != b.shape:
            raise ValueError("AOI mask must match validity mask shape")
        total = int(np.count_nonzero(aoi))
        if total == 0:
            return 0.0
        overlap = int(np.count_nonzero(b & a & aoi))
    else:
        total = int(b.size)
        if total == 0:
            return 0.0
        overlap = int(np.count_nonzero(b & a))
    return round((overlap / total) * 100.0, 2)


def build_geotiff_download_params(geom: Any, scale: int = 20) -> Dict[str, Any]:
    """Builds supported Earth Engine getDownloadURL parameters for multi-band GeoTIFF (non-COG)."""
    return {
        "name": "orbinex_gee_export",
        "scale": int(scale),
        "region": geom,
        "format": "GEO_TIFF",
        "crs": "EPSG:4326",
        "filePerBand": False,
    }


def parse_service_account_key_data(raw_value: str) -> str:
    """Resolves private key JSON from raw JSON string, base64-encoded JSON, or a file path."""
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
        raise ValueError(f"Unrecognized GEE private key format: {exc}") from exc

    raise ValueError("GEE private key is neither valid JSON, base64 JSON, nor a readable file path")


def _get_service_account_email() -> str:
    return (os.environ.get("GEE_SERVICE_ACCOUNT_EMAIL") or os.environ.get("GEE_SERVICE_ACCOUNT") or "").strip()


def _get_private_key_raw() -> str:
    return (os.environ.get("GEE_PRIVATE_KEY_JSON") or os.environ.get("GEE_PRIVATE_KEY") or "").strip()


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
    sa_email = _get_service_account_email()
    sa_key_present = bool(_get_private_key_raw())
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
        "supported_sensors": list(SENSOR_SPECS.keys()),
        "ready_to_attempt_init": ee_installed and bool(project_id) and auth_mode != "none",
    }


def setup_requirements_list() -> List[str]:
    return [
        "1. Register a Google Cloud project for Earth Engine (https://code.earthengine.google.com/register) and enable the Earth Engine API.",
        "2. Set GEE_PROJECT_ID to your registered Google Cloud Project ID.",
        "3. For server/Render deployment: configure GEE_SERVICE_ACCOUNT (or GEE_SERVICE_ACCOUNT_EMAIL) and GEE_PRIVATE_KEY (or GEE_PRIVATE_KEY_JSON).",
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
            "message": "Earth Engine credentials are not configured (set GEE_SERVICE_ACCOUNT + GEE_PRIVATE_KEY or run local `earthengine authenticate`).",
            "config": cfg,
            "setup_requirements": setup_requirements_list(),
        }

    import ee  # type: ignore

    project_id = cfg["project_id"]
    try:
        if cfg["auth_mode"] == "service_account_env":
            email = _get_service_account_email()
            key_json = parse_service_account_key_data(_get_private_key_raw())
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
    qa_clear = qa.bitwiseAnd(1 << 10).eq(0).And(qa.bitwiseAnd(1 << 11).eq(0))
    scl = image.select("SCL")
    scl_clear = scl.neq(3).And(scl.neq(8)).And(scl.neq(9)).And(scl.neq(10))
    scaled = image.select(["B2", "B3", "B4", "B8", "B11", "B12"], ["BLUE", "GREEN", "RED", "NIR", "SWIR1", "SWIR2"]).multiply(0.0001)
    return scaled.updateMask(qa_clear.And(scl_clear)).copyProperties(image, ["system:time_start", "system:index", "CLOUDY_PIXEL_PERCENTAGE", "MGRS_TILE"])


def _mask_landsat_sr(ee: Any, image: Any) -> Any:
    qa = image.select("QA_PIXEL")
    clear = qa.bitwiseAnd(1 << 3).eq(0).And(qa.bitwiseAnd(1 << 4).eq(0))
    scaled = (
        image.select(["SR_B2", "SR_B3", "SR_B4", "SR_B5", "SR_B6", "SR_B7"], ["BLUE", "GREEN", "RED", "NIR", "SWIR1", "SWIR2"])
        .multiply(0.0000275)
        .add(-0.2)
    )
    valid_range = scaled.gte(0.0).And(scaled.lte(1.0)).reduce(ee.Reducer.allNonZero())
    return scaled.updateMask(clear.And(valid_range)).copyProperties(image, ["system:time_start", "system:index", "CLOUD_COVER", "WRS_PATH", "WRS_ROW"])


def _build_collection(ee: Any, provider: str, geom: Any, start: str, end: str, max_cloud: float, orbit_pass: Optional[str] = None) -> Tuple[Any, Dict[str, Any]]:
    spec = get_sensor_spec(provider)
    if spec["provider"] == "sentinel-2":
        col = (
            ee.ImageCollection(S2_SR_COLLECTION)
            .filterBounds(geom)
            .filterDate(start, end)
            .filter(ee.Filter.lte("CLOUDY_PIXEL_PERCENTAGE", float(max_cloud)))
        )
        return col, spec
    if spec["provider"] == "sentinel-1":
        col = (
            ee.ImageCollection(S1_GRD_COLLECTION)
            .filterBounds(geom)
            .filterDate(start, end)
            .filter(ee.Filter.eq("instrumentMode", "IW"))
            .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VV"))
            .filter(ee.Filter.listContains("transmitterReceiverPolarisation", "VH"))
        )
        if orbit_pass in ("ASCENDING", "DESCENDING"):
            col = col.filter(ee.Filter.eq("orbitProperties_pass", orbit_pass))
        return col, spec
    # landsat C2 L2
    l9 = ee.ImageCollection(L9_SR_COLLECTION)
    l8 = ee.ImageCollection(L8_SR_COLLECTION)
    col = (
        l9.merge(l8)
        .filterBounds(geom)
        .filterDate(start, end)
        .filter(ee.Filter.lte("CLOUD_COVER", float(max_cloud)))
    )
    return col, spec


def _preprocess_composite(ee: Any, provider: str, raw_col: Any, geom: Any) -> Any:
    if provider == "sentinel-2":
        return raw_col.map(lambda img: _mask_s2_sr(ee, img)).median().clip(geom)
    if provider == "landsat":
        return raw_col.map(lambda img: _mask_landsat_sr(ee, img)).median().clip(geom)
    return raw_col.select(["VV", "VH"]).median().clip(geom)


def _extract_scene_records(collection: Any, provider: str, limit: int = 25) -> List[Dict[str, Any]]:
    limited = collection.sort("system:time_start").limit(limit)
    info = limited.getInfo() or {}
    features = info.get("features") or []
    spec = get_sensor_spec(provider)
    scenes: List[Dict[str, Any]] = []
    for feat in features:
        props = feat.get("properties") or {}
        ts_ms = props.get("system:time_start")
        iso_date = None
        if isinstance(ts_ms, (int, float)):
            iso_date = datetime.datetime.fromtimestamp(ts_ms / 1000.0, tz=datetime.timezone.utc).isoformat()
        cloud_pct = props.get("CLOUDY_PIXEL_PERCENTAGE") if provider == "sentinel-2" else props.get("CLOUD_COVER")
        scenes.append({
            "scene_id": feat.get("id") or props.get("system:index"),
            "system_index": props.get("system:index"),
            "provider": provider,
            "modality": spec["modality"],
            "datetime": iso_date,
            "cloud_cover_pct": cloud_pct,
            "mgrs_tile": props.get("MGRS_TILE"),
            "orbit_pass": props.get("orbitProperties_pass"),
            "polarizations": props.get("transmitterReceiverPolarisation"),
            "wrs_path": props.get("WRS_PATH"),
            "wrs_row": props.get("WRS_ROW"),
            "collection_id": spec["collection_id"],
        })
    return scenes


def _safe_geotiff_url(image: Any, geom: Any, bands: List[str], scale: int = 20) -> Optional[str]:
    """Requests a homogeneous float32 multi-band GeoTIFF download URL via getDownloadURL."""
    try:
        params = build_geotiff_download_params(geom=geom, scale=scale)
        return image.select(bands).toFloat().clip(geom).getDownloadURL(params)
    except Exception:
        return None


def _tile_url_from_map_id(map_id_dict: Dict[str, Any]) -> Optional[str]:
    try:
        return map_id_dict["tile_fetcher"].url_format
    except Exception:
        return None


def _extract_change_vectors(ee: Any, mask_img: Any, geom: Any, scale: int, max_features: int = 120) -> List[Dict[str, Any]]:
    try:
        vectors = mask_img.selfMask().reduceToVectors(
            geometry=geom,
            scale=max(30, scale),
            geometryType="polygon",
            eightConnected=False,
            maxPixels=int(1e7),
            bestEffort=True,
        ).limit(max_features)
        info = vectors.getInfo() or {}
        return info.get("features") or []
    except Exception:
        return []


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
            "supported_sensors": list(SENSOR_SPECS.keys()),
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

    provider = str(payload.get("provider", "sentinel-2")).lower()
    geom = _aoi_geometry(ee, payload)
    start = payload["startDate"]
    end = payload["endDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))

    col, spec = _build_collection(ee, provider, geom, start, end, max_cloud, payload.get("orbitPass"))
    total_count = int(col.size().getInfo() or 0)
    scenes = _extract_scene_records(col, provider, limit=int(payload.get("limit", 25))) if total_count > 0 else []

    return {
        "ok": True,
        "status": "success" if total_count > 0 else "empty",
        "provider": provider,
        "total_scenes": total_count,
        "scenes": scenes,
        "provenance": {
            "collection_id": spec["collection_id"],
            "modality": spec["modality"],
            "native_resolution_m": spec["native_resolution_m"],
            "date_window": {"start": start, "end": end},
            "max_cloud_cover_pct": max_cloud if spec["supports_cloud_filter"] else None,
            "crs": "EPSG:4326",
            "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
        },
    }


def action_composite(payload: Dict[str, Any]) -> Dict[str, Any]:
    ee, status = initialize_ee()
    if not ee:
        return status

    provider = str(payload.get("provider", "sentinel-2")).lower()
    geom = _aoi_geometry(ee, payload)
    start = payload["startDate"]
    end = payload["endDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))

    raw_col, spec = _build_collection(ee, provider, geom, start, end, max_cloud, payload.get("orbitPass"))
    scene_count = int(raw_col.size().getInfo() or 0)
    if scene_count == 0:
        return {
            "ok": False,
            "code": "NO_IMAGERY_FOUND",
            "message": f"No {spec['collection_id']} scenes matched AOI between {start} and {end}.",
        }

    scenes = _extract_scene_records(raw_col, provider, limit=25)
    composite = _preprocess_composite(ee, provider, raw_col, geom)

    if provider == "sentinel-1":
        tile_url = _tile_url_from_map_id(composite.select("VV").getMapId({"min": -25, "max": 0, "palette": ["#0f172a", "#38bdf8", "#f8fafc"]}))
        scale = 20
        export_bands = ["VV", "VH"]
        layer_key = "sentinel1_sar"
    else:
        tile_url = _tile_url_from_map_id(composite.getMapId({"bands": ["RED", "GREEN", "BLUE"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
        scale = 30 if provider == "landsat" else 20
        export_bands = ["RED", "GREEN", "BLUE", "NIR", "SWIR1"]
        layer_key = "landsat_composite" if provider == "landsat" else "rgb_composite"

    geotiff_url = _safe_geotiff_url(composite, geom, export_bands, scale=scale)

    return {
        "ok": True,
        "status": "success",
        "provider": provider,
        "scene_count": scene_count,
        "scenes": scenes,
        "layers": {
            layer_key: {
                "tile_url": tile_url,
                "bands": export_bands,
            },
        },
        "exports": {
            "geotiff_url": geotiff_url,
            "format": "GEO_TIFF",
            "cloud_optimized": False,
            "scale_meters": scale,
        },
        "provenance": {
            "collection_id": spec["collection_id"],
            "modality": spec["modality"],
            "composite_method": "median",
            "cloud_mask": "QA60 + SCL (3,8,9,10)" if provider == "sentinel-2" else ("QA_PIXEL (bits 3,4)" if provider == "landsat" else "C-band SAR IW VV/VH (all-weather)"),
            "scale_meters": scale,
            "date_window": {"start": start, "end": end},
            "scene_dates": [s["datetime"] for s in scenes if s.get("datetime")],
            "crs": "EPSG:4326",
            "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
        },
    }


def action_indices(payload: Dict[str, Any]) -> Dict[str, Any]:
    ee, status = initialize_ee()
    if not ee:
        return status

    provider = str(payload.get("provider", "sentinel-2")).lower()
    spec = get_sensor_spec(provider)
    if not spec["supports_optical_indices"]:
        return {
            "ok": False,
            "code": "UNSUPPORTED_SENSOR_FOR_OPTICAL_INDICES",
            "message": f"Provider '{provider}' ({spec['modality']}) does not contain optical NIR/RED/SWIR bands for NDVI/NDWI/MNDWI.",
        }

    geom = _aoi_geometry(ee, payload)
    start = payload["startDate"]
    end = payload["endDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))
    scale = 30 if provider == "landsat" else 20

    raw_col, _ = _build_collection(ee, provider, geom, start, end, max_cloud)
    scene_count = int(raw_col.size().getInfo() or 0)
    if scene_count == 0:
        return {
            "ok": False,
            "code": "NO_IMAGERY_FOUND",
            "message": f"No {spec['collection_id']} scenes available to compute NDVI/NDWI/MNDWI between {start} and {end}.",
        }

    scenes = _extract_scene_records(raw_col, provider, limit=25)
    composite = _preprocess_composite(ee, provider, raw_col, geom)

    ndvi = composite.normalizedDifference(["NIR", "RED"]).rename("NDVI")
    ndwi = composite.normalizedDifference(["GREEN", "NIR"]).rename("NDWI")
    mndwi = composite.normalizedDifference(["GREEN", "SWIR1"]).rename("MNDWI")

    # Documented non-AI heuristic threshold masks
    water_mask = mndwi.gt(0.0).rename("water_mask")
    veg_mask = ndvi.gt(0.25).And(mndwi.lte(0.0)).rename("veg_mask")
    bare_built_candidate = ndvi.lte(0.20).And(mndwi.lte(0.0)).rename("bare_built_candidate")

    stacked = composite.addBands([ndvi, ndwi, mndwi, water_mask, veg_mask, bare_built_candidate])

    stats = stacked.select(["NDVI", "NDWI", "MNDWI"]).reduceRegion(
        reducer=ee.Reducer.mean().combine(ee.Reducer.minMax(), "", True),
        geometry=geom,
        scale=scale,
        maxPixels=int(1e8),
        bestEffort=True,
    ).getInfo() or {}

    class_fracs = stacked.select(["water_mask", "veg_mask", "bare_built_candidate"]).reduceRegion(
        reducer=ee.Reducer.mean(),
        geometry=geom,
        scale=scale,
        maxPixels=int(1e8),
        bestEffort=True,
    ).getInfo() or {}

    if stats.get("NDVI_mean") is None:
        return {
            "ok": False,
            "code": "NO_VALID_PIXELS",
            "message": "All pixels in the AOI were masked by clouds/nodata after filtering.",
        }

    rgb_tile = _tile_url_from_map_id(composite.getMapId({"bands": ["RED", "GREEN", "BLUE"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
    ndvi_tile = _tile_url_from_map_id(ndvi.getMapId({"min": -0.2, "max": 0.8, "palette": ["#8b4513", "#facc15", "#22c55e", "#065f46"]}))
    ndwi_tile = _tile_url_from_map_id(ndwi.getMapId({"min": -0.5, "max": 0.5, "palette": ["#a16207", "#e5e7eb", "#38bdf8", "#1d4ed8"]}))
    mndwi_tile = _tile_url_from_map_id(mndwi.getMapId({"min": -0.5, "max": 0.6, "palette": ["#92400e", "#cbd5e1", "#06b6d4", "#1e3a8a"]}))
    built_tile = _tile_url_from_map_id(bare_built_candidate.selfMask().getMapId({"palette": ["#f59e0b"]}))
    geotiff_url = _safe_geotiff_url(stacked, geom, ["NDVI", "NDWI", "MNDWI"], scale=scale)

    return {
        "ok": True,
        "status": "success",
        "provider": provider,
        "scene_count": scene_count,
        "scenes": scenes,
        "metrics": {
            "ndvi": {
                "formula": NDVI_FORMULA,
                "bands": [spec["bands"]["NIR"], spec["bands"]["RED"]],
                "mean": round(float(stats["NDVI_mean"]), 4),
                "min": round(float(stats["NDVI_min"]), 4) if stats.get("NDVI_min") is not None else None,
                "max": round(float(stats["NDVI_max"]), 4) if stats.get("NDVI_max") is not None else None,
            },
            "ndwi": {
                "formula": NDWI_MCFEETERS_FORMULA,
                "bands": [spec["bands"]["GREEN"], spec["bands"]["NIR"]],
                "mean": round(float(stats["NDWI_mean"]), 4),
                "min": round(float(stats["NDWI_min"]), 4) if stats.get("NDWI_min") is not None else None,
                "max": round(float(stats["NDWI_max"]), 4) if stats.get("NDWI_max") is not None else None,
            },
            "mndwi": {
                "formula": MNDWI_XU_FORMULA,
                "bands": [spec["bands"]["GREEN"], spec["bands"]["SWIR1"]],
                "mean": round(float(stats["MNDWI_mean"]), 4) if stats.get("MNDWI_mean") is not None else None,
                "min": round(float(stats["MNDWI_min"]), 4) if stats.get("MNDWI_min") is not None else None,
                "max": round(float(stats["MNDWI_max"]), 4) if stats.get("MNDWI_max") is not None else None,
            },
            "land_cover_heuristic": {
                "vegetation_pct": round(float(class_fracs.get("veg_mask") or 0.0) * 100.0, 2),
                "water_pct": round(float(class_fracs.get("water_mask") or 0.0) * 100.0, 2),
                "bare_soil_or_built_candidate_pct": round(float(class_fracs.get("bare_built_candidate") or 0.0) * 100.0, 2),
                "methodology_note": "Spectral threshold heuristic only (NDVI > 0.25 vegetation; MNDWI > 0 water; NDVI <= 0.20 & MNDWI <= 0 bare/built candidate — bare alluvium & urban roofs share signatures).",
            },
        },
        "layers": {
            ("landsat" if provider == "landsat" else "rgb_composite"): {"tile_url": rgb_tile},
            "ndvi": {"tile_url": ndvi_tile},
            "ndwi": {"tile_url": ndwi_tile},
            "mndwi": {"tile_url": mndwi_tile},
            "built_up_candidate": {"tile_url": built_tile},
        },
        "exports": {
            "geotiff_url": geotiff_url,
            "bands": ["NDVI", "NDWI", "MNDWI"],
            "scale_meters": scale,
            "format": "GEO_TIFF",
            "cloud_optimized": False,
        },
        "provenance": {
            "collection_id": spec["collection_id"],
            "composite_method": "median",
            "cloud_mask": "QA60 + SCL (3,8,9,10)" if provider == "sentinel-2" else "Landsat C2 QA_PIXEL (bits 3,4)",
            "scale_meters": scale,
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

    provider = str(payload.get("provider", "sentinel-2")).lower()
    spec = get_sensor_spec(provider)
    geom = _aoi_geometry(ee, payload)
    b_start = payload["beforeStartDate"]
    b_end = payload["beforeEndDate"]
    a_start = payload["afterStartDate"]
    a_end = payload["afterEndDate"]
    max_cloud = float(payload.get("maxCloudCover", 30))

    b_raw, _ = _build_collection(ee, provider, geom, b_start, b_end, max_cloud, payload.get("orbitPass"))
    a_raw, _ = _build_collection(ee, provider, geom, a_start, a_end, max_cloud, payload.get("orbitPass"))
    b_count = int(b_raw.size().getInfo() or 0)
    a_count = int(a_raw.size().getInfo() or 0)

    if b_count == 0 or a_count == 0:
        return {
            "ok": False,
            "code": "NO_IMAGERY_FOUND",
            "message": f"Missing {spec['collection_id']} imagery for comparison window (before: {b_count}, after: {a_count}).",
        }

    b_scenes = _extract_scene_records(b_raw, provider, limit=20)
    a_scenes = _extract_scene_records(a_raw, provider, limit=20)
    b_comp = _preprocess_composite(ee, provider, b_raw, geom)
    a_comp = _preprocess_composite(ee, provider, a_raw, geom)

    if provider == "sentinel-1":
        scale = 20
        d_vv = a_comp.select("VV").subtract(b_comp.select("VV")).rename("dVV")
        d_vh = a_comp.select("VH").subtract(b_comp.select("VH")).rename("dVH")
        change_mask = d_vv.abs().gt(2.5).Or(d_vh.abs().gt(2.5)).rename("sar_change_mask")
        overlap_mask = (
            b_comp.select("VV").mask().gt(0)
            .And(a_comp.select("VV").mask().gt(0))
            .unmask(0)
            .clip(geom)
            .rename("valid_overlap_mask")
        )
        stats = ee.Image.cat([d_vv, d_vh, change_mask]).reduceRegion(
            reducer=ee.Reducer.mean(), geometry=geom, scale=scale, maxPixels=int(1e8), bestEffort=True
        ).getInfo() or {}
        overlap_stats = overlap_mask.reduceRegion(
            reducer=ee.Reducer.mean(), geometry=geom, scale=scale, maxPixels=int(1e8), bestEffort=True
        ).getInfo() or {}
        valid_overlap_pct = round(float(overlap_stats.get("valid_overlap_mask") or 0.0) * 100.0, 2)
        if stats.get("dVV") is None or valid_overlap_pct <= 0.0:
            return {"ok": False, "code": "NO_VALID_OVERLAP", "message": "Sentinel-1 windows have no overlapping SAR coverage."}

        before_tile = _tile_url_from_map_id(b_comp.select("VV").getMapId({"min": -25, "max": 0}))
        after_tile = _tile_url_from_map_id(a_comp.select("VV").getMapId({"min": -25, "max": 0}))
        heat_tile = _tile_url_from_map_id(d_vv.abs().getMapId({"min": 0, "max": 6, "palette": ["#0f172a", "#f59e0b", "#ef4444"]}))
        geotiff_url = _safe_geotiff_url(ee.Image.cat([d_vv, d_vh]), geom, ["dVV", "dVH"], scale=scale)
        vectors = _extract_change_vectors(ee, change_mask, geom, scale=30)

        return {
            "ok": True,
            "status": "success",
            "provider": provider,
            "before_scene_count": b_count,
            "after_scene_count": a_count,
            "before_scenes": b_scenes,
            "after_scenes": a_scenes,
            "comparison": {
                "modality": "Sentinel-1 SAR Backscatter Delta (dB)",
                "dvv_mean_db": round(float(stats["dVV"]), 3),
                "dvh_mean_db": round(float(stats["dVH"]), 3) if stats.get("dVH") is not None else None,
                "sar_change_pct": round(float(stats.get("sar_change_mask") or 0.0) * 100.0, 2),
                "valid_overlap_pct": valid_overlap_pct,
                "threshold_db": 2.5,
            },
            "layers": {
                "before_sar": {"tile_url": before_tile},
                "after_sar": {"tile_url": after_tile},
                "change_heatmap": {"tile_url": heat_tile},
            },
            "change_vectors": {"type": "FeatureCollection", "features": vectors},
            "exports": {"geotiff_url": geotiff_url, "bands": ["dVV", "dVH"], "scale_meters": scale, "format": "GEO_TIFF", "cloud_optimized": False},
            "provenance": {
                "collection_id": spec["collection_id"],
                "scale_meters": scale,
                "before_window": {"start": b_start, "end": b_end},
                "after_window": {"start": a_start, "end": a_end},
                "crs": "EPSG:4326",
                "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
            },
        }

    # Optical comparison (Sentinel-2 or Landsat)
    scale = 30 if provider == "landsat" else 20
    b_ndvi = b_comp.normalizedDifference(["NIR", "RED"]).rename("before_NDVI")
    a_ndvi = a_comp.normalizedDifference(["NIR", "RED"]).rename("after_NDVI")
    d_ndvi = a_ndvi.subtract(b_ndvi).rename("dNDVI")

    b_ndwi = b_comp.normalizedDifference(["GREEN", "NIR"]).rename("before_NDWI")
    a_ndwi = a_comp.normalizedDifference(["GREEN", "NIR"]).rename("after_NDWI")
    d_ndwi = a_ndwi.subtract(b_ndwi).rename("dNDWI")

    b_mndwi = b_comp.normalizedDifference(["GREEN", "SWIR1"]).rename("before_MNDWI")
    a_mndwi = a_comp.normalizedDifference(["GREEN", "SWIR1"]).rename("after_MNDWI")
    d_mndwi = a_mndwi.subtract(b_mndwi).rename("dMNDWI")

    veg_loss_mask = d_ndvi.lt(-0.15).rename("veg_loss_mask")
    veg_gain_mask = d_ndvi.gt(0.15).rename("veg_gain_mask")
    water_gain_mask = d_mndwi.gt(0.15).rename("water_gain_mask")
    water_loss_mask = d_mndwi.lt(-0.15).rename("water_loss_mask")
    combined_change = veg_loss_mask.Or(veg_gain_mask).Or(water_gain_mask).Or(water_loss_mask).rename("combined_change")

    overlap_mask = (
        b_ndvi.mask().gt(0)
        .And(a_ndvi.mask().gt(0))
        .And(b_mndwi.mask().gt(0))
        .And(a_mndwi.mask().gt(0))
        .unmask(0)
        .clip(geom)
        .rename("valid_overlap_mask")
    )

    stack = ee.Image.cat([b_ndvi, a_ndvi, d_ndvi, b_ndwi, a_ndwi, d_ndwi, b_mndwi, a_mndwi, d_mndwi, veg_loss_mask, veg_gain_mask, water_gain_mask, water_loss_mask, combined_change])
    stats = stack.reduceRegion(
        reducer=ee.Reducer.mean(), geometry=geom, scale=scale, maxPixels=int(1e8), bestEffort=True
    ).getInfo() or {}
    overlap_stats = overlap_mask.reduceRegion(
        reducer=ee.Reducer.mean(), geometry=geom, scale=scale, maxPixels=int(1e8), bestEffort=True
    ).getInfo() or {}
    valid_overlap_pct = round(float(overlap_stats.get("valid_overlap_mask") or 0.0) * 100.0, 2)

    if stats.get("dNDVI") is None or valid_overlap_pct <= 0.0:
        return {
            "ok": False,
            "code": "NO_VALID_OVERLAP",
            "message": "Before and after composites have no overlapping cloud-free pixels in this AOI.",
        }

    before_rgb_tile = _tile_url_from_map_id(b_comp.getMapId({"bands": ["RED", "GREEN", "BLUE"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
    after_rgb_tile = _tile_url_from_map_id(a_comp.getMapId({"bands": ["RED", "GREEN", "BLUE"], "min": 0.02, "max": 0.30, "gamma": 1.1}))
    dndvi_tile = _tile_url_from_map_id(d_ndvi.getMapId({"min": -0.4, "max": 0.4, "palette": ["#dc2626", "#f8fafc", "#16a34a"]}))
    dndwi_tile = _tile_url_from_map_id(d_mndwi.getMapId({"min": -0.4, "max": 0.4, "palette": ["#d97706", "#f8fafc", "#0284c7"]}))
    heat_tile = _tile_url_from_map_id(d_ndvi.abs().max(d_mndwi.abs()).getMapId({"min": 0, "max": 0.5, "palette": ["#0f172a", "#f59e0b", "#ef4444"]}))
    geotiff_url = _safe_geotiff_url(ee.Image.cat([d_ndvi, d_ndwi, d_mndwi]), geom, ["dNDVI", "dNDWI", "dMNDWI"], scale=scale)
    vectors = _extract_change_vectors(ee, combined_change, geom, scale=max(scale, 30))

    return {
        "ok": True,
        "status": "success",
        "provider": provider,
        "before_scene_count": b_count,
        "after_scene_count": a_count,
        "before_scenes": b_scenes,
        "after_scenes": a_scenes,
        "comparison": {
            "before_ndvi_mean": round(float(stats["before_NDVI"]), 4) if stats.get("before_NDVI") is not None else None,
            "after_ndvi_mean": round(float(stats["after_NDVI"]), 4) if stats.get("after_NDVI") is not None else None,
            "dndvi_mean": round(float(stats["dNDVI"]), 4),
            "before_ndwi_mean": round(float(stats["before_NDWI"]), 4) if stats.get("before_NDWI") is not None else None,
            "after_ndwi_mean": round(float(stats["after_NDWI"]), 4) if stats.get("after_NDWI") is not None else None,
            "dndwi_mean": round(float(stats["dNDWI"]), 4) if stats.get("dNDWI") is not None else None,
            "dmndwi_mean": round(float(stats["dMNDWI"]), 4) if stats.get("dMNDWI") is not None else None,
            "veg_loss_pct": round(float(stats.get("veg_loss_mask") or 0.0) * 100.0, 2),
            "veg_gain_pct": round(float(stats.get("veg_gain_mask") or 0.0) * 100.0, 2),
            "water_gain_pct": round(float(stats.get("water_gain_mask") or 0.0) * 100.0, 2),
            "water_loss_pct": round(float(stats.get("water_loss_mask") or 0.0) * 100.0, 2),
            "combined_change_pct": round(float(stats.get("combined_change") or 0.0) * 100.0, 2),
            "valid_overlap_pct": valid_overlap_pct,
            "threshold_delta": 0.15,
        },
        "layers": {
            "before_rgb": {"tile_url": before_rgb_tile},
            "after_rgb": {"tile_url": after_rgb_tile},
            "vegetation_change": {"tile_url": dndvi_tile},
            "water_change": {"tile_url": dndwi_tile},
            "change_heatmap": {"tile_url": heat_tile},
        },
        "change_vectors": {
            "type": "FeatureCollection",
            "features": vectors,
        },
        "exports": {
            "geotiff_url": geotiff_url,
            "bands": ["dNDVI", "dNDWI", "dMNDWI"],
            "scale_meters": scale,
            "format": "GEO_TIFF",
            "cloud_optimized": False,
        },
        "provenance": {
            "collection_id": spec["collection_id"],
            "cloud_mask": "QA60 + SCL (3,8,9,10)" if provider == "sentinel-2" else "Landsat C2 QA_PIXEL (bits 3,4)",
            "ndvi_formula": NDVI_FORMULA,
            "ndwi_formula": NDWI_MCFEETERS_FORMULA,
            "mndwi_formula": MNDWI_XU_FORMULA,
            "scale_meters": scale,
            "before_window": {"start": b_start, "end": b_end},
            "after_window": {"start": a_start, "end": a_end},
            "crs": "EPSG:4326",
            "aoi_source": payload.get("aoiSource", "ORBINEX AOI"),
        },
    }


def action_export(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Generates bounded standard multi-band GeoTIFF download URL (non-COG) from active composite/indices."""
    res = action_indices(payload) if payload.get("provider", "sentinel-2") != "sentinel-1" else action_composite(payload)
    if not res.get("ok"):
        return res
    return {
        "ok": True,
        "status": "completed",
        "provider": res.get("provider"),
        "output_url": (res.get("exports") or {}).get("geotiff_url"),
        "format": "GEO_TIFF",
        "cloud_optimized": False,
        "provenance": res.get("provenance"),
    }


def main():
    parser = argparse.ArgumentParser(description="ORBINEX Google Earth Engine Multi-Sensor Service Worker")
    parser.add_argument("--action", required=True, choices=["health", "search", "composite", "indices", "change", "export"])
    parser.add_argument("--input-json", required=False, help="Path to JSON payload for action parameters")
    args = parser.parse_args()

    payload: Dict[str, Any] = {}
    if args.input_json:
        with open(args.input_json, "r", encoding="utf-8") as f:
            payload = json.load(f)

    dispatch = {
        "health": lambda: action_health(),
        "search": lambda: action_search(payload),
        "composite": lambda: action_composite(payload),
        "indices": lambda: action_indices(payload),
        "change": lambda: action_change(payload),
        "export": lambda: action_export(payload),
    }
    print(json.dumps(dispatch[args.action]()))


if __name__ == "__main__":
    main()
