# ORBINEX — Google Earth 3D & Google Earth Engine (GEE-01 to GEE-06) Guide

**Branch:** `emergency-render-deploy` (`D:\orbinex-render-deploy`)  
**Status Summary:** Security, AOI validation, GEE analysis/export, and atomic persistence hardening applied locally; **live Earth Engine API queries, Google Photorealistic 3D Tiles, and production user-login/database persistence remain `BLOCKED` until Cloud credentials and persistence infrastructure are provisioned.**

---

## 1. Phase-by-Phase Implementation Matrix (GEE-01 to GEE-06)

| Phase | Scope | Implementation Status | Details |
|---|---|---|---|
| **GEE-01** | GCP & Earth Engine Auth | **PARTIAL (Code Complete / Creds Unconfigured)** | `src/lib/gee/gee_service.py` supports Service Account (`GEE_PROJECT_ID`, `GEE_SERVICE_ACCOUNT`/`GEE_SERVICE_ACCOUNT_EMAIL`, `GEE_PRIVATE_KEY`/`GEE_PRIVATE_KEY_JSON`) and local interactive auth (`earthengine authenticate`). `GET /api/gee/health` reports readiness without exposing keys or failing app startup. |
| **GEE-02** | CesiumJS + Google Photorealistic 3D Explorer | **PARTIAL (Fallback Verified / Google Key Unconfigured)** | `src/components/geointel/Cesium3DViewer.tsx` + `tools/prepare-cesium-assets.mjs` host Cesium runtime in `public/vendor/cesium/`. Reads `NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY`; falls back cleanly to navigable CARTO/Cesium 3D globe with AOI overlay, location search, tilt/nadir reset, Google attribution, and strict visualization-only guardrail. |
| **GEE-03** | Shared AOI Manager (2D/3D Sync) | **COMPLETE (Fail-Closed Auth & Atomic JSON Store)** | `src/lib/gee/aoi-manager.ts`, `/api/gee/aoi`, `/api/gee/aoi/[id]` manage GeoJSON (`EPSG:4326`) polygons with ring-closure & self-intersection validation, geodesic polygon area, owner-scoped read/write/delete, read-only protection for built-in `dhubri-assam` (`verified: false`), serialized file locking, and atomic writes. |
| **GEE-04** | Multi-Sensor Satellite Processing | **PARTIAL (Logic & Unit Tests Verified / Live GEE Calls Unauthenticated)** | `gee_service.py` implements `Sentinel-2 SR` (`COPERNICUS/S2_SR_HARMONIZED`, QA60+SCL), `Sentinel-1 GRD` (`COPERNICUS/S1_GRD`, VV/VH & orbit pass), and `Landsat 8/9 C2 L2` (`QA_PIXEL`), `NDVI`, McFeeters `NDWI`, Xu `MNDWI`, `valid_overlap_pct` coverage calculation, vector change polygons (`reduceToVectors`), and multi-band float32 GeoTIFF (`GEO_TIFF`, non-COG) + GeoJSON/CSV export jobs (`src/lib/gee/jobs.ts`). |
| **GEE-05** | Unified Studio & 12-Layer Manager | **COMPLETE (UI + Layer Wiring Fixed)** | `src/components/geointel/GeeIntelligencePanel.tsx` integrates search, indices, before/after comparison (`valid_overlap_pct`), GeoTIFF/GeoJSON/CSV exports, and a 12-layer manager (`Google 3D`, `Sentinel-2`, `Sentinel-1` `sentinel1_sar`/`after_sar`, `Landsat` `landsat_composite`/`landsat`, `NDVI`, `NDWI`, `MNDWI`, `Vegetation change`, `Water change`, `Built-up`, `Change heatmap`, `AOI boundary`) synced to 2D & 3D views. |
| **GEE-06** | Dhubri Pilot, Reports & Render Prep | **PARTIAL (Approximate Preset, Report Route & Build Verified / Live Cloud Pending)** | Approximate `dhubri-assam` pilot AOI (`verified: false`, `398.34 km²` / 10 km buffer, `EPSG:4326`, requires authoritative border confirmation), `POST /api/gee/reports` routing cleanly to `report_generator.py`, updated `Dockerfile`, `next.config.ts`, `render.yaml`, and `.env.example`. |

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


---

## 3. Security, Storage & Production Limitations

1. **Authentication & RBAC Limitation (`src/lib/gee/auth.ts`):**
   - ORBINEX does not currently ship an interactive user login / Identity Provider (OAuth/OIDC/database user store).
   - Client-supplied headers such as `x-orbinex-role` are **never** accepted for `/api/gee/*` authentication. Protected `/api/gee/*` routes fail closed (`401`) unless presented with a server-signed HMAC-SHA256 Bearer/cookie token verified against `ORBINEX_AUTH_SECRET` (min 16 chars).
   - **Note on legacy ops demo:** `/api/geointel/ops` (used by `OperationsCenterModal`) still uses `x-orbinex-role` for local Phase 9–16 UI demonstrations and should likewise be migrated behind server authentication before multi-user production exposure.
   - Production interactive usage requires integrating a full authentication provider (e.g., Auth.js/OIDC/SSO) that mints verified server session tokens.

2. **Persistence Limitation on Render (`src/lib/gee/storage.ts`):**
   - Saved shared AOIs (`.cache/orbinex-data/shared-aois.json`), GEE export job history (`gee-jobs.json`), and GeoJSON/CSV artifacts use serialized file locking (`withFileLock`) and atomic temp-file replacement (`atomicWriteFile`) to prevent single-instance concurrency corruption.
   - However, Render container filesystems are **ephemeral** — restarts, scaling events, or redeployments can wipe `.cache/orbinex-data/`.
   - **Required for production persistence:** Provision PostgreSQL/PostGIS (or an attached persistent disk + S3/GCS object storage) with repository-backed adapters instead of local container disk storage.
