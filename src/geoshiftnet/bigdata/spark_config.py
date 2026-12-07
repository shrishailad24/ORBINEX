"""Environment-driven Spark execution profiles and Big Data lake layout configuration."""

from __future__ import annotations

import os
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict


@dataclass(frozen=True)
class SparkProfileConfig:
    """Configurable local or cluster execution settings for Apache Spark."""

    profile: str = "local"  # local | cluster
    app_name: str = "ORBINEX-GeoShiftNet-BigData"
    master: str = "local[2]"
    driver_memory: str = "2g"
    executor_memory: str = "2g"
    shuffle_partitions: int = 4
    arrow_enabled: bool = True
    parquet_compression: str = "snappy"
    storage_root: str = ".cache/geoshiftnet/lake"

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def get_spark_profile(profile: str | None = None, master: str | None = None) -> SparkProfileConfig:
    """Builds a validated local-development or cluster Spark configuration from environment vars."""
    selected = (profile or os.environ.get("GEOSHIFT_SPARK_PROFILE", "local")).strip().lower()
    lake_root = os.environ.get("GEOSHIFT_LAKE_ROOT", ".cache/geoshiftnet/lake")
    if selected == "cluster":
        return SparkProfileConfig(
            profile="cluster",
            app_name="ORBINEX-GeoShiftNet-Cluster",
            master=master or os.environ.get("GEOSHIFT_SPARK_MASTER", "spark://localhost:7077"),
            driver_memory=os.environ.get("GEOSHIFT_SPARK_DRIVER_MEM", "4g"),
            executor_memory=os.environ.get("GEOSHIFT_SPARK_EXECUTOR_MEM", "4g"),
            shuffle_partitions=max(4, int(os.environ.get("GEOSHIFT_SPARK_PARTITIONS", "32"))),
            arrow_enabled=True,
            parquet_compression="snappy",
            storage_root=lake_root,
        )
    return SparkProfileConfig(
        profile="local",
        app_name="ORBINEX-GeoShiftNet-Local",
        master=master or os.environ.get("GEOSHIFT_SPARK_MASTER", "local[2]"),
        driver_memory=os.environ.get("GEOSHIFT_SPARK_DRIVER_MEM", "2g"),
        executor_memory=os.environ.get("GEOSHIFT_SPARK_EXECUTOR_MEM", "2g"),
        shuffle_partitions=max(1, int(os.environ.get("GEOSHIFT_SPARK_PARTITIONS", "4"))),
        arrow_enabled=True,
        parquet_compression="snappy",
        storage_root=lake_root,
    )


def ensure_lake_directories(storage_root: str | Path) -> Dict[str, Path]:
    """Ensures the structured GeoShiftNet Parquet & processed-tile directory hierarchy exists."""
    root = Path(storage_root)
    subdirs = {
        "root": root,
        "raw_sentinel2": root / "raw" / "sentinel2",
        "metadata_scenes": root / "metadata" / "satellite_scenes",
        "manifests_tiles": root / "manifests" / "tiles",
        "processed_tiles": root / "processed" / "raster_tiles",
        "masks_validity": root / "masks" / "validity",
        "features_temporal": root / "features" / "temporal",
        "models_checkpoints": root / "models" / "checkpoints",
        "experiments_metrics": root / "experiments" / "metrics",
        "experiments_predictions": root / "experiments" / "predictions",
        "outputs_landcover": root / "outputs" / "landcover",
        "outputs_uncertainty": root / "outputs" / "uncertainty",
        "outputs_applicability": root / "outputs" / "applicability",
        "outputs_transitions": root / "outputs" / "transitions",
        "jobs": root / "jobs",
    }
    for d in subdirs.values():
        d.mkdir(parents=True, exist_ok=True)
    return subdirs
