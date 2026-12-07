# ORBINEX — GeoShiftNet Phase 0: Repository, Environment & Hardware Audit

**Workspace:** `D:\orbinex-render-deploy`  
**Git Branch / Baseline Commit:** `emergency-render-deploy` at `d0bc8dd` (+ uncommitted Priority 1–4 security, AOI validation, GEE coverage/export, and atomic storage fixes)  
**Protected Branch:** `feat/satellite-foundation` (untouched at `0a70916`)

---

## 1. Current Architecture & Reusable Modules

| Subsystem | Inspected Paths | Reuse Role for GeoShiftNet | Current Status |
|---|---|---|---|
| **GEE Multi-Sensor & STAC Discovery** | `src/lib/gee/gee_service.py`, `src/lib/gee/client.ts`, `src/lib/satellite/stac-client.ts`, `src/lib/satellite/cog-reader.ts` | Multispectral Sentinel-2 (`B2,B3,B4,B8,B11,B12` + QA60/SCL), Sentinel-1 SAR (`VV/VH`), Landsat C2 L2 (`QA_PIXEL`), valid overlap masks (`valid_overlap_pct`), and GeoTIFF exports | Code complete & unit-tested; live GEE calls blocked by missing `GEE_PROJECT_ID` / SA creds (`GEE_NOT_CONFIGURED`) |
| **Geospatial Validation & AOIs** | `src/lib/gee/validation.ts`, `src/lib/gee/dhubri-pilot.ts`, `src/lib/gee/aoi-manager.ts`, `src/lib/satellite/aligner.py` | WGS-84 ring closure, self-intersection rejection, Chamberlain–Duquette geodesic polygon area (`computeGeoJsonPolygonAreaKm2`), FFT sub-pixel alignment | Verified; `dhubri-assam` explicitly marked `verified: false` (approx. 10 km buffer) |
| **Dataset Registry & Presets** | `src/lib/datasets/registry.ts`, `src/lib/datasets/acquisition-engine.ts`, `src/lib/satellite/historical-providers.ts` | Dataset catalog metadata for Sentinel-1/2, Landsat, Elevation, Land Cover | Catalog metadata present; no local labelled 6-class GeoShiftNet reference raster chips on disk |
| **Existing ML / Prithvi Scaffold** | `src/lib/satellite/prithvi_cloud/`, `src/lib/satellite/specialist_ai.py`, `src/lib/satellite/analyzer.py` | Reference pattern for isolated cloud training vs local inference fallback | **AI-08C training blocked** (checkpoint, OSCD multispectral ground-truth files, and CUDA GPU absent); `analyzer.py` is RGB proxy (`VGRR`/`VGBR`) |
| **API Auth, RBAC & Atomic Storage** | `src/lib/gee/auth.ts`, `src/lib/gee/storage.ts`, `src/lib/ssrf-guard.ts` | Fail-closed HMAC-SHA256 tokens (`ORBINEX_AUTH_SECRET`), `viewer`/`analyst`/`admin` RBAC, `ownerId` isolation, SSRF & sliding-window rate limits, `withFileLock` + `atomicWriteFile` | Implemented & tested across all `/api/gee/*` endpoints; legacy `/api/geointel/ops` still uses demo header `x-orbinex-role` |
| **Frontend & PDF Reporting** | `src/components/geointel/{GeeIntelligencePanel.tsx,Cesium3DViewer.tsx,SatelliteComparePanel.tsx}`, `src/lib/satellite/report_generator.py` | Cesium 3D fallback viewer, 12-layer Studio UI, ReportLab two-pass PDF builder | Active & compiling; STAC PDF lacks full band/resampling/COG-URL table & needs model validation/transition panels |

---

## 2. Empirical Hardware & Python Environment Audit

Directly observed in the active runtime:
- **CPU / GPU:** `12` logical CPUs, **no CUDA GPU** (`torch 2.15.0+cpu`, `cuda: false`).
- **Importable Python `3.11.9` packages:** `numpy 2.2.6`, `scipy 1.17.1`, `pillow 12.2.0`, `reportlab 4.5.1`, `earthengine-api 1.7.55`, `torch 2.15.0+cpu`.
- **Broken ABI packages (CRITICAL finding):** `scikit-learn 1.3.2`, `xgboost 3.2.0`, and `lightgbm 4.7.0` are installed globally **but fail to import** with:
  `ValueError: numpy.dtype size changed, may indicate binary incompatibility. Expected 96 from C header, got 88 from PyObject` (compiled against NumPy 1.x C-API while `numpy 2.2.6` is installed).
