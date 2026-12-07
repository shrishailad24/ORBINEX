"""Apache Spark SQL analytics queries over satellite_scene_registry & satellite_tile_manifest Parquet."""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from .spark_config import ensure_lake_directories, get_spark_profile
from .spark_metrics import SparkMetricsCollector
from .spark_storage import read_parquet_spark, write_dataframe_parquet


def query_spark_sql_analytics(
    spark,
    *,
    lake_root: Optional[str | Path] = None,
    region_filter: Optional[str] = None,
    mission_filter: Optional[str] = None,
    status_filter: Optional[str] = None,
    metrics: Optional[SparkMetricsCollector] = None,
) -> Dict[str, Any]:
    """Registers Parquet registries as Spark SQL views and computes operational analytics."""
    t0 = time.perf_counter()
    dirs = ensure_lake_directories(lake_root or get_spark_profile().storage_root)

    df_scenes = read_parquet_spark(spark, dirs["metadata_scenes"] / "satellite_scene_registry.parquet")
    df_tiles = read_parquet_spark(spark, dirs["manifests_tiles"] / "satellite_tile_manifest.parquet")

    if region_filter:
        df_scenes = df_scenes.filter(df_scenes["region_id"] == region_filter)
        df_tiles = df_tiles.filter(df_tiles["region_id"] == region_filter)
    if mission_filter:
        df_scenes = df_scenes.filter(df_scenes["mission"].contains(mission_filter))
    if status_filter:
        df_tiles = df_tiles.filter(df_tiles["processing_status"] == status_filter)

    df_scenes.createOrReplaceTempView("satellite_scene_registry")
    df_tiles.createOrReplaceTempView("satellite_tile_manifest")

    region_tile_summary = [
        {
            "region_id": str(r["region_id"]),
            "domain_role": str(r["domain_role"]),
            "year": str(r["year"]),
            "total_tiles": int(r["total_tiles"]),
            "valid_tiles": int(r["valid_tiles"]),
            "failed_tiles": int(r["failed_tiles"]),
            "mean_valid_fraction": float(r["mean_valid_fraction"]),
            "mean_cloud_nodata_fraction": float(r["mean_cloud_nodata_fraction"]),
            "mean_ndvi": float(r["mean_ndvi"]),
        }
        for r in spark.sql(
            """
            SELECT
                region_id,
                domain_role,
                year,
                COUNT(*) AS total_tiles,
                SUM(CASE WHEN processing_status = 'VALIDATED_READY' THEN 1 ELSE 0 END) AS valid_tiles,
                SUM(CASE WHEN processing_status != 'VALIDATED_READY' THEN 1 ELSE 0 END) AS failed_tiles,
                ROUND(AVG(valid_fraction), 4) AS mean_valid_fraction,
                ROUND(AVG(cloud_or_nodata_fraction), 4) AS mean_cloud_nodata_fraction,
                ROUND(AVG(mean_ndvi), 4) AS mean_ndvi
            FROM satellite_tile_manifest
            GROUP BY region_id, domain_role, year
            ORDER BY region_id, year
            """
        ).collect()
    ]

    scene_summary = [
        {
            "scene_id": str(r["scene_id"]),
            "region_id": str(r["region_id"]),
            "year": str(r["year"]),
            "acquisition_date": str(r["acquisition_date"]),
            "cloud_cover_avg_pct": float(r["cloud_cover_avg_pct"]),
            "valid_overlap_pct": float(r["valid_overlap_pct"]),
            "processing_status": str(r["processing_status"]),
            "sha256": str(r["sha256"]),
        }
        for r in spark.sql(
            """
            SELECT scene_id, region_id, year, acquisition_date, cloud_cover_avg_pct, valid_overlap_pct, processing_status, sha256
            FROM satellite_scene_registry
            ORDER BY region_id, year
            """
        ).collect()
    ]

    # Persist structured SQL analytics summary back to Parquet cleanly
    summary_df = spark.createDataFrame(region_tile_summary) if region_tile_summary else None
    summary_pq = None
    if summary_df is not None:
        summary_pq = str(write_dataframe_parquet(summary_df, dirs["experiments_metrics"] / "spark_sql_region_summary.parquet").as_posix())

    if metrics:
        metrics.record_stage("spark_sql_analytics", t0, input_records=len(scene_summary), output_records=len(region_tile_summary))

    return {
        "scene_summary": scene_summary,
        "region_tile_summary": region_tile_summary,
        "summary_parquet_path": summary_pq,
        "total_scenes_filtered": len(scene_summary),
        "total_tiles_filtered": sum(r["total_tiles"] for r in region_tile_summary),
        "total_valid_tiles": sum(r["valid_tiles"] for r in region_tile_summary),
    }
