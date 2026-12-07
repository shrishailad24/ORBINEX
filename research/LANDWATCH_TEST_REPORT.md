# LandWatch Verification & Test Report

**Date:** 2026-12-06  
**Code Scope Tested:** LandWatch geometry, resolution suitability gate, SAR/Optical proxy separation, custom Before/After date picking, heatmap output persistence, auth & tenant isolation, and live Devanahalli HTTP pipeline.

---

## 1. Automated Test Results (Exact Measured Runs)

| Test Suite | Command / Task | Scope | Outcome | Exact Assertions Covered |
|---|---|---|---|---|
| **TypeScript Compiler** | `tsc.cmd --noEmit --incremental false` (`task-5058`) | Full repo TS check | **`0` errors** | Strict discriminated union narrowing in `workflow.ts`, `types.ts`, `LandWatchModal.tsx`, `SatelliteComparePanel.tsx`. |
| **LandWatch Core Unit Suite** | `vitest` (`task-5059`) | `src/lib/landwatch/landwatch-core.test.ts` | **`9 / 9` passed** | Geodesic area (`100 sq ft`), `UNSUITABLE` micro-plot block, cloud/missing/failed co-reg handling, duplicate queued job suppression, custom `beforeDate`/`afterDate` + `heatmapUrl` + `plainSummary` + conditional-suitability alert suppression (`alertId: null`). |
| **LandWatch Customer & Tenant API** | `vitest` (`task-5059`) | `src/lib/landwatch/landwatch-api.test.ts` | **`1 / 1` passed** | Registration, login, profile updates, cross-tenant `403` isolation, boundary upload & archival. |
| **Phase 6 & Analyzer SAR Separation** | `pytest` (`task-4900`, `task-5013`) | `src/geoshiftnet/tests/test_phase6_pretrained_eval.py` | **`4 / 4` passed** | `test_analyzer_sar_mode_disables_optical_vegetation_proxies`: SAR mode returns `vegetation_loss_pct: 0.0`, `vegetation_gain_pct: 0.0`, `"Optical Indices Disabled"`, and `"No optical NDVI/NDWI was computed"`. |
| **Core ORBINEX 8-File Vitest Suite** | `vitest` (`task-5059`) | LandWatch, Mongo, Research, Spark, Align, COG, Workflow | **`38 / 38` passed** (`76.95s`) | Zero regressions across all 8 core ORBINEX modules. |

*Repo-Wide Context (`task-5012` before final `landwatch-core.test.ts` fix):* Out of `168` total repository Vitest files (`1,755` tests), `161` files passed, `2` skipped, and `4` pre-existing non-LandWatch failures remain untouched (`src/lib/oi/newsroom.test.ts`, `src/lib/satellite/phase2-alignment.test.ts:145`, `src/app/api/gee/gee-routes.test.ts:369`, `src/lib/satellite/prithvi_cloud/oscd-multispectral.test.ts:79`).

---

## 2. Live HTTP Integration Test (`task-4968` on Devanahalli)

- **Endpoint Flow:** `POST /api/customers/register` (`201`) -> `POST /api/properties` (`201`) -> cross-tenant `GET`/`POST` blocked (`403`) -> `POST /api/properties/[id]/observations` (`202` -> background `completed`) -> `GET /api/customers/dashboard` (`200`).
- **Live Output Verified:** Selected `S2B_43PGQ_20180114_0_L2A` & `S2C_43PGQ_20260117_0_L2A`, ran `aligner.py` (`GOOD`) and `analyzer.py`, generated `.cache/satellite-aligned/lw_heatmap_c0600cc84c53.png`, returned `sparkStatus: "SUBMITTED"`, and honestly flagged `INCONCLUSIVE` (`confidence: 0.1`) over the 8-year Devanahalli gap.
- **Database Blocker Observed:** Runtime Atlas ping returned `HTTP 503` (`MONGODB_CONNECTION_FAILED`: TLS Alert `80` from `cluster0.oz5oh00.mongodb.net`), exercising the `ISOLATED_LOCAL_STORE` fail-closed fallback cleanly.
