# ORBINEX GeoGuide — Repository Architecture Audit (Phase 0)

**Repository:** `D:\orbinex-render-deploy`  
**Audit Goal:** Evaluate existing frontend, backend, maps, routing, speech, auth, databases, Spark, and hardware before building the isolated **ORBINEX GeoGuide** travel intelligence module. **Zero existing workflows or files modified.**

---

## 1. Existing Frontend & Map Architecture

- **Framework:** `Next.js 16.5.0 (Turbopack)`, React `19.2.4`, TypeScript (`tsc --noEmit` `0` errors).
- **Primary Workspace ([page.tsx](file:///D:/orbinex-render-deploy/src/app/page.tsx)):** Full-screen geospatial canvas loading `OsirisMap` (`maplibre-gl`) dynamically (`ssr: false`), accompanied by `Cesium3DViewer.tsx` (optional 3D terrain view), `LayerPanel.tsx`, `SearchBar.tsx`, `DirectionsBar.tsx`, `NavigationView.tsx`, `LiveAlerts.tsx`, and `GlobalAssistantBar.tsx`.
- **Reusable Map/Routing/Terrain Utilities Already Present:**
  - **Place Autocomplete & Geocoding ([geosearch.ts](file:///D:/orbinex-render-deploy/src/lib/geosearch.ts)):** Dual-engine Komoot Photon (browser client-side) + Nominatim fallback (`/api/geosearch`) with institutional catalog support.
  - **Turn-by-Turn Routing ([DirectionsBar.tsx](file:///D:/orbinex-render-deploy/src/components/DirectionsBar.tsx)):** Calls `/api/directions` (backed by Valhalla + OSRM), supporting driving/walking/cycling modes, multi-stop routes, highway/toll/ferry avoidance, elevation profiles, ascent/descent, and handoff to `NavigationView.tsx`.
  - **Map Terrain ([map-terrain.ts](file:///D:/orbinex-render-deploy/src/lib/map-terrain.ts)):** Configures `osiris-dem://{z}/{x}/{y}` raster-DEM terrain tiles (`terrarium` encoding) inside MapLibre.
  - **Browser Speech Wrapper ([voice.ts](file:///D:/orbinex-render-deploy/src/components/oi/assist/voice.ts)):** Provides `useDictation` (`SpeechRecognition`/`webkitSpeechRecognition`) and Web Speech Synthesis (`speechSynthesis`) cleanly in supported browsers.

---

## 2. Backend, API Conventions, Auth & Database Persistence

- **Next.js API Routes (`src/app/api/*`):** Dynamic route handlers (`export const dynamic = 'force-dynamic'`), Zod/regex `ID_PATTERN` validation, SSRF allowlists (`src/lib/ssrf-guard.ts`, `src/lib/satellite/security.ts`), rate limiting (`enforceLandWatchRateLimit` / `isRateLimited`).
- **Authentication & Authorization (Must Remain Untouched):**
  - Core ORBINEX admin/analyst routes use `src/lib/gee/auth.ts` (`ORBINEX_AUTH_SECRET`, roles `viewer | analyst | admin`).
  - LandWatch uses `src/lib/landwatch/auth.ts` + Firebase Admin (`firebase-admin.ts`, currently unconfigured in `.env.local` -> falls back cleanly without affecting global ORBINEX).
  - GeoGuide should reuse user/session identity cleanly without mutating `gee/auth.ts`, `landwatch/auth.ts`, or existing roles.
- **Database & Fallback:**
  - `.env.local` defines `MONGODB_URI`, `MONGODB_DB_NAME`, `MONGODB_MAX_POOL_SIZE`.
  - Live MongoDB Atlas fails TLS handshake (`SSL alert number 80`); `withStoreLock` + `ISOLATED_LOCAL_STORE` JSON stores handle offline resilience transparently. All `geoguide_*` entities must follow this same dual Atlas + isolated local store pattern.
- **PySpark Infrastructure:**
  - `PySpark 3.5.5` runs locally under `local[2]` (`src/geoshiftnet/bigdata/`) with isolated Parquet lake paths in `.cache/geoshiftnet/lake/`. GeoGuide batch jobs must use separate namespaces (e.g., `.cache/geoguide/lake/`) so LandWatch jobs are never impacted.

---

## 3. Hardware & AI Constraints for GeoGuide

- **CPU-Only Host (`12` cores, `0` CUDA GPUs, `2.04 GB` currently free RAM, `0.89 GB` free on `C:`, `95.7 GB` free on `D:`):**
  - **ASR (`Whisper large-v3-turbo`, `600M` `indic-conformer`):** Too heavy for simultaneous in-memory loading on `2 GB` free RAM CPU. GeoGuide must start with browser Web Speech + lightweight lazy CPU fallback (`whisper-small` int8 / remote inference option if configured) rather than auto-downloading multi-GB models at boot.
  - **Landmark Retrieval (`DINOv2` / `SigLIP`):** `timm` (`torch 2.10.0+cpu`) is ready; a compact `ViT-S` or `ConvNeXt-Tiny` / `SigLIP-Base` CPU index with Wikimedia Commons / OSM curated pilot dataset on `D:\` is feasible, whereas bulk `5M`-image Google Landmarks v2 (~`500 GB+`) **cannot fit on disk** (`95.7 GB` free on `D:`).
  - **Data Licensing:** OpenStreetMap/Nominatim/Photon/OSRM/Overpass carry **ODbL** attribution obligations; Wikimedia Commons images require per-file **CC-BY/CC-BY-SA/Public Domain** license verification.

---

## 4. Integration Risks & Non-Destructive Plan

1. **Isolation Risk:** Editing `page.tsx`, `OsirisMap.tsx`, or `landwatch/` recklessly could break verified LandWatch flows. **Mitigation:** Implement all GeoGuide UI, API routes (`/api/geoguide/*`), services (`src/lib/geoguide/`, `src/geoshiftnet/geoguide/`), and tests behind an isolated drawer/modal & registry hook in navigation.
2. **Stale Safety/Weather Risk:** Never cache emergency weather alerts, flood warnings (GloFAS), or FIRMS hotspots past explicit TTL; always stamp source + issue timestamp + "No active warning found != guaranteed safe route" disclaimer.
3. **Storage Overflow Risk:** Pin all model/dataset downloads strictly to `D:\orbinex-render-deploy\.cache\geoguide\` (`C:\` has `< 1 GB` free).
