# ORBINEX — Existing Features, Modules, Datasets & Checkpoints Inventory (Phase 0)

**Inventory Date:** 2026-12-06  
**Preservation Policy:** Every asset, dataset, model weight, experiment output, and working feature listed below MUST remain intact across all upcoming MongoDB + Apache Spark integration phases.

---

## 1. Frontend Modules & Pages (`src/app/` & `src/components/`)

| Category | Key Files | Capabilities Currently Working | Persistence Today |
|---|---|---|---|
| **App Pages** | `src/app/page.tsx`, `src/app/docs/page.tsx`, `src/app/privacy/page.tsx` | Main MapLibre/Cesium OSINT + Satellite HUD, interactive API documentation (`apiCatalog.ts`, `EndpointCard.tsx`), privacy policy | Stateless / Browser URL |
| **Satellite Compare & Intelligence** | `src/components/geointel/SatelliteComparePanel.tsx`, `ProfessionalComparisonViewer.tsx`, `Cesium3DViewer.tsx` | Preset & custom AOIs (`5 km` WGS84 Dhubri buffer `99.59 km²`), Sentinel-1/2 & VHR catalog discovery, swipe/side-by-side sync viewer, automated spectral analysis, UI modality/provenance badges (`VERIFIED · S2 L2A`, `UNVERIFIED · SAR GRD`, `EXPERIMENTAL · RGB PROXY`), PDF export | Client React state + API JSON responses |
| **Dataset Catalogue & Research** | `src/components/geointel/DatasetCatalogueModal.tsx`, `GeoShiftResearchModal.tsx` | 38+ dataset catalogue browsing/acquisition (`SECOND`, `xView2`, `SpaceNet`, `BigEarthNet`, `SEN12MS`, etc.), GeoShiftNet V2 experiment dashboard, Spark monitoring tab (`sparkHealth`, `sparkStatus`, `sparkGeoResult`), multimodal benchmarks | `.cache/orbinex-data/research-*.json` + `.cache/geoshiftnet/lake/` |
| **GEE & Operations Center** | `src/components/geointel/GeeIntelligencePanel.tsx`, `OperationsCenterModal.tsx` | Saved AOIs, indices/change jobs, intelligence alert rules, RBAC role switcher (`viewer`/`analyst`/`admin`), governance audit view | `.cache/orbinex-data/gee-jobs.json`, `shared-aois.json`, `alerts.jsonl` |
| **Live OSINT & Vision Modules** | `Aircraft`, `Maritime`, `Earthquakes`, `LiveAlerts`, `FlightWatchPanel`, `CameraVision`, `MarketsPanel`, `ScmPanel`, `OsintPanel` | Multi-layer live map feeds (`src/lib/vision/*`, `src/app/api/{aircraft,maritime,fires,earthquakes,gdelt,conflicts}/*`) | External keyless APIs + HTTP caching |

---

## 2. Backend API Inventory (`src/app/api/`)

### A. Satellite Imagery & Analysis (`/api/satellite/*`)
- `search/route.ts` & `compare/route.ts`: Element84 Earth Search STAC discovery, tolerance windows, cloud-cover filtering, unavailability codes.
- `process/route.ts` & `align/route.ts`: Python cropping, contrast stretching, and sub-pixel raster co-registration (`aligner.py`, `processor.py`, `image-processor.ts`).
- `analyse/route.ts` & `analytical/route.ts`: Automated spectral proxy & multispectral analysis (`analyzer.py`).
- `report/route.ts`: Evidence-gated (`FULL_INTELLIGENCE_DOSSIER` / `SINGLE_OBSERVATION_REPORT` / `AVAILABILITY_REPORT`) PDF generation via `report_generator.py`, modality-aware methodology & SHA-256 payload digest.
- `aoi/route.ts`, `asset/route.ts`, `stream/route.ts`, `vhr/{search,quote,order,retrieve}/route.ts`, `ai/{infer,feedback}/route.ts`.

### B. GeoShiftNet Research & Apache Spark (`/api/research/*`)
- `health/route.ts`: Python environment, CPU/CUDA, classes, Prithvi status probe.
- `spark/{health,status,scenes,tiles,jobs,jobs/submit,jobs/[id]}/route.ts`: PySpark environment probe (`spark/health`), active Spark jobs list (`spark/jobs`), Spark scene/tile lake inspection (`spark/scenes`, `spark/tiles`), background job submission (`spark/jobs/submit`, HTTP 202), live job polling (`spark/jobs/[id]`).
- `datasets/route.ts`, `experiments/{route.ts,[id]/train,metrics,cancel}`, `validation/run`, `drift/analyze`, `change/analyze`, `evidence/route.ts`, `multimodal/route.ts`, `geoshift/{execute,results}/route.ts`, `reports/[id]/route.ts`.

### C. GEE & Geointel Operations (`/api/gee/*`, `/api/geointel/*`, `/api/datasets/*`)
- `/api/gee/{health,aoi,aoi/[id],imagery/search,imagery/composite,analysis/indices,analysis/change,analysis/export,jobs/[id],reports}`
- `/api/geointel/ops`
- `/api/datasets/{catalog,discover,acquire,manifest}`

---

## 3. Existing Python Geospatial, Big Data & AI Modules

