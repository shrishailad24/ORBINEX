"""Immutable SHA-256 provenance records for STAC, GEE, and synthetic research data."""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np


def compute_file_sha256(file_path: str | Path) -> str:
    h = hashlib.sha256()
    with open(file_path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def compute_array_sha256(arr: np.ndarray) -> str:
    arr_c = np.ascontiguousarray(arr)
    return hashlib.sha256(arr_c.tobytes()).hexdigest()


def compute_canonical_sha256(payload: Any) -> str:
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


@dataclass(frozen=True)
class ImageProvenance:
    """Complete STAC/GEE/raster provenance for every scientific observation."""

    stac_collection: str
    item_id: str
    item_url: Optional[str]
    asset_urls: Dict[str, str]
    platform: str
    sensor: str
    acquisition_date: str
    processing_baseline: Optional[str]
    band_names: Tuple[str, ...]
    native_resolution_m: float
    crs: str
    nodata_value: Optional[float]
    cloud_cover_pct: Optional[float]
    resampling_method: str
    license: str
    sha256_checksum: str
    is_calibrated_multispectral: bool = True
    source_type: str = "real_stac"  # real_stac | real_gee | synthetic_test_fixture
    processing_history: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        d = asdict(self)
        d["band_names"] = list(self.band_names)
        return d

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> "ImageProvenance":
        return cls(
            stac_collection=str(data["stac_collection"]),
            item_id=str(data["item_id"]),
            item_url=data.get("item_url"),
            asset_urls=dict(data.get("asset_urls") or {}),
            platform=str(data.get("platform", "unknown")),
            sensor=str(data.get("sensor", "unknown")),
            acquisition_date=str(data["acquisition_date"]),
            processing_baseline=data.get("processing_baseline"),
            band_names=tuple(data.get("band_names") or ()),
            native_resolution_m=float(data.get("native_resolution_m", 10.0)),
            crs=str(data.get("crs", "EPSG:4326")),
            nodata_value=data.get("nodata_value"),
            cloud_cover_pct=data.get("cloud_cover_pct"),
            resampling_method=str(data.get("resampling_method", "bilinear")),
            license=str(data.get("license", "unspecified")),
            sha256_checksum=str(data["sha256_checksum"]),
            is_calibrated_multispectral=bool(data.get("is_calibrated_multispectral", True)),
            source_type=str(data.get("source_type", "real_stac")),
            processing_history=list(data.get("processing_history") or []),
        )
