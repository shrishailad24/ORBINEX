# ORBINEX — Master Project Audit & Phase 0 Baseline Matrix

**Repository:** `D:\orbinex-render-deploy` (`Git HEAD: 5f71da92a383c91ebece7d8051eec99ddb3b19cd`)  
**Phase 0 Policy:** Read-only repository audit + asset preservation manifest generation. **Zero source files modified, zero checkpoints overwritten, and zero training jobs launched.**  
**Machine-Readable Artifacts:**
- Structured Completion Matrix: `research/orbinex_master_completion.json`
- SHA-256 Asset Preservation Manifest: `.cache/geoshiftnet/lake/experiments/phase0_audit/project_audit_manifest.json`

---

## 1. Repository & Asset Preservation Inventory

| Category | Verified Count / Footprint | Key Paths & Notes |
| :--- | :---: | :--- |
| **Next.js API Routes** | `143` `route.ts` files | `src/app/api/{satellite,gee,research,datasets,ai,health,...}` |
| **GeoShiftNet Python Modules** | `41+` `.py` modules | `src/geoshiftnet/{api,bigdata,change,data,evaluation,experiments,models,multimodal,v2}/` |
| **Frontend & Satellite TypeScript Modules** | `65` under `src/lib/satellite/`, `11` under `gee/`, `4` `datasets/`, `64` `oi/` | `SatelliteComparePanel.tsx`, `GeoShiftResearchModal.tsx`, `OperationsCenterModal.tsx` |
| **Existing Automated Test Suites** | `7` Python `pytest` files, `90+` TS/Vitest specs | Engineering tests verify code/pipelines, **not** 90%+ AI scientific accuracy |
| **Local Multi-Modal Dataset Cache** | `66` files (`545.33 MB`) + `phase18_real` (`5` files, `12.83 MB`) | `38` catalogue entries (`10 READY_FOR_TRAINING`, `3 VALIDATED`, `8 ACCESSIBLE`, `11 DISCOVERED`, `6 BLOCKED_OR_GATED`) |
| **Saved Model Checkpoints** | `63` checkpoint files (`134.40 MB`) | V1 CORAL, Multimodal Strategy B/C/D, V2 (`v2_95_mission`), V2.1 (`v2_continuation`) |
| **Research Documentation** | `72` files in `research/` | Includes V1, Multimodal, V2 (`95%` mission), V2.1 Continuation, and IEEE paper artifacts |
| **Hardware Environment** | `12` CPU cores, **`cuda_available=False`** | Windows CPU-only (`PyTorch 2.10.0+cpu`, `PySpark 3.5.5`, OpenJDK `17.0.17`) |

All 15 key JSON/PDF/NPZ references and 63 checkpoints were hashed (`SHA-256`) into `.cache/geoshiftnet/lake/experiments/phase0_audit/project_audit_manifest.json`.

---

## 2. Authoritative 22-Module Completion Matrix

**Taxonomy Rule:** Implementation, engineering test execution, and scientific validation against `>= 90%` acceptance criteria are kept strictly separate. **No single invented overall completion percentage is reported.**

*Flag Legend: **Impl** = Implementation present | **Test** = Engineering/unit tests executed | **SciVal** = Independently scientifically validated against >= 90% OOD / field-truth standard*

