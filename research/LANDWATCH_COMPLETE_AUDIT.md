# ORBINEX LandWatch — Complete System & Failure Audit

**Audit Date:** 2026-12-06  
**Audited Codebase:** `D:\orbinex-render-deploy` (`Next.js 16.5.0`, `React 19.2.4`, `TypeScript 5`, `PyTorch 2.10.0+cpu`, `PySpark 3.5.5`, `MongoDB Atlas orbinex_dev`)

---

## 1. End-to-End Dependency Map

```
User Interaction (src/components/geointel/LandWatchModal.tsx)
   ├── Auth & Profile API: /api/customers/{register, login, logout, profile, dashboard}
   ├── Property CRUD & GeoJSON: /api/properties, /api/properties/[id], /api/properties/[id]/boundary
   ├── Monitoring & Date Checks: /api/properties/[id]/monitoring, /api/properties/[id]/observations
   │
   ▼
Server Security, Validation & Policy Layer (src/lib/landwatch/)
   ├── auth.ts (scrypt password hashing, HMAC-SHA256 bearer/cookie session, strict tenant isolation)
   ├── geometry.ts (GeoJSON Polygon/MultiPolygon ring & bounds validation, WGS84 geodesic m²/sq ft/acres)
   ├── suitability.ts (Resolution-Aware Observability Gate: 100 sq ft / GSD pixel-equivalent gating)
   ├── ai-boundary.ts (Verified checkpoint SHA-256 check, band-count guard, CHECKPOINT_MISSING refusal)
   │
   ▼
Orchestration & Execution Engine (src/lib/landwatch/workflow.ts)
   ├── stac-client.ts -> Element84 Earth Search STAC / Microsoft Planetary Computer
   ├── image-processor.ts + aligner.py -> Rasterio COG window streaming & sub-pixel phase correlation
   ├── analyzer.py / phase5/landwatch_pipeline.py -> Radiometric/SAR index difference + uncertainty
   ├── research/client.ts -> Background PySpark 3.5.5 metadata/telemetry job (`spark_ingest`)
   │
   ▼
Persistent Storage (src/lib/landwatch/store.ts -> src/lib/db/mongo.ts -> MongoDB Atlas `orbinex_dev`)
   ├── `users`, `areas_of_interest` (2dsphere), `satellite_observations`, `processing_jobs`, `alerts`, `audit_logs`, `spark_jobs`
   └── Honest fallback: `.cache/orbinex-data/landwatch-isolated-store.json` ONLY when `MONGODB_URI` is unconfigured/offline
```

---

## 2. Verified Failures, Root Causes & Required Repairs

