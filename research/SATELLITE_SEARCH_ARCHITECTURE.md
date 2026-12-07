# ORBINEX Unified Satellite Search & AOI Tiling Architecture

---

## 1. Root-Cause Fix: Concentric Windowed STAC Discovery

Prior to this fix, `stac-client.ts` queried `±60 days` (`120` days) with `limit: 16` sorted strictly descending (`properties.datetime desc`). Across large AOIs (`~40,000 km²`, touching 6–8 MGRS tiles), those 16 slots saturated exclusively with passes at `targetDate + 57 days`, dropping valid mid-January acquisitions completely or returning `[]` silently on cloud/timeout.

### Upgraded Discovery Pipeline (`searchSatelliteScenesWithDiagnostics`)
1. **AOI Validation ([aoi.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/aoi.ts)):** Validates coordinates (`[-180..180, -90..90]`), enforces polygon closure, checks self-intersections, verifies `EPSG:4326` / `CRS84`, and computes geodesic WGS-84 polygon area.
2. **Date Validation ([historical-providers.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/historical-providers.ts)):** Enforces chronological ordering (`Comparison Date > Historical Date`) cleanly returning `INVALID_DATE_RANGE` on reversed/invalid dates.
3. **Concentric Search Windows:**
   * Queries inner tight window `±min(windowDays, 12)` first with `limit >= 50` so passes nearest the requested target date are retrieved directly (`2020-01-15` -> `2020-01-25` `+10d`; `2024-01-15` -> `2024-01-19` `+4d`).
   * Expands automatically to user's `±windowDays` (`±7d`, `±15d`, `±30d`, `±60d`) when the tight window returns zero candidates.
   * Performs cloud-threshold diagnostic probing (`CLOUD_THRESHOLD_EXCEEDED` vs `NO_SCENES_IN_TEMPORAL_WINDOW`).
   * Falls back cleanly from **Element84 Earth Search v1** to **Microsoft Planetary Computer STAC v1** whenever Element84 fails, times out, or returns zero usable previews.
4. **Large-AOI Subdivision (`buildLargeAoiSubdivision`):** For AOIs `>= 2,500 km²` (such as `40,000 km²`), subdivides into deterministic `2x2` / `3x3` / `4x4` tiles (`16` stable tile IDs `tile_r00_c00`..`tile_r03_c03`), measuring `beforeCoveredTiles`, `afterCoveredTiles`, and `jointCoveredTiles` explicitly.
5. **Observation Lifecycle States:** Explicitly distinguishes `DISCOVERED`, `ASSET_ACCESSIBLE`, `DOWNLOADED`, `PREPROCESSED`, `VALIDATED`, and `READY_FOR_ANALYSIS`.

---

## 2. Search Result Ranking Criteria

1. Target center containment (`focalLat, focalLng` inside `scene.bbox`).
2. AOI overlap fraction (`>= 85%` full coverage preferred over edge-clipped scenes; respects `minCoveragePct`).
3. Joint temporal overlap (`IoU`) between Before and After footprints (`selectBestOverlappingPair`, penalizing identical scenes heavily).
4. Temporal distance `|obsDate - targetDate|` weighted (`1.5×`) alongside cloud cover (`0.5×`) and `ASSET_ACCESSIBLE` verification.

---

## 3. Caching & Rate Protection
* `SEARCH_CACHE` (5-minute TTL in-memory cache keyed by collection, rounded bbox, date window, cloud cover, and limit) prevents redundant upstream calls on UI filter tweaks without serving stale transient errors (`!retryable` gate).
* Processed PNG raster outputs and metadata sidecars persist atomically in `.cache/satellite-processed/`.
