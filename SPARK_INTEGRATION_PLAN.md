# ORBINEX — Apache Spark & MongoDB Integration Architecture Plan (Phase 1)

**Spark Engine:** PySpark `3.5.5` (JDK `17.0.17` verified locally)  
**Execution Modes:**
- **Mode 1 (`local`):** `local[2]` / `local[*]` inside isolated `.venv-geoshift` on Windows/single-node workstation — explicitly tagged `executionMode: "local"` in APIs and UI (never mislabeled as distributed production cluster).
- **Mode 2 (`cluster`):** Docker Compose Spark Master (`spark://spark-master:7077`) + configurable Spark Workers (`spark-worker-1`, `spark-worker-2`) for distributed evaluation.

**Core Architectural Principle:** Preserve **GDAL / Rasterio / PyProj** (`dhubri_raster_audit.py`, `aligner.py`, `analyzer.py`) for exact pixel-level projection, BOA radiometric scaling, COG windowed reads, and SAR dB calibration. Use **Apache Spark** for large-scale metadata ingestion, DataFrame validation, SQL temporal/environmental aggregation, feature analytics, GeoShiftNet batch orchestration, and Structured Streaming event pipelines integrated bidirectionally with **MongoDB**.

---

## 1. Modular Spark Package Architecture (`src/geoshiftnet/spark/`)

Unify and extend existing `src/geoshiftnet/bigdata/` (keeping full backward compatibility with all existing `/api/research/spark/*` callers and tests) into:

```text
src/geoshiftnet/spark/
├── __init__.py
├── config/          # SparkProfileConfig, MongoDB Spark options, streaming checkpoints
├── schemas/         # Explicit PySpark StructType schemas for all 5 pipelines + events
├── ingestion/       # STAC JSON / Phase18 NPZ / Dhubri manifest / JSONL event readers
├── processing/      # Metadata dedupe, bbox->GeoJSON checks, cloud/SCL quality validation
├── transformations/ # Spectral feature aggregation, temporal pair builder, SAR/optical split
├── analytics/       # Spark SQL queries (AOI, vegetation, water, flood, change trends)
├── streaming/       # Spark Structured Streaming pipelines + dead-letter handler
├── mongo/           # MongoDB-Spark Connector + PyMongo partition/micro-batch sink fallback
├── monitoring/      # Honest statusTracker telemetry, stage metrics, Mongo spark_jobs updates
├── jobs/            # CLI/API entrypoints for Jobs 1..5
└── tests/           # Unit & integration tests (Spark + SQL + streaming + MongoDB sink)
```

---

## 2. MongoDB $\leftrightarrow$ Spark Integration Design & Connector Decision

### Official Connector Strategy + Verified Compatibility Fallback
- **Primary Target (Spark `3.5.x`, Scala `2.12`):** Official MongoDB Spark Connector `org.mongodb.spark:mongo-spark-connector_2.12:10.3.0` passed via `spark.jars.packages` / pre-cached in Docker Spark image (`spark.mongodb.read.connection.uri`, `spark.mongodb.write.connection.uri`, `operationType=update`, `idFieldList=...`).
- **Windows / Offline Fallback Strategy (Documented):** Where Maven package fetching is blocked offline or Windows `winutils.exe` interferes with Hadoop FileOutputCommitter, Spark DataFrames write **idempotent partition bulk-upserts via PyMongo (`mapPartitions` / `foreachBatch`)** using `UpdateOne` + `upsert=True`, while also staging columnar Parquet snapshots via PyArrow (`spark_storage.py`).
- **Guarantees:**
  - **Idempotency:** Natural deterministic keys (`sceneId`, `changeId`, `eventId`, `recordId`) prevent duplicates on retries.
  - **Dead-Letter Handling:** Corrupt STAC items or malformed streaming events route cleanly to a `dead_letter_events` log/collection with error tracebacks instead of silent drops.
  - **Traceability:** Every Spark job creates a document in MongoDB `spark_jobs` (`startedAt`, `recordsIn`, `recordsOut`, `partitionCount`, `stageMetrics`, `checkpointPath`, `executionMode`).

---

## 3. Five Production Spark Pipelines (Processing Real ORBINEX Data)

### Job 1: Satellite Metadata Processing (`jobs/metadata_ingestion.py`)
- **Input:** Element84 / Planetary Computer STAC responses, `phase18_real/manifest.json`, `.cache/orbinex-data/shared-aois.json`, and `dhubri_provenance_manifest_v2.json`.
- **Spark Operations:**
  - Enforce explicit `StructType` schema; deduplicate by `sceneId`.
  - Normalize ISO timestamps to UTC, verify `[minLon, minLat, maxLon, maxLat]` containment and GeoJSON winding, flag missing bands / high cloud cover (`> 40%`), tag strict `sensorFamily` (`OPTICAL` vs `SAR` — never mixed).
  - Group statistics by AOI, constellation, MGRS tile, and year-month (`Spark SQL`).
