# GeoShiftNet — Reproducibility Guide

**Workspace:** `D:\orbinex-render-deploy`  
**Branch:** `emergency-render-deploy`  
**Isolated Runtime:** `D:\orbinex-render-deploy\.venv-geoshift` (Python `3.11.9`)

---

## 1. Environment & Determinism Controls
- All ML/geospatial dependencies are pinned in [requirements-geoshift-lock.txt](file:///D:/orbinex-render-deploy/requirements-geoshift-lock.txt) and scoped to `.venv-geoshift` via `.venv-geoshift/Lib/site-packages/geoshiftnet_src.pth` pointing to `D:\orbinex-render-deploy\src`.
- `set_global_seed(seed)` in `src/geoshiftnet/config.py` seeds Python `random`, `numpy.random`, `torch.manual_seed`, and configures deterministic CuDNN flags.
- Validation bootstrap confidence intervals resample strictly across geographically independent tile blocks (`geo_block_bootstrap_ci`, default `seed=42`) rather than treating autocorrelated pixels as independent samples.
- Checksums use SHA-256 (`compute_file_sha256`, `compute_array_sha256`, `compute_canonical_sha256`).

---

## 2. Reproducing All Checks & Experiments

### A. Python Environment & Unit Tests
```powershell
cd D:\orbinex-render-deploy
.\.venv-geoshift\Scripts\python.exe -c "import geoshiftnet, geoshiftnet.data, geoshiftnet.models, geoshiftnet.training, geoshiftnet.evaluation, geoshiftnet.drift, geoshiftnet.change, geoshiftnet.evidence, geoshiftnet.reports, geoshiftnet.api.worker; print('OK')"
.\.venv-geoshift\Scripts\pytest.exe -p no:cacheprovider -v src/geoshiftnet/tests/
```

### B. Multi-Seed Synthetic Benchmark + Drift + Change + STAC Probe
```powershell
.\.venv-geoshift\Scripts\python.exe -c "from src.geoshiftnet.experiments.experiment_manager import *; print(run_benchmark_and_ablations(seed=42, epochs=10)['validation_gate'])"
.\.venv-geoshift\Scripts\python.exe src/geoshiftnet/api/worker.py --action health
```
Artifact generated cleanly at [experiment_results.json](file:///D:/orbinex-render-deploy/research/artifacts/experiment_results.json).

### C. TypeScript, ESLint, Security & Route Integration Tests
```powershell
npx.cmd tsc --noEmit
npx.cmd eslint src/lib/research src/app/api/research src/components/geointel/GeoShiftResearchModal.tsx src/components/geointel/GeeIntelligencePanel.tsx
npx.cmd vitest run src/app/api/research/research-routes.test.ts src/lib/gee/gee.test.ts src/app/api/gee/gee-routes.test.ts
```

### D. Production Build Verification
```powershell
$env:NEXT_DIST_DIR='.next-verify'
npm.cmd run build
```
*(Restore `tsconfig.json` and delete `.next-verify` if `next build` edits TypeScript include paths for custom `distDir`.)*

---

## 3. Infrastructure & Deployment Requirements
- **Web App (`orbinex`):** Next.js 16.5.0 + lightweight GEE Python scripts (keeps Render Free Tier memory inside bounds when `GEOSHIFTNET_PYTHON` / `.venv-geoshift` is absent — `/api/research/*` fails closed cleanly with HTTP `503 RESEARCH_WORKER_UNAVAILABLE`).
- **Research Worker:** Provision `.venv-geoshift` on a worker host with `>= 2 GB` RAM (or CUDA GPU for large real-scene training) and persistent Postgres + object storage (S3/GCS) instead of ephemeral local `data/research/` JSON files before multi-user production rollout.