| # | Module | Primary Status | Impl | Test | SciVal | Verified Capabilities | Critical Gaps & Blockers |
| :-: | :--- | :--- | :-: | :-: | :-: | :--- | :--- |
| 1 | **Frontend** | `IMPLEMENTED` | Yes | Yes | No | Next.js 16.5 / React 19 Studio, `SatelliteComparePanel`, `GeeIntelligencePanel`, `GeoShiftResearchModal`, `tsc` exit `0` | No user login/registration UI; live change panel & research UI still need verified provenance & 90% release-tier badges |
| 2 | **Backend** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | 143 API routes + Python worker orchestration (`worker.py`, `gee_service.py`, `report_generator.py`); `/api/health` HTTP 200 | Local JSON/JSONL file persistence in `.cache/orbinex-data/` (no Postgres/PostGIS); inconsistent auth enforcement across routes |
| 3 | **Satellite data sources** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | STAC search (`open-stac.adapter.ts`), GEE multi-sensor worker, 38-dataset manifest (`10` locally ready archives) | GEE credentials missing in local runtime; VHR commercial orders gated; `2026-12-05` Dhubri PDF mixed Sentinel-1 & Sentinel-2 provenance |
| 4 | **AOI management** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | `aoi.ts`, `aoi-store.ts`, `calculateGeodesicArea`, BBox/Polygon/GeoJSON validation in `/api/satellite/aoi` & `/api/gee/aoi` | `/api/satellite/aoi` accepts arbitrary unauthenticated `userId`; Dhubri `2026-12-05` PDF printed `~99.59 km²` on BBox `[89.93, 25.98, 90.03, 26.06]` (~`88.9 km²` at `26°N`) |
| 5 | **Raster processing** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | `aligner.py`, `processor.py`, `cog-reader.ts`, S2 PB>=04.00 / Landsat C2 / S1 dB scaling in `geoshiftnet/data/preprocessing.py` | Live `/api/satellite/report` runs `analyzer.py` on stretched 640px RGB preview images rather than native 10m/20m GeoTIFF COGs with strict CRS alignment |
| 6 | **Spectral analysis** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | Validated `NDVI/NDWI/MNDWI/NDBI/NDMI/EVI` in `preprocessing.py` & `gee_service.py`; exploratory RGB `VGRR/VGBR` in `analyzer.py` | Live dossier methodology applies optical `VGRR/VGBR` descriptions even when scenes are `Sentinel-1` SAR GRD captures |
| 7 | **Change detection** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | `transition_matrix.py`, `analyzer.py`, `oscd-benchmark.ts`, V1/V2 OSCD & LEVIR-CD pipelines | **Not executed** in `2026-12-05` Dhubri PDF (`Quantitative Raster Differencing Unavailable`); OSCD F1=`0.2780`, LEVIR-CD F1=`0.0451` |
| 8 | **Land-cover classification** | `TESTED` | Yes | Yes | No | Bengaluru->Dhubri 6-class LULC (`V2.1 C8`: In-OA=`0.7541`, OOD OA=`0.3909`, OOD F1=`0.2358`, beat `Siamese U-Net`), BigEarthNet-19 (`mAP=0.6027`) | Fails `>=90%` OA / `>=85%` Macro-F1 target; turbid Brahmaputra river (`NDBI=+0.186`) mimics Bengaluru concrete; only `4` Wetland training px |
| 9 | **Building detection** | `TESTED` | Yes | Yes | No | SpaceNet Buildings Vegas->Paris (`V1 Strat D`: F1=`0.4747`, IoU=`0.3112`, OA=`0.8111`; `V2`: F1=`0.4688`, OA=`0.8038`) | Below `>=90%` OA / `>=80%` mIoU; lacks object-level `AP50/AP75` evaluator |
| 10 | **Road detection** | `TESTED` | Yes | Yes | No | SpaceNet Roads Vegas->Paris (`V1 Strat C`: F1=`0.6230`, IoU=`0.4524`, OA=`0.8853`; `V2`: F1=`0.5706`, OA=`0.7910`) | Below `>=90%` OA / `>=80%` IoU; lacks road graph topology/connectivity validation |
| 11 | **Water monitoring** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | JRC GSW data downloaded locally; `NDWI/MNDWI` in Python; Dhubri Water OOD F1 reached `0.4511` (`V2.1 C8 seed 42`) | Turbid river water (`NDWI=-0.1733`) misclassified as Built-up; lacks SAR VV/VH backscatter water-extent pipeline |
| 12 | **Vegetation monitoring** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | `NDVI/EVI` formulas in `gee_service.py` & `features.py`; Dhubri Cropland F1 up to `0.6838` (`SoftAdaBN seed 43`) | `ForestSpecialist` in `specialist_ai.py` uses visible `(G-R)/(G+R)` RGB proxy; no ground-truth biomass/canopy validation |
| 13 | **Disaster analysis** | `TESTED` | Yes | Yes | No | xView2 5-class building damage (`V1 Strat C`: OA=`0.8931`, Macro-F1=`0.2635`, mIoU=`0.2246`; `V2`: Macro-F1=`0.2068`) | Severe rare-class collapse (`class_2/3/4` F1 `<= 0.012`); fails `>=85%` Macro-F1 & `>=90%` critical-class recall |
| 14 | **GeoShiftNet** | `TESTED` | Yes | Yes | No | V1 CORAL (`0.1679` OOD F1), V2 (`0.1929`), V2.1 `C8` (`0.3909` OOD OA / `0.2358 ± 0.0055` OOD F1 / `0.1896` ECE) | Beat `Siamese U-Net` on frozen splits, yet remains `EXPERIMENTAL` (`BELOW_TARGET` vs 90%) due to single-biome training bottleneck |
| 15 | **Multimodal AI** | `TESTED` | Yes | Yes | No | Sensor-isolated stems & multi-head training across SpaceNet, xView2, BigEarthNet, SEN12MS-CR, OSCD, LEVIR-CD | Majority-class collapse on SEN12MS-CR (`0.9281` OA predicts `class_0` uniformly); V2 `xView2` negative transfer; `SECOND` GDrive archive absent |
| 16 | **Geographic generalisation** | `TESTED` | Yes | Yes | No | Spatial block splits (`check_spatial_leakage=[]`), city/country/disaster/season holdouts (`group_overlap=[]`), 64-tile bootstrap 95% CIs | Unseen-region accuracy significantly trails in-domain across every spatial benchmark due to biome/sensor covariate shift |
| 17 | **Uncertainty estimation** | `IMPLEMENTED` | Yes | Yes | No | MC-dropout entropy, latent AOA (`GeoApplicabilityEstimator`), bounded `T>=1.0`, AURC, Dual-Gate abstention (`calibration_v2.py`) | High OOD ECE on V2 (`0.3940`); selective monotonicity fails under extreme biome shift without spectral-density OOD rejection |
| 18 | **Spark integration** | `IMPLEMENTED` | Yes | Yes | No | 13 modules in `src/geoshiftnet/bigdata/`, PySpark `3.5.5` + PyArrow Parquet ETL, SQL drift/ledger analytics, MLlib RF baseline | Local `local[*]` Spark execution only (not proven on multi-node distributed storage); hits JVM paging limits under concurrent runs |
| 19 | **Evidence generation** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | 6-page ReportLab PDF + SHA-256 digest (`report_generator.py`), `/api/research/evidence`, geodesic `transition_matrix.py` | `2026-12-05` Dhubri PDF skipped differencing (`Unavailable`), misstated footprint area (`~99.59` vs ~`88.9 km²`), lacked affine transform/asset URLs |
| 20 | **Security** | `PARTIALLY_IMPLEMENTED` | Yes | Yes | No | SSRF allowlist (`security.ts`), rate limiting (`ssrf-guard.ts`), HMAC-SHA256 tokens in `/api/gee/*` & `/api/research/experiments/*` | Only `12/143` routes check auth headers; `/api/satellite/aoi`, `/report`, `/analyse`, `/research/multimodal` unauthenticated; no OWASP ASVS pentest |
| 21 | **User management** | `NOT_IMPLEMENTED` | No | No | No | Role enums & `canAccessOwnedResource` helper exist in `gee/auth.ts` & `operations.ts` | No user registration, login/logout, password hashing, email verification, DB user store, or interactive session UI (`GEE_AUTH_LIMITATION_NOTE`) |
| 22 | **Deployment readiness** | `BLOCKED` | Yes | No | No | `Dockerfile`, `docker-compose.yml`, `render.yaml`, `deploy.sh` exist; local Next.js dev server runs | `render.yaml` specifies `free` tier (insufficient for PyTorch + Spark JVM); no CUDA GPU, GEE creds, Postgres/backups, or monitoring |

