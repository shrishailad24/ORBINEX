# ORBINEX — Google Earth 3D Tiles & Google Earth Engine (GEE) Architecture Audit

**Document Status:** Architectural Audit & Integration Blueprint (`NOT IMPLEMENTED` in current codebase)  
**Target Codebase:** `ORBINEX-feat-satellite-foundation`  
**Audit Date:** 2026-12-03

---

## 1. Executive Summary & Scientific Separation Rule

Integrating **Google Photorealistic 3D Tiles** and **Google Earth Engine (GEE)** into ORBINEX creates a two-tier geospatial stack:

1. **Visualization Layer — Google Photorealistic 3D Tiles (Map Tiles API):** Provides interactive 3D terrain and urban mesh exploration in the browser (`CesiumJS` / `three.js` or `3d-tiles-renderer`).
2. **Quantitative Analysis Layer — Google Earth Engine + Copernicus STAC:** Supplies calibrated multispectral Earth observation collections (`COPERNICUS/S2_SR_HARMONIZED`, `COPERNICUS/S1_GRD`, `LANDSAT/LC09/C02/T1_L2`) for server-side spectral indexing (`NDVI`, `NDWI`, `NDBI`, SAR backscatter) and AOI reductions.
3. **ORBINEX Intelligence & Governance Layer:** Orchestrates AOI management, change detection comparison, audit-grade PDF dossier export (`/api/satellite/report`), operations workflows, and role-gated alerting (`/api/geointel/ops`).

> **Critical Policy & Scientific Boundary:**  
> Google Photorealistic 3D Tiles MUST strictly remain a **visual exploration layer**. Do **NOT** run quantitative pixel change detection, radiometric differencing, or AI model training/inference over Google Maps 3D imagery. Google Maps Platform Terms of Service prohibit automated derivative extraction/scraping of map imagery, and pre-rendered photogrammetric RGB meshes lack calibrated Level-2A surface reflectance and consistent acquisition timestamps. Quantitative measurements must originate exclusively from open Earth observation missions (e.g., Copernicus Sentinel-1/2 via Element84 STAC or Google Earth Engine API).

---

## 2. Current ORBINEX Baseline vs. Target Hybrid Architecture

### 2.1 What Exists Today (Verified)
- **2D Map & Viewport Engine:** `maplibre-gl` (`v6.7.0`) in client components with `/api/proxy-tiles` CARTO basemap proxying.
- **Satellite Discovery & Raster Processing:** `src/lib/satellite/providers/open-stac.adapter.ts` querying Element84 Earth Search v1 STAC, paired with `src/lib/satellite/image-processor.ts` and Python workers (`processor.py`, `analyzer.py`, `aligner.py`, `report_generator.py`).
- **Provider Registry:** `src/lib/satellite/providers/registry.ts` (contains `element84-stac` active open adapter plus `airbus-oneatlas`, `planet-data`, `maxar-ard` commercial metadata adapters that report `unconfigured` without keys).
- **Environment State:** `.env.example` does **not** currently define any Google Maps or Google Earth Engine keys; `render.yaml` defines a single unified Docker Web Service (`orbinex`) running Next.js + Python 3.11 + Node on port `3000`.

### 2.2 Target Integration Architecture

```text
[Browser Client (Next.js App Router)]
  ├── 2D Tactical View: MapLibre GL + /api/proxy-tiles (existing)
  ├── 3D Earth Explorer: CesiumJS / 3D-Tiles Viewer ──> Google Map Tiles API (3D Tiles)
  └── AOI Draw / Compare / Report UI (SatelliteComparePanel.tsx)
         │
         ▼
[Next.js Server Routes (orbinex Docker Web Service)]
  ├── /api/satellite/compare  ──> Element84 STAC (existing Sentinel-2/1 discovery)
  ├── /api/satellite/gee      ──> [PLANNED] GEE Provider Adapter (Service Account Auth)
  ├── /api/satellite/analyse  ──> Python analyzer.py (real multispectral / RGB differencing)
  └── /api/satellite/report   ──> Python report_generator.py (PDF dossier + SHA-256)
```

---

## 3. Recommended Code Integration Points (Non-Destructive)

1. **New Provider Adapter (`src/lib/satellite/providers/gee.adapter.ts`):**
   - Implement the existing provider interface in `src/lib/satellite/providers/adapter.ts` and register it in `src/lib/satellite/providers/registry.ts`.
   - When `GEE_SERVICE_ACCOUNT_EMAIL` or `GEE_PRIVATE_KEY_JSON` are absent, report `status: 'unconfigured'` truthfully (matching the pattern used for Airbus/Planet/Maxar).
2. **Server-Side GEE Route (`src/app/api/satellite/gee/route.ts`):**
   - Authenticate via Google Service Account JWT (`@google/earthengine` Node SDK or Python `earthengine-api` worker invoked server-side inside the existing Python 3.11 container runtime).
   - Expose read-only AOI operations:
     - Cloud-free median composites (`COPERNICUS/S2_SR_HARMONIZED`) with true **NIR Band 8** & **SWIR Band 11/12** indices (`NDVI`, `NDWI`, `NDBI`) — upgrading ORBINEX from visible RGB proxies (`VGRR`/`VGBR`) to true calibrated multispectral indices when GEE is configured.
     - GeoTIFF/thumbnail signed URL export bounded strictly to the user AOI bbox (`< 1024 x 1024 px` synchronous preview or async GCS export).
