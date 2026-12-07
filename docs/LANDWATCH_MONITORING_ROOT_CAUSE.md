# ORBINEX LandWatch — End-to-End Satellite Monitoring Root-Cause Report

**Date:** 2026-12-07  
**Scope:** Full diagnostic trace from Property Details `"Run Satellite Monitoring Check"` button through frontend `fetch()` calls, Next.js API routes (`/api/properties/[id]/monitoring`, `/api/properties/[id]/observations`, `/api/monitor/run`, `/api/customers/dashboard`, `/api/properties/[id]/report`), authentication/ownership, MongoDB Atlas + isolated persistence, real STAC acquisition discovery, Python raster COG streaming (`processor.py`), sub-pixel co-registration (`aligner.py`), multi-temporal change analyzer (`analyzer.py`), and result/alert rendering.

---

## 1. Executive Summary of Root Causes Observed

Investigation of the live Next.js server logs (`task-6976`), client handlers (`LandWatchModal.tsx`, `PersonalProtectionWorkspace.tsx`), backend orchestrator (`src/lib/landwatch/workflow.ts`), STAC client (`src/lib/satellite/stac-client.ts`), Python raster engines (`processor.py`, `aligner.py`, `analyzer.py`), and MongoDB Atlas health/schema layers identified **seven interconnected root causes** behind `"Failed to fetch"` and broken/invisible monitoring results:

1. **Unchecked Raw Network/Compile `TypeError: Failed to fetch` Leaks (`LandWatchModal.tsx` & `PersonalProtectionWorkspace.tsx`):**
   - `loadDashboard()`, `loadPropertyDetails()`, `handleManualPropertyCheck()`, and `handleRunLandAnalysis()` call `fetch(...)` with no `AbortController` timeout, no non-JSON response guard (`res.json()` crashes on Next.js HTML compile/error pages), and catch blocks that expose raw `err.message` (`"Failed to fetch"`) directly in the top red `statusMsg` banner.
   - When the Next.js dev server is compiling routes on first hit (`● Compiling ...` visible in screenshot `media_1796657119130_6ca85bb3.jpg`), restarting, or stalling on heavy concurrent requests (`/api/gee/health`, `/api/news`, or MongoDB TLS handshake timeout), browser `fetch()` aborts/rejects with `TypeError: Failed to fetch`.
   - Furthermore, there is no structured error classification (network unreachable vs auth expired vs invalid dates vs cloud block vs no imagery vs provider timeout vs DB unavailable) and no UI Retry action.

2. **MongoDB Atlas IP Rotation -> TLS Alert 80 -> Slow Request Latency (`mongo.ts` + live network):**
   - While Atlas Cluster0 (`orbinex_dev`) works normally when the active public IP is allowlisted (`157.50.207.138`), ISP public IP rotation (observed live change to `157.50.205.82`) causes MongoDB TLS Alert 80 handshake errors (~5s wait before circuit breaker activates), cleanly falling back to `.cache/orbinex-data/landwatch-isolated-store.json`.
   - During transient reconnect windows, sequential calls in `POST /api/properties/[id]/monitoring` (property lookup + property save + audit log + monitoring check) stack latency before the HTTP response returns.

