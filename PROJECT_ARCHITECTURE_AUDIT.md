# ORBINEX — Complete Project Architecture Audit (Phase 0)

**Audit Date:** 2026-12-06  
**Repository Root:** `D:\orbinex-render-deploy` (linked foundation check: `c:\Users\shash\Downloads\ORBINEX-feat-satellite-foundation`)  
**Audit Method:** Direct full-stack inspection of runtime binaries, dependencies, frontend components, API routes, Python geospatial workers, Apache Spark modules, persistence files, and test suites.

---

## 1. Executive Summary

ORBINEX is currently a substantial **Next.js 16.5.0 + React 19.2.4 + Python 3.11 + PySpark 3.5.5 + PyTorch** geospatial intelligence platform. It already possesses working satellite imagery workflows, STAC integration, GDAL/Rasterio native COG analysis, PDF dossier generation (`ReportLab 4.5.1`), GeoShiftNet V2/V2.1 models, and a PySpark local ETL/SQL/MLlib layer.

However, under the mandatory **MongoDB + Apache Spark Enterprise Architecture** requirement, two critical infrastructure gaps exist:
1. **No Primary Persistent Operational Database (MongoDB is Absent):** All operational entities (`gee-jobs.json`, `research-experiments.json`, `research-validations.json`, `research-datasets.json`, `research-evidence.json`, `shared-aois.json`, `alerts.jsonl`, `vhr_order_authorizations.json`) are stored as flat local JSON/JSONL files under `.cache/orbinex-data/` guarded by in-process locks (`src/lib/gee/storage.ts`), which explicitly notes it is ephemeral and non-scalable across workers.
2. **Apache Spark Covers Batch Experiments Only (Missing MongoDB Connector & Structured Streaming):** While `src/geoshiftnet/bigdata/` implements PySpark `3.5.5` batch validation, Spark SQL, MLlib, and `.cache/geoshiftnet/lake/` Parquet staging, there is currently **no MongoDB–Spark source/sink connector**, **no Spark Structured Streaming pipeline**, **no Spark metadata ingestion into MongoDB**, and **no Dockerized MongoDB + Spark Master/Worker infrastructure** in `docker-compose.yml`.

---

## 2. Verified Runtime & Infrastructure Audit

| Component | Current Detected Status | Version / Path / Finding | Gap vs Mandatory Target |
|---|---|---|---|
| **Node.js / Next.js** | Installed & Running | Node (`C:\Program Files\nodejs\node.exe`), `next@16.5.0`, `react@19.2.4`, `typescript@5`, `vitest@5.0.5` | Missing `mongodb` / `mongoose` Node driver in `package.json`. |
| **Python Geointel / ReportLab** | Installed | System `Python 3.11` (`reportlab@4.5.1`, used by `getPythonBinary()`) | Missing `pymongo`, `motor`, `fastapi`. |
| **Python GeoShiftNet Venv** | Installed | `.venv-geoshift\Scripts\python.exe` (`Python 3.11.9`, `pyspark@3.5.5`, `rasterio@1.4.4`, `pyproj@3.7.2`, `torch`, `pyarrow`, `pytest`) | Missing `pymongo`, `motor`, `fastapi`, MongoDB Spark Connector JAR. |
| **Java Runtime (Spark JVM)** | Installed | Eclipse Adoptium JDK `17.0.17.10` | `JAVA_HOME` / `HADOOP_HOME/bin/winutils.exe` handling relies on PyArrow Parquet fallback (`spark_storage.py`). |
| **MongoDB Server & Shell** | **NOT INSTALLED** | `mongod => NOT_FOUND`, `mongosh => NOT_FOUND`, `C:\Program Files\MongoDB` absent | **BLOCKER FOR PHASE 2:** Needs MongoDB Community Server (+ Compass/Shell) or Docker Compose container. |
| **Docker / Container CLI** | **NOT INSTALLED** | `docker => NOT_FOUND`, `C:\Program Files\Docker` absent | **BLOCKER FOR PHASE 14 / CLUSTER MODE:** `docker-compose.yml` only defines OSIRIS (`osiris`, `nginx`, `osiris-intel`) with no MongoDB or Spark services. |
| **Apache Spark CLI** | Partial (PySpark wheel) | `spark-submit => NOT_FOUND` globally; runs via `.venv-geoshift` `pyspark==3.5.5` (`local[2]`) | Cluster submit & standalone master/worker daemons require Spark distribution or Docker Swarm/Compose Spark images. |

