# Apache Spark & PySpark Integration Audit (`research/SPARK_INTEGRATION_AUDIT.md`)

**Workspace:** `D:\orbinex-render-deploy`  
**Git Branch / HEAD:** `emergency-render-deploy` at `5f71da92a383c91ebece7d8051eec99ddb3b19cd` (`feat/satellite-foundation` untouched)  
**Isolated Python Environment:** `.venv-geoshift` (`Python 3.11.9`)

---

## 1. Environment & Compatibility Verification

| Component | Version / Path | Status | Findings |
|---|---|---|---|
| **Java Runtime** | `OpenJDK 17.0.17+10` (`Temurin`) | **VERIFIED** | Runs JVM Spark local mode cleanly on Windows 64-bit. |
| **PySpark** | `pyspark==3.5.5` (`py4j==0.10.9.7`) | **VERIFIED** | Requires `PYSPARK_PYTHON` and `PYSPARK_DRIVER_PYTHON` set to `sys.executable` (avoids Windows Microsoft Store `python3` alias), `spark.driver.host=127.0.0.1`, and `spark.driver.bindAddress=127.0.0.1`. |
| **Arrow / Parquet** | `pyarrow==26.0.1` | **INSTALLED & VERIFIED** | **`df.write.parquet()` throws `HADOOP_HOME / winutils.exe` error on Windows**, whereas `pyarrow.parquet` writes partitioned `.parquet` files cleanly without Hadoop binaries and **`spark.read.parquet(...)` + `toPandas()` (Arrow IPC) execute cleanly inside JVM Spark (`SPARK_READ_PARQUET_OK`, `ARROW_TOPANDAS_ROWS=2`).** On Linux/clusters with Hadoop libraries present, native `df.write.parquet()` succeeds automatically. |
| **Core ML / Geo** | `torch==2.10.0+cpu`, `numpy==2.2.6`, `scikit-learn==1.7.2`, `xgboost==3.2.0`, `lightgbm==4.7.0`, `rasterio==1.4.4`, `geopandas==1.1.4`, `shapely==2.1.2`, `xarray==2026.9.0`, `pystac-client==0.9.1` | **VERIFIED** | All `14/14` existing GeoShiftNet + Phase 18 pytest tests pass cleanly. |

---

## 2. Existing Components & Reusable Infrastructure

- **Existing Spark Module (`src/geoshiftnet/bigdata/spark_pipeline.py`):** Implements `create_spark_session`, SQL pixel aggregation, batched `approxQuantile` PSI drift, and `MLlib RandomForestClassifier`, returning `SparkGeospatialSummary`.
- **Existing Data, Models & Training (`src/geoshiftnet/`):**
  - `data/{dataset_registry.py,raster_loader.py,preprocessing.py,masks.py,tiling.py,splits.py,stac_client.py,provenance.py}` — includes verified PB `05.00` dark-water reflectance preservation.
  - `models/{spatial_encoder.py,temporal_encoder.py,domain_adapter.py,uncertainty.py,applicability.py,selective_prediction.py,geoshiftnet.py,baselines.py}` + `training/{losses.py,trainer.py}` + `evaluation/{metrics.py,validation_engine.py,leakage_checks.py}` + `change/transition_matrix.py`.
- **Existing Cached Satellite Data (`.cache/geoshiftnet/phase18_real/`, preserved untouched):**
  - `bengaluru_urban_mix_2021.npz` (`3,488,954` bytes)
  - `bengaluru_periurban_2021.npz` (`3,242,449` bytes)
  - `dhubri_brahmaputra_2021.npz` (`3,305,070` bytes)
  - `dhubri_brahmaputra_2020.npz` (`3,414,932` bytes)
  - `manifest.json` (`5,256` bytes)
- **Existing Experiment Artifacts (`research/artifacts/`, preserved untouched):**
  - `experiment_results.json` (`27,184` bytes — historical synthetic multi-seed runs)
  - `phase18_real_validation.json` (`66,948` bytes — Phase 18 real multi-seed + PySpark SQL/MLlib run)
- **Existing ORBINEX Web & Auth Integration:**
  - `src/lib/gee/{auth.ts,storage.ts}`, `src/lib/research/{client.ts,store.ts,route-utils.ts}`, `13` routes under `src/app/api/research/`, `src/components/geointel/GeoShiftResearchModal.tsx` (`454` lines, 5 tabs).

---

## 3. Gaps Identified & Integration Plan

| Missing Layer | Concrete Target Modules / Endpoints |
|---|---|
| **Modular Spark Infrastructure & Monitoring** | `spark_errors.py`, `spark_config.py`, `spark_session.py`, `spark_monitor.py`, `spark_metrics.py` |
| **Scene Registry, Distributed Tile Manifests & Parquet Lake** | `spark_storage.py`, `spark_manifest.py`, `spark_sql.py`, `spark_validation.py` |
| **File-Backed Spark -> PyTorch GeoShiftNet + Change End-to-End Pipeline** | `spark_jobs.py` (consumes Parquet tile manifests into PyTorch `GeoShiftNet`, Dual-Gate prediction, and geodesic/projected transition matrix without passing raw rasters through driver) |
| **ORBINEX Big Data APIs & Monitoring UI** | `/api/research/spark/{health,status,datasets,scenes,tiles,metrics,experiments}`, `/api/research/spark/jobs/{route,submit,[id]}`, `/api/research/geoshift/{execute,results}`, plus UI tab in `GeoShiftResearchModal.tsx` |