- **Sink:** Upsert validated scene catalog into MongoDB `satellite_scenes` + quality audit into `data_provenance`.

### Job 2: Historical Satellite Analytics (`jobs/historical_analytics.py`)
- **Input:** Reads `satellite_scenes` and `satellite_observations` back from MongoDB + `.parquet` manifests.
- **Spark Operations (Spark SQL & Window Functions):**
  - Pair valid anniversary observations (`delta_days` modulo 365 seasonal offset filter).
  - Aggregate temporal coverage, cloud-free probability by month/AOI, and multi-year acquisition gaps.
- **Sink:** Persists AOI historical analytics summaries into `system_metrics` / analytical summary collections for `/api/analytics/historical`.

### Job 3: Environmental Analytics (`jobs/environmental_analytics.py`)
- **Input:** Rasterio-computed tile metrics from `dhubri_provenance_manifest_v2.json`, `.cache/geoshiftnet/phase18_real/*.npz`, and Parquet feature tables.
- **Spark Operations:**
  - Compute distribution quantiles (`NDVI`, `NDWI`, `MNDWI`, `NDBI`, `NDMI` for optical; $\gamma^0\text{ VV/VH dB}$ strictly isolated for SAR).
  - Compute population stability index (PSI) drift & net vs gross water/vegetation area trends (`km²`) with `SCL` mask uncertainty ceilings.
- **Sink:** Writes time-series metrics to MongoDB `vegetation_analysis`, `water_analysis`, `flood_analysis`, and `infrastructure_analysis`.

### Job 4: GeoShiftNet V2 / V2.1 Change Detection Orchestration (`jobs/change_detection_geoshift.py`)
- **Input:** Eligible valid temporal pairs queried from MongoDB `satellite_observations` + AOI constraints.
- **Spark Operations:**
  - Validate valid co-registered pairs (`crs_match == true`, overlap $\ge$ threshold).
  - Schedule PyTorch GeoShiftNet V2.1 (`C8_SiameseV2_Raw6_RadJitter`) / baseline inference workers across partitions / tile batches without moving heavy convolutions inside JVM.
  - Aggregate predicted probabilities, Dual-Gate uncertainty/AOA abstention rates, and `km²` change footprints.
- **Sink:** Persists outputs into MongoDB `change_detection_results`, `ai_inference_results`, and links `sparkJobId`.

### Job 5: Spark Structured Streaming Event Pipeline (`streaming/event_stream.py`)
- **Event Sources:** JSON event dropbox stream (`.cache/orbinex-events/incoming/*.json` file-stream with `maxFilesPerTrigger`, requiring zero external broker locally) **AND** optional Kafka topic (`orbinex.events`) profile in Docker Compose.
- **Tracked Event Types:** `scene_discovered`, `aoi_analysis_requested`, `job_submitted`, `ai_inference_completed`, `change_detected`, `flood_threshold_exceeded`, `report_generated`, `processing_failed`.
- **Operations:** Stateful watermark/deduplication (`dropDuplicates(["eventId"])`), rule evaluation (e.g., if `flood_threshold_exceeded` or `validOverlapPct < 50%` $\to$ generate structured alert), checkpointed offsets in `.cache/geoshiftnet/lake/checkpoints/streaming/`.
- **Sink (`foreachBatch`):** Idempotent bulk writes into MongoDB `alerts`, `audit_logs`, and status transitions in `processing_jobs`. *(Honesty invariant: explicitly tracks pipeline event latency without mislabeling archival imagery as real-time earth observation.)*

---

## 4. Spark Monitoring & FastAPI Microservice Bridge

- **Spark UI & Monitoring API:** Next.js (`/api/spark/health`, `/api/spark/jobs`) queries live `spark_jobs` from MongoDB **and** real JVM `SparkContext.statusTracker()` (`spark_monitor.py`), rendering active stages, records processed, bytes read/written, checkpoint directory status, and local-vs-cluster badge cleanly in UI.
- **Optional Python/FastAPI Sidecar (`src/geoshiftnet/api/server.py`, port `8001`):** Keeps PyTorch/PySpark/Motor/Rasterio warm in one persistent process (avoiding repeated JVM 5–10s cold starts per API call!) while keeping existing Next.js route contracts backwards compatible.