---

## 3. Current Architectural Layers & Strengths

1. **Frontend & Interactive Globe UI (`src/components/` & `src/app/`):**
   - App Router pages: `/` (`page.tsx`), `/docs`, `/privacy`.
   - Geospatial Intelligence UI (`src/components/geointel/`): `SatelliteComparePanel.tsx` (2,890+ lines), `ProfessionalComparisonViewer.tsx`, `Cesium3DViewer.tsx`, `DatasetCatalogueModal.tsx`, `GeeIntelligencePanel.tsx`, `GeoShiftResearchModal.tsx`, `OperationsCenterModal.tsx`.
   - Uses `maplibre-gl` (`6.7.0`), `cesium` (`1.148.1`), `react-map-gl`, `geotiff`, `onnxruntime-web`, `lightweight-charts`.
2. **Backend API Surface (`src/app/api/`):**
   - **Satellite Domain (`src/app/api/satellite/`):** `search`, `compare`, `process`, `align`, `analyse`, `analytical`, `aoi`, `asset`, `report`, `stream`, `vhr/*`, `ai/*`.
   - **Research & Big Data Domain (`src/app/api/research/`):** `health`, `datasets`, `experiments`, `validation`, `drift`, `change`, `evidence`, `multimodal`, `geoshift`, `reports`, and `spark/{health,status,scenes,tiles,jobs,jobs/submit,jobs/[id]}`.
   - **GEE & Geointel Ops (`src/app/api/gee/`, `src/app/api/geointel/`):** `ops`, `gee/aoi`, `gee/jobs`, `gee/imagery`, `gee/analysis`, `gee/reports`.
   - **OSINT / Earth Observation Feeds:** `aircraft`, `maritime`, `earthquakes`, `fires`, `gdelt`, `conflicts`, `cctv`, `air-quality`, `space-weather`, `health`.
   - **Python Worker Bridge (`src/geoshiftnet/api/worker.py`):** Next.js invokes isolated Python subprocesses rather than running a persistent FastAPI/async microservice.
3. **Satellite Science & Dual-Sensor V2 Upgrade (`src/lib/satellite/` & `src/geoshiftnet/v2/dhubri_raster_audit.py`):**
   - Strictly separates **Sentinel-2 L2A Multispectral Optical** (`B02–B08, B11–B12, SCL` at `10 m/20 m`, handling `earthsearch:boa_offset_applied=True` to prevent `-1000 DN` double subtraction) from **Sentinel-1 C-Band SAR RTC** (`gamma0 VV/VH` $\to 10\log_{10}$ dB) and **Visible RGB Experimental Proxies (`VGRR/VGBR`)**.
   - Fixes Dhubri `5 km` buffer WGS84 geodesic precision (`[89.930018, 25.975084, 90.029982, 26.064916]`, `99.5878 km²`) vs enclosing `10 m` `EPSG:32645` raster grid (`104.35 km²`) and `10 km` store preset (`398.34 km²`).
   - Preserves original downloads/reports while generating versioned 6-page cryptographic PDFs (`reports/DHUBRI_INTELLIGENCE_REPORT_V2.pdf`).
4. **Apache Spark 3.5.5 Big Data Foundation (`src/geoshiftnet/bigdata/`):**
   - Clean modular package: `spark_config.py`, `spark_session.py`, `spark_storage.py`, `spark_manifest.py`, `spark_validation.py`, `spark_pipeline.py`, `spark_sql.py`, `spark_jobs.py`, `spark_monitor.py`, `spark_metrics.py`, `spark_errors.py`.
   - Real Spark RDD validation, Spark SQL regional aggregations, MLlib Random Forest baselines, and PyArrow-backed Parquet tables under `.cache/geoshiftnet/lake/`.
   - **Constraint Honesty (`spark_monitor.py` & `spark_session.py`):** Explicitly surfaces local mode (`local[2]`) and PyArrow Parquet staging when Windows `winutils.exe` is absent.