3. **False `INCONCLUSIVE` Bug in `workflow.ts` (`confidence_score` vs `confidence_pct`):**
   - Verified empirically by executing `analyzer.py` on real Sentinel-2 scenes (`S2A_43PET_20240301_0_L2A` & `S2C_43PET_20250316_0_L2A`) for `MY HOME` coordinates (`15.77843, 75.11174`, bbox `[75.1114, 15.7781, 75.1121, 15.7788]`, `5,015.02 m²`):
     - `processor.py` succeeded in ~7.8s / ~7.4s (`1024x1024` Lanczos COG crop).
     - `aligner.py` succeeded in ~3.1s (`quality_status: "GOOD"`, `rmse_pixels: 0.25`, `valid_pixel_overlap_pct: 100.0`), but returned `correlation_confidence: 0.0`.
     - `analyzer.py` succeeded in ~2.0s returning `confidence_pct: 78`, **`total_change_pct: 55.89`**, **NOT** `confidence_score`.
   - In `src/lib/landwatch/workflow.ts:376-377`:
     ```ts
     const corrConf = alignment.metrics?.correlation_confidence ?? 0.7;
     const confidence = Number(Math.max(0.1, Math.min(0.95, rawAnalysis.confidence_score ?? corrConf)).toFixed(3));
     ```
     Because `rawAnalysis.confidence_score` is `undefined`, it fell back to `corrConf = 0.0`, clamping `confidence` to `0.1` (`10%`), which triggered line 896 (`output.confidence < 0.4`) -> **falsely classifying every valid analysis as `INCONCLUSIVE`!**

4. **Analyzer Ran on Unaligned Rasters (`workflow.ts:325`):**
   - `defaultAnalysisExecutor` computed `alignRasterPair(...)` writing aligned rasters `aligned_before_<hash>.png` and `aligned_after_<hash>.png` (`640x640`), but spawned `analyzer.py` against `beforeProcessed.cachePath` / `afterProcessed.cachePath` instead of the aligned raster paths.

5. **Custom Before/After Scene Pool Cross-Contamination & Swallowed STAC Diagnostics (`workflow.ts:141-174, 556-567`):**
   - `defaultCatalogAdapter.searchScenes` called `searchSatelliteScenes(...)` (throwing away `errorCode` / `errorDetail` such as `CLOUD_THRESHOLD_EXCEEDED`, `PROVIDER_TIMEOUT`, `NO_SCENES_IN_TEMPORAL_WINDOW`, `ASSET_NOT_ACCESSIBLE`) and merged `beforeList` + `afterList` into a single array.
   - If the requested `After` window returned 0 qualifying scenes (e.g., high cloud cover) while the `Before` window had multiple scenes, `pickClosestToDate(sortedScenes, opts.afterDate)` silently selected a scene from the `Before` window as the `After` image instead of reporting that imagery near the `After` date was missing/cloud-blocked.
   - Neither `POST /api/properties/[id]/monitoring` nor `POST /api/properties/[id]/observations` validated `beforeDate`/`afterDate` ordering (`after > before`), ISO date format, or future/pre-mission bounds up front.
   - Also, `workflow.ts:1138-1149` overwrote `property.latestSceneId` and `property.latestAcquisitionAt` during custom historical date comparisons, risking drift of the scheduled monitoring baseline watermark.

6. **Asynchronous Job Lifecycle Lacked `try/catch`, Fine-Grained Stages & Immediate Return Before STAC Wait:**
   - `runJob()` inside `workflow.ts:876-1152` had no top-level `try/catch` around executor/MongoDB writes (`saveChangeDetection`, `saveLandWatchAlert`, `saveObservation`, `upsertProcessingJob`), meaning any async write or Python failure could leave jobs permanently stuck in `status: 'running'` and observations stuck in `PROCESSING`.
   - `LandWatchProcessingJob` lacked persisted stage progress (`stage`, `stageIndex`, `totalStages`, `stageLabel`, `progressPct`, `diagnostics`), preventing the UI from showing real backend progress steps.
   - Additionally, `POST /api/properties/[id]/monitoring` awaited up to two full multi-provider STAC searches (and up to 30s on cloud fallback/timeout) synchronously inside the HTTP request instead of fast validation + structured non-blocking feedback, and had no early in-flight lock against rapid double-clicks on `(propertyId, beforeDate, afterDate)`.

7. **Property Details UI Lacked Monitoring Progress, Error Diagnostics & Result Viewer (`PersonalProtectionWorkspace.tsx`):**
   - `PersonalProtectionWorkspaceProps` did not receive `jobs` or per-check stage state, and the `Property Details` panel (`section === 'property_details'`) only rendered summary metrics + date inputs + the button, with **zero inline display** of live stage progress, actionable error guidance/Retry buttons, Before/After satellite imagery, Side-by-Side vs Swipe comparison toggle, boundary/heatmap overlay toggle, affected area (`m²`/`ha`/`acres`), confidence/limitations, or monitoring history for that property.

