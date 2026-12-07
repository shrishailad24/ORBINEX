# GeoShiftNet — Final Technical & Engineering Audit

**Repository:** `ORBINEX` (`D:\orbinex-render-deploy`, branch `emergency-render-deploy`, `HEAD` `5f71da9` + uncommitted PySpark & Satellite Intelligence extensions)  
**Primary Verified Benchmark Job:** `spark-gs-real-v1` (`.cache/geoshiftnet/lake/experiments/metrics/latest_spark_geoshift_result.json`)  
**Audit Date:** 2026-12-04

---

## 1. Duplicate Key & Code Integrity Verification (`src/app/api/satellite/report/route.ts`)

During the pre-handover code integrity check, [`src/app/api/satellite/report/route.ts`](file:///D:/orbinex-render-deploy/src/app/api/satellite/report/route.ts#L245-L330) was inspected directly across lines 245–330:

- `before_observation` (lines 270–280) and `after_observation` (lines 281–291) each contain **exactly one** `image_path_or_url` property (`resolvedBeforeImg || (hasValidBeforeObs ? beforeInputUrl : null)` and the corresponding after-observation fallback). No duplicate object literal keys remain.
- Earlier React key duplication reported in `SatelliteComparePanel.tsx` was resolved in the prior satellite intelligence overhaul (`SATELLITE_INTELLIGENCE_AUDIT.md`).

---

## 2. Live API & Runtime Verification

Probes executed directly against the running local Next.js server (`http://localhost:3000`):

| Endpoint | Observed Status | Key Verified Response Facts |
|---|---|---|
| `GET /api/health` | HTTP `200` | `status: "serving"`, `version: "2.0.0-verified"`, `python 3.11.9`, all 5 `satellite_workers` present (`processor.py`, `analyzer.py`, `aligner.py`, `specialist_ai.py`, `report_generator.py`), `.cache` ok |
| `GET /api/research/spark/health` | HTTP `200` | `ok: true`, `pyspark_version: "3.5.5"`, `pyarrow_version: "26.0.1"`, OpenJDK `17.0.17`, `.venv-geoshift\Scripts\python.exe`, `hadoop_winutils_present: false`, `hdfs_configured: false`, `parquet_write_backend: "pyarrow_atomic_for_spark_sql_read"`, all 5 lake artifacts `true` |
| `GET /api/satellite/compare?aoiId=default` | HTTP `400` | Returns `errorCode: "INVALID_AOI"` plus 4 AOI presets (`dhubri-assam`, `bengaluru-urban`, `western-ghats`, `prayagraj-sangam`) |
| `GET /api/satellite/compare?lat=26.02&lng=89.98&beforeDate=2020-01-15&afterDate=2024-01-15` | HTTP `200` | Valid live Dhubri Sentinel-2 compare discovery succeeded |

---

## 3. Satellite Intelligence & Commercial VHR Safety Audit

1. **Concentric STAC Discovery (`src/lib/satellite/stac-client.ts`):** Temporal search uses symmetric concentric date windows around requested observation dates, rejecting empty or malformed geometry queries (`INVALID_AOI`).
2. **AOI Validation & Tiling (`src/lib/satellite/aoi.ts`, `aoi-store.ts`):** Validates geographic coordinates and subdivides large AOIs (up to `40,000 km²` into 16 sub-tiles).
3. **Strict Commercial VHR Isolation (`airbus/planet/maxar.adapter.ts`, `vhr-safety.ts`, `vhr/order/route.ts`):** Commercial providers operate strictly in catalog/preview/quotation isolation with explicit audit logging; automated ordering without explicit operator credentials/action is blocked.
4. **Evidence-Gated PDF Dossier Generation (`report/route.ts`, `report_generator.py`):** Prevents fabricated change intelligence when historical or comparison imagery is missing.

---

## 4. Apache PySpark 3.5.5 Big Data Architecture Audit

### 4.1 Real Execution Scope vs. Explicitly Non-Claimed Infrastructure
- **Implemented & Verified:** Local Apache Spark `3.5.5` (`local[2]`, `driver_memory=2g`, `executor_memory=2g`, `shuffle_partitions=4`, `arrow_enabled=true`, `parquet_compression="snappy"`) paired with **PyArrow `26.0.1`** atomic Parquet persistence and **Spark SQL** analytics + **Spark MLlib Random Forest** (`numTrees=30`, `maxDepth=7`, `12` partitions, `96,384` valid pixels).
- **Explicitly NOT Configured (Never Claimed):** `hadoop_winutils_present: false`, `hdfs_configured: false`, no YARN, no Kafka streaming, no multi-node Spark cluster. Windows Hadoop `winutils.exe` absence is handled cleanly via PyArrow atomic staging for Parquet writes followed by native Spark SQL Parquet reads (`parquet_write_backend: "pyarrow_atomic_for_spark_sql_read"`).

### 4.2 Stage-by-Stage Observed Execution Profile (`spark-gs-real-v1`)
Total runtime on `12`-CPU Windows host (CPU-only, `torch 2.10.0+cpu`, `cuda_available: false`): **`817.7535s`**.

| Stage | Input Records | Output Records | Duration (s) |
|---|---:|---:|---:|
| `ingest_scenes_and_tile_slice` | 4 | 256 | 1.1655 |
| `write_scene_registry_parquet` | 4 | 4 | 13.8057 |
| `spark_distributed_tile_validation_parquet` | 256 | 256 | 49.7092 |
| `spark_sql_analytics` | 4 | 4 | 13.2750 |
| `hydrate_geotiles_from_parquet_manifest` | 256 | 256 | 14.3504 |
| `spark_mllib_rf_baseline` | 72 | 64 | 119.1485 |
| `pytorch_models_seed_42` | 72 | 64 | 194.3036 |
| `pytorch_models_seed_43` | 72 | 64 | 177.0495 |
| `pytorch_models_seed_44` | 72 | 64 | 174.8329 |

- **Overhead Comparison:** Non-distributed sequential scan of the 4 scenes / 256 tiles completes in **`0.4286s`**, whereas Spark RDD + Parquet validation takes **`49.7092s`**. On small local datasets (`256` tiles), JVM startup, Py4J serialization, and local task scheduling dominate wall time; Spark provides schema enforcement, SQL feature-shift summaries, MLlib benchmarking, and atomic Lake provenance rather than a local speed gain.
- **Note on Telemetry Field:** `peak_driver_rss_mb` records `0.0` in `latest_spark_geoshift_result.json` because memory sampling was not active during that run; peak RSS must be cited as unmeasured (`0.0` sentinel) rather than fabricated.
