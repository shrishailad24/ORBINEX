# GeoShiftNet + ORBINEX Apache Spark Architecture

**Status:** Implemented & Verified Locally (Apache Spark `3.5.5` Local Mode; Windows `12`-CPU Host)  
**Primary Baseline Preserved:** `D:\orbinex-render-deploy\research\artifacts\phase18_real_validation.json` and `.cache/geoshiftnet/phase18_real/`

---

## 1. End-to-End Big Data + Geospatial AI Dataflow

The Spark Big Data subsystem acts as the ingestion, validation, metadata SQL, and distributed ETL layer feeding GeoShiftNet's PyTorch training and selective-prediction inference pipeline without breaking existing non-Spark ORBINEX or GEE functionality:

```
  [Cached Sentinel-2 L2A + ESA WorldCover .npz Archives] (.cache/geoshiftnet/phase18_real/)
                 │
                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 1. Spark Distributed Ingestion & Partition Validation               │
  │    src/geoshiftnet/bigdata/spark_manifest.py + _worker_fns.py       │
  │    • Deterministic 32x32 GeoTile slicing -> .npz tile files         │
  │    • RDD mapPartitions(inspect_tile_partition_worker) [NumPy-only]  │
  │    • Scene Registry Parquet (SHA-256, CRS, overlap %, cloud cover)  │
  │    • Hive-partitioned Tile Manifest Parquet (partitionBy region_id) │
  └──────────────┬───────────────────────────────┬──────────────────────┘
                 │                               │
                 ▼                               ▼
  ┌──────────────────────────────┐  ┌───────────────────────────────────┐
  │ 2. Spark SQL Analytics Views │  │ 3. Spark MLlib Feature ETL & RF   │
  │    spark_sql.py              │  │    spark_pipeline.py              │
  │    • satellite_scene_registry│  │    • 12-partition spectral/index  │
  │    • satellite_tile_manifest │  │      table (NDVI/NDWI/MNDWI/NDBI) │
  │    • spark_sql_region_summary│  │    • Decile Population Stability  │
  │      .parquet                │  │    • MLlib RandomForestClassifier  │
  └──────────────┬───────────────┘  └──────────────┬────────────────────┘
                 │                                 │
                 └───────────────┬─────────────────┘
                                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 4. File-Backed Parquet Manifest Handoff -> PyTorch GeoShiftNet      │
  │    spark_validation.py + spark_jobs.py                              │
  │    • Manifest paths resolved -> GeoTiles (0 leakage verified)       │
  │    • 3-seed PyTorch GeoShiftNet + Baselines + Gate 1/2 Calibration  │
  │    • WGS-84 PyProj Geodesic 2020->2021 Dual-Gate Transition Matrix  │
  │    • Atomic JSON + .npy outputs -> .cache/geoshiftnet/lake/         │
  └──────────────┬──────────────────────────────────────────────────────┘
                 │
                 ▼
  ┌─────────────────────────────────────────────────────────────────────┐
  │ 5. ORBINEX Web & API Layer (Fail-Closed RBAC)                       │
  │    src/app/api/research/{spark,geoshift}/* + GeoShiftResearchModal  │
  └─────────────────────────────────────────────────────────────────────┘
```

---

## 2. Python Module Map (`src/geoshiftnet/bigdata/`)

| Module | Responsibility | Key Exports |
|---|---|---|
| `spark_config.py` | Local vs. cluster profiles (`local[2]` / `spark://...`) and Lake directory setup | `SparkProfileConfig`, `get_spark_profile`, `ensure_lake_directories` |
| `spark_session.py` | Runtime probe (Java/PySpark/PyArrow/winutils), managed `SparkSession` bound to `127.0.0.1` | `probe_spark_environment`, `SparkSessionManager`, `managed_spark_session` |
| `spark_errors.py` | Typed error hierarchy & credential/path sanitization | `SparkIntegrationError`, `SparkSessionError`, `SparkStorageError`, `SparkValidationError` |
| `spark_storage.py` | Atomic JSON writes & cross-platform Apache Parquet read/write (`winutils`-aware) | `atomic_write_json`, `write_dataframe_parquet`, `read_parquet_spark` |
| `_worker_fns.py` | Minimal NumPy/Pathlib worker functions isolating executors from PyTorch/MLlib imports | `inspect_tile_partition_worker` |
| `spark_manifest.py` | Scene registry & 256-tile ingestion, RDD partition QC, Parquet persistence | `discover_and_ingest_to_parquet` |
| `spark_sql.py` | Spark SQL views (`satellite_scene_registry`, `satellite_tile_manifest`) & region rollups | `query_spark_sql_analytics` |
| `spark_validation.py` | Manifest-backed `GeoTile` hydration and spatial/temporal leakage gate checks | `load_geotiles_from_spark_manifest`, `validate_manifest_and_splits` |
| `spark_monitor.py` | Live `StatusTracker` inspection (`.getActiveJobsIds()`, JVM executor infos) | `get_spark_status_snapshot` |
| `spark_metrics.py` | Stage wall-clock latency and record-count telemetry collector | `SparkMetricsCollector`, `SparkStageMetric` |
| `spark_pipeline.py` | Preserved Phase 18 Spark SQL spectral/index ETL, decile PSI, and MLlib RF baseline | `run_pyspark_geospatial_pipeline`, `check_pyspark_runtime` |
| `spark_jobs.py` | End-to-end job orchestration, WGS-84 geodesic area, non-distributed scan baseline | `run_spark_geoshift_end_to_end`, `compute_geodesic_bbox_area_km2`, `list_spark_jobs` |