---

## 2. Repair Plan

1. **Backend Date, Polygon & Ownership Validation + Typed Error Contract:**
   - Add strict validation helper (`beforeDate`, `afterDate`, ISO UTC parsing, `after > before`, parcel polygon ring closure/coordinate bounds) returning structured HTTP `400`/`401`/`403`/`404`/`409`/`502`/`503` responses with explicit machine-readable `code` and user-friendly `error` + `remediation` hints.
   - Add dedicated job status polling route `GET /api/properties/[id]/jobs/[jobId]` (or include full jobs/observations cleanly on `GET /api/properties/[id]/monitoring` and `GET /api/properties/[id]/observations` with no blocking calls).
2. **STAC Diagnostics, Separate Before/After Window Matching, Cloud-Block Reporting & Co-Registered Analysis:**
   - Upgrade `defaultCatalogAdapter` to use `searchSatelliteScenesWithDiagnostics`, preserving separate `beforeScenes` & `afterScenes`, detecting `CLOUD_THRESHOLD_EXCEEDED` vs `NO_SCENES_IN_TEMPORAL_WINDOW` vs `PROVIDER_TIMEOUT`/`PROVIDER_UNREACHABLE`, and returning distinct human-readable diagnostics + alternative date/sensor (Sentinel-1 SAR) hints.
   - Pass `rawAnalysis.confidence_pct / 100` (falling back properly to `alignment.metrics.rmse_pixels` quality when `correlation_confidence === 0`), execute `analyzer.py` on aligned rasters (`alignedBeforePath` / `alignedAfterPath`) while preserving original resolution scaling, and wrap `runJob()` completely in `try/catch` so failures persist cleanly as `status: 'failed'` + `INCONCLUSIVE` / actionable `errorDetail`.
   - Persist live stage transitions (`validating_property` -> `checking_availability` -> `retrieving_imagery` -> `preparing_images` -> `running_analysis` -> `calculating_area` -> `saving_results` -> `generating_report` -> `completed` / `failed`) on `LandWatchProcessingJob` in MongoDB + isolated store.
   - Preserve `property.latestAcquisitionAt` watermark semantics correctly (do not regress newer monitoring dates when running older custom date pairs) and deduplicate duplicate `(propertyId, beforeDate, afterDate)` / `(propertyId, beforeSceneId, afterSceneId)` checks.
3. **Resilient Frontend Fetch & Complete Property Details Monitoring Experience:**
   - Wrap LandWatch API fetches in a resilient helper with explicit timeout (`AbortController`), safe JSON/text parsing, never displaying raw `"Failed to fetch"`, and classifying all 10 required UI states (`COMPLETED`, `UNAVAILABLE`, `CLOUD_BLOCKED`, `PROVIDER_UNAVAILABLE`, `INVALID_BOUNDARY_OR_DATES`, `AUTH_FAILURE`, `BACKEND_UNAVAILABLE`, `JOB_IN_PROGRESS`, `AI_FAILURE`, `DB_FAILURE`) with Retry + date/sensor adjustment actions.
   - Pass `jobs` and monitoring state into `PersonalProtectionWorkspace.tsx`, add a live backend-polled Stage Stepper, double-submit lock, inline Swipe / Side-by-Side + Heatmap / Boundary viewer, physical metrics (`m²`, `ha`, `acres`, `%`), monitoring schedule timestamps (`Last checked`, `Last observation`, `Next scheduled`), and per-property run history right inside `Property Details`.
4. **Automated & Live Verification:**
   - Expand unit + integration tests in `src/lib/landwatch/` (including route handlers, validation, all failure scenarios, tenant isolation `403`, duplicate job suppression, MongoDB schema compliance) and run full chromium E2E verification on `http://localhost:3000`.
