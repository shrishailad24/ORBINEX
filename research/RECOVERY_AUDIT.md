# GeoShiftNet — Recovery & Verification Audit

**Audit Timestamp:** 2026-12-04T02:16:00+05:30  
**Target Repository:** `D:\orbinex-render-deploy`  
**Git Branch:** `emergency-render-deploy`  
**Git HEAD:** `5f71da92a383c91ebece7d8051eec99ddb3b19cd`  
**Protected Reference Branch (Untouched):** `feat/satellite-foundation`

---

## 1. Git State & Commit Verification

Recent local commits verified on `emergency-render-deploy`:
- `5f71da9` — `docs(geoshiftnet): complete Phase 0-1 audit & gap analysis and fix AnimatePresence key`
- `d4d0ec2` — `fix(gee): enforce fail-closed auth/RBAC, AOI validation, valid overlap, and atomic storage`
- `d0bc8dd` — `Complete GEE-01 to GEE-06 unified 3D/SAR/Landsat/AOI/Layer/Report integration`
- `dabd1b3` — `Add optional GEE Sentinel-2 NDVI/NDWI backend, APIs, Dhubri pilot, and CesiumJS 3D fallback viewer`
- `9a2a506` — `Add real /api/health checks, single-service entity fallback, and Dockerfile python symlink`

Current `git status --short` (uncommitted working-tree state, no commits pushed or deployed):
- Modified (`M`): `.gitignore`, `src/components/geointel/GeeIntelligencePanel.tsx`, and pre-existing `src/lib/satellite/__pycache__/aligner.cpython-311.pyc`, `src/lib/satellite/prithvi_cloud/__pycache__/prithvi_model.cpython-311.pyc`
- Untracked (`??`): `off` (pre-existing), `requirements-geoshift.txt`, `requirements-geoshift-lock.txt`, `research/artifacts/`, `src/app/api/research/`, `src/components/geointel/GeoShiftResearchModal.tsx`, `src/geoshiftnet/`, `src/lib/research/`