3. **3D Globe Component (`src/components/geointel/Google3DGlobe.tsx`):**
   - Dynamically import (`next/dynamic` with `ssr: false`) to avoid SSR bundle bloat.
   - Synchronize camera `[lat, lng, bbox]` bidirectionally with `SatelliteComparePanel.tsx` so navigating in 3D allows immediate Copernicus/GEE AOI tasking while keeping quantitative comparison in `ProfessionalComparisonViewer.tsx`.
   - Render a clear UI attribution notice (`Google` logo/copyright required by Map Tiles API policies) and gracefully fall back to the existing 2D MapLibre viewport whenever `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` is unset.
4. **CSP & Next.js Image/Fetch Policy (`next.config.ts`):**
   - Current security headers in `next.config.ts` do not block external `tile.googleapis.com` requests if added to browser fetch/CSP allowlists when enabling 3D Tiles.

---

## 4. Required Environment Variables

None of these variables are provisioned or active in the repository today. They are required only when enabling the Google 3D + GEE integration:

| Variable | Scope | Required For | Notes |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | Client (browser, HTTP-referrer restricted) | Google Photorealistic 3D Tiles (`tile.googleapis.com/v1/3dtiles/root.json`) | Must be restricted in GCP Console to **Map Tiles API** only and pinned to your exact deployment origin (`https://orbinex.onrender.com/*`, `http://localhost:3000/*`). |
| `GEE_PROJECT_ID` | Server only | Google Cloud project registered for Earth Engine | Passed to `ee.Initialize(project=...)`. |
| `GEE_SERVICE_ACCOUNT_EMAIL` | Server only | Headless server authentication to Earth Engine | Must have **Earth Engine Resource Viewer** (`roles/earthengine.viewer`) or **Writer** IAM role and be registered with Earth Engine. |
| `GEE_PRIVATE_KEY_JSON` | Server only (secret) | Service account JSON credentials (single-line JSON or base64) | Store strictly in `.env.local` or Render **Secret Environment Variables**; never expose via `NEXT_PUBLIC_*` or commit to Git. |
| `GEE_MAX_AOI_AREA_KM2` | Server only (optional safety cap) | Prevents accidental oversized synchronous Earth Engine requests | Recommended default: `500`. |

---

## 5. Step-by-Step Google Cloud & Earth Engine Setup Guide

1. **Create or Select a Google Cloud Project:**
   - Open Google Cloud Console, select/create a project (e.g., `orbinex-geointel-prod`), and link a billing account (required by Google Maps Platform even within the monthly free tier; set a strict billing budget alert first).
2. **Enable Required APIs:**
   - Enable **Map Tiles API** (`tile.googleapis.com`) for Photorealistic 3D Tiles.
   - Enable **Google Earth Engine API** (`earthengine.googleapis.com`).
3. **Register Project for Earth Engine:**
   - Visit `https://code.earthengine.google.com/register` and register the GCP project for either non-commercial/academic evaluation or commercial usage under Google's EE licensing terms.
4. **Create & Lock Down the Browser Maps API Key (3D Tiles):**
   - Under *APIs & Services → Credentials*, create an API key.
   - **Application restriction:** HTTP referrers (`http://localhost:3000/*` for local testing and `https://<your-render-service>.onrender.com/*` for production).
   - **API restriction:** Restrict strictly to **Map Tiles API**.
5. **Create the Earth Engine Service Account (Server-Side Only):**
   - Under *IAM & Admin → Service Accounts*, create `orbinex-gee-worker@<project>.iam.gserviceaccount.com`.
   - Grant IAM role **Earth Engine Resource Viewer** (`roles/earthengine.viewer`) + **Service Usage Consumer** (`roles/serviceusage.serviceUsageConsumer`).
   - Register the service account email inside Earth Engine permissions if required by your project policy.
   - Generate a JSON key and inject its contents into `GEE_PRIVATE_KEY_JSON` in Render Environment Secrets (never commit the key file).
6. **Verify Before Production Enablement:**
   - Confirm browser 3D Tiles fail closed/gracefully back to 2D MapLibre when `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` is empty.
   - Enforce server-side AOI bounding-box validation and caching so repeated views do not exhaust Map Tiles root-tile sessions or GEE EECU quotas.

---

## 6. Risk, Cost, and Quota Guardrails

- **Map Tiles API Billing:** Charges accrue per root-tile session. Implement lazy loading (load the 3D globe only when the user explicitly toggles `3D EARTH VIEW`) rather than mounting 3D Tiles on initial page load.
- **Earth Engine Licensing:** Commercial deployments require a paid Earth Engine commercial tier; academic/demo prototypes may qualify for non-commercial registration if used strictly for research/evaluation.
- **Privacy & SSRF Safety:** All GEE asset downloads routed through `/api/satellite/process` or `/api/satellite/gee` must validate URLs against Google Earth Engine (`earthengine.googleapis.com`) allowlists using the same SSRF guards already implemented in `src/lib/satellite/image-processor.ts`.
