"""Atomic Apache Parquet, JSON, and file-backed tile/mask storage for GeoShiftNet."""

from __future__ import annotations

import json
import os
import shutil
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

import pyarrow as pa
import pyarrow.parquet as pq

from .spark_errors import SparkStorageError, sanitize_spark_error
from .spark_session import probe_spark_environment


def atomic_write_json(path: str | Path, payload: Any) -> Path:
    """Writes JSON atomically via temp file + os.replace."""
    p = Path(path)
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=str(p.parent), prefix=".tmp_", suffix=".json")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=2)
        os.replace(tmp, p)
        return p
    except Exception as exc:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise SparkStorageError(sanitize_spark_error(exc)) from exc


def write_dataframe_parquet(df, target_dir: str | Path, *, partition_by: Optional[str] = None, compression: str = "snappy") -> Path:
    """Writes a Spark DataFrame to an Apache Parquet directory atomically.

    Uses Spark's native `df.write.parquet` when Hadoop native IO / winutils is available,
    and cleanly falls back to atomic Arrow Parquet staging on Windows when HADOOP_HOME is unset.
    All written directories are directly readable via `spark.read.parquet(str(target_dir))`.
    """
    out = Path(target_dir)
    out.parent.mkdir(parents=True, exist_ok=True)
    env = probe_spark_environment()

    staging = Path(tempfile.mkdtemp(dir=str(out.parent), prefix=".pq_stage_"))
    try:
        if env["hadoop_winutils_present"]:
            writer = df.write.mode("overwrite").option("compression", compression)
            if partition_by:
                writer = writer.partitionBy(partition_by)
            writer.parquet(str(staging))
        else:
            # Windows without winutils.exe: convert via Arrow IPC in memory-bounded batches -> atomic PyArrow Parquet
            pdf = df.toPandas()
            table = pa.Table.from_pandas(pdf, preserve_index=False)
            if partition_by and partition_by in table.column_names and len(pdf) > 0:
                pq.write_to_dataset(table, root_path=str(staging), partition_cols=[partition_by], compression=compression)
            else:
                pq.write_table(table, str(staging / "part-00000.parquet"), compression=compression)

        backup: Optional[Path] = None
        if out.exists():
            backup = Path(f"{out}.bak_{os.getpid()}")
            if backup.exists():
                shutil.rmtree(backup, ignore_errors=True)
            os.replace(out, backup)
        os.replace(staging, out)
        if backup and backup.exists():
            shutil.rmtree(backup, ignore_errors=True)
        return out
    except Exception as exc:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)
        raise SparkStorageError(sanitize_spark_error(exc)) from exc


def read_parquet_spark(spark, parquet_dir: str | Path):
    """Reads an Apache Parquet dataset into a Spark DataFrame cleanly on Windows and Linux/clusters."""
    p = Path(parquet_dir)
    if not p.exists():
        raise SparkStorageError(f"Parquet path does not exist: {p}")
    env = probe_spark_environment()
    if env["hadoop_winutils_present"] or p.is_file():
        return spark.read.parquet(str(p))

    # On Windows without HADOOP_HOME/winutils.exe, Spark's HadoopFSUtils directory listing fails.
    # If single part-00000.parquet exists directly, Spark JVM reads that file natively;
    # for Hive-partitioned directories, read Arrow ParquetDataset cleanly -> Arrow-backed Spark DataFrame.
    direct_part = p / "part-00000.parquet"
    if direct_part.exists() and not any(d.is_dir() for d in p.iterdir()):
        return spark.read.parquet(str(direct_part))

    table = pq.ParquetDataset(str(p)).read()
    pdf = table.to_pandas()
    # Convert categorical Hive partition columns to plain str for clean Arrow Spark schema
    for col in pdf.columns:
        if str(pdf[col].dtype) == "category":
            pdf[col] = pdf[col].astype(str)
    return spark.createDataFrame(pdf)
