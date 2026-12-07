# ORBINEX Phase 4 — Apache Spark 3.5.5 ↔ MongoDB E2E Report

**Report Date:** 2026-12-06  
**Spark Execution Mode:** `local[2]` (`PySpark 3.5.5`, Eclipse Adoptium `JDK 17.0.17.10`)  
**MongoDB Connector Target:** `org.mongodb.spark:mongo-spark-connector_2.12:10.3.0` + `write_df_to_mongo_idempotent()` PyMongo fallback sink  
**Live Atlas Round-Trip Status:** **`BLOCKED` / NOT EXECUTED (`MONGODB_URI` absent from `.env.local`)**

> [!IMPORTANT]
> Local Spark tests passing with an in-memory `FakeDb` test double do **not** certify persistence against a live MongoDB Atlas cluster. Live Atlas read/write/read-back certification remains blocked on `.env.local` configuration.

---

## 1. Execution Tier Classification (Honest Separation)

| Layer / Verification Type | Status | What Actually Ran |
|---|---|---|
| **Unit-Tested Connector Logic** | **TESTED** | `connector_compatibility_report()`, `key_field` validation, retry backoff (`max_retries`), and `.cache/geoshiftnet/lake/dead_letter/` quarantine (`test_mongodb_and_spark_integration.py` + `test_phase4_migration_and_security.py`). |
| **Actual Spark `3.5.5` Execution (`local[2]`)** | **TESTED** | Real JVM PySpark `3.5.5` DataFrame construction, Spark SQL `selectExpr` transformation (`geodesicAreaKm2 * 1000000.0`), Parquet registry pipelines (`Jobs 1–4`), and micro-batch event deduplication (`20 / 20 pytest` passed). |
| **Mocked Spark ↔ MongoDB Integration** | **TESTED (MOCKED)** | `read_mongo_collection_spark()` $\to$ Spark SQL transform $\to$ `write_df_to_mongo_idempotent()` $\to$ `read_mongo_collection_spark()` against in-memory `_P4FakeDb` / `FakeCollection` doubles, plus `TimeoutError` failure propagation (`MONGODB_WRITE_FAILED`). |
| **Actual Live MongoDB Atlas Round-Trip** | **BLOCKED / NOT EXECUTED** | Halted cleanly because `.env.local` is missing and `MONGODB_URI` is unset. Zero writes reached Atlas `orbinex_dev`. |

---

## 2. Exact Command Executed Post-Final-Edit

```powershell
.\.venv-geoshift\Scripts\python.exe -m pytest src/geoshiftnet/tests/test_phase4_migration_and_security.py src/geoshiftnet/tests/test_mongodb_and_spark_integration.py src/geoshiftnet/tests/test_dhubri_v2_audit.py src/geoshiftnet/tests/test_geoshiftnet_v2.py
```

- **Collected:** `20` items | **Passed:** `20` | **Failed:** `0` | **Skipped:** `0` | **Warnings:** `0` | **Duration:** `137.49s`.
