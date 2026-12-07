"""Typed exceptions and sanitized error helpers for GeoShiftNet Apache Spark pipelines."""

from __future__ import annotations


class SparkIntegrationError(RuntimeError):
    """Base error for Spark + GeoShiftNet Big Data processing."""

    code: str = "SPARK_INTEGRATION_ERROR"


class SparkSessionError(SparkIntegrationError):
    """Raised when Apache Spark / PySpark JVM fails to initialize or execute."""

    code: str = "SPARK_SESSION_ERROR"


class SparkStorageError(SparkIntegrationError):
    """Raised on Parquet, COG, or atomic manifest read/write failures."""

    code: str = "SPARK_STORAGE_ERROR"


class SparkValidationError(SparkIntegrationError):
    """Raised when tile quality, CRS alignment, schema, or leakage validation fails."""

    code: str = "SPARK_VALIDATION_ERROR"


def sanitize_spark_error(exc: BaseException, max_len: int = 320) -> str:
    """Returns a concise diagnostic string without exposing full host tracebacks or secrets."""
    msg = str(exc).strip().splitlines()[0] if str(exc).strip() else type(exc).__name__
    return f"{type(exc).__name__}: {msg[:max_len]}"
