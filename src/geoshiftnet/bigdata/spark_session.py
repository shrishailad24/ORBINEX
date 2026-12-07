"""Managed Apache Spark / PySpark SparkSession lifecycle and runtime capability checks."""

from __future__ import annotations

import os
import platform
import shutil
import subprocess
import sys
from contextlib import contextmanager
from typing import Any, Dict, Iterator, Optional

from .spark_config import SparkProfileConfig, get_spark_profile
from .spark_errors import SparkSessionError, sanitize_spark_error


def _detect_java_version() -> Optional[str]:
    java_bin = shutil.which("java")
    if not java_bin:
        return None
    try:
        out = subprocess.check_output([java_bin, "-version"], stderr=subprocess.STDOUT, text=True, timeout=5)
        return out.strip().splitlines()[0] if out.strip() else "unknown"
    except Exception:
        return None


def probe_spark_environment() -> Dict[str, Any]:
    """Reports real PySpark, PyArrow, Java, and Windows/HDFS availability cleanly without spawning JVM."""
    py_exe = sys.executable
    java_ver = _detect_java_version()
    pyspark_ver: Optional[str] = None
    pyarrow_ver: Optional[str] = None
    try:
        import pyspark

        pyspark_ver = pyspark.__version__
    except ImportError:
        pass
    try:
        import pyarrow

        pyarrow_ver = pyarrow.__version__
    except ImportError:
        pass

    hadoop_home = os.environ.get("HADOOP_HOME") or os.environ.get("hadoop.home.dir")
    has_winutils = bool(
        platform.system() != "Windows"
        or (hadoop_home and os.path.exists(os.path.join(hadoop_home, "bin", "winutils.exe")))
    )
    return {
        "available": bool(pyspark_ver and java_ver),
        "pyspark_version": pyspark_ver,
        "pyarrow_version": pyarrow_ver,
        "java_version": java_ver,
        "java_home": os.environ.get("JAVA_HOME"),
        "python_executable": py_exe,
        "platform": platform.system(),
        "hadoop_winutils_present": has_winutils,
        "parquet_write_backend": "spark_jvm" if has_winutils else "pyarrow_atomic_for_spark_sql_read",
        "hdfs_configured": bool(os.environ.get("GEOSHIFT_HDFS_URI")),
    }


class SparkSessionManager:
    """Reuses a single properly configured SparkSession and handles graceful shutdown."""

    def __init__(self, config: Optional[SparkProfileConfig] = None) -> None:
        self.config = config or get_spark_profile()
        self._spark = None

    def get_or_create(self):
        """Returns the active SparkSession, creating it lazily using isolated `.venv-geoshift` Python."""
        os.environ["PYSPARK_PYTHON"] = sys.executable
        os.environ["PYSPARK_DRIVER_PYTHON"] = sys.executable

        try:
            from pyspark.sql import SparkSession

            builder = (
                SparkSession.builder
                .master(self.config.master)
                .appName(self.config.app_name)
                .config("spark.driver.host", "127.0.0.1")
                .config("spark.driver.bindAddress", "127.0.0.1")
                .config("spark.driver.port", "0")
                .config("spark.blockManager.port", "0")
                .config("spark.python.worker.reuse", "true")
                .config("spark.driver.memory", self.config.driver_memory)
                .config("spark.executor.memory", self.config.executor_memory)
                .config("spark.sql.shuffle.partitions", str(self.config.shuffle_partitions))
                .config("spark.sql.execution.arrow.pyspark.enabled", str(self.config.arrow_enabled).lower())
                .config("spark.ui.enabled", "false")
            )
            self._spark = builder.getOrCreate()
            self._spark.sparkContext.setLogLevel("ERROR")
            return self._spark
        except Exception as exc:
            raise SparkSessionError(sanitize_spark_error(exc)) from exc

    def stop(self) -> None:
        """Stops the SparkSession gracefully if active."""
        if self._spark is not None:
            try:
                self._spark.stop()
            finally:
                self._spark = None


@contextmanager
def managed_spark_session(config: Optional[SparkProfileConfig] = None) -> Iterator[Any]:
    """Context manager guaranteeing clean SparkSession shutdown even on failure."""
    mgr = SparkSessionManager(config=config)
    spark = mgr.get_or_create()
    try:
        yield spark
    finally:
        mgr.stop()