*(Note: Running sandboxed `git -C D:\orbinex-render-deploy status` fails with `Permission denied` when the agent's active workspace sandbox root is `C:\Users\shash\Downloads\ORBINEX-feat-satellite-foundation`; unsandboxed inspection confirms exact working tree status above.)*

---

## 2. Python & `.venv-geoshift` Environment Diagnosis

| Check | Result | Diagnosis |
|---|---|---|
| Global Python (`3.11.9`) | `numpy 2.2.6`, `scikit-learn 1.3.2`, `torch 2.15.0`, `xgboost 3.2.0`, `lightgbm 4.7.0` | **ABI mismatch in global env** (`numpy 2.x` vs `scikit-learn 1.3.2` C-API) plus missing `rasterio` / `geopandas`. Global env intentionally left untouched to protect ORBINEX production baseline. |
| Isolated `.venv-geoshift` (`Python 3.11.9`) | `torch 2.10.0+cpu`, `torchvision 0.25.0`, `numpy 2.2.6`, `scipy 1.16.3`, `scikit-learn 1.7.2`, `xgboost 3.2.0`, `lightgbm 4.7.0`, `rasterio 1.4.4`, `geopandas 1.1.4`, `shapely 2.1.2`, `xarray 2026.9.0`, `pystac-client 0.9.1`, `earthengine-api 1.7.55`, `pytest 9.2.0` | **PASS** — all 15 scientific/geospatial packages import cleanly without modifying global Python. Hardware: `12` CPUs, `cuda: False`. |
| Direct `.venv-geoshift` import of `geoshiftnet` without `PYTHONPATH=src` | Failed (`ModuleNotFoundError: No module named 'geoshiftnet'`) | Needs a `.venv-geoshift/Lib/site-packages/geoshiftnet_src.pth` path entry (or `-e` setup) so direct CLI/worker scripts can `import geoshiftnet` without external `PYTHONPATH`. |

---

## 3. Module-by-Module Code & Test Inspection

All `41` files under `src/geoshiftnet/` and `13` route handlers under `src/app/api/research/` exist and were directly inspected:

| Subsystem | Inspected Modules | Implementation Status | Verified Findings |
|---|---|---|---|
| **Config & Provenance** | `config.py`, `data/provenance.py`, `data/dataset_registry.py` | **Complete** | Canonical 6-class taxonomy, WorldCover/DynamicWorld mappings & documented limitations, SHA-256 canonical digests, atomic JSON persistence. |
| **Masks, Preprocessing, Raster & STAC** | `data/masks.py`, `data/preprocessing.py`, `data/raster_loader.py`, `data/stac_client.py`, `data/tiling.py` | **Complete** | S2 SCL + Landsat QA bitmasks, ESA PB `>=04.00` `-1000` BOA offset, zero-denominator safe indices (`NaN` preserved), COG/GeoTIFF reprojection & clipping, SSRF-allowlisted STAC (`earth-search`, `planetary-computer`) stripping `thumbnail`/`visual` previews, live `gee_service.py` boundary preserved. |
| **Splits & Leakage** | `data/splits.py`, `evaluation/leakage_checks.py` | **Complete** | `geographic_block_split` (with exclusion buffer), `leave_one_region_out_split`, `temporal_holdout_split`, `random_baseline_split` (comparison only), overlapping-tile / shared-scene / future-timestamp assertions. |
| **Baselines & GeoShiftNet Core** | `models/{baselines.py,spatial_encoder.py,temporal_encoder.py,domain_adapter.py,uncertainty.py,applicability.py,selective_prediction.py,geoshiftnet.py}`, `training/{losses.py,trainer.py}` | **Complete (minor minor hardening note)** | `[B, T, C, H, W]` masked multi-scale CNN + Transformer temporal encoder (zeroing all-masked pixels cleanly), Class-Conditional CORAL/MMD with confidence thresholding, MC-Dropout + LBFGS temperature scaling, predictor-importance-weighted DI/AOA (`GeoApplicabilityEstimator`), Dual-Gate abstention + risk-coverage curves, checkpoint save/resume. Minor cleanup: replace `torch.no_grad()` fallback on line 129 of `trainer.py` with `contextlib.nullcontext()`. |
| **Evaluation, Drift, Change & Evidence** | `evaluation/{metrics.py,validation_engine.py}`, `drift/detector.py`, `change/transition_matrix.py`, `evidence/evidence_engine.py`, `reports/research_report.py`, `experiments/experiment_manager.py`, `api/worker.py` | **Complete** | Strict validation gates (`LIVE_DATA_NOT_VERIFIED`, `DATA_QUALITY_FAILURE`, `INSUFFICIENT_VALIDATION_DATA`, `BELOW_TARGET`, `VALIDATED`), geo-block bootstrap CIs, PSI+MMD+AOA drift detection, 6×6 transitions strictly over valid+accepted overlap, ethics regex guard, duplicate/conflict detection. |
| **Python Test Suite (`pytest`)** | `test_phase2_data.py`, `test_phase3_to_7_geoshiftnet.py`, `test_phase5_experiments_and_evidence.py` | **PASSED (`12/12` in `39.45s`)** | All Phase 2–7 unit & integration tests pass cleanly in `.venv-geoshift`. (`PytestCacheWarning` only when sandbox denies `.pytest_cache` write outside C: workspace). |
| **Next.js Research API, UI & Vitest** | `src/lib/research/*.ts`, `src/app/api/research/**/route.ts`, `GeoShiftResearchModal.tsx`, `research-routes.test.ts` | **1 FAILING TEST (TIMEOUT)** | `npx vitest run` on `gee.test.ts` (7/7), `gee-routes.test.ts` (8/8), and `research-routes.test.ts` (3/4 passed; **1 failed at `60000ms` timeout**: `enforces per-user ownership... and executes isolated benchmark worker`). Root cause: single test spawns 4 sequential `.venv-geoshift` subprocesses (each cold-importing PyTorch+sklearn+xgb+lgbm+rasterio on Windows CPU, exceeding 60s total budget), plus `runResearchWorker` default timeout `45_000ms`. |
| **Research Documentation & Paper** | `research/*.md` | **PARTIAL / OUTDATED** | Present: `PHASE0`, `PHASE1`, `RELATED_WORK_REFERENCES.md`, `RESEARCH_NOVELTY_MATRIX.md`, `experiment_results.json`, outdated `PROJECT_PROGRESS.md`. Missing: `EXPERIMENT_RESULTS.md`, `MODEL_CARD.md`, `DATASET_CATALOG.md`, `REPRODUCIBILITY.md`, `FINAL_TECHNICAL_REPORT.md`, `RESEARCH_PAPER.md` (+ Phase 2–9 reports). |

---

## 4. Genuine External Blockers (Not Bypassable Locally)
1. **Live Google Earth Engine Execution:** `GEE_PROJECT_ID` / service-account credentials are not configured (`GEE_NOT_CONFIGURED`).
2. **Authoritative Multi-Region 6-Class Labels & Full Scene Archives:** `research/artifacts/experiment_results.json` contains real multi-seed benchmarks on clearly labelled `synthetic_test_fixture` tiles (`epochs=10`, seeds `42/43/44`) plus `3` real Sentinel-2 L2A STAC metadata items over Dhubri; full 6-class human-verified regional ground truth (SEN12MS / DynamicEarthNet / WorldCover validation samples) is not downloaded locally, so live operational claims (`VALIDATED` / 95% target) remain blocked (`LIVE_DATA_NOT_VERIFIED`).
3. **CUDA GPU:** Host is CPU-only (`12` cores, `torch 2.10.0+cpu`).
4. **Durable Cloud Persistence / Docker Runtime Test:** Research storage uses local atomic JSON (`data/research/`); Render Postgres/S3 & Docker build with `.venv-geoshift` weights remain deployment-phase work.

---

## 5. Immediate Action Plan
1. Add `.venv-geoshift/Lib/site-packages/geoshiftnet_src.pth` pointing to `D:\orbinex-render-deploy\src` and generate `research/PHASE2_ENVIRONMENT_REPORT.md` verifying direct imports (`import geoshiftnet` + all 15 libs).
2. Fix `trainer.py` line 129 `nullcontext()` fallback and fix the `research-routes.test.ts` timeout (explicit generous test timeout & clean worker batching) + increase benchmark worker timeout cleanly in `src/lib/research/client.ts` where appropriate.
3. Re-run `pytest`, `research-routes.test.ts`, `gee.test.ts`, `gee-routes.test.ts`, `tsc --noEmit`, and `eslint`.
4. Verify exact licenses/specs of `SEN12MS`, `BigEarthNet`, `DynamicEarthNet`, `PASTIS`, and `ESA WorldCover` via documented search/sources and write all remaining required documents (`PROJECT_PROGRESS.md`, `PHASE2_ENVIRONMENT_REPORT.md`, `EXPERIMENT_RESULTS.md`, `MODEL_CARD.md`, `DATASET_CATALOG.md`, `REPRODUCIBILITY.md`, `FINAL_TECHNICAL_REPORT.md`, `RESEARCH_PAPER.md`).
5. Run final full Vitest + clean build verification without committing, pushing, or deploying.
