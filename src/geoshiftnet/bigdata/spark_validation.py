"""Spark tile-manifest quality, CRS, split-independence & leakage validation."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..data.splits import DatasetSplit, geographic_block_split
from ..data.tiling import GeoTile
from ..evaluation.leakage_checks import check_spatial_leakage, check_temporal_leakage
from .spark_config import ensure_lake_directories, get_spark_profile
from .spark_errors import SparkValidationError
from .spark_storage import read_parquet_spark


def load_geotiles_from_spark_manifest(
    spark,
    *,
    lake_root: Optional[str | Path] = None,
    region_ids: Optional[Sequence[str]] = None,
    only_validated: bool = True,
) -> List[GeoTile]:
    """Hydrates file-backed GeoTiles from the Spark Parquet tile manifest (without Spark driver pixel serialization)."""
    dirs = ensure_lake_directories(lake_root or get_spark_profile().storage_root)
    df = read_parquet_spark(spark, dirs["manifests_tiles"] / "satellite_tile_manifest.parquet")
    if only_validated:
        df = df.filter(df["processing_status"] == "VALIDATED_READY")
    if region_ids:
        df = df.filter(df["region_id"].isin(list(region_ids)))

    manifest_rows = (
        df.select(
            "tile_id",
            "scene_id",
            "region_id",
            "acquisition_date",
            "minx",
            "miny",
            "maxx",
            "maxy",
            "crs",
            "raster_path",
            "source_type",
        )
        .orderBy("tile_id")
        .collect()
    )

    tiles: List[GeoTile] = []
    for r in manifest_rows:
        p = Path(str(r["raster_path"]))
        if not p.exists():
            raise SparkValidationError(f"Tile NPZ referenced by Parquet manifest missing: {p}")
        data = np.load(p)
        dates = tuple(str(r["acquisition_date"]).split(","))
        tiles.append(
            GeoTile(
                tile_id=str(r["tile_id"]),
                scene_id=str(r["scene_id"]),
                region_id=str(r["region_id"]),
                acquisition_dates=dates,
                bounds=(float(r["minx"]), float(r["miny"]), float(r["maxx"]), float(r["maxy"])),
                crs=str(r["crs"]),
                features=data["features"].astype(np.float32),
                valid_mask=data["valid_mask"].astype(bool),
                labels=data["labels"].astype(np.int64) if "labels" in data else None,
                source_type=str(r["source_type"]),
            )
        )
    return tiles


def validate_manifest_and_splits(
    source_tiles: Sequence[GeoTile],
    ood_tiles: Sequence[GeoTile],
    temporal_before_tiles: Optional[Sequence[GeoTile]] = None,
    *,
    seed: int = 42,
) -> Tuple[DatasetSplit, Dict[str, Any]]:
    """Verifies spatial/temporal split independence and CRS consistency across loaded GeoTiles."""
    all_tiles = list(source_tiles) + list(ood_tiles) + list(temporal_before_tiles or [])
    if not all_tiles:
        raise SparkValidationError("No validated tiles available from Spark manifest.")
    crs_set = {t.crs for t in all_tiles}
    if len(crs_set) != 1:
        raise SparkValidationError(f"Inconsistent tile CRS set in manifest: {sorted(crs_set)}")

    split: DatasetSplit = geographic_block_split(source_tiles, n_blocks_x=4, n_blocks_y=4, buffer_units=0.0, seed=seed)
    spatial_v = check_spatial_leakage(split.train, split.val + split.test + list(ood_tiles))
    if spatial_v:
        raise SparkValidationError(f"Spatial leakage violation across split: {spatial_v[0]}")

    temporal_v: List[str] = []
    if temporal_before_tiles and ood_tiles:
        temporal_v = check_temporal_leakage(temporal_before_tiles, ood_tiles)

    report = {
        "crs": next(iter(crs_set)),
        "source_tiles": len(source_tiles),
        "train_tiles": len(split.train),
        "val_tiles": len(split.val),
        "in_test_tiles": len(split.test),
        "ood_tiles": len(ood_tiles),
        "temporal_before_tiles": len(temporal_before_tiles or []),
        "spatial_leakage_violations": spatial_v,
        "temporal_leakage_violations": temporal_v,
        "reference_label_disclaimer": (
            "ESA WorldCover 10m v100/v200 (CC BY 4.0) used as experimental reference only (~74-77% global OA); "
            "not independent field-surveyed ground truth."
        ),
    }
    return split, report
