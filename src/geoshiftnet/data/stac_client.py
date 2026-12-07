"""STAC & ORBINEX GEE adapter for calibrated multispectral discovery with strict SSRF checks."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from pystac_client import Client

from .provenance import ImageProvenance, compute_canonical_sha256

STAC_ENDPOINTS: Dict[str, str] = {
    "earth-search": "https://earth-search.aws.element84.com/v1",
    "planetary-computer": "https://planetarycomputer.microsoft.com/api/stac/v1",
}

ALLOWED_STAC_HOSTS = frozenset(
    {
        "earth-search.aws.element84.com",
        "planetarycomputer.microsoft.com",
        "sentinel-cogs.s3.us-west-2.amazonaws.com",
        "sentinel-s1-l1c.s3.amazonaws.com",
    }
)

MULTISPECTRAL_BAND_ASSETS: Dict[str, Tuple[str, ...]] = {
    "sentinel-2-l2a": ("blue", "green", "red", "nir", "swir16", "swir22", "scl"),
    "sentinel-1-grd": ("vv", "vh"),
    "landsat-c2-l2": ("blue", "green", "red", "nir08", "swir16", "swir22", "qa_pixel"),
}


def is_allowed_stac_url(url: str) -> bool:
    try:
        parsed = urlparse(url)
        return parsed.scheme == "https" and (parsed.hostname or "").lower() in ALLOWED_STAC_HOSTS
    except Exception:
        return False


def stac_item_to_provenance(
    item_dict: Dict[str, Any],
    collection: str,
    endpoint_url: str,
) -> ImageProvenance:
    """Converts a STAC Item dictionary into an audited ImageProvenance record.

    Explicitly filters out rendered `thumbnail`/`visual` PNG/JPEG previews when selecting
    calibrated multispectral assets.
    """
    item_id = str(item_dict.get("id", "unknown-item"))
    props = item_dict.get("properties") or {}
    assets = item_dict.get("assets") or {}

    desired_keys = MULTISPECTRAL_BAND_ASSETS.get(collection, ())
    selected_urls: Dict[str, str] = {}
    selected_bands: List[str] = []
    for k in desired_keys:
        if k in assets and isinstance(assets[k], dict) and assets[k].get("href"):
            selected_urls[k] = str(assets[k]["href"])
            selected_bands.append(k)

    self_url = None
    for link in item_dict.get("links") or []:
        if isinstance(link, dict) and link.get("rel") == "self" and link.get("href"):
            self_url = str(link["href"])
            break
    if not self_url and endpoint_url:
        self_url = f"{endpoint_url.rstrip('/')}/collections/{collection}/items/{item_id}"

    native_res = 30.0 if "landsat" in collection else 10.0
    crs_epsg = props.get("proj:epsg")
    crs = f"EPSG:{crs_epsg}" if crs_epsg else "EPSG:4326"
    dt = str(props.get("datetime") or props.get("start_datetime") or "1970-01-01T00:00:00Z")
    baseline = props.get("s2:processing_baseline") or props.get("processing:version")
    cloud = props.get("eo:cloud_cover")

    return ImageProvenance(
        stac_collection=collection,
        item_id=item_id,
        item_url=self_url,
        asset_urls=selected_urls,
        platform=str(props.get("platform") or collection),
        sensor=str(props.get("instruments", [collection])[0] if isinstance(props.get("instruments"), list) and props.get("instruments") else collection),
        acquisition_date=dt,
        processing_baseline=str(baseline) if baseline is not None else None,
        band_names=tuple(selected_bands),
        native_resolution_m=native_res,
        crs=crs,
        nodata_value=0.0,
        cloud_cover_pct=float(cloud) if cloud is not None else None,
        resampling_method="native_cog",
        license="Copernicus Open Access" if "sentinel" in collection else "USGS Public Domain",
        sha256_checksum=compute_canonical_sha256({"id": item_id, "assets": selected_urls, "datetime": dt}),
        is_calibrated_multispectral=len(selected_bands) > 0,
        source_type="real_stac",
        processing_history=[f"stac_discovered:{collection}"],
    )


def search_stac_multispectral(
    bbox: Tuple[float, float, float, float],
    start_date: str,
    end_date: str,
    collection: str = "sentinel-2-l2a",
    max_cloud_cover: float = 30.0,
    limit: int = 10,
    provider: str = "earth-search",
) -> List[ImageProvenance]:
    """Queries public STAC catalogs for multispectral scenes within AOI and date window."""
    endpoint = STAC_ENDPOINTS.get(provider)
    if not endpoint or not is_allowed_stac_url(endpoint):
        raise ValueError(f"Unsupported or disallowed STAC provider endpoint: {provider}")

    catalog = Client.open(endpoint)
    query_filters: Dict[str, Any] = {}
    if collection in ("sentinel-2-l2a", "landsat-c2-l2"):
        query_filters["eo:cloud_cover"] = {"lt": float(max_cloud_cover)}

    search = catalog.search(
        collections=[collection],
        bbox=list(bbox),
        datetime=f"{start_date}T00:00:00Z/{end_date}T23:59:59Z",
        query=query_filters or None,
        max_items=max(1, min(50, int(limit))),
    )
    items = [it.to_dict() for it in search.items()]
    return [stac_item_to_provenance(it, collection, endpoint) for it in items]


def query_existing_orbinex_gee(action: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Invokes the existing ORBINEX `src/lib/gee/gee_service.py` boundary without modifying it."""
    gee_dir = str(Path(__file__).resolve().parents[2] / "lib" / "gee")
    if gee_dir not in sys.path:
        sys.path.insert(0, gee_dir)
    import gee_service  # type: ignore

    dispatch = {
        "health": lambda: gee_service.action_health(),
        "search": lambda: gee_service.action_search(payload),
        "composite": lambda: gee_service.action_composite(payload),
        "indices": lambda: gee_service.action_indices(payload),
        "change": lambda: gee_service.action_change(payload),
    }
    if action not in dispatch:
        raise ValueError(f"Unsupported GEE action '{action}'")
    return dispatch[action]()
