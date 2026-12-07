# ORBINEX — Apache PySpark 3.5.5 Verification & Recovery Report

**Report Date:** 2026-12-07  
**Repository:** `D:\orbinex-render-deploy`  
**Isolated Verification Run ID:** `orbinex-verify-20261207-1940` (`appName = ORBINEX-Verification-Spark`)  
**Spark Local Mode Status:** **`PASS`** (PySpark `3.5.5`, Java `17.0.17`, local `[2]` mode)  
**Kafka Integration Status:** **`BLOCKED`** (No Kafka broker, client library, or `KAFKA_*` env configured)

---

## 1. Environment & Root Cause of Earlier `WinError 10013` / `HADOOP_HOME` Messages

| Check | Verified State | Notes |
| :--- | :--- | :--- |
| Python Runtime | `3.11.9` (`D:\orbinex-render-deploy\.venv-geoshift\Scripts\python.exe`) | Isolated venv |
| Java Runtime | OpenJDK `17.0.17+10` (`JAVA_HOME = C:\Program Files\Eclipse Adoptium\jdk-17.0.17.10-hotspot\`) | Compatible with Spark 3.5.5 |
| PySpark / Scala / PyArrow | PySpark `3.5.5` / Scala `2.12.18` / PyArrow `26.0.1` | — |
| Previous `[WinError 10013]` Cause | Sandboxed command execution blocked local Py4J loopback socket (`127.0.0.1`) connections | When executed with normal local loopback sockets permitted, `SparkSessionManager` binds `127.0.0.1` cleanly on ephemeral driver/blockManager ports (`0`) without errors |
| Hadoop `winutils.exe` (`HADOOP_HOME` unset) | `hadoop_winutils_present: false` | Warning is non-fatal: `spark_session.py` pairs Spark SQL reads with `pyarrow_atomic_for_spark_sql_read` and `event_stream.py` executes `spark_microbatch_offset_fallback_no_winutils` with persistent checkpoint offset state |
| MongoDB Spark Connector | `org.mongodb.spark:mongo-spark-connector_2.12:10.3.0` (`connector_jar_loaded_in_jvm: false`) | Stages via `pymongo_idempotent_bulk_upsert` (`UpdateOne` bulk writes + retry/backoff + `dlq_*.json` quarantine) |

---

## 2. Fresh Isolated Spark Verification (`ORBINEX-Verification-Spark`)

Executed against an isolated temporary directory without modifying existing streaming checkpoints or stores:
1. **SparkSession Start & Shutdown:** **PASS** — `SPARK_VERSION: 3.5.5 APP_NAME: ORBINEX-Verification-Spark`.
2. **DataFrame & Spark SQL:** **PASS** — Executed grouped SQL aggregation (`[('bengaluru', 2, 0.88), ('dhubri', 1, 0.62)]`).
3. **Structured Streaming + Checkpoint Restart Recovery (2 Waves):** **PASS**
   - Wave 1 processed `1` valid event (`batches: 1`, `valid_events: 1`, `dead_letter_events: 0`).
   - Wave 2 resumed from the **same checkpoint directory**, ignored already-committed Wave 1 files, processed `1` valid new event, and routed `1` malformed empty-ID event to dead-letter (`batches: 1`, `valid_events: 1`, `dead_letter_events: 1`).

---

## 3. Existing Pytest Spark & Pipeline Results

- Executed `pytest src/geoshiftnet/tests/test_spark_architecture.py src/geoshiftnet/tests/test_mongodb_and_spark_integration.py src/geoshiftnet/tests/test_phase4_migration_and_security.py`: **`12/12` PASSED** (`0` failed, `0` errors).
- Executed remaining `12` `src/geoshiftnet/tests/test_*.py` suites: **`49 passed, 1 skipped`** (`0` failed).
- Combined Python pytest total across project: **`61 passed, 1 skipped, 0 failed, 0 errors`**.
