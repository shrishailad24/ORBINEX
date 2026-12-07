# ORBINEX — Google Earth 3D & Satellite Intelligence Studio Configuration Report

**Report Date:** 2026-12-07  
**Repository:** `D:\orbinex-render-deploy` (`emergency-render-deploy`)  
**Live Server Verified:** `http://localhost:3000` (Chromium `1440×900`, `0` console errors)

> No fake API keys, dummy tokens, or invented provider connections were inserted. External Google Cloud / Map Tiles / Cesium ion credentials must be supplied by the project owner.

---

## 1. Provider Status Matrix (`PASS` / `FAIL` / `BLOCKED` / `NOT IMPLEMENTED`)

| Provider / Component | Classification | Configuration Status | Authentication Status | Live Network & Browser Evidence | Remaining Manual Configuration |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Google Earth Engine (GEE)** | **BLOCKED** | `earthengine-api` `1.7.55` installed in `.venv-geoshift`; `GEE_PROJECT_ID`, `GEE_SERVICE_ACCOUNT` / `GEE_PRIVATE_KEY`, `GOOGLE_APPLICATION_CREDENTIALS`, and `~/.config/earthengine/credentials` are **absent** from `.env.local` and disk (`auth_mode: "none"`). *(Firebase project `orbinex-c4d68` keys were not assumed authorized for Earth Engine API.)* | Fails closed (`code: "GEE_NOT_CONFIGURED"`). | `GET http://localhost:3000/api/gee/health` -> `HTTP 200` (`ok: false, code: "GEE_NOT_CONFIGURED"`); `POST /api/gee/analysis/export` -> `HTTP 401` unauthenticated; `gee.test.ts` `7/7` & `gee-routes.test.ts` `8/8` pass. | Register/select a Google Cloud Project at `code.earthengine.google.com/register`, enable the Earth Engine API, and set `GEE_PROJECT_ID` + (`GEE_SERVICE_ACCOUNT` & `GEE_PRIVATE_KEY` / `GEE_PRIVATE_KEY_JSON`) or local `earthengine authenticate` (`GEE_USE_INTERACTIVE_AUTH=true`) in `.env.local`. |
| **Google Maps Photorealistic 3D Tiles** | **BLOCKED** | Implemented in [Cesium3DViewer.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/Cesium3DViewer.tsx) (`Cesium.createGooglePhotorealistic3DTileset({ key })` + visualization-only policy notice); `NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY` is **absent** from `.env.local`. | Not authenticated; `mode: "open_globe_fallback"`. | Zero requests sent to Google Map Tiles API when unconfigured; fallback warning banner displayed honestly. | Enable **Map Tiles API** (with billing enabled) in Google Cloud Console, create an **HTTP-referrer-restricted** API key (`localhost:3000/*` + your production domain), and set `NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY` in `.env.local`. |
| **Cesium ion (`NEXT_PUBLIC_CESIUM_ION_TOKEN`)** | **PARTIAL / BLOCKED (Token Unset) — Code Fixed** | Previously, `Cesium3DViewer.tsx` loaded `/vendor/cesium/Cesium.js` without reading `NEXT_PUBLIC_CESIUM_ION_TOKEN`. Added opt-in `NEXT_PUBLIC_CESIUM_ION_TOKEN` support (`Cesium.Ion.defaultAccessToken = ionToken` ONLY when configured; never strips default Ion attribution when unset) + documented in [.env.example](file:///D:/orbinex-render-deploy/.env.example). Key is currently **absent** from `.env.local`. | `CESIUM ION TOKEN UNSET` (default Ion logo/attribution remains visible without stripping). | Self-hosted `/vendor/cesium/Cesium.js` returned `HTTP 200`; WebGL `<canvas>` rendered cleanly (`520.4 × 268.4 px`, `0` `.cesium-widget-errorPanel` errors). | Create a free/paid Cesium ion token scoped to your deployment origins and add `NEXT_PUBLIC_CESIUM_ION_TOKEN=<token>` to `.env.local`. |
| **3D OpenStreetMap Fallback (Bug Found & Fixed)** | **PASS** | Previous CARTO URL (`basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png`) rendered `"API KEY REQUIRED carto.com/basemaps/apikey"` tiles across the 3D globe in Chromium (`final_step_18.png`). Switched [Cesium3DViewer.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/Cesium3DViewer.tsx) fallback to keyless `Cesium.OpenStreetMapImageryProvider` (`https://tile.openstreetmap.org/`). | Keyless open public basemap. | Verified live in Chromium (`dd1f462d`, `final_step_28.png`): crisp OpenStreetMap map tiles rendered cleanly over Dhubri/Assam (`0` console errors, `0` failed tile HTTP errors). Camera controls (`Reset / 3D`, `Nadir`, Zoom, AOI toggle, `Fly 3D camera`) verified working. | None — works out of the box cleanly! |
| **STAC Satellite Fallback, Layers, Shared AOIs & Exports** | **PASS** | Preserved intact alongside GEE 3D Studio: `12`-layer Studio Catalog (`Google 3D`, `Sentinel-2`, `Sentinel-1`, `Landsat`, `NDVI`, `NDWI`, `MNDWI`, `Vegetation change`, `Water change`, `Built-up`, `Change heatmap`, `AOI boundary`), Opacity/Visibility controls, Shared AOI selector (`Dhubri`), GeoJSON import/export, and STAC `LANDWATCH` before/after comparison. | Public STAC (`sentinel-2-l2a`) + Fail-closed export auth (`401` when unauthenticated). | Verified `GET /api/gee/aoi -> 200`, `12` layers + opacity (`0.75 -> 0.5 -> 0.8`) + visibility toggling in Chromium, and `gee.test.ts` `7/7` + `TSC_EXIT=0` after final edits. | None for STAC fallback; authenticate LandWatch/GEE role for GEE export routes. |

---

## 2. Files Modified

- [src/components/geointel/Cesium3DViewer.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/Cesium3DViewer.tsx) — Added optional `NEXT_PUBLIC_CESIUM_ION_TOKEN` support + UI badge (`CESIUM ION ACTIVE` / `CESIUM ION TOKEN UNSET`) without suppressing unauthenticated attribution, and replaced the watermarked direct CARTO fallback URL with keyless `Cesium.OpenStreetMapImageryProvider` (`https://tile.openstreetmap.org/`).
- [.env.example](file:///D:/orbinex-render-deploy/.env.example) — Documented `NEXT_PUBLIC_CESIUM_ION_TOKEN=`.
- [src/lib/gee/gee.test.ts](file:///D:/orbinex-render-deploy/src/lib/gee/gee.test.ts) — Updated Cesium mode unit test to assert both `NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY` and `NEXT_PUBLIC_CESIUM_ION_TOKEN` fallback/active states.

---

## 3. Post-Edit Verification Summary

- **TypeScript (`.\node_modules\.bin\tsc.cmd --noEmit --incremental false`):** **PASS (`0` errors)** (`task-7063`).
- **GEE & Cesium Unit Tests (`src/lib/gee/gee.test.ts`):** **PASS (`7/7` tests)** (`task-7063`). *(API suite `src/app/api/gee/gee-routes.test.ts` also passed **`8/8`** in `task-7046` immediately prior, unchanged backend routes.)*
- **Chromium 3D Studio Verification (`dd1f462d`):** **PASS** — OpenStreetMap 3D tiles rendered cleanly over Dhubri/Assam with `0` console errors and working camera, AOI, and `12`-layer Studio controls.
