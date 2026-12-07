"""ORBINEX — PySpark 3.5.5 Batch & Spark SQL Pipelines Processing Real Project Data."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from pyspark.sql import functions as F
from pyspark.sql.types import BooleanType, DoubleType, IntegerType, StringType, StructField, StructType

from ...db.mongo_client import bbox_to_geojson_polygon
from ..mongo.connector import write_df_to_mongo_idempotent

REPO_ROOT = Path(__file__).resolve().parents[4]
DHUBRI_MANIFEST = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "dhubri_v2_audit" / "dhubri_provenance_manifest_v2.json"
PHASE18_MANIFEST = REPO_ROOT / ".cache" / "geoshiftnet" / "phase18_real" / "manifest.json"
MODEL_INV_JSON = REPO_ROOT / "ai_model_inventory.json"

SCENE_SCHEMA = StructType([
    StructField("sceneId", StringType(), False),
    StructField("collection", StringType(), False),
    StructField("platform", StringType(), False),
    StructField("sensorFamily", StringType(), False),
    StructField("acquisitionAt", StringType(), True),
    StructField("cloudCoverPct", DoubleType(), True),
    StructField("mgrsTile", StringType(), True),
    StructField("processingBaseline", StringType(), True),
    StructField("boaOffsetApplied", BooleanType(), True),
    StructField("epsg", StringType(), True),
    StructField("resolutionM", DoubleType(), True),
    StructField("validOverlapPct", DoubleType(), True),
    StructField("dataGateway", StringType(), True),
])


def _load_real_scene_rows() -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    if DHUBRI_MANIFEST.exists():
        m = json.loads(DHUBRI_MANIFEST.read_text(encoding="utf-8"))
        s2 = m.get("sentinel2_l2a_audit", {})
        for slot in ("before_scene", "after_scene"):
            sc = s2.get(slot, {})
            if sc.get("scene_id"):
                rows.append({
                    "sceneId": sc["scene_id"],
                    "collection": "sentinel-2-l2a",
                    "platform": str(sc.get("platform") or "sentinel-2b"),
                    "sensorFamily": "OPTICAL",
                    "acquisitionAt": str(sc.get("datetime") or ""),
                    "cloudCoverPct": float(sc["stac_cloud_cover_tile_pct"]) if sc.get("stac_cloud_cover_tile_pct") is not None else None,
                    "mgrsTile": str(sc.get("mgrs_tile") or "MGRS-45RYJ"),
                    "processingBaseline": str(sc.get("processing_baseline") or ""),
                    "boaOffsetApplied": bool(sc.get("earthsearch_boa_offset_applied", False)),
                    "epsg": str(sc.get("aoi_crs") or "EPSG:32645"),
                    "resolutionM": 10.0,
                    "validOverlapPct": float(sc.get("valid_pixel_pct") or 0.0),
                    "dataGateway": str(s2.get("data_gateway") or ""),
                })
        s1_rtc = m.get("sentinel1_sar_audit", {}).get("rtc_executed_analysis", {})
        for slot in ("before_scene", "after_scene"):
            sc = s1_rtc.get(slot, {})
            if sc.get("scene_id"):
                rows.append({
                    "sceneId": sc["scene_id"],
                    "collection": "sentinel-1-rtc",
                    "platform": "sentinel-1a",
                    "sensorFamily": "SAR",
                    "acquisitionAt": str(sc.get("datetime") or ""),
                    "cloudCoverPct": None,
                    "mgrsTile": "MGRS-45RYJ",
                    "processingBaseline": None,
                    "boaOffsetApplied": None,
                    "epsg": str(s1_rtc.get("crs") or "EPSG:32645"),
                    "resolutionM": 10.0,
                    "validOverlapPct": float(s1_rtc.get("valid_pct") or 100.0),
                    "dataGateway": str(s1_rtc.get("data_gateway") or ""),
                })

    if PHASE18_MANIFEST.exists():
        pm = json.loads(PHASE18_MANIFEST.read_text(encoding="utf-8"))
        entries = pm if isinstance(pm, list) else (
            [dict(region=k, **v) for k, v in (pm.get("regions") or {}).items() if isinstance(v, dict)]
            if isinstance(pm, dict) else []
        )
        for idx, entry in enumerate(entries):
            if not isinstance(entry, dict):
                continue
            rname = str(entry.get("region") or entry.get("name") or f"phase18_{idx}")
            scenes = entry.get("scenes") if isinstance(entry.get("scenes"), list) else []
            for s_idx, sc in enumerate(scenes):
                sid = sc.get("scene_id") if isinstance(sc, dict) else sc
                if not sid:
                    continue
                rows.append({
                    "sceneId": str(sid),
                    "collection": "sentinel-2-l2a",
                    "platform": str(sc.get("platform") if isinstance(sc, dict) else "sentinel-2"),
                    "sensorFamily": "OPTICAL",
                    "acquisitionAt": str((sc.get("datetime") if isinstance(sc, dict) else None) or entry.get("date") or "2021-03-22T00:00:00Z"),
                    "cloudCoverPct": 1.0,
                    "mgrsTile": rname,
                    "processingBaseline": None,
                    "boaOffsetApplied": None,
                    "epsg": "EPSG:4326",
                    "resolutionM": 10.0,
                    "validOverlapPct": 100.0,
                    "dataGateway": "phase18_real_cache",
                })
    return rows


def run_metadata_ingestion_job(spark, *, db_factory: Optional[Callable[[], Any]] = None) -> Dict[str, Any]:
    """Job 1: Deduplicate, normalize timestamps, validate sensors/coords & group scenes with Spark DataFrames."""
    raw_rows = _load_real_scene_rows()
    df = spark.createDataFrame(raw_rows, schema=SCENE_SCHEMA)

    canonical_poly = bbox_to_geojson_polygon([89.930018, 25.975084, 90.029982, 26.064916])
    cleaned = (
        df.dropDuplicates(["sceneId"])
        .withColumn("acqDate", F.substring(F.col("acquisitionAt"), 1, 10))
        .withColumn("sensorFamily", F.upper(F.col("sensorFamily")))
        .withColumn("qualityFlag", F.when(F.col("validOverlapPct") >= 95.0, F.lit("HIGH_QUALITY")).otherwise(F.lit("CHECK_COVERAGE")))
    )

    by_sensor = [r.asDict() for r in cleaned.groupBy("sensorFamily", "collection").agg(
        F.count("*").alias("scene_count"),
        F.round(F.avg("validOverlapPct"), 3).alias("avg_valid_overlap_pct"),
    ).collect()]

    # Attach canonical polygon for MongoDB 2dsphere index compatibility before sink write
    mongo_df = cleaned.withColumn("geometryJson", F.lit(json.dumps(canonical_poly)))
    mongo_docs = []
    for r in mongo_df.collect():
        d = r.asDict()
        d["geometry"] = json.loads(d.pop("geometryJson"))
        mongo_docs.append(d)

    sink_status = {"ok": False, "code": "SKIPPED_NO_URI"}
    if db_factory is not None:
        df_sink = spark.createDataFrame([{**d, "geometry": canonical_poly} for d in mongo_docs])
        sink_status = write_df_to_mongo_idempotent(df_sink, "satellite_scenes", "sceneId", db_factory=db_factory)

    return {
        "job_name": "metadata_ingestion",
        "spark_version": spark.version,
        "master": spark.sparkContext.master,
        "input_rows": len(raw_rows),
        "deduped_rows": cleaned.count(),
        "grouped_by_sensor": by_sensor,
        "mongo_sink": sink_status,
    }


def run_historical_analytics_sql_job(spark) -> Dict[str, Any]:
    """Job 2: Spark SQL historical breakdown across sensors, tiles, and years."""
    raw_rows = _load_real_scene_rows()
    df = spark.createDataFrame(raw_rows, schema=SCENE_SCHEMA)
    df.createOrReplaceTempView("orbinex_scenes")
    sql_df = spark.sql("""
        SELECT
            sensorFamily,
            SUBSTRING(acquisitionAt, 1, 4) AS acq_year,
            COUNT(*) AS scene_count,
            ROUND(AVG(validOverlapPct), 3) AS mean_valid_overlap_pct,
            ROUND(AVG(resolutionM), 2) AS mean_gsd_m
        FROM orbinex_scenes
        GROUP BY sensorFamily, SUBSTRING(acquisitionAt, 1, 4)
        ORDER BY acq_year ASC, sensorFamily ASC
    """)
    return {
        "job_name": "historical_analytics_sql",
        "spark_version": spark.version,
        "master": spark.sparkContext.master,
        "summary_rows": [r.asDict() for r in sql_df.collect()],
    }


def run_environmental_analytics_job(spark, *, db_factory: Optional[Callable[[], Any]] = None) -> Dict[str, Any]:
    """Job 3: Sensor-separated Spark analytics over optical NDVI/MNDWI/NDBI and SAR RTC gamma0."""
    if not DHUBRI_MANIFEST.exists():
        return {"job_name": "environmental_analytics", "ok": False, "error": "dhubri_provenance_manifest_v2.json missing"}

    m = json.loads(DHUBRI_MANIFEST.read_text(encoding="utf-8"))
    cs = m["sentinel2_l2a_audit"]["change_statistics"]
    s1 = m["sentinel1_sar_audit"]["rtc_executed_analysis"]
    poly = bbox_to_geojson_polygon(m["aoi"]["canonical_5km_bbox_wgs84"])

    records = [
        {"metricKey": "optical_water_gain", "sensorFamily": "OPTICAL_SENTINEL2_L2A", "indicator": "MNDWI", "areaKm2": float(cs["water_gain"]["area_km2"]), "pctValid": float(cs["water_gain"]["pct_valid"])},
        {"metricKey": "optical_water_loss", "sensorFamily": "OPTICAL_SENTINEL2_L2A", "indicator": "MNDWI", "areaKm2": float(cs["water_loss"]["area_km2"]), "pctValid": float(cs["water_loss"]["pct_valid"])},
        {"metricKey": "optical_veg_gain", "sensorFamily": "OPTICAL_SENTINEL2_L2A", "indicator": "NDVI", "areaKm2": float(cs["vegetation_gain"]["area_km2"]), "pctValid": float(cs["vegetation_gain"]["pct_valid"])},
        {"metricKey": "optical_veg_loss", "sensorFamily": "OPTICAL_SENTINEL2_L2A", "indicator": "NDVI", "areaKm2": float(cs["vegetation_loss"]["area_km2"]), "pctValid": float(cs["vegetation_loss"]["pct_valid"])},
        {"metricKey": "sar_specular_water", "sensorFamily": "SAR_SENTINEL1_RTC", "indicator": "VV_GAMMA0_DB", "areaKm2": float(s1["specular_water_decrease_gt3db_km2"]), "pctValid": float(s1["valid_pct"])},
        {"metricKey": "sar_rough_emergence", "sensorFamily": "SAR_SENTINEL1_RTC", "indicator": "VV_GAMMA0_DB", "areaKm2": float(s1["rough_surface_increase_gt3db_km2"]), "pctValid": float(s1["valid_pct"])},
    ]
    df = spark.createDataFrame(records)
    agg = [r.asDict() for r in df.groupBy("sensorFamily").agg(
        F.count("*").alias("indicator_count"),
        F.round(F.sum("areaKm2"), 4).alias("total_signal_area_km2"),
    ).collect()]

    sink_res = None
    if db_factory is not None:
        veg_df = spark.createDataFrame([{
            "recordId": "spark-env-dhubri-veg-v2",
            "aoiId": "dhubri-assam-5km-canonical",
            "sensorFamily": "OPTICAL_SENTINEL2_L2A",
            "vegGainKm2": float(cs["vegetation_gain"]["area_km2"]),
            "vegLossKm2": float(cs["vegetation_loss"]["area_km2"]),
            "aoiGeometry": poly,
            "acquisitionAt": m["sentinel2_l2a_audit"]["after_scene"]["datetime"],
        }])
        sink_res = write_df_to_mongo_idempotent(veg_df, "vegetation_analysis", "recordId", db_factory=db_factory)

    return {
        "job_name": "environmental_analytics",
        "spark_version": spark.version,
        "sensor_separated_totals": agg,
        "mongo_sink": sink_res,
    }


def run_geoshiftnet_registry_job(spark, *, db_factory: Optional[Callable[[], Any]] = None) -> Dict[str, Any]:
    """Job 4: Aggregate verified AI model inventory checkpoints + evaluation provenance in Spark."""
    if not MODEL_INV_JSON.exists():
        return {"job_name": "geoshiftnet_registry_aggregation", "ok": False, "error": "ai_model_inventory.json missing"}
    inv = json.loads(MODEL_INV_JSON.read_text(encoding="utf-8"))
    ckpts = inv.get("discovered_checkpoints", [])
    rows = [
        {
            "inferenceId": f"ckpt:{c['sha256'][:16]}",
            "modelName": str(c.get("model_name") or "Unknown"),
            "modelVersion": str(c.get("version") or "unknown"),
            "evaluationScope": "checkpoint_verification",
            "status": str(c.get("status") or "UNKNOWN"),
            "sizeBytes": int(c.get("size_bytes") or 0),
            "inferMsCpu": float(c["infer_ms_cpu"]) if c.get("infer_ms_cpu") is not None else None,
            "checkpointPath": str(c.get("checkpoint_path") or ""),
            "executedAt": inv.get("generated_at_utc") or datetime.now(timezone.utc).isoformat(),
        }
        for c in ckpts
    ]
    df = spark.createDataFrame(rows)
    grouped = [r.asDict() for r in df.groupBy("modelName", "status").agg(
        F.count("*").alias("checkpoint_count"),
        F.round(F.avg("inferMsCpu"), 2).alias("mean_cpu_infer_ms"),
    ).collect()]

    sink_res = None
    if db_factory is not None:
        sink_res = write_df_to_mongo_idempotent(df, "ai_inference_results", "inferenceId", db_factory=db_factory)

    return {
        "job_name": "geoshiftnet_registry_aggregation",
        "spark_version": spark.version,
        "total_checkpoints": len(rows),
        "model_summary": grouped,
        "mongo_sink": sink_res,
    }
