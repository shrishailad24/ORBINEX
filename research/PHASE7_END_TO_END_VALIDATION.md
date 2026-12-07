# ORBINEX Phase 7 — End-to-End Pipeline Validation Report

**Date:** 2026-12-06  
**Repository:** `D:\orbinex-render-deploy` (`Next.js 16.5.0`, `React 19.2.4`, `TypeScript 5`, `.venv-geoshift` Python `3.11.9`)  
**Verification Tasks:** `task-4968` (live Next.js HTTP pipeline on port `3008`), `task-4952` (port `3007`), `task-4982` (Python Atlas + GeoShiftNet/UNet + static security scan)

---

## 1. Executive Summary

| Pipeline Layer | Status | Verified Behavior & Evidence |
|---|---|---|
| **Satellite Imagery Date Refresh UI** | **`IMPLEMENTED`** *(verified via static TS + UI wiring)* | `SatelliteComparePanel.tsx` & `ProfessionalComparisonViewer.tsx` now debounce changes to `beforeDate`, `afterDate`, `windowDays`, `maxCloudCover`, and `drawnAOI?.id` (`350 ms`), abort in-flight fetches (`AbortController`), bypass browser cache (`cache: 'no-store'`), clear stale alignment/analysis state, and key `<img>` elements per URL + scene ID. |
| **Customer Auth & Multi-Tenant API** | **`VALIDATED`** *(HTTP live)* | `/api/customers/register` (`201`), `/api/properties` (`201`), `/api/customers/dashboard` (`200`), unauthenticated fail-closed (`401`), cross-tenant block (`403`), zero `passwordHash`/`passwordSalt` serialization. |
| **LandWatch Monitoring & Heatmap Pipeline** | **`VALIDATED`** *(HTTP + Python COG live)* | Custom Before/After Devanahalli run (`S2B_43PGQ_20180114_0_L2A` vs `S2C_43PGQ_20260117_0_L2A`) returned `202` -> background `completed`, `coRegistrationStatus: "GOOD"`, generated alignment PNGs + `lw_heatmap_c0600cc84c53.png` + plain-English `plainSummary` & `changeBreakdown`, and `sparkStatus: "SUBMITTED"`. |
| **PDF Intelligence Report Generator** | **`VALIDATED`** *(HTTP live, `task-4952`)* | `POST /api/satellite/report` returned HTTP `200`, `Content-Type: application/pdf`, `13,003 bytes`, valid `%PDF-1.4` header. |
| **Preserved PyTorch AI Models (CPU)** | **`VALIDATED`** (`task-4982`) | `GeoShiftNet V2.1 (C8)` (`OA = 0.7609`, `6.6 ms/tile`) and `Siamese U-Net (ep12)` (`OA = 0.7386`, `4.08 ms/tile`) ran finite CPU inference on Bengaluru Sentinel-2 6ch L2A tiles (`in_test`). |
| **MongoDB Atlas (`orbinex_dev`) Live Write** | **`BLOCKED`** (`task-4968`, `task-4982`) | Current host network received `SSL alert number 80` (`tlsv1 alert internal error`) from all 3 `cluster0.oz5oh00.mongodb.net:27017` shards across both Node.js (`HTTP 503`) and Python `pymongo`. Fail-closed `ISOLATED_LOCAL_STORE` preserved uptime cleanly. |

---

## 2. Live End-to-End Request Flow (`task-4968` & `task-4952`)

1. **Authentication & Fail-Closed Boundaries:**
   - Unauthenticated `GET /api/customers/dashboard` -> `401 Unauthorized`
   - Unauthenticated `GET /api/properties` -> `401 Unauthorized`
   - `POST /api/customers/register` for Customer A (`ten_c6519b3d-219`) and Customer B (`ten_62b3b2c4-bbd`) -> `201 Created`, HTTP-only signed session cookie issued via `ORBINEX_AUTH_SECRET`, `passwordHash` and `passwordSalt` excluded from JSON response.
   - Cross-tenant probes (Customer B accessing Customer A's `prop_c3668a1e-586` via `GET` and `POST .../observations`) -> `403 Forbidden`.
2. **Devanahalli Property Creation & Custom Date Monitoring:**
   - `POST /api/properties` with Devanahalli bbox `[77.667, 13.202, 77.685, 13.22]` -> `201 Created` (`prop_c3668a1e-586`).
   - `POST /api/properties/prop_c3668a1e-586/observations` with `beforeDate: "2018-01-15"`, `afterDate: "2026-01-15"`, `windowDays: 30`, `allowCustomDateReanalysis: true` -> `202 Accepted` (`lwobs_fdca4db1-cff`).
   - Polling `GET /api/properties/prop_c3668a1e-586/observations` confirmed background completion:
     - Selected scenes: `S2B_43PGQ_20180114_0_L2A` (2018-01-14) and `S2C_43PGQ_20260117_0_L2A` (2026-01-17) from Element84 Earth Search STAC.
     - Co-registration (`aligner.py`): `coRegistrationStatus: "GOOD"`, producing `.cache/satellite-aligned/aligned_before_3aa130d934e60ec9.png` and `aligned_after_3aa130d934e60ec9.png`.
     - Change analysis (`analyzer.py`) & heatmap: `.cache/satellite-aligned/lw_heatmap_c0600cc84c53.png` generated alongside structured `changeBreakdown` (`vegetationLossPct: 66.85`, `vegetationGainPct: 14.08`, `waterShiftPct: 3.73`, `builtupDisturbancePct: 20.52`).
     - Honest low-confidence gating (`lifecycleStatus: "INCONCLUSIVE"`, `confidence: 0.1`): flagged extended `8.0`-year / `2,925`-day baseline where visible RGB proxy reflectance varies across seasonal growth/harvest cycles (`95.1%` total surface variance).
     - `sparkStatus: "SUBMITTED"` with `sparkError: null`.
3. **Database Connectivity Finding & Recovery Hardening:**
   - `GET /api/database/health` returned `HTTP 503` (`code: "MONGODB_CONNECTION_FAILED"`, `latencyMs: 5054`) due to Atlas rejecting TLS with alert `80` (`tlsv1 alert internal error`).
   - While inspecting `src/lib/db/mongo.ts`, Phase 7 validation caught that `globalForMongo.orbinexMongoPromise` cached a rejected connection promise permanently on initial failure. Updated `src/lib/db/mongo.ts` so `.catch()` clears `globalForMongo.orbinexMongoPromise = undefined`, allowing immediate recovery once Atlas IP access is restored.

---

## 3. Honest Boundaries & Open Action Items

- **Live Atlas Persistence in Current Session:** `BLOCKED` until the active public egress IP is allowlisted in MongoDB Atlas Network Access for `cluster0.oz5oh00.mongodb.net` (or the cluster state is verified unpaused). Notice Phase 4 previously proved live schema bootstrap (`18` collections, `51` indexes) and migration (`176` docs) into `orbinex_dev`.
- **Satellite Compare Route Schema Note:** `GET /api/satellite/compare` returned HTTP `200` with `comparisonKeys: ["locationName", "center", "zoom", "before", "after", "temporalGapDays", "temporalAnomalyWarning", "spatialAlignmentStatus", "aoiAreaKm2", "aoiSubdivision", "searchConfig"]`; `/api/satellite/analyse` requires Sentinel COG `/api/satellite/process?...` or resolved disk paths rather than `/api/satellite/asset?file=...` strings when called standalone.
- **No Unverified Accuracy Claims:** No 90%+ claim is made; visible RGB proxy scores are explicitly distinguished from 6-band L2A GeoShiftNet/UNet inference.
