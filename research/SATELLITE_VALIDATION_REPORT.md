# ORBINEX Satellite Intelligence Validation Report

**Validation Date:** December 4, 2026  
**Environment:** Windows host, Node.js / Next.js dev server (`http://localhost:3000`), `.venv-geoshift` Python `3.11.9`, System Python (ReportLab/Pillow/NumPy), AWS Element84 Earth Search v1 (`200 OK`), Microsoft Planetary Computer STAC (`200 OK`), Copernicus CDSE STAC (`200 OK`).

---

## 1. End-to-End Live API & Provider Checks (Observed Outputs)

| Check | Endpoint / Target | Observed Result |
|---|---|---|
| Live Public STAC Endpoints | Element84 Earth Search v1, Microsoft Planetary Computer STAC v1, Copernicus CDSE STAC | All 3 returned **HTTP `200`** with real Sentinel-2 `sentinel-2-l2a` items |
| Mega-AOI (`~40,000 km²`, `radiusKm=100`, Dhubri `2020-01-15` vs `2024-01-15`) | `GET http://localhost:3000/api/satellite/compare?...radiusKm=100&windowDays=30&maxCloud=25&bbox=88.979,25.120,90.981,26.920` | **Historical acquired:** `2020-01-25` (`+10d`); **Comparison acquired:** `2024-01-19` (`+4d`); **`aoiSubdivision`:** `16` sub-tiles (`4x4`), `100%` joint coverage (`jointPct = 100`) |
| Unconfigured Commercial VHR Isolation (`Pléiades Neo`) | `GET http://localhost:3000/api/satellite/compare?...platform=Pléiades Neo&radiusKm=5` | Returned **`COMMERCIAL_CREDENTIALS_MISSING`** (`hasValidObservation: false`) without injecting Sentinel-2 scenes |
| Evidence-Gated Full Dossier Rejection | `POST http://localhost:3000/api/satellite/report` (`requestedMode: FULL_INTELLIGENCE_DOSSIER`, missing scenes) | Rejected with **HTTP `422`** (`errorCode: REPORT_EVIDENCE_INCOMPLETE`) |
| Availability Report PDF | `POST http://localhost:3000/api/satellite/report` (`requestedMode: AVAILABILITY_REPORT`) | Generated valid **`application/pdf` (`4,014` bytes)** documenting unavailability without fake metrics |

---

## 2. Automated Test & Static Analysis Matrix

| Verification Run | Scope | Result |
|---|---|---|
| TypeScript (`npx.cmd tsc --noEmit --incremental false`) | Entire TypeScript codebase (`task-2440`) | **Exit code `0`** (`0` errors) |
| ESLint (`npx.cmd eslint ...`) | All new/edited satellite TypeScript & API route files (`task-2440`) | **Exit code `0`** (`0` errors, `0` warnings) |
| Post-Final-Edit Satellite Core + Workflow Tests (`task-2441`) | `satellite-workflow-fix.test.ts` (9), `satellite-integrity.test.ts` (7), `providers.test.ts` (12), `phase2-vhr.test.ts` (14), `satellite.test.ts` (12), `phase1-audit.test.ts` (6), `report.test.ts` (1), `report-call.test.ts` (1) | **8/8 files passed (`62/62` tests)** in `18.65s` |
| Full Satellite Directory Sweep (`task-2410` pre-annotation cleanup) | All 19 test files across `src/lib/satellite/` and `src/app/api/satellite/` (`139` total tests) | **16/19 files passed (`136/139` tests)**; 3 pre-existing unrelated failures remained: `phase2-alignment.test.ts` (`GOOD` vs `POOR`), `oscd-multispectral.test.ts` (missing external `data/oscd_multispectral` ground-truth folder), and `align/route.test.ts` (`500`) |
| UI Component Lint (`SatelliteComparePanel.tsx` in `task-2405`) | Component-only warnings scan | Pre-existing unused icon imports & `<img>` LCP warnings only (`0` errors) |