**Summary Tally (`22` Modules):** `IMPLEMENTED: 3` | `TESTED: 7` | `PARTIALLY_IMPLEMENTED: 10` | `NOT_IMPLEMENTED: 1` | `BLOCKED: 1` | `SCIENTIFICALLY_VALIDATED (90%+): 0`

---

## 3. Forensic Audit of `ORBINEX-Intelligence-Report-Dhubri_Riverine_Border-2026-12-05.pdf`

Inspected directly (`6` pages, Report ID `ORB-SIR-20261205-4645`, generated `2026-12-05 15:26 UTC`):
1. **Unexecuted Change Detection (Honest Failure Disclosure):** Page 1 and Page 5 state *"Unavailable (Automated raster differencing not executed)"* / *"STATUS: DIGEST COMPUTED • METADATA/VISUAL ONLY"*. No change statistics or heuristic score were fabricated.
2. **Sensor / Modality Contradiction:** Pages 1–3 show two **Sentinel-1 IW GRDH** SAR scenes (`S1A_IW_GRDH_1SDV_20200115T120511...` and `S1A_IW_GRDH_1SDV_20240118T120533...`), yet Pages 2–3 label them *"surface reflectance"*, Page 5 prints **optical RGB `VGRR`/`VGBR`/`Brightness`** methodology formulas, and Page 6 lists *"Sentinel-2 L2A Cloud-Optimized GeoTIFF previews"* under Hosting Gateway.
3. **AOI Footprint Discrepancy:** Page 1 states `BOUNDING BOX (EPSG:4326): [89.93, 25.98, 90.03, 26.06]` with `MONITORED SURFACE FOOTPRINT: ~99.59 km²`. At `26.02° N`, a `0.10° × 0.08°` WGS84 rectangle spans approximately `10.00 km × 8.87 km ≈ 88.7 km²`, not `99.59 km²`—indicating either a unit/projection discrepancy or mismatch between polygon and bbox.
4. **Missing Source-Level Reproducibility Metadata:** Asset download URLs, COG band names/polarizations, native image dimensions, EPSG UTM CRS, affine geotransforms, and radiometric calibration parameters (SAR sigma0 dB vs preview LUT) are omitted.

