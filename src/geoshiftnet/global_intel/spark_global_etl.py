"""PySpark 3.5.5 Local ETL for Global Multi-Continent EO Pilot Indexing & Quality Control.

Isolated strictly inside .cache/global_intel/lake/ so LandWatch / Phase 8 lakes stay untouched.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

REPO_ROOT = Path(__file__).resolve().parents[3]
GLOBAL_LAKE_ROOT = REPO_ROOT / ".cache" / "global_intel" / "lake"


def run_global_pilot_spark_indexing(manifest_json_path: Path) -> Dict[str, Any]:
    """Indexes multi-continent chips into Parquet via PySpark local[2] & aggregates per-continent QC."""
    os.environ["PYSPARK_PYTHON"] = sys.executable
    os.environ["PYSPARK_DRIVER_PYTHON"] = sys.executable
    os.environ.setdefault("SPARK_LOCAL_IP", "127.0.0.1")
    from pyspark.sql import SparkSession
    from pyspark.sql import functions as F

    manifest = json.loads(manifest_json_path.read_text(encoding="utf-8"))
    ok_rows = [r for r in manifest.get("sites", []) if r.get("ok")]

    spark_local_dir = Path(tempfile.gettempdir()) / "orbinex_global_spark_tmp"
    spark_local_dir.mkdir(parents=True, exist_ok=True)
    GLOBAL_LAKE_ROOT.mkdir(parents=True, exist_ok=True)

    spark = (
        SparkSession.builder.master("local[2]")
        .appName("ORBINEX-Global-EO-Catalog-ETL")
        .config("spark.driver.memory", "1g")
        .config("spark.sql.shuffle.partitions", "2")
        .config("spark.ui.enabled", "false")
        .config("spark.local.dir", str(spark_local_dir))
        .getOrCreate()
    )
    try:
        flat_rows = [
            {
                "site_id": str(r["site_id"]),
                "continent": str(r["continent"]),
                "country": str(r["country"]),
                "biome": str(r["biome"]),
                "split_group": str(r["split_group"]),
                "utm_crs": str(r["utm_crs"]),
                "geodesic_area_km2": float(r["geodesic_area_km2"]),
                "before_date": str(r["before_scene"].get("datetime") or ""),
                "after_date": str(r["after_scene"].get("datetime") or ""),
                "before_cloud_pct": float(r["before_scene"].get("cloud_cover_pct") or 0.0),
                "after_cloud_pct": float(r["after_scene"].get("cloud_cover_pct") or 0.0),
                "joint_valid_overlap_pct": float(r["joint_valid_overlap_pct"]),
                "valid_labeled_px": int(r["reference_product"].get("valid_labeled_px") or 0),
                "size_mb": float(r["size_mb"]),
                "sha256": str(r["sha256"]),
            }
            for r in ok_rows
        ]
        df = spark.createDataFrame(flat_rows)
        out_parquet = GLOBAL_LAKE_ROOT / "manifests" / "global_scene_manifest.parquet"
        out_parquet.parent.mkdir(parents=True, exist_ok=True)
        # Write via PyArrow pandas fallback-safe write or direct Spark parquet
        pdf = df.toPandas()
        pdf.to_parquet(out_parquet, index=False)

        agg = (
            df.groupBy("continent")
            .agg(
                F.count("*").alias("site_count"),
                F.round(F.avg("joint_valid_overlap_pct"), 2).alias("mean_valid_overlap_pct"),
                F.round(F.avg("geodesic_area_km2"), 4).alias("mean_geodesic_area_km2"),
                F.sum("valid_labeled_px").alias("total_labeled_pixels"),
            )
            .orderBy("continent")
            .collect()
        )
        continent_summary = [row.asDict() for row in agg]
        summary_doc = {
            "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "spark_mode": "local[2]",
            "cluster_claimed": False,
            "parquet_path": str(out_parquet.relative_to(REPO_ROOT)).replace("\\", "/"),
            "indexed_sites": len(flat_rows),
            "continent_summary": continent_summary,
        }
        (GLOBAL_LAKE_ROOT / "manifests" / "spark_global_summary.json").write_text(
            json.dumps(summary_doc, indent=2), encoding="utf-8"
        )
        return summary_doc
    finally:
        spark.stop()
