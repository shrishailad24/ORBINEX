# ORBINEX AI — Test and Verification Report

**Workspace:** `C:\Users\shash\Downloads\ORBINEX-feat-satellite-foundation\ORBINEX-feat-satellite-foundation`  
**Verification Date:** 2026-12-03

---

## 1. TypeScript & Linting Verification

| Check | Command | Scope | Outcome |
|---|---|---|---|
| **Full Project TypeScript Check** | `npx.cmd tsc --noEmit` | Entire codebase (`tsconfig.json`) | **PASS (`0` errors)** |
| **ESLint (New & Core Modified Files)** | `npx.cmd eslint src/lib/health-check.ts src/app/api/health/route.ts src/app/api/health/route.test.ts src/lib/intel-fallback.ts src/app/api/entity/expand/route.ts src/app/api/entity/expand/route.test.ts src/app/api/satellite/analyse/route.ts src/app/api/satellite/report/route.ts src/lib/satellite/image-processor.ts` | 9 new/modified files | **PASS (`0` errors, `0` warnings)** |
| **ESLint (Pre-existing UI Files)** | `npx.cmd eslint src/components/geointel/ProfessionalComparisonViewer.tsx src/components/geointel/SatelliteComparePanel.tsx` | Pre-existing components | **FAIL** (`29` errors, `34` warnings in pre-existing lines such as `@typescript-eslint/no-explicit-any`, `react-hooks/refs`, `react/no-unescaped-entities`; 0 in newly added lines) |
| **ESLint (Full Repo)** | `npm.cmd run lint` | Unscoped entire repository | **FAIL** (V8 heap OOM scanning unignored `public/vendor/`, `intel/node_modules/`, `runs/`) |
| **Isolated Production Build** | `NEXT_DIST_DIR=.next-prod-verify npm.cmd run build` | Next.js 16.5.0 Turbopack standalone | **PASS** (`Compiled successfully in 6.5s`, `0` TS errors, `74/74` static pages, `standalone/server.js` + all 5 `.py` workers emitted; default `.next` hit host `EACCES 127.0.0.1` inside restricted sandbox) |

---

## 2. Targeted Satellite, Report, Health, Entity, Dataset & Ops Test Suite

**Command:**
```powershell
npx.cmd vitest run src/app/api/health/route.test.ts src/app/api/entity/expand/route.test.ts src/lib/geointel/operations.test.ts src/lib/satellite/phase3-ai.test.ts src/lib/satellite/phase4-streaming.test.ts src/lib/satellite/phase5-validation.test.ts src/lib/satellite/phase6-comparison.test.ts src/lib/satellite/phase1-audit.test.ts src/lib/satellite/satellite-integrity.test.ts src/lib/satellite/report.test.ts src/app/api/satellite/report/report-call.test.ts src/lib/datasets/datasets.test.ts src/app/api/proxy-tiles/route.test.ts
```

**Result:** **PASS — `13/13` test files passed (`63/63` tests passed, `0` failed, `0` skipped, `11.28s`)**

- `src/app/api/health/route.test.ts` (`3` tests) — Real Python runtime, packages (`numpy`, `PIL`, `scipy`, `reportlab`), 5 worker script checks, writable `.cache`, and HTTP `503` degradation checks.
- `src/app/api/entity/expand/route.test.ts` (`2` tests) — In-process single-service fallback resolution without requiring external `INTEL_URL` sidecar, plus query validation.

- `src/lib/geointel/operations.test.ts` (`5` tests) — RBAC role hierarchy, audit secret redaction, geodesic bbox area, alert rule evaluation, local storage & honest AI-08C blocked registry.
- `src/lib/satellite/phase1-audit.test.ts` (`6` tests) — AOI quad geometry, STAC parsing, SSRF URL allowlist, presets.
- `src/lib/satellite/phase3-ai.test.ts` (`1` test) — `specialist_ai.py` multi-specialist inference & GeoJSON output.
- `src/lib/satellite/phase4-streaming.test.ts` (`2` tests) — `PlanetaryEventBus` pub/sub and offset replay.
- `src/lib/satellite/phase5-validation.test.ts` (`2` tests) — Continuous learning feedback registry & matrix validation.
- `src/lib/satellite/phase6-comparison.test.ts` (`13` tests) — Multi-sensor GSD registry, asymmetry disclosures, pan/zoom clamping, divider math.
- `src/lib/satellite/satellite-integrity.test.ts` (`7` tests) — `processor.py` RGBA nodata alpha masking, temporal gap & phenology, low-overlap/identical-pass guards.
- `src/lib/satellite/report.test.ts` (`1` test) — `report_generator.py` ReportLab multi-page binary PDF generation.
- `src/app/api/satellite/report/report-call.test.ts` (`1` test) — `POST /api/satellite/report` API route returning HTTP `200` PDF.
- `src/lib/datasets/datasets.test.ts` (`11` tests) — Unified 35+ dataset registry, AOI bbox validation, manifest/SHA-256 caching.
- `src/app/api/proxy-tiles/route.test.ts` (`9` tests) — CARTO domain allowlist & query stripping.

