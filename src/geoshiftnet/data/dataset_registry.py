"""Immutable SHA-256 versioned geospatial dataset registry with atomic JSON writes."""

from __future__ import annotations

import json
import os
import tempfile
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from ..config import CANONICAL_CLASSES, DEFAULT_RESEARCH_CACHE, REFERENCE_PRODUCT_LIMITATIONS
from .provenance import ImageProvenance, compute_canonical_sha256


@dataclass(frozen=True)
class DatasetVersionRecord:
    dataset_id: str
    name: str
    version: str
    source: str
    license: str
    geography: str
    date_range: Dict[str, str]
    sensor: str
    bands: List[str]
    resolution_m: float
    crs: str
    class_mapping: Dict[str, str]
    reference_limitations: str
    preprocessing_config: Dict[str, Any]
    quality_status: str  # verified_real | experimental_reference | synthetic_unit_test
    sha256_checksum: str
    tile_count: int = 0
    provenance_records: List[Dict[str, Any]] = field(default_factory=list)
    created_at: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class DatasetRegistry:
    """Manages immutable versioned GeoShiftNet datasets under atomic JSON persistence."""

    def __init__(self, registry_path: Optional[str | Path] = None) -> None:
        self.path = Path(registry_path) if registry_path else (DEFAULT_RESEARCH_CACHE / "dataset_registry.json")

    def _read_all(self) -> List[Dict[str, Any]]:
        if not self.path.exists():
            return []
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, list) else []
        except Exception:
            return []

    def _write_atomic(self, records: List[Dict[str, Any]]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=str(self.path.parent), prefix=".reg_", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(records, f, indent=2)
            os.replace(tmp, self.path)
        except Exception:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise

    def register(self, record: DatasetVersionRecord) -> DatasetVersionRecord:
        records = self._read_all()
        for existing in records:
            if existing.get("dataset_id") == record.dataset_id and existing.get("version") == record.version:
                if existing.get("sha256_checksum") != record.sha256_checksum:
                    raise ValueError(
                        f"Dataset '{record.dataset_id}@{record.version}' is immutable; checksum mismatch."
                    )
                return DatasetVersionRecord(**existing)

        records.insert(0, record.to_dict())
        self._write_atomic(records)
        return record

    def get(self, dataset_id: str, version: str) -> Optional[DatasetVersionRecord]:
        for r in self._read_all():
            if r.get("dataset_id") == dataset_id and r.get("version") == version:
                return DatasetVersionRecord(**r)
        return None

    def list_versions(self, dataset_id: Optional[str] = None) -> List[DatasetVersionRecord]:
        out = [DatasetVersionRecord(**r) for r in self._read_all()]
        if dataset_id:
            out = [r for r in out if r.dataset_id == dataset_id]
        return out


def build_dataset_record(
    *,
    dataset_id: str,
    name: str,
    version: str,
    source: str,
    license_name: str,
    geography: str,
    date_range: Dict[str, str],
    sensor: str,
    bands: List[str],
    resolution_m: float,
    crs: str,
    preprocessing_config: Dict[str, Any],
    quality_status: str,
    provenance_items: List[ImageProvenance],
    tile_count: int,
    created_at: str,
    reference_product_key: str = "esa_worldcover",
    class_mapping: Optional[Dict[str, str]] = None,
) -> DatasetVersionRecord:
    prov_dicts = [p.to_dict() for p in provenance_items]
    payload = {
        "dataset_id": dataset_id,
        "version": version,
        "sensor": sensor,
        "bands": bands,
        "resolution_m": resolution_m,
        "preprocessing_config": preprocessing_config,
        "tile_count": tile_count,
        "provenance_checksums": [p.sha256_checksum for p in provenance_items],
    }
    return DatasetVersionRecord(
        dataset_id=dataset_id,
        name=name,
        version=version,
        source=source,
        license=license_name,
        geography=geography,
        date_range=date_range,
        sensor=sensor,
        bands=bands,
        resolution_m=resolution_m,
        crs=crs,
        class_mapping=class_mapping or {str(i): c for i, c in enumerate(CANONICAL_CLASSES)},
        reference_limitations=REFERENCE_PRODUCT_LIMITATIONS.get(
            reference_product_key,
            "Reference labels require independent verification before reporting operational accuracy.",
        ),
        preprocessing_config=preprocessing_config,
        quality_status=quality_status,
        sha256_checksum=compute_canonical_sha256(payload),
        tile_count=tile_count,
        provenance_records=prov_dicts,
        created_at=created_at,
    )
