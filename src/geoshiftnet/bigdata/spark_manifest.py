"""Distributed Satellite Scene Registry and Tile Manifest builder backed by Spark + Parquet."""

from __future__ import annotations

import hashlib
import json
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np

from ..config import CANONICAL_CLASSES, IGNORE_INDEX
from ..data.tiling import extract_tiles
from ._worker_fns import inspect_tile_partition_worker
from .spark_config import ensure_lake_directories, get_spark_profile
from .spark_errors import SparkValidationError
from .spark_metrics import SparkMetricsCollector
from .spark_storage import write_dataframe_parquet

DEFAULT_PHASE18_CACHE = Path(".cache/geoshiftnet/phase18_real")


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def discover_and_ingest_to_parquet(
    spark,
    *,
    cache_dir: str | Path = DEFAULT_PHASE18_CACHE,
    lake_root: Optional[str | Path] = None,
    tile_size: int = 32,
    reuse_cached_tiles: bool = True,
    metrics: Optional[SparkMetricsCollector] = None,
) -> Dict[str, Any]:
    """Ingests cached Sentinel-2 + WorldCover archives into Spark Parquet scene & tile manifests.

    Reuses existing `.npz` caches without duplicate downloads and stores processed tiles under
    `lake/processed/raster_tiles/` so PyTorch consumes file-backed tiles without driver bloat.
    """
    profile = get_spark_profile()
    dirs = ensure_lake_directories(lake_root or profile.storage_root)
    c_dir = Path(cache_dir)
    if not c_dir.exists():
        raise SparkValidationError(f"Satellite cache directory not found: {c_dir}")

    meta_map: Dict[str, Dict[str, Any]] = {}
    m_file = c_dir / "manifest.json"
    if m_file.exists():
        for entry in json.loads(m_file.read_text(encoding="utf-8")):
            k = f"{entry.get('region')}_{entry.get('year')}"
            meta_map[k] = entry

    expected_archives = [
        ("bengaluru_urban_mix_2021", "bengaluru_urban_2021", "source_domain", ("2021-03-14", "2021-05-18", "2021-12-24")),
        ("bengaluru_periurban_2021", "bengaluru_peri_2021", "source_domain", ("2021-03-14", "2021-05-18", "2021-12-24")),
        ("dhubri_brahmaputra_2021", "dhubri_2021", "ood_target_domain", ("2021-03-22", "2021-04-29", "2021-12-27")),
        ("dhubri_brahmaputra_2020", "dhubri_2020", "temporal_comparison", ("2020-03-17", "2020-04-16", "2020-12-30")),
    ]

    t_scene = time.perf_counter()
    scene_rows: List[Dict[str, Any]] = []
    raw_tile_rows: List[Dict[str, Any]] = []

    for archive_key, reg_id, domain_role, dates in expected_archives:
        npz_path = c_dir / f"{archive_key}.npz"
        if not npz_path.exists():
            continue

        arr_data = np.load(npz_path)
        cube = arr_data["cube"].astype(np.float32)
        vmask = arr_data["valid_mask"].astype(bool)
        labels = arr_data["labels"].astype(np.int64)
        bounds = tuple(float(v) for v in arr_data["bounds"].tolist())

        arch_meta = meta_map.get(archive_key, {})
        scene_metas = arch_meta.get("scenes") or []
        avg_cc = round(float(np.mean([s.get("cloud_cover_scene_pct", 0.0) for s in scene_metas])), 3) if scene_metas else 0.0

        scene_rows.append(
            {
                "scene_id": archive_key,
                "mission": "Sentinel-2 L2A + ESA WorldCover 10m (Ref)",
                "collection": "sentinel-2-l2a",
                "acquisition_date": f"{dates[0]}..{dates[-1]}",
                "year": archive_key.rsplit("_", 1)[-1],
                "region_id": reg_id,
                "domain_role": domain_role,
                "crs": "EPSG:4326",
                "resolution_m": 10.0,
                "bands": "B02,B03,B04,B08,B11,B12",
                "cloud_cover_avg_pct": avg_cc,
                "valid_overlap_pct": round(float(np.mean(vmask.any(axis=0)) * 100.0), 2),
                "asset_uri": str(npz_path.as_posix()),
                "sha256": _sha256_file(npz_path),
                "source_type": "real_stac",
                "reference_label_quality": "experimental_reference_worldcover",
                "processing_status": "INGESTED",
            }
        )

        # Slice deterministic tiles & persist individual tile/mask NPZ files cleanly (idempotent)
        tiles = extract_tiles(
            cube=cube,
            valid_mask=vmask,
            bounds=(bounds[0], bounds[1], bounds[2], bounds[3]),
            crs="EPSG:4326",
            scene_id=archive_key,
            region_id=reg_id,
            acquisition_dates=dates,
            tile_size=tile_size,
            labels=labels,
            min_valid_fraction=0.05,
            source_type="real_stac",
        )
        grid_n = max(1, cube.shape[2] // tile_size)
        for idx, tile in enumerate(tiles):
            tile_file = dirs["processed_tiles"] / f"{tile.tile_id}.npz"
            if not (reuse_cached_tiles and tile_file.exists()):
                np.savez(
                    tile_file,
                    features=tile.features,
                    valid_mask=tile.valid_mask,
                    labels=tile.labels if tile.labels is not None else np.full((tile_size, tile_size), IGNORE_INDEX, dtype=np.int64),
                )

            row_idx = idx // grid_n
            col_idx = idx % grid_n
            raw_tile_rows.append(
                {
                    "tile_id": tile.tile_id,
                    "scene_id": archive_key,
                    "region_id": reg_id,
                    "domain_role": domain_role,
                    "acquisition_date": ",".join(tile.acquisition_dates),
                    "year": archive_key.rsplit("_", 1)[-1],
                    "tile_row": int(row_idx),
                    "tile_col": int(col_idx),
                    "minx": float(tile.bounds[0]),
                    "miny": float(tile.bounds[1]),
                    "maxx": float(tile.bounds[2]),
                    "maxy": float(tile.bounds[3]),
                    "crs": tile.crs,
                    "raster_path": str(tile_file.as_posix()),
                    "mask_path": str(tile_file.as_posix()),
                    "source_type": tile.source_type,
                }
            )

    if metrics:
        metrics.record_stage("ingest_scenes_and_tile_slice", t_scene, input_records=len(scene_rows), output_records=len(raw_tile_rows))

    # Build Spark DataFrame for Scene Registry
    t_reg = time.perf_counter()
    df_scenes = spark.createDataFrame(scene_rows)
    scene_pq = write_dataframe_parquet(df_scenes, dirs["metadata_scenes"] / "satellite_scene_registry.parquet")
    if metrics:
        metrics.record_stage("write_scene_registry_parquet", t_reg, input_records=len(scene_rows), output_records=len(scene_rows))

    # Distributed Spark partition-level validation over tile NPZ files (never pulling pixel tensors into driver)
    t_dist = time.perf_counter()
    rdd_tiles = spark.sparkContext.parallelize(raw_tile_rows, numSlices=max(2, min(4, len(raw_tile_rows) // 32 or 2)))
    validated_rows = rdd_tiles.mapPartitions(inspect_tile_partition_worker).collect()
    df_tiles = spark.createDataFrame(validated_rows).repartition(4, "region_id")
    tile_pq = write_dataframe_parquet(df_tiles, dirs["manifests_tiles"] / "satellite_tile_manifest.parquet", partition_by="region_id")
    if metrics:
        metrics.record_stage("spark_distributed_tile_validation_parquet", t_dist, input_records=len(raw_tile_rows), output_records=len(validated_rows))

    return {
        "lake_root": str(dirs["root"].as_posix()),
        "scene_registry_parquet": str(scene_pq.as_posix()),
        "tile_manifest_parquet": str(tile_pq.as_posix()),
        "scenes_count": len(scene_rows),
        "tiles_count": len(validated_rows),
        "scenes": scene_rows,
    }
