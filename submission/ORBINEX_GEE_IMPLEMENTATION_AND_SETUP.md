# ORBINEX — Google Earth 3D & Google Earth Engine (GEE-01 to GEE-06) Guide

**Branch:** `emergency-render-deploy` (`D:\orbinex-render-deploy`)  
**Status Summary:** Code & architecture implemented and locally verified (`tsc`, `eslint`, `15/15` Vitest `73/73`, isolated production build); **live Earth Engine API queries & Google Photorealistic 3D Tiles remain `BLOCKED` until Cloud credentials and API keys are provisioned.**

---

## 1. Phase-by-Phase Implementation Matrix (GEE-01 to GEE-06)

| Phase | Scope | Implementation Status | Details |
|---|---|---|---|
| **GEE-01** | GCP & Earth Engine Auth | **PARTIAL (Code Complete / Creds Unconfigured)** | `src/lib/gee/gee_service.py` supports Service Account (`GEE_PROJECT_ID`, `GEE_SERVICE_ACCOUNT`/`GEE_SERVICE_ACCOUNT_EMAIL`, `GEE_PRIVATE_KEY`/`GEE_PRIVATE_KEY_JSON`) and local interactive auth (`earthengine authenticate`). `GET /api/gee/health` reports readiness without exposing keys or failing app startup. |
| **GEE-02** | CesiumJS + Google Photorealistic 3D Explorer | **PARTIAL (Fallback Verified / Google Key Unconfigured)** | `src/components/geointel/Cesium3DViewer.tsx` + `tools/prepare-cesium-assets.mjs` host Cesium runtime in `public/vendor/cesium/`. Reads `NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY`; falls back cleanly to navigable CARTO/Cesium 3D globe with AOI overlay, location search, tilt/nadir reset, Google attribution, and strict visualization-only guardrail. |
| **GEE-03** | Shared AOI Manager (2D/3D Sync) | **COMPLETE** | `src/lib/gee/aoi-manager.ts`, `/api/gee/aoi`, `/api/gee/aoi/[id]` manage GeoJSON (`EPSG:4326`) polygons with create/save/import/export/edit/confirmed-delete, seeding verified `dhubri-assam`, synchronized across `Cesium3DViewer`, `SatelliteComparePanel`, `OsirisMap`, GEE Studio, and PDF reports. |
| **GEE-04** | Multi-Sensor Satellite Processing | **PARTIAL (Logic & Unit Tests Verified / Live GEE Calls Unauthenticated)** | `gee_service.py` implements `Sentinel-2 SR` (`COPERNICUS/S2_SR_HARMONIZED`, QA60+SCL), `Sentinel-1 GRD` (`COPERNICUS/S1_GRD`, VV/VH & orbit pass), and `Landsat 8/9 C2 L2` (`QA_PIXEL`), `NDVI`, McFeeters `NDWI`, Xu `MNDWI`, change masks, vector change polygons (`reduceToVectors`), and async GeoTIFF/COG/GeoJSON/CSV export jobs (`src/lib/gee/jobs.ts`). |
| **GEE-05** | Unified Studio & 12-Layer Manager | **COMPLETE (UI + Layer Wiring Built)** | `src/components/geointel/GeeIntelligencePanel.tsx` integrates search, indices, before/after comparison, exports, human-review ops alert publishing, and a 12-layer manager (`Google 3D`, `Sentinel-2`, `Sentinel-1`, `Landsat`, `NDVI`, `NDWI`, `MNDWI`, `Vegetation change`, `Water change`, `Built-up`, `Change heatmap`, `AOI boundary`) synced to 2D & 3D views. |
| **GEE-06** | Dhubri Pilot, Reports & Render Prep | **PARTIAL (AOI, Report Route & Build Verified / Live Cloud Pending)** | Verified `dhubri-assam` AOI (`398.34 km²`, `EPSG:4326`), `POST /api/gee/reports` routing cleanly to `report_generator.py` (never fabricating metrics when unauthenticated), updated `Dockerfile` (`earthengine-api`), `next.config.ts`, `render.yaml`, and `.env.example`. |

---

## 2. Required Environment Variables & Cloud Setup

1. **Google Earth Engine (Server-side only — never expose to browser):**
   - Register a Google Cloud Project at `https://code.earthengine.google.com/register` (select appropriate commercial or noncommercial eligibility).
   - Enable the **Earth Engine API** (`earthengine.googleapis.com`).
   - Create a Service Account with `Earth Engine Resource Viewer` (or `User`) role and download its JSON key.
   - Set in Render Environment Secrets (or `.env.local` locally):
     - `GEE_PROJECT_ID=<your-gcp-project-id>`
     - `GEE_SERVICE_ACCOUNT=<service-account-email>` *(alias `GEE_SERVICE_ACCOUNT_EMAIL` also supported)*
     - `GEE_PRIVATE_KEY=<raw-json-or-base64-json>` *(alias `GEE_PRIVATE_KEY_JSON` also supported)*
     - *(Local dev interactive option: run `earthengine authenticate` and set `GEE_USE_INTERACTIVE_AUTH=true`.)*

2. **Google Photorealistic 3D Tiles (Frontend — requires GCP billing account):**
   - Enable **Map Tiles API** (`tile.googleapis.com`) in Google Cloud Console.
   - Create an API key restricted strictly by **HTTP Referrers** (`http://localhost:3000/*`, `https://<your-render-service>.onrender.com/*`) and restricted to **Map Tiles API** only.
   - Set `NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY=<restricted-key>`.
   - **Mandatory Policy Rule:** Never cache, extract, run change detection on, or train AI models using Google Photorealistic 3D Tiles.