1. **Apache Spark 3.5.5 Big Data Layer (`src/geoshiftnet/bigdata/`):**
   - `spark_config.py` (`local[2]` vs `cluster` profiles, structured `.cache/geoshiftnet/lake/` directories)
   - `spark_session.py` (`SparkSessionManager`, JVM & `winutils.exe` environment probe)
   - `spark_storage.py` (Atomic JSON + PyArrow Parquet writer / Spark native Parquet reader)
   - `spark_manifest.py` (Discovers `phase18_real/*.npz` & `manifest.json` $\to$ `satellite_scene_registry.parquet`)
   - `spark_validation.py` (RDD distributed tile validation + spatial split leakage checks)
   - `spark_pipeline.py` (19 spectral features + Spark SQL class stats + Spark PSI shift + Spark MLlib Random Forest baseline)
   - `spark_sql.py` (Spark SQL region/band/validity analytics)
   - `spark_jobs.py` (Spark $\to$ PyTorch GeoShiftNet orchestrator + `list_spark_jobs` / `get_spark_status_snapshot`)
   - `spark_monitor.py` & `spark_metrics.py` & `spark_errors.py`
2. **GeoShiftNet V1, V2 & V2.1 (`src/geoshiftnet/`):**
   - Core architecture (`models/`, `training/`, `drift/`, `evidence/`, `evaluation/`, `change/`, `multimodal/`, `reports/`).
   - **V2 & V2.1 (`src/geoshiftnet/v2/`):** `features.py` (12-channel spectral physics), `models_v2.py` (sensor-isolated stems), `calibration_v2.py`, `experiments_v2.py`, `spark_v2.py`, `diagnose_shift_v2.py`, `continuation_v2.py` (`C8_SiameseV2_Raw6_RadJitter`: `0.2358 ± 0.0055` OSCD OOD F1 vs frozen `Siamese U-Net` `0.2220` F1), **`dhubri_raster_audit.py`** (canonical Dhubri dual-sensor COG pipeline).
3. **Satellite CLI Scripts (`src/lib/satellite/`):**
   - `aligner.py`, `analyzer.py`, `processor.py`, `report_generator.py` (`ReportLab 4.5.1` 6-page PDF engine), `specialist_ai.py`, `prithvi_cloud/*`.

---

## 4. Existing Persisted Data, Datasets, Checkpoints & Reports (PRESERVE UNTOUCHED)

| Asset Location | Observed Contents | Purpose & Preservation Rule |
|---|---|---|
| **`.cache/orbinex-data/`** | `gee-jobs.json` (`140 KB`), `research-experiments.json` (`88.6 KB`), `research-validations.json` (`40.5 KB`), `alerts.jsonl` (`8.1 KB`), `research-datasets.json` (`5.7 KB`), `research-evidence.json` (`4.9 KB`), `vhr_order_authorizations.json` (`1.9 KB`), `shared-aois.json` (`1.2 KB`), `manifest.json`, 135 `gee-job-*.csv` exports | **Migrate cleanly via read/import into MongoDB**; keep backups untouched during dual-write transition. |
| **`.cache/geoshiftnet/phase18_real/`** | `dhubri_brahmaputra_2020.npz`, `dhubri_brahmaputra_2021.npz`, Bengaluru cubes, `manifest.json` | Phase 18 real Sentinel-2 L2A + ESA WorldCover training/eval cubes (`479` total files across `.cache/`). **Never delete.** |
| **`.cache/geoshiftnet/lake/`** | Parquet scene registries, tile manifests, SQL region summaries, V2 model checkpoints (`.pt`/`.pth` + JSON metrics), `jobs/*.json`, `experiments/phase0_audit/`, **`experiments/dhubri_v2_audit/`** (Dhubri S2 + S1 RTC PNGs & manifest V2) | Existing PySpark data lake & Dhubri V2 evidence. **Preserve & index into MongoDB.** |
| **`.cache/orbinex-multimodal/`** | Benchmark fixtures (`bigearthnet`, `levir_cd`, `oscd`, `sen12ms`, `spacenet`, `xview2`), `copernicus-dem-glo-30`, `jrc-global-surface-water`, `worldpop`, `sentinel-1-grd` | Multi-dataset integration cache. **Preserve untouched.** |
| **`reports/` & `Downloads`** | `reports/DHUBRI_INTELLIGENCE_REPORT_V2.pdf` (`6.45 MB`), original `ORBINEX-Intelligence-Report-Dhubri_Riverine_Border-2026-12-05.pdf` | Versioned report artifacts. **Preserve & only add V3+ reports.** |

---

## 5. Automated Test Inventory Currently Verified

- **TypeScript / Next.js (`vitest` `5.0.5`):** `50+` test files across `src/lib/**`, `src/app/api/**`, `src/components/**`; recently verified satellite workflow subset (`surrounding-buffer.test.ts`, `report-call.test.ts`, `satellite-workflow-fix.test.ts`: **16/16 passing**) + `tsc --noEmit` exit `0`.
- **Python (`pytest` in `.venv-geoshift`):** `7` test modules in `src/geoshiftnet/tests/` (`test_dhubri_v2_audit.py`, `test_geoshiftnet_v2.py`, `test_spark_architecture.py`, `test_phase18_pyspark_and_real.py`, `test_phase2_data.py`, `test_phase3_to_7_geoshiftnet.py`, `test_phase5_experiments_and_evidence.py`, `test_multimodal_integration.py`); V2 + Dhubri subset verified (**10/10 passing**).