| ID | Issue | Root Cause | File | Severity | Proposed Fix | Verification |
|---|---|---|---|---|---|---|
| **LW-01** | No location search, coordinate input, or upfront GeoJSON file upload when creating a property | `LandWatchModal.tsx` creation form only uses current map `activeBbox`/`drawnCoords` or hardcoded debug buttons (`+ Test 100 sq ft Plot`); GeoJSON `<input type="file">` is hidden until *after* property selection | `src/components/geointel/LandWatchModal.tsx` | **Critical** | Add built-in place-name search (`/api/geosearch`), lat/lng coordinate parser, drawn boundary preview, and direct GeoJSON upload right inside Step 1 ("Choose Your Land") | TypeScript check, Vitest UI/API tests, live UI interaction |
| **LW-02** | Users cannot select Before/After dates or custom time windows in LandWatch | `handleRunMonitoringCheck()` posts `{ allowConditionalScreening: true }` with no `startDate`, `endDate`, `beforeDate`, or `afterDate`; `workflow.ts` hardcodes last 180 days and rejects re-checks on existing scenes with `NO_NEW_IMAGE` even when user picks custom dates | `src/components/geointel/LandWatchModal.tsx`, `src/lib/landwatch/workflow.ts`, `src/app/api/properties/[id]/observations/route.ts` | **Critical** | Support explicit `beforeDate` + `afterDate` (plus `allowCustomDateReanalysis`) across API, catalog search, and Step 2 Date Picker UI with real scene availability preview | API route + workflow Vitest tests with date window assertions |
| **LW-03** | Change heatmap generated on disk by `analyzer.py` is discarded and never shown or persisted | `defaultAnalysisExecutor.execute()` writes `--output-heatmap outHeat` (`os.tmpdir()/lw_<hash>.png`), then returns `AsyncAnalysisOutput` without `heatmapUrl` and omits `/api/satellite/asset?file=...` | `src/lib/landwatch/workflow.ts`, `src/lib/landwatch/types.ts` | **High** | Persist heatmap cleanly into `.cache/satellite-aligned/` (allowed by `/api/satellite/asset`), expose `heatmapUrl` & `alignedBeforeUrl`/`alignedAfterUrl` on `LandWatchObservation` | Verify non-null `heatmapUrl` and interactive map/heatmap toggle in UI |
| **LW-04** | Sentinel-1 SAR vs Sentinel-2 Optical separation missing inside `defaultAnalysisExecutor` | `workflow.ts` invokes `analyzer.py` without sensor separation flags or SAR backscatter isolation, and doesn't surface sensor-specific caveats in plain English | `src/lib/landwatch/workflow.ts`, `src/lib/satellite/analyzer.py` | **High** | Enforce strict SAR vs Optical mode in `analyzer.py` / `workflow.ts` (`modality`), block NDVI/NDWI on SAR, report backscatter dB difference for SAR vs multispectral indices for S2 | Unit test SAR vs S2 path isolation + UI analysis category filtering |
| **LW-10** | `/api/properties/[id]/monitoring` config endpoint unused by UI; missing category/cloud/alert settings persistence | `LandWatchModal.tsx` hardcodes `cadence: 'weekly'`, `maxCloudCoverPct: 20` on creation and never lets users change sensor, cloud limit, or monitoring type cleanly before running | `src/components/geointel/LandWatchModal.tsx` | **High** | Wire Step 2/Step 3 UI controls directly to `POST /api/properties/[id]/monitoring` and validate readiness summary before execution | Verify persistence across reload/restart in MongoDB Atlas |
| **LW-05** | Static side-by-side thumbnails only — no swipe comparison, opacity slider, or inspector | `LandWatchModal.tsx` lines 787-822 renders plain `<img>` tags with zero swipe/overlay/heatmap layer toggles or pixel/area summary legend | `src/components/geointel/LandWatchModal.tsx` | **High** | Embed interactive Before/After Swipe & Overlay Comparison + Change Layer toggle directly in Step 5 ("Explore Results") using `ProfessionalComparisonViewer` or synchronized layer controls | Interactive browser inspection & React component verification |
| **LW-06** | Report download is raw developer JSON only, lacking an understandable evidence dossier PDF/summary | `handleDownloadObservationDossier` (`line 351`) only blobs `JSON.stringify(dossier)` instead of invoking `/api/satellite/report` PDF or producing plain-English evidence sections | `src/components/geointel/LandWatchModal.tsx` | **Medium** | Provide both **Download Evidence PDF (`/api/satellite/report`)** (gated on verified evidence) and **Download Audit JSON**, matching property name, AOI, dates, method & limitations | Test PDF generation status `200` on verified pair and proper gating when incomplete |
| **LW-07** | Spark provenance job runs post-hoc & failures are silently swallowed (`catch(() => {})`) | `workflow.ts` line 290 ignores Spark errors without recording `sparkStatus` or `sparkError` on the observation/job, making Spark diagnostics opaque | `src/lib/landwatch/workflow.ts`, `src/lib/landwatch/types.ts` | **Medium** | Record explicit `sparkStatus` (`SUBMITTED`, `FAILED`, `SKIPPED`) + honest `sparkJobId` / `sparkError` on job/observation records | Verify Spark job metadata recorded & error surfaced cleanly when offline |
| **LW-08** | Silent error swallowing on dashboard/observation fetches & unconfirmed destructive archive action | `loadDashboard()` and `loadPropertyDetails()` catch `{}` silently; `handleArchiveProperty()` archives immediately on single click without confirmation | `src/components/geointel/LandWatchModal.tsx` | **Medium** | Surface explicit actionable error banners on failed loads, add safe confirmation before archiving, and expose clean stage progress + duplicate-job notice | Vitest API + UI state audit |
| **LW-09** | Technical jargon overwhelms non-GIS users ("pixel-equivalents", "co-reg", "allowConditionalScreening") | Current UI uses engineering codes verbatim as primary headings without plain-language explanations or progressive disclosure | `src/components/geointel/LandWatchModal.tsx` | **Medium** | Reorganize modal into guided 5-step wizard (**1. Choose Land -> 2. Select Dates -> 3. Pick What to Monitor -> 4. Run Analysis -> 5. View Results**), moving raw IDs/telemetry into collapsible Technical Details | UI visual verification across desktop & mobile viewports |