- **Missing geospatial Python packages:** `rasterio`, `GDAL`, `geopandas`, and `xarray` are not installed (`version: null`).
- **Container / Render implication:** `Dockerfile` (Alpine) currently bundles only lightweight runtime packages (`numpy`, `pillow`, `scipy`, `reportlab`, `earthengine-api`). PyTorch + GDAL/Rasterio exceed typical Render Free Tier build/RAM envelopes (`512 MB`), so GeoShiftNet Python research workloads must stay in a dedicated research virtualenv (`.venv-geoshift` with pinned NumPy/sklearn/rasterio/torch versions) for local/GPU execution while ORBINEX web routes call it cleanly as an optional worker.

---

## 3. Baseline Verification State

- **TypeScript (`npx.cmd tsc --noEmit`):** `0` errors across both `D:\orbinex-render-deploy` and active `C:\...` dev workspace (re-checked after fixing React `<AnimatePresence>` duplicate empty `key=""` error in `SatelliteComparePanel.tsx`).
- **Full Vitest suite (prior to `SatelliteComparePanel.tsx` key edit):** `155 passed | 4 failed | 2 skipped (161)` files, `1688 passed | 4 failed | 27 skipped (1719)` tests (`4` pre-existing failures: `newsroom.test.ts`, `phase2-alignment.test.ts`, `oscd-multispectral.test.ts` [missing `data/oscd_multispectral`], `align/route.test.ts`).

---

## 4. Phased Implementation Plan (Smallest Meaningful Research Prototype First)

| Phase | Scope | Key Guardrails |
|---|---|---|
| **Phase 2 — Dataset & Provenance Core** | Clean `.venv-geoshift` (CPU-compatible PyTorch + NumPy + scikit-learn/XGBoost + Rasterio), STAC/GEE multispectral loader + spatial/temporal block splitter + leakage checker + immutable SHA-256 dataset manifest (`geoshiftnet/data/`) | Strict spatial holdout; zero leakage between overlapping tiles; never fabricate real imagery |
| **Phase 3 — Classical & DL Baselines** | Unified 6-class feature/tile pipeline + `Random Forest`, `XGBoost`, compact `U-Net`, and simple temporal CNN/LSTM baselines under identical spatial/temporal splits (`geoshiftnet/models/`, `evaluation/`) | CPU smoke tests on clearly labelled synthetic multi-temporal tensors + optional real downloaded HLS/S2 chips |
| **Phase 4 — GeoShiftNet Hybrid Architecture** | Lightweight spatial encoder + masked temporal attention (`(B, T, C, H, W)` + valid observation masks) + toggleable **Class-Aware CORAL/MMD domain adapter** + **MC-Dropout / Entropy + AOA Dissimilarity Index** selective abstention head (`geoshiftnet/models/geoshiftnet.py`) | Modular ablation switches ($\lambda_{temp}, \lambda_{dom}, \lambda_{unc}, \lambda_{cons}$); explicit abstention (`Insufficient evidence for reliable classification`) |
| **Phase 5–7 — Validation Gates, Shift & Transitions** | Geo-block bootstrap CIs, ECE/Brier calibration, Risk-Coverage curves, MMD/PSI + DI AOA drift detector, `VALIDATED` / `BELOW_TARGET` / `INSUFFICIENT_VALIDATION_DATA` / `LIVE_DATA_NOT_VERIFIED` gates, 6×6 class transition matrices masked by valid overlap | Never inflate training accuracy or synthetic smoke tests as 95% real-world accuracy |
| **Phase 8–10 — ORBINEX UI, Authenticated `/api/research/*` & Paper Docs** | Reuse `auth.ts` + `storage.ts` for RBAC/ownership/rate-limited endpoints; extend Studio with Dataset Explorer, Experiment/Validation/Uncertainty/Transition tabs, Evidence Registry (synthetic + public), upgraded ReportLab dossier & 12 research docs | Preserve all existing routes; zero biometrics/PII/surveillance claims; no commit/push/deploy until authorized |