5. **GeoShiftNet AI Research Suite (`src/geoshiftnet/`):**
   - Preserves all 479 cached metadata/dataset/checkpoint JSON/NPZ/Parquet artifacts under `.cache/`, Phase 18 Dhubri & Bengaluru Sentinel-2 + WorldCover cubes, V2 physics features (`features.py`, `models_v2.py`, `calibration_v2.py`), and V2.1 OOD diagnostic benchmarks (`0.2358 ± 0.0055` F1 vs frozen `Siamese U-Net` `0.2220` F1 on OSCD — never inflated to 90%+).

---

## 4. Critical Architectural Problems & Missing Integrations

1. **Fragmented Flat-File State (`.cache/orbinex-data/*.json` & `.cache/geoshiftnet/lake/jobs/*.json`):**
   - No atomic cross-collection transactions, no geospatial `2dsphere` querying over scenes/AOIs/changes, no indexing, and no multi-process durability.
   - `gee-jobs.json` (`140 KB`) + `research-experiments.json` (`88.5 KB`) + 135 CSVs sit loosely on disk without queryable relational links to Spark job IDs or STAC scenes.
2. **Authentication & RBAC Is Header/Env Token Based (`src/lib/gee/auth.ts`, `route-utils.ts`):**
   - No `users` collection in MongoDB; roles (`viewer`, `analyst`, `admin`) rely on stateless header/session tokens rather than database-backed user accounts, hashed credentials/API keys, or persistent audit trails.
3. **Spark Disconnected from Interactive ORBINEX Satellite Discovery & AOI Flows:**
   - Spark currently runs only when triggered via Research modal (`/api/research/spark/*`) on static cached NPZ scenes (`phase18_real`).
   - Satellite discovery (`/api/satellite/search`, `/api/satellite/compare`), interactive change detection (`/api/satellite/analyse`), and PDF exports (`/api/satellite/report`) neither write metadata into MongoDB nor attach verifiable Spark `job_id` + MongoDB `result_id` provenance links (though Dhubri V2 PDF includes payload SHA-256).
4. **No Spark Structured Streaming:**
   - Event logging (`alerts.jsonl`, audit entries, GEE/research jobs) happens synchronously on HTTP requests; there is no continuous Spark Structured Streaming listener processing platform events into MongoDB.
5. **Dual Python Environment Split:**
   - System Python (`python`) owns `reportlab` (PDF generation), while `.venv-geoshift` owns `pyspark`, `torch`, `rasterio`, `pyproj`. Any future unified FastAPI / Spark-Mongo worker should standardize dependencies into `.venv-geoshift` (or explicit container images) to eliminate runtime `ModuleNotFoundError` friction.
6. **Outdated Infrastructure Templates:**
   - `docker-compose.yml` targets the upstream `osiris` footprint (`osiris`, `osiris-cache`, `osiris-intel`) and omits MongoDB (`mongo:7`), Mongo Express/Compass config, Spark Master (`bitnami/spark`), Spark Workers, and shared Parquet/raster volumes.

---

## 5. Summary Verdict

ORBINEX has a **strong scientific and UI/ML core**, including real PySpark `3.5.5` processing and verified Sentinel-1/Sentinel-2 workflows. Upgrading it cleanly without regressions requires installing **MongoDB + PyMongo + Node `mongodb` driver** (and **Docker** for distributed cluster/container deliverables), migrating `.cache/orbinex-data/*.json` into indexed GeoJSON MongoDB collections, bridging PySpark 3.5.5 bidirectionally with MongoDB (`batch + Structured Streaming`), and wiring those real persisted records into existing Next.js dashboards and PDF dossiers.
