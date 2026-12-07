# ORBINEX AI — Honest Limitations and Future Work

This document records verified gaps, blocked dependencies, and architectural limitations in the current workspace. No blocked capability is claimed as completed.

---

## 1. AI-08C Foundation Model Training (`BLOCKED`)

- **Missing Assets:** `step5q_runtime_preflight.py`, `orbinex_ai08c_stage_harness_rev7.py` (Rev 7.1.0), `colab_preflight.py`, `train_stage1_decoder.py`, `configs/ai08c_fine_tuning_config.yaml`, `Prithvi_EO_V2_300M.pt` (`1,326,658,396` B), and the `154,897,977`-byte 103-chip dataset archive are absent from the active workspace (`C:\Users\shash\Downloads\ORBINEX-feat-satellite-foundation\ORBINEX-feat-satellite-foundation`), and the prior `osiris-master` folder no longer exists on disk.
- **Hardware Constraint:** Local PyTorch is `2.15.0+cpu` (`torch.cuda.is_available() == False`), and `C:\` has limited free space (`~4.48 GB`). No Google Colab GPU runtime is connected.
- **Partial Recovery Found:** The GitHub remote `https://github.com/Shrishailad24/orbinex.git` (`refs/heads/feat/satellite-foundation` @ `0a70916ed9d1ae6fbe9ea2cec92dcf40de64d011`) is reachable, `ORBINEX_Prithvi_Cloud_Training_Colab.ipynb` exists in `src/lib/satellite/prithvi_cloud/`, and Revision 7.0.0 text is preserved in prior brain artifacts (`bc5b56b2-e701-4f65-967b-d67d58b4ec7e`).
- **Next Step:** Restore/re-stage the untracked AI-08C scripts and run Step 5Q / training in an authorized Google Colab T4/A10G GPU runtime.

---

## 2. Distributed Data & Streaming Infrastructure (`NOT PROVISIONED LOCALLY`)

- **Unavailable CLIs:** `docker`, `mongod`, `spark-submit`, `kafka-topics`, `hdfs`, and `psql` are not installed (`NOT FOUND`) on the host machine.
- **Current Adapter Behavior:**
  - Phase 9 uses a local filesystem + SHA-256 manifest adapter (`.cache/orbinex-data/manifest.json`), not HDFS.
  - Phase 10 uses an in-memory ring-buffer `PlanetaryEventBus` + SSE (`/api/satellite/stream`), not Apache Kafka or Spark Structured Streaming.
  - Phase 12 uses in-process/Python geospatial calculations (`aligner.py`, `computeBboxAreaKm2`, `DrawingToolbar.tsx`), not PostGIS.

---

## 3. Satellite AI & Analytical Scope

- `specialist_ai.py` (`ForestSpecialist`, `BuildingSpecialist`, `WaterSpecialist`, `LandSpecialist`) and `analyzer.py` operate on RGB/processed preview PNGs using spectral/luminance heuristics and temporal pixel differencing rather than fine-tuned `Prithvi-EO-2.0` 6-band weights.
- `geojson_change_vectors` in `specialist_ai.py` uses bounding-box quadrant polygons as illustrative change vectors when full pixel-polygon vectorization (`rasterio.features.shapes`) is not active on 6-band COGs.
- Optical vs. SAR (`Sentinel-2` vs. `Sentinel-1`) comparison supports co-registration via gradient phase correlation (`aligner.py`), while radiometric spectral subtraction across modalities remains intentionally constrained.

---

## 4. Security, Governance & Build Environment

- **RBAC (`x-orbinex-role`):** `/api/geointel/ops` enforces `viewer`, `analyst`, and `admin` role checks with audit logging and secret redaction, but uses a header-based role selector for local demonstration rather than an external OAuth/JWT identity provider.
- **Full-Repo ESLint, Production Build & Live Render:**
  - Unscoped `npm.cmd run lint` runs out of Node heap memory because `eslint.config.mjs` does not ignore `public/vendor/`, `intel/node_modules/`, or `runs/`.
  - `npm.cmd run build` on default `.next` inside the restricted sandbox hit `connect EACCES 127.0.0.1` in Turbopack loader worker IPC; isolated `NEXT_DIST_DIR=.next-prod-verify npm.cmd run build` passed (`6.5s`, `74/74` pages, `standalone/server.js`), while **live Render deployment remains `NOT COMPLETED`** until pushed to GitHub and applied on Render.
- **Google Earth 3D & GEE:** Covered via architecture audit & setup guide (`ORBINEX_GOOGLE_EARTH_GEE_ARCHITECTURE_AUDIT.md`); not yet implemented or provisioned with cloud keys.
- **Automated Test Environment:** 2 Vitest files (`intel/server.test.ts` and `src/app/api/cctv/proxy/route.test.ts`) fail inside the restricted sandbox due to `connect EACCES 127.0.0.1` when connecting to ephemeral localhost test servers, and `oscd-multispectral.test.ts` fails Gate 6 because `data/oscd_multispectral` is not present on disk.
