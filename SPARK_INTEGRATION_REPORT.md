# ORBINEX — Apache Spark 3.5.5 Integration Report (Phase 3)

**Report Date:** 2026-12-06  
**Spark Version & Execution Mode:** Apache Spark **`3.5.5`** in **`local[2]`** mode inside `.venv-geoshift` + Eclipse Adoptium **JDK `17.0.17.10`**  
**Overall Phase Status:** **`COMPLETE` (Local Spark Pipelines, Idempotent PyMongo Sink, DLQ/Retry & Micro-Batch Event Streaming Verified; Live Atlas Write & Cluster Mode Pending External Credentials/Docker)**

> [!NOTE]
> All Spark executions on this workstation ran in **`local[2]`** mode. In accordance with scientific & operational honesty rules, UI/API telemetry reports local execution explicitly and does NOT represent it as a multi-node distributed production cluster.

---

## 1. Preserved Legacy Spark Modules + Newly Implemented Modules

- **Preserved Intact (`src/geoshiftnet/bigdata/`):** `spark_config.py`, `spark_session.py`, `spark_storage.py`, `spark_manifest.py`, `spark_validation.py`, `spark_pipeline.py`, `spark_sql.py`, `spark_jobs.py`, `spark_monitor.py`, `spark_metrics.py`, `spark_errors.py`, and `/api/research/spark/*` Next.js routes.
- **New Modular Spark $\leftrightarrow$ MongoDB Package (`src/geoshiftnet/spark/`):**
  - `spark/mongo/connector.py`: Official connector compatibility matrix (`org.mongodb.spark:mongo-spark-connector_2.12:10.3.0` matches Spark `3.5.x` + Scala `2.12`), plus tested **`write_df_to_mongo_idempotent()`** (PyMongo `UpdateOne` upserts with 3-attempt retry/backoff and dead-letter quarantine to `.cache/geoshiftnet/lake/dead_letter/`) and **`read_mongo_collection_spark()`**.
  - `spark/jobs/orbinex_pipelines.py`: Real PySpark pipelines over `.cache/geoshiftnet/phase18_real/`, `.cache/geoshiftnet/lake/experiments/dhubri_v2_audit/`, and `ai_model_inventory.json`:
    1. **Metadata Ingestion (`run_metadata_ingestion_job`):** Validates, deduplicates by `sceneId`, tags quality, groups by sensor/collection, and attaches WGS84 GeoJSON polygons for `2dsphere` storage.
    2. **Historical Analytics SQL (`run_historical_analytics_sql_job`):** Spark SQL aggregation over scenes grouped by `sensorFamily` and acquisition year (`SUBSTRING(acquisitionAt, 1, 4)`).
    3. **Environmental Analytics (`run_environmental_analytics_job`):** Strictly separates **Sentinel-2 L2A Optical** (`NDVI`, `MNDWI`) from **Sentinel-1 RTC SAR** (`VV_GAMMA0_DB`) metrics.
    4. **GeoShiftNet AI Registry Aggregation (`run_geoshiftnet_registry_job`):** Summarizes all `64` verified checkpoint records across `ai_inference_results`.
  - `spark/streaming/event_stream.py`: Spark event micro-batch processor (`EVENT_SCHEMA`, `dropDuplicates(["eventId"])`, DLQ rejection for missing `eventId`/`eventType`, and checkpoint offset ledger supporting both native Spark `writeStream` on Linux/Hadoop-enabled nodes and Spark DataFrame micro-batch offset fallback on Windows without `winutils.exe`).

---

## 2. Executed Verification & Real Test Results

- **`pytest src/geoshiftnet/tests/test_mongodb_and_spark_integration.py` (+ `test_dhubri_v2_audit.py` + `test_geoshiftnet_v2.py`):**
  - **`16 / 16` PASSED in `101.91s`** (0 failures, 0 skipped):
    - Verified real PySpark `3.5.5` Metadata Ingestion, duplicate-prevention re-run (`upserted == 0` on second run, `attempts == 2` after simulated write timeout), Spark SQL read-back (`read_mongo_collection_spark`), and DLQ quarantine (`dead_letter_count == 1`).
    - Verified Spark SQL Historical Analytics & sensor-separated Optical vs SAR Environmental Analytics.
    - Verified Spark AI Registry aggregation across `64` checkpoints.
    - Verified Spark event micro-batch deduplication (`2` valid events from `4` raw lines incl. 1 duplicate + 1 DLQ missing ID), checkpoint offset replay (`0` events on second call), alerts + audit writes.
- **`vitest run src/app/api/research/spark/spark-routes.test.ts`:** **`3 / 3` PASSED**.
