"""Apache Spark & PySpark distributed geospatial Big Data infrastructure for GeoShiftNet."""

from .spark_config import SparkProfileConfig, ensure_lake_directories, get_spark_profile
from .spark_errors import (
    SparkIntegrationError,
    SparkSessionError,
    SparkStorageError,
    SparkValidationError,
    sanitize_spark_error,
)
from .spark_jobs import (
    compute_geodesic_bbox_area_km2,
    get_spark_job,
    list_spark_jobs,
    run_non_distributed_tile_scan_baseline,
    run_spark_geoshift_end_to_end,
)
from .spark_manifest import discover_and_ingest_to_parquet
from .spark_metrics import SparkMetricsCollector, SparkStageMetric
from .spark_monitor import get_spark_status_snapshot
from .spark_pipeline import (
    SparkGeospatialSummary,
    check_pyspark_runtime,
    create_spark_session,
    run_pyspark_geospatial_pipeline,
)
from .spark_session import SparkSessionManager, managed_spark_session, probe_spark_environment
from .spark_sql import query_spark_sql_analytics
from .spark_storage import atomic_write_json, read_parquet_spark, write_dataframe_parquet
from .spark_validation import load_geotiles_from_spark_manifest, validate_manifest_and_splits

__all__ = [
    "SparkProfileConfig",
    "SparkIntegrationError",
    "SparkSessionError",
    "SparkStorageError",
    "SparkValidationError",
    "SparkMetricsCollector",
    "SparkStageMetric",
    "SparkGeospatialSummary",
    "SparkSessionManager",
    "ensure_lake_directories",
    "get_spark_profile",
    "sanitize_spark_error",
    "probe_spark_environment",
    "managed_spark_session",
    "get_spark_status_snapshot",
    "atomic_write_json",
    "read_parquet_spark",
    "write_dataframe_parquet",
    "discover_and_ingest_to_parquet",
    "query_spark_sql_analytics",
    "load_geotiles_from_spark_manifest",
    "validate_manifest_and_splits",
    "compute_geodesic_bbox_area_km2",
    "run_non_distributed_tile_scan_baseline",
    "list_spark_jobs",
    "get_spark_job",
    "run_spark_geoshift_end_to_end",
    "check_pyspark_runtime",
    "create_spark_session",
    "run_pyspark_geospatial_pipeline",
]