---

## 3. Full Vitest Suite (`npm.cmd test`)

**Command:** `npm.cmd test` (`vitest run`)  
**Result:** **`149` test files passed, `2` skipped, `6` failed (`157` files total); `1665` tests passed, `27` skipped, `7` failed (`1699` tests total, `43.81s`)**

### Classification of the 6 Failing Files (`7` Tests)

| Test File | Failed Tests | Classification | Observed Cause |
|---|---|---|---|
| `src/app/api/cctv/proxy/route.test.ts` | `2` | **Environment (Sandbox)** | `connect EACCES 127.0.0.1` connecting to ephemeral local test HTTP server inside sandbox. |
| `intel/server.test.ts` | `1` | **Environment (Sandbox)** | `connect EACCES 127.0.0.1` fetching `http://127.0.0.1:<port>/health`. |
| `src/lib/satellite/prithvi_cloud/oscd-multispectral.test.ts` | `1` | **Missing Data (AI-08B/C)** | Gate 6 failed: `24 ground truth files missing from disk at data/oscd_multispectral!`. |
| `src/lib/oi/newsroom.test.ts` | `1` | **Pre-existing** | `Cannot read properties of undefined (reading 'title')` in `searching the newsroom`. |
| `src/lib/satellite/phase2-alignment.test.ts` | `1` | **Pre-existing** | `expected 'POOR' to be 'GOOD'` on synthetic raster alignment quality threshold. |
| `src/app/api/satellite/align/route.test.ts` | `1` | **Pre-existing** | `POST /api/satellite/align` test returned HTTP `500`. |

---

## 4. Live Server Endpoint Verification (`http://localhost:3000`)

Executed against the running Next.js `16.5.0` dev server (`BypassSandbox: true`):

| Endpoint | Request | Observed Status / Output |
|---|---|---|
| `GET /` | Browser page load | `200 OK` |
| `GET /api/proxy-tiles?url=...style.json` | CARTO Dark Matter style | `200 OK` (`67,090` bytes) |
| `GET /api/health` | Process & subsystem telemetry | `200 OK` |
| `GET /api/datasets/catalog` | 35+ geospatial dataset registry | `200 OK` |
| `GET /api/satellite/compare?...` | Dhubri Sentinel-2 STAC query | `200 OK` |
| `GET /api/satellite/process?...` | Cropped Sentinel-2 RGBA PNG (`[640, 711]`, `valid_pixel_pct: 99.84`) | `200 OK` (`514,958` bytes) |
| `POST /api/satellite/align` | Real processed BEFORE/AFTER URLs | `200 OK` |
| `POST /api/satellite/analyse` | Real processed BEFORE/AFTER URLs | `200 OK` |
| `POST /api/satellite/ai/infer` | Real processed BEFORE/AFTER URLs | `200 OK` |
| `POST /api/satellite/report` | Live Dhubri Sentinel-2 dossier generation (`2020-03-10` vs `2024-03-09`) | `200 OK` (`424,612` bytes, `6` pages, `3` embedded images, SHA-256 verified) |
| `GET /api/geointel/ops` | Operations, alerts, models, storage, audit | `200 OK` |
| `POST /api/geointel/ops` (`x-orbinex-role: viewer`) | RBAC deny check (`emit_demo_event`) | `403 Forbidden` |
| `POST /api/geointel/ops` (`x-orbinex-role: analyst`) | RBAC allow check (`emit_demo_event`) | `200 OK` |
