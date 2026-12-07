# ORBINEX Satellite Intelligence — Implementation Handover

**Branch:** `emergency-render-deploy` (`D:\orbinex-render-deploy`)  
**Git Policy:** No commits, pushes, resets, or deployments executed. All GeoShiftNet PySpark artifacts and `.cache/geoshiftnet/` datasets remain intact.

---

## 1. Exact Root Cause of Original Failures
1. **`BEFORE: NO OBSERVATION` / `AFTER: NO OBSERVATION`:**
   * Wide-window (`±60d`) descending-date queries (`sortby: datetime desc`, `limit: 16`) in `stac-client.ts` truncated mid-window scenes (`2020-01-15`) behind end-of-window passes (`2020-03-12`) across multi-tile mega-AOIs (`~40,000 km²`), returning `[]` on cloud/timeout while swallowing errors silently.
   * Applying unconfigured Commercial VHR catalog specs (`thumbnailUrl: ''`) or selecting unconfigured commercial constellations overwrote/fell back into `"No suitable satellite observation found for this date and AOI."` UI cards.
2. **False PDF Report Readiness:**
   * `SatelliteComparePanel.tsx` left `GENERATE FULL INTELLIGENCE REPORT (PDF)` enabled when both observations were missing (`disabled={generatingReport}` only) and submitted `UNSPECIFIED_BEFORE_SCENE` / `UNSPECIFIED_AFTER_SCENE` placeholders to `/api/satellite/report`.
3. **Browser `localhost:3000` `ERR_CONNECTION_REFUSED`:**
   * The prior Next.js server ran inside sandbox network isolation; restarting `npm.cmd run dev` unsandboxed (`task-2131`) restored direct Windows browser connectivity.

---

## 2. Files Inspected, Created & Modified

