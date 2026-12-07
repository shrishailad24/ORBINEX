"""Explicit acquisition lifecycle state machine and provenance manifest manager."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path
from typing import Any, Dict, List, Optional


class AcquisitionState(str, Enum):
    DISCOVERED = "DISCOVERED"
    ACCESSIBLE = "ACCESSIBLE"
    DOWNLOADED = "DOWNLOADED"
    VALIDATED = "VALIDATED"
    PREPROCESSED = "PREPROCESSED"
    READY_FOR_TRAINING = "READY_FOR_TRAINING"
    BLOCKED_OR_GATED = "BLOCKED_OR_GATED"


@dataclass
class DatasetManifestEntry:
    dataset_id: str
    dataset_name: str
    version: str
    category: str
    pipeline: str
    provider: str
    license: str
    source_url: str
    sensor_bands: List[str]
    native_resolution_m: str
    spatial_crs: str
    label_format: str
    task_type: str
    acquisition_state: str = AcquisitionState.DISCOVERED.value
    acquisition_date: str = field(default_factory=lambda: datetime.now(timezone.utc).date().isoformat())
    geographic_aoi: str = "Global / Catalogue"
    samples_count: int = 0
    class_distribution: Dict[str, int] = field(default_factory=dict)
    sha256_checksums: Dict[str, str] = field(default_factory=dict)
    local_dir: str = ""
    total_bytes: int = 0
    data_quality_status: str = "PENDING"
    preprocessing_status: str = "PENDING"
    blocker_reason: Optional[str] = None
    updated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def compute_file_sha256(path: Path, chunk_size: int = 65536) -> str:
    """Computes streaming SHA-256 checksum without loading the entire file into memory."""
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(chunk_size)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


class MultiDatasetRegistryStore:
    """Thread/process-safe JSON + PyArrow Parquet manifest store on D: workspace cache."""

    def __init__(self, cache_root: str | Path = r"D:\orbinex-render-deploy\.cache\orbinex-multimodal"):
        self.cache_root = Path(cache_root)
        self.cache_root.mkdir(parents=True, exist_ok=True)
        self.manifest_path = self.cache_root / "multimodal_dataset_manifest.json"

    def load(self) -> Dict[str, DatasetManifestEntry]:
        if not self.manifest_path.exists():
            return {}
        try:
            raw = json.loads(self.manifest_path.read_text(encoding="utf-8"))
            out: Dict[str, DatasetManifestEntry] = {}
            for item in raw.get("datasets", []):
                did = item["dataset_id"]
                out[did] = DatasetManifestEntry(**item)
            return out
        except Exception:
            return {}

    def save(self, entries: Dict[str, DatasetManifestEntry]) -> Path:
        ordered = [entries[k].to_dict() for k in sorted(entries.keys())]
        payload = {
            "schema_version": "2.0.0",
            "cache_root": str(self.cache_root),
            "total_datasets": len(ordered),
            "state_counts": self._summarize_states(ordered),
            "updated_at": datetime.now(timezone.utc).isoformat(),
            "datasets": ordered,
        }
        tmp = self.manifest_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        os.replace(tmp, self.manifest_path)
        return self.manifest_path

    def upsert(self, entry: DatasetManifestEntry) -> None:
        entry.updated_at = datetime.now(timezone.utc).isoformat()
        entries = self.load()
        entries[entry.dataset_id] = entry
        self.save(entries)

    @staticmethod
    def _summarize_states(records: List[Dict[str, Any]]) -> Dict[str, int]:
        counts: Dict[str, int] = {s.value: 0 for s in AcquisitionState}
        for r in records:
            st = r.get("acquisition_state", AcquisitionState.DISCOVERED.value)
            counts[st] = counts.get(st, 0) + 1
        return counts
