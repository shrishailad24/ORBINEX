# ORBINEX Satellite Intelligence Module — System Audit & Root-Cause Analysis

**Audit Date:** December 4, 2026  
**Audited Codebase:** `D:\orbinex-render-deploy` (`emergency-render-deploy` branch)  
**Preserved Assets Verified:** `.cache/geoshiftnet/phase18_real/`, `.cache/geoshiftnet/lake/`, `research/artifacts/experiment_results.json`, `research/artifacts/phase18_real_validation.json`

---

## 1. Existing Architecture Inventory (Files Inspected)

| Subsystem | Inspected Source Files | Current State |
|---|---|---|
| **Frontend UI** | [SatelliteComparePanel.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/SatelliteComparePanel.tsx), [ProfessionalComparisonViewer.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/ProfessionalComparisonViewer.tsx) | Preserved layout, swipe/side-by-side comparison, OPS/GEE/Dataset modals |
| **Public STAC & Ranking** | [stac-client.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/stac-client.ts), [historical-providers.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/historical-providers.ts), [open-stac.adapter.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/open-stac.adapter.ts), [ranking.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/ranking.ts), [registry.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/registry.ts) | Live Element84 Earth Search v1 (`200 OK`); live MPC (`200 OK`) & Copernicus CDSE (`200 OK`) verified reachable |
| **Commercial VHR** | [airbus.adapter.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/airbus.adapter.ts), [planet.adapter.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/planet.adapter.ts), [maxar.adapter.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/maxar.adapter.ts), [vhr-pricing.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/vhr-pricing.ts), [vhr-safety.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/vhr-safety.ts) | `AIRBUS_API_KEY`, `PLANET_API_KEY`, `MAXAR_API_TOKEN` unset in `.env` |
| **Raster Processing & Analysis** | [image-processor.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/image-processor.ts), [processor.py](file:///D:/orbinex-render-deploy/src/lib/satellite/processor.py), [cog-reader.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/cog-reader.ts), [analyzer.py](file:///D:/orbinex-render-deploy/src/lib/satellite/analyzer.py), [aligner.py](file:///D:/orbinex-render-deploy/src/lib/satellite/aligner.py), [security.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/security.ts) | Functional SSRF allowlist, 2%–98% stretch, HTTP 206 COG range reader, RGB proxy analyzer |
| **PDF Dossier** | [report/route.ts](file:///D:/orbinex-render-deploy/src/app/api/satellite/report/route.ts), [report_generator.py](file:///D:/orbinex-render-deploy/src/lib/satellite/report_generator.py) | ReportLab 2-pass PDF generator (`Page X of Y`), SHA-256 provenance digest |
| **API Routes** | `/api/satellite/{search,compare,process,asset,analyse,align,analytical,report}`, `/api/satellite/ai/{infer,feedback}`, `/api/satellite/vhr/{search,quote,order,retrieve}` | Existing tests: **49/49 passing** across 6 core satellite Vitest suites |

---

## 2. Exact Root Causes of Observed Failures

### Root Cause 1 — `BEFORE: NO OBSERVATION` / `AFTER: NO OBSERVATION` ("No suitable satellite observation found for this date and AOI.")
Tracing the request path from `SatelliteComparePanel.tsx` → `/api/satellite/compare` → `buildHistoricalComparison` → `searchSatelliteScenes` → `earth-search.aws.element84.com/v1/search` and commercial VHR adapters identified **four compounding defects**:

1. **STAC Descending Sort + Wide Window + Small `limit: 16` Truncation on Large AOIs (`stac-client.ts:137-153`):**
   * Searching a `±60 day` interval (`120` days total) with `sortby: [{ field: 'properties.datetime', direction: 'desc' }]` and `limit: 16` fills the page from the *upper bound* (`targetDate + 60 days`).
   * On a **40,000 km² mega-AOI** (`radiusKm = 100`), the bounding box spans 6–8 MGRS tiles. All 16 returned slots are consumed by the latest 1–2 orbital passes ~56–60 days *after* the target date (observed live: `2020-01-15` returned `2020-03-12` `+57d`, skipping mid-January dry-season acquisitions completely). When those end-of-window passes have high cloud cover or miss center coverage, or when the single 12s timeout fires under larger payload/latency, `searchSatelliteScenes` returns `[]`.
2. **Commercial VHR Metadata Records Injected with Empty Thumbnails (`airbus.adapter.ts`, `planet.adapter.ts`, `maxar.adapter.ts`, `SatelliteComparePanel.tsx:477-510`):**
   * When commercial credentials (`AIRBUS_API_KEY`, `PLANET_API_KEY`, `MAXAR_API_TOKEN`) are absent, adapters return simulated catalog items (`airbus-pneo-cat-...`, `planet-skysat-cat-...`, `maxar-wv3-cat-...`) with **`thumbnailUrl: ''`** and **`visualUrl: ''`**.
   * Applying a commercial item via `handleApplyCommercialScene(obs, 'before'|'after')` assigns a `SatelliteScene` whose `thumbnailUrl` is empty (`""`). `SatelliteComparePanel.tsx` lines `1928` & `2041` require `matchedScene.thumbnailUrl` to be truthy, causing the card to display `"No suitable satellite observation found for this date and AOI."` while losing the underlying provider reason.
   * Furthermore, selecting `Pléiades Neo`, `SkySat`, or `WorldView` in the main constellation bar invoked `historical-providers.ts:324-353`, which overwrote commercial metadata records with Sentinel-2 public imagery (mixing commercial and public observations) or fell back to `NO OBSERVATION`.
3. **Silent Swallowing of Upstream Errors (`stac-client.ts:174-177, 275-278`):**
   * HTTP 4xx/5xx responses, rate limits, and `AbortSignal.timeout` aborts all return `[]` without error codes or fallback to secondary verified STAC catalogs (`planetarycomputer.microsoft.com/api/stac/v1/search`, `stac.dataspace.copernicus.eu/v1/search`), hiding real causes behind the single generic string `"No suitable satellite observation found for this date and AOI."`.
4. **Disconnected Frontend Search Parameters (`SatelliteComparePanel.tsx:734-782`):**
   * `maxCloudCover` state (`20%`) exists in UI state (`line 133`) with no active slider/wiring in `fetchComparison`, no configurable temporal window (`±7d`, `±15d`, `±30d`, `±60d`), `afterDate` is labeled `"Target Date (Current)"` instead of `"Comparison Date"`, and area badges use planar `(4 * r * r)` rather than geodesic area or tile subdivision for `~40,000 km²` AOIs.

### Root Cause 2 — Intelligence Dossier Generation Allowed When Observations Are Missing (`SatelliteComparePanel.tsx:2694-2714`, `report/route.ts`)
* `GENERATE FULL INTELLIGENCE REPORT (PDF)` only checks `disabled={generatingReport}` (`line 2696`), never verifying that `before` or `after` has a valid observation (`hasValidObservation !== false && matchedScene`).
* Clicking it when both observations are missing submits `sceneId: 'UNSPECIFIED_BEFORE_SCENE'` and `'UNSPECIFIED_AFTER_SCENE'` to `/api/satellite/report`, which builds a multi-page Intelligence Dossier framing empty placeholder metadata as an L2A satellite assessment.

### Root Cause 3 — Commercial Safety & State Separation Gaps (`vhr/order/route.ts`, `vhr-safety.ts`, adapters)
* Unconfigured commercial adapters fabricated fake acquisition dates (`targetDate + 'T09:30:00Z'`), cloud percentages (`4%–8%`), and bboxes (`bbox ± 0.05°`) without API credentials.
* Commercial state lifecycle lacks explicit distinction between unconfigured catalog spec, live `ARCHIVE_RECORD_FOUND`, `QUOTE_AVAILABLE`, `ORDER_PREPARATION_AVAILABLE`, `PURCHASE_AUTHORIZED`, and `ORDER_CONFIRMED`.
* Human authorization UI/route does not persist an explicit server-side authorization audit record (user/analyst, AOI, provider, timestamp, cost, scope).

---

## 3. Working Functionality to Preserve
* Element84 Earth Search v1 (`sentinel-2-l2a`, `sentinel-1-grd`, `landsat-c2-l2`) & Microsoft Planetary Computer preview URLs for Landsat (`planetarycomputer.microsoft.com`).
* SSRF URL allowlist (`security.ts`), Python raster crop/2%–98% stretch (`processor.py`), HTTP 206 COG byte-range reader (`cog-reader.ts`), RGB visible proxy change analyzer (`analyzer.py`), PySpark Big Data pipeline (`src/geoshiftnet/bigdata/`), and all 49 passing unit tests.

---

## 4. Required Modifications Plan
1. **Fix STAC Temporal Windowed Search & Multi-Catalog Resilience (`stac-client.ts`, `historical-providers.ts`):**
   * Implement progressive concentric temporal searching (exact/inner window `±windowDays`, sorting by minimum `|obsDate - targetDate|` across adequate page size `>= 50` and cloud thresholds, falling back from Element84 → Microsoft Planetary Computer STAC → Copernicus CDSE metadata catalog when needed) while returning structured diagnostics (`errorCode`, `providerErrors`, `retryable`, `assetStage`, `bandNames`).
2. **AOI Management & Large-AOI Subdivision (`aoi.ts`):**
   * Add strict AOI geometry/GeoJSON validation (self-intersection/closure checks, coordinate bounds, WGS-84 geodesic area, CRS normalization) plus deterministic tile grid subdivision (`stable tile IDs`, coverage tracking) for large AOIs (`>= 2,500 km²`, including `40,000 km²`) wired optionally into existing PySpark manifest metadata without duplicating pipelines.
3. **Truthful Commercial VHR Separation (`airbus.adapter.ts`, `planet.adapter.ts`, `maxar.adapter.ts`, `vhr/order`, `vhr-safety.ts`):**
   * Never cross-contaminate commercial VHR slots with Sentinel-2 imagery; never fabricate dated acquisition records when credentials are absent; preserve existing adapter metadata contract fields cleanly with explicit `archiveState: 'CREDENTIALS_REQUIRED'` / `isMockCatalogueSpec` markers so tests stay green while UI prevents phantom imagery injection; record commercial order-prep audit trail.
4. **Temporal Comparison & Preprocessing Integrity (`analyzer.py`, `processor.py`, `SatelliteComparePanel.tsx`):**
   * Enforce date range validation (`comparison > historical`), configurable temporal search windows (`±7d`, `±15d`, `±30d`, `±60d`, custom), cloud & coverage thresholds, explicit unavailability reason codes (`NO_SCENES_IN_TEMPORAL_WINDOW`, `CLOUD_THRESHOLD_EXCEEDED`, `PROVIDER_TIMEOUT`, etc.), composite render modes, and precondition gating before change detection.
5. **Evidence-Gated PDF Report Generation (`report/route.ts`, `report_generator.py`, `SatelliteComparePanel.tsx`):**
   * Disable **"GENERATE FULL INTELLIGENCE REPORT (PDF)"** when neither observation is valid; support **3 distinct report modes**:
     1. `AVAILABILITY_REPORT` (`Satellite Observation Availability Report` when `0` valid observations exist — documents search criteria, provider errors, and recovery actions with zero fake pixel stats).
     2. `SINGLE_OBSERVATION_REPORT` (1 valid observation — documents that image + explicitly marks temporal change unavailable).
     3. `FULL_INTELLIGENCE_DOSSIER` (only when valid, aligned Before & After observations pass preconditions).
6. **Tests & Documentation:**
   * Keep all 49 existing satellite tests + 16 GeoShiftNet/Spark pytest tests passing; add targeted tests for STAC temporal windowing, AOI subdivision, PDF mode gating, commercial credential transparency, and UI readiness; deliver all 8 reports in `research/`.