* **Created:**
  * [src/lib/satellite/aoi.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/aoi.ts) — Polygon/GeoJSON/BBox validator (closure, self-intersection, CRS check), WGS-84 geodesic area calculator, and mega-AOI tile subdivision (`buildLargeAoiSubdivision`).
  * [src/lib/satellite/aoi-store.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/aoi-store.ts) — Server-side AOI persistence helper.
  * [src/app/api/satellite/aoi/route.ts](file:///D:/orbinex-render-deploy/src/app/api/satellite/aoi/route.ts) — AOI validation, storage & subdivision API.
  * [src/lib/satellite/satellite-workflow-fix.test.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/satellite-workflow-fix.test.ts) — 9 regression tests covering AOI validation, 40,000 km² tiling, reversed dates, commercial isolation, and HTTP `422` PDF evidence gating.
  * Research Reports: `SATELLITE_INTELLIGENCE_AUDIT.md`, `SATELLITE_DATA_SOURCE_REPORT.md`, `SATELLITE_SEARCH_ARCHITECTURE.md`, `COMMERCIAL_ARCHIVE_INTEGRATION.md`, `TEMPORAL_CHANGE_DETECTION_METHODOLOGY.md`, `INTELLIGENCE_DOSSIER_SPECIFICATION.md`, `SATELLITE_VALIDATION_REPORT.md`, and this handover.
* **Modified:**
  * [src/lib/satellite/types.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/types.ts) — Added `SatelliteErrorCode`, `SatelliteLifecycleState`, `ProviderQueryDiagnostic`, `AoiSubdivisionSummary`.
  * [src/lib/satellite/stac-client.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/stac-client.ts) — Fixed concentric temporal windowing, multi-provider STAC fallback (Element84 + MPC + CDSE metadata), PB `05.00` tracking, structured error diagnostics, and search caching.
  * [src/lib/satellite/historical-providers.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/historical-providers.ts) — Enforced chronological date validation, strict public vs commercial separation, `aoiSubdivision` tile tracking, and explicit unavailability reason/recovery codes.
  * [src/lib/satellite/security.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/security.ts) — Added `stac.dataspace.copernicus.eu` to SSRF allowlist.
  * [src/lib/satellite/providers/{types,airbus.adapter,planet.adapter,maxar.adapter}.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/types.ts) — Added `commercialState` & `isSyntheticCatalogSpec` markers cleanly separating capability metadata from real acquisitions.
  * [src/lib/satellite/vhr-safety.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/vhr-safety.ts) & [src/app/api/satellite/vhr/order/route.ts](file:///D:/orbinex-render-deploy/src/app/api/satellite/vhr/order/route.ts) — Added persistent authorization audit log (`GET`/`POST`).
  * [src/lib/satellite/processor.py](file:///D:/orbinex-render-deploy/src/lib/satellite/processor.py) — Safe empty/NaN guards for 2%–98% contrast stretch and `display_enhancement_only` disclosure.
  * [src/app/api/satellite/{compare,search,analyse,report}/route.ts](file:///D:/orbinex-render-deploy/src/app/api/satellite/report/route.ts) — Wired window/cloud params, change-detection date/duplicate preconditions, HTTP `422` full-dossier gate, and dynamic PDF modes.
  * [src/lib/satellite/report_generator.py](file:///D:/orbinex-render-deploy/src/lib/satellite/report_generator.py) — Added dynamic `AVAILABILITY_REPORT` & `SINGLE_OBSERVATION_REPORT` PDF modes.
  * [src/components/geointel/SatelliteComparePanel.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/SatelliteComparePanel.tsx) — Updated labels (`Historical Date` / `Comparison Date`), GeoJSON/BBox import, geodesic area badges, temporal search window & cloud controls, retry/`±60d` recovery actions, mega-AOI tile banner, commercial separation guard, and evidence-gated PDF buttons.

---

## 3. Feature Status Classification

| Feature | Classification | Evidence / Condition |
|---|---|---|
| Public STAC Search (Sentinel-2, Sentinel-1, Landsat-8/9, Concentric Window & MPC Fallback) | **IMPLEMENTED AND VERIFIED** | Live `200 OK`; Dhubri `2020-01-15`→`2020-01-25`, `2024-01-15`→`2024-01-19` on `localhost:3000` |
| AOI Validation, Closure, CRS Check, Geodesic Area & 40,000 km² Subdivision | **IMPLEMENTED AND VERIFIED** | `16`-tile subdivision verified live & in `satellite-workflow-fix.test.ts` |
| Temporal Window Controls, Error Codes & Observation Card Recovery UI | **IMPLEMENTED AND VERIFIED** | UI rebuilt cleanly in running dev server; TypeScript `0` errors |
| PDF Evidence Gating & Availability / Single-Epoch Reports | **IMPLEMENTED AND VERIFIED** | `422 REPORT_EVIDENCE_INCOMPLETE` + `4,014` B PDF verified live & in Vitest |
| Change Detection Preconditions & Display-Only 2%–98% Contrast Guard | **IMPLEMENTED AND VERIFIED** | Verified in `analyse/route.ts` & `processor.py`; 62/62 core Vitest pass |
| Commercial VHR Capability Discovery, Safety Interlock & Audit Trail | **IMPLEMENTED AND VERIFIED** | Verified across `phase2-vhr.test.ts` (14/14) & `vhr/order` GET/POST |
| Live Commercial VHR Pixel Retrieval (Airbus / Planet / Maxar) | **BLOCKED BY PROVIDER ACCESS** | Requires vendor API keys (`AIRBUS_API_KEY`, `PLANET_API_KEY`, `MAXAR_API_TOKEN`) |
| Google Earth Engine Live Raster Export | **BLOCKED BY PROVIDER ACCESS** | GEE service account credentials absent (`GEE_NOT_CONFIGURED`) |
| Pre-Existing Sub-Pixel Alignment / External OSCD Ground-Truth Dataset Fixtures | **IMPLEMENTED BUT NOT VERIFIED** | 3 pre-existing test failures (`phase2-alignment.test.ts`, `align/route.test.ts`, missing `data/oscd_multispectral`) untouched |

---

## 4. Exact Reproduction Commands

```powershell
Set-Location D:\orbinex-render-deploy
npx.cmd tsc --noEmit --incremental false
npx.cmd vitest run src/lib/satellite/satellite-workflow-fix.test.ts src/lib/satellite/report.test.ts src/lib/satellite/phase2-vhr.test.ts src/lib/satellite/providers/providers.test.ts src/lib/satellite/satellite-integrity.test.ts src/lib/satellite/satellite.test.ts src/lib/satellite/phase1-audit.test.ts src/app/api/satellite/report/report-call.test.ts --fileParallelism=false
```
Live server already running outside sandbox on `http://localhost:3000` (`task-2131`).
