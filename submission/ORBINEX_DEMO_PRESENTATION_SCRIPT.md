# ORBINEX AI — Demo Presentation Script

**Duration:** ~5–7 Minutes  
**Live Application URL:** `http://localhost:3000`

---

## Step 1: Platform Introduction & Global Situational Awareness (0:00 – 1:00)
1. Open `http://localhost:3000` in the browser.
2. Show the MapLibre GL WebGL globe/2D map (`CARTO Dark Matter` basemap loaded via `/api/proxy-tiles`) and toggle live layers (e.g., Earthquakes, Satellites, Aviation, or Conflict Zones) to demonstrate the core geospatial platform.
3. Explain the problem: manually inspecting multi-year satellite imagery for deforestation, urban sprawl, and flood shifts is slow and error-prone.

## Step 2: Location / AOI Selection & Satellite Imagery Retrieval (1:00 – 2:30)
1. Open the **Satellite Intelligence Engine** (`SatelliteComparePanel`) from the top/side controls.
2. Select a preset such as **Dhubri Riverine Border** (or use **Draw-to-Analyse AOI** on the map to draw a custom rectangle/polygon and view exact geodesic area calculations).
3. Select platform **Sentinel-2 (10m)** and dates (e.g., `2020-03-10` vs `2024-02-28`).
4. Point out how `/api/satellite/compare` queries Element84 STAC live and `/api/satellite/process` crops to the intersecting AOI coverage and applies 2%–98% contrast stretching.

## Step 3: Interactive Before/After Comparison Viewer (2:30 – 3:30)
1. Use the **Professional Comparison Viewer**:
   - Drag the **Swipe (`↔`)** divider across the image (or press Left/Right arrow keys).
   - Switch to **Side-by-Side** and **Overlay (`◫`)** modes (show Opacity slider, Flicker Blink, and Δ Difference blend).
   - Scroll to zoom (`1.0×`–`8.0×`) and pan synchronously.

## Step 4: Co-Registration, Change Detection & Specialist AI (3:30 – 4:45)
1. Click **Run Geospatial Co-Registration** (`/api/satellite/align`) to show sub-pixel RMSE, overlap %, and CRS (`UTM` / `WGS84`).
2. Click **Run Change Detection** (`/api/satellite/analyse`) to display the visible RGB proxy (`VGRR`/`VGBR`/Brightness) pixel-accounting summary and heatmap overlay.
3. Click **Run Specialist AI Suite** (`/api/satellite/ai/infer`) to inspect Forest, Building, Water, and WorldCover land-class shifts plus GeoJSON change vectors.

## Step 5: Operations, Alerts, Governance & PDF Export (4:45 – 6:30)
1. Click **OPS** in the Satellite Intelligence Engine header to open the **ORBINEX Operations, Alerts & Governance Center**:
   - **Analytics & GIS (Phases 12/14):** Show AOI bounds, cached raster metrics, and change breakdown bars.
   - **Alerts & Rules (Phase 13):** Click **Evaluate Live AOI Metrics** (or **Trigger DEMO Alert Evaluation**) to show threshold rules firing and persisting to alert history.
   - **Storage & Stream (Phases 9/10):** Show local `.cache/` storage counts and live `PlanetaryEventBus` events — honestly explaining these are local adapters because Kafka/Spark/HDFS are not running locally.
   - **AI Registry (Phases 8/11):** Show local operational scripts vs. `Prithvi-EO-2.0-300M` training honestly marked `BLOCKED_MISSING_ASSETS_AND_GPU`.
   - **Security & Audit (Phase 16):** Switch the role dropdown from `analyst` to `viewer`, attempt an action to demonstrate `403 Forbidden` RBAC enforcement, then switch back to `analyst` and inspect the audit trail.
2. Close the OPS modal and click **Generate Full Intelligence Report (PDF)** (`/api/satellite/report`) to download the multi-page PDF dossier.
