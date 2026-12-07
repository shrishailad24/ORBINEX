# ORBINEX — Dhubri AOI Geometry & Geodesic Area Audit (V2)

**Audit Date:** 2026-12-06  
**Target AOI Preset:** `dhubri-assam` (Dhubri Riverine & Border Sector, Assam, India / Brahmaputra Floodplain)  
**Status:** `VERIFIED` (Root cause isolated and reproducible down to floating-point/formatting precision)

---

## 1. Executive Summary of the Discrepancy

Earlier generated reports (including `ORBINEX-Intelligence-Report-Dhubri_Riverine_Border-2026-12-05.pdf`) displayed two mutually inconsistent spatial footprints on Page 1:
- **Reported AOI Area:** `~99.59 km²`
- **Printed Bounding Box:** `[89.93, 25.98, 90.03, 26.06]` (whose true WGS84 geodesic area is **`88.72 km²`**, an `11.0%` discrepancy).

Furthermore, a separate persisted AOI store entry in `.cache/orbinex-data/shared-aois.json` defines `dhubri-assam` with a **10 km** radius and a **398.34 km²** footprint.

Every number was independently recomputed in WGS84 (`EPSG:4326` / `pyproj.Geod(ellps="WGS84")` and `small-area-evaluator.ts` `calculateGeodesicArea`) to reconcile all representations.

---

## 2. Authoritative Spatial Comparison Table

| Source / Artifact | Radius / Definition | Exact WGS84 BBox `[minLon, minLat, maxLon, maxLat]` | Width × Height (m) | Geodesic Area (`km²`) | Status & Notes |
|---|---|---|---|---|---|
| **`SatelliteComparePanel.tsx`** (`computeBufferAOI`, lines 148–198, default `surroundingRadiusKm = 5.0` around `26.02°N, 89.98°E`) | `r = 5.0 km` square buffer (`deltaLat = r / 111.32`) | `[89.930018, 25.975084, 90.029982, 26.064916]` | `10,006.48 × 9,952.34 m` | **`99.5878 km²`** (`99.59 km²`) | **Canonical 5 km Analysis AOI.** Naive `(2r)²` heuristic = `100.00 km²`; WGS84 geodesic = `99.59 km²`. |
| **Printed PDF Metadata Box** (`src/lib/satellite/report_generator.py`, line 408) | `:.2f` formatting applied to canonical BBox | `[89.93, 25.98, 90.03, 26.06]` | `~10,000 × 8,862 m` | **`88.72 km²`** | **BUG (Display Truncation):** `:.2f` truncated `minLat` by `+0.004916°` and `maxLat` by `-0.004916°`, shaving `~1.09 km` (`10.87 km²`) off the North–South span while Page 1 still showed `99.59 km²` from `aoi.area_km2`. |
| **`.cache/orbinex-data/shared-aois.json`** (`dhubri-assam` preset) | `radiusKm = 10` (`20 × 20 km` regional buffer) | `[89.880037, 25.930169, 90.079963, 26.109831]` | `~20,013 × 19,905 m` | **`398.3428 km²`** (`398.34 km²`) | **Regional AOI Preset (4× larger extent):** Used by shared operational store; 2× linear radius = 4× geodesic area. |

---

## 3. Root Cause Isolation

1. **Precision Loss in `report_generator.py` (Line 408):**
   - Previous code:
     ```python
     bbox_str = f"[{aoi.get('bbox', [0,0,0,0])[0]:.2f}, {aoi.get('bbox', [0,0,0,0])[1]:.2f}, {aoi.get('bbox', [0,0,0,0])[2]:.2f}, {aoi.get('bbox', [0,0,0,0])[3]:.2f}]"
     ```
   - `25.975084` rounded to `25.98`, and `26.064916` rounded to `26.06`. At `26.02°N` latitude, `0.009832°` of latitude equals `~1.09 km`, reducing the apparent bounding-box area from `99.59 km²` to `88.72 km²`.
2. **Dual AOI Scale Convention (`5 km` UI Comparison vs `10 km` Shared Store):**
   - `SatelliteComparePanel.tsx` uses a `5 km` buffer (`~10 × 10 km`, `99.59 km²`) for local Sentinel-1/2 comparison, whereas `shared-aois.json` stores `radiusKm = 10` (`~20 × 20 km`, `398.34 km²`) for broader sector monitoring.
3. **Correction Applied in V2:**
   - Updated `report_generator.py` to print **`6` decimal places (`:.6f`)** (`[89.930018, 25.975084, 90.029982, 26.064916]`, ~0.11 m precision at Dhubri's latitude), report the canonical polygon center `(26.020000°N, 89.980000°E)`, and explicitly distinguish the `5 km` tactical buffer (`99.59 km²`) from the `10 km` regional store preset (`398.34 km²`).
   - All V2 Sentinel-2 L2A COG raster window extractions (`dhubri_raster_audit.py`) clip strictly against the exact unrounded WGS84 bounds `[89.930018, 25.975084, 90.029982, 26.064916]` projected into `EPSG:32645` (WGS 84 / UTM zone 45N).

---

## 4. Boundary & Containment Verification

- **Center point (`lat = 26.02, lng = 89.98`):** Verified strictly interior (`minLon < 89.98 < maxLon`, `minLat < 26.02 < maxLat`).
- **UTM Zone (`EPSG:32645`, Central Meridian `87°E`):** Covers Dhubri (`89.93°E`–`90.03°E`, spanning UTM Zone `45N` border / Sentinel-2 MGRS tile `45RYJ`).
- **Expected 10 m Pixel Footprint:**
  - `99.5878 km² = 99,587,800 m²` → **`~995,878` pixels** at exact `10 m × 10 m` (`100 m²/pixel`) native Sentinel-2 GSD.