---

## 3. Data Lake Directory Layout (`.cache/geoshiftnet/lake/`)

* `metadata/satellite_scenes/satellite_scene_registry.parquet` — Scene-level catalog (`scene_id`, `mission`, `acquisition_date`, `region_id`, `domain_role`, `cloud_cover_avg_pct`, `valid_overlap_pct`, `sha256`, `reference_label_quality`).
* `manifests/tiles/satellite_tile_manifest.parquet/` — Hive-partitioned by `region_id` (`bengaluru_peri_2021`, `bengaluru_urban_2021`, `dhubri_2020`, `dhubri_2021`); stores tile bounds, CRS, file-backed `raster_path`, `valid_fraction`, `mean_ndvi`, and `processing_status` (`VALIDATED_READY`).
* `processed/raster_tiles/` — 256 uncompressed `.npz` files (`features`, `valid_mask`, `labels`) consumed on demand during PyTorch/baseline runs.
* `models/checkpoints/` — Resumable PyTorch checkpoints (`geoshiftnet_coral_seed{42,43,44}.pt`).
* `experiments/metrics/` — `spark_sql_region_summary.parquet`, `spark_geoshift_experiments.parquet`, and `latest_spark_geoshift_result.json`.
* `outputs/{landcover,uncertainty,applicability,transitions}/` — Spatial inference arrays (`.npy`) and geodesic 2020–2021 transition JSON.
* `jobs/` — Per-job state tracking files (`spark-gs-real-v1.json`).

---

## 4. Storage & Windows Execution Design Note

On Windows development hosts where `HADOOP_HOME` / `winutils.exe` is absent (`hadoop_winutils_present: false`, `hdfs_configured: false`), Hadoop native filesystem APIs fail on `df.write.parquet()` and partitioned directory globbing. `spark_storage.py` explicitly probes this state:
1. When `hadoop_winutils_present` is `false`, DataFrames are serialized atomically via PyArrow (`pyarrow.parquet.write_to_dataset` / `pq.write_table` with `snappy` compression and temp-directory `os.replace`) into standard Parquet directories.
2. Single-file Parquet directories (`part-00000.parquet`) are read natively via `spark.read.parquet(...)`; Hive-partitioned directories are loaded via `pyarrow.parquet.ParquetDataset` into Arrow-backed Spark DataFrames (`spark.sql.execution.arrow.pyspark.enabled=true`).
3. HDFS and distributed multi-node Spark clusters are **not** claimed as active in this environment; switching to Linux/cluster mode via `GEOSHIFT_SPARK_PROFILE=cluster` automatically uses native Spark JVM `df.write.parquet` and `spark.read.parquet`.

---

## 5. ORBINEX Backend API Routes (`src/app/api/research/`)

| Route | Method | Auth / RBAC | Purpose |
|---|---|---|---|
| `/api/research/spark/health` | `GET` | Public status probe | Returns PySpark/Java/PyArrow availability, Parquet artifact flags, and recent job count |
| `/api/research/spark/status` | `GET` | Token (`viewer`+) | Runs Python worker `spark_status` snapshot & latest artifact summary |
| `/api/research/spark/scenes` | `GET` | Token (`viewer`+) | Queries Spark SQL `satellite_scene_registry` view |
| `/api/research/spark/tiles` | `GET` | Token (`viewer`+) | Queries Spark SQL `satellite_tile_manifest` (`region` filter) |
| `/api/research/spark/jobs` | `GET` | Token (`viewer`+) | Lists recorded Spark jobs from `.cache/geoshiftnet/lake/jobs/` |
| `/api/research/spark/jobs/[id]` | `GET` | Token (`viewer`+) | Fetches specific Spark job state with regex path-traversal guard (`400`) |
| `/api/research/spark/jobs/submit` | `POST` | Token (`analyst`\|`admin`) | Spawns detached background Spark+GeoShiftNet pipeline (`202 Accepted`) |
| `/api/research/geoshift/execute` | `POST` | Token (`analyst`\|`admin`) | Triggers asynchronous GeoShiftNet job execution over Spark Parquet manifests |
| `/api/research/geoshift/results` | `GET` | Token (`viewer`+) | Returns `latest_spark_geoshift_result.json` (experiment metrics, drift, Dual-Gate, transitions) |