---

## 4. Current AI Benchmark Standing vs `>= 90%` Acceptance Programme

| AI Task | Dataset / Split | Best Verified Result | `>= 90%` Target Status |
| :--- | :--- | :--- | :--- |
| **Land-Cover Classification (In-Domain)** | Bengaluru Spatial Block Holdout | XGBoost: `OA=0.8008, F1=0.6838`; V2.1 `C8`: `OA=0.7541, F1=0.5786` | `BELOW_TARGET` |
| **Land-Cover Classification (OOD)** | Bengaluru -> Dhubri 2021 (`65,536` px) | **V2.1 `C8`**: `OA=0.3909, F1=0.2358 ± 0.0055` (`SoftAdaBN: 0.3956 OA`) | `BELOW_TARGET` (`EXPERIMENTAL`) |
| **Multi-Label LULC** | BigEarthNet-19 (Country Disjoint) | V2: `mAP=0.6027, micro-F1=0.3411, macro-F1=0.0503` | `BELOW_TARGET` |
| **SAR + Optical LULC** | SEN12MS-CR (Season Disjoint) | V2 / V1 Strat B: `OA=0.9281, Macro-F1=0.2407` *(predicts `class_0` uniformly)* | `BELOW_TARGET` *(Macro-F1 fail)* |
| **Change Detection (S2)** | OSCD (Unseen Cities) | V2: `F1=0.2780, IoU=0.1614, OA=0.9327` | `BELOW_TARGET` *(Change F1)* |
| **Change Detection (VHR)** | LEVIR-CD (`0.5m` Official Split) | V1 Strat C: `F1=0.0533, OA=0.7982` (`V2: 0.0451`) | `BELOW_TARGET` |
| **Building Extraction** | SpaceNet (`Vegas -> Paris`) | V1 Strat D: `F1=0.4747, IoU=0.3112, OA=0.8111` (`V2: 0.4688`) | `BELOW_TARGET` |
| **Road Extraction** | SpaceNet (`Vegas -> Paris`) | V1 Strat C: `F1=0.6230, IoU=0.4524, OA=0.8853` (`V2: 0.5706`) | `BELOW_TARGET` |
| **Disaster Damage (5-Class)** | xView2 (Unseen Disasters) | V1 Strat C: `OA=0.8931, Macro-F1=0.2635, mIoU=0.2246` | `BELOW_TARGET` |
| **Live Dhubri SAR Change** | Dhubri `2020 -> 2024` Sentinel-1 | Automated differencing unavailable / unvalidated | `BLOCKED` |

**90%+ Gate Summary:** **`0`** tasks `PASS_90_PERCENT_TARGET` | **`7`** benchmarked tasks `BELOW_TARGET` / `EXPERIMENTAL` | **`1`** operational flow `BLOCKED`.

---

## 5. Immediate Next Recommendation (Phase 1 Ready)

Per the execution plan, **no training or app code edits were run in Phase 0**. The recommended next step upon user sign-off is **Phase 1 & Phase 2 (`Scientific Satellite Data & Pipeline Validation`)**:
1. Reconcile Dhubri AOI geometry & geodesic area calculations (`DHUBRI_AOI_GEOMETRY_AUDIT.md`).
2. Separate Sentinel-1 C-band SAR VV/VH processing cleanly from Sentinel-2 L2A 10m/20m optical band processing in `report_generator.py` & `analyzer.py`, resolving real STAC COG metadata/CRS/transforms and eliminating mixed S1/S2 preview wording (`DHUBRI_STAC_PROVENANCE_AUDIT.md`, `DHUBRI_RASTER_RESOLUTION_AUDIT.md`, `DHUBRI_CHANGE_DETECTION_AUDIT.md`).
3. Gate operational endpoints cleanly (`Tier 1` verified metadata/indices vs `Tier 2` experimental AI) before proceeding to **Phase 3–5** multi-biome dataset acquisition and specialist model training.
