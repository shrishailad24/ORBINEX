# ORBINEX GeoGames — Architecture Audit (Phase 0)

**Repository:** `D:\orbinex-render-deploy`  
**Audit Date:** `2026-12-07`  
**Policy:** Strict read-only inspection prior to isolated GeoGames implementation. Zero modifications to LandWatch workflows, ORBINEX authentication, checkpoints, or existing data.

---

## 1. Existing Stack & Reusable Infrastructure

- **Frontend Framework (`Next.js 16.5.0`, React `19.2.4`, TypeScript):** Interactive spatial workspace at [page.tsx](file:///D:/orbinex-render-deploy/src/app/page.tsx) with top status/navigation header (`SupportMenu`, `TokenPanel`) and right-edge tool strip (`SatelliteComparePanel`, `OsintPanel`). Zero game engines installed (`Unity`/`Unreal` unnecessary; native React/Canvas/SVG + MapLibre GL JS `6.7.0` + `lucide-react` `1.14.0` already available).
- **Navigation Integration Target:** Top bar (`~L1898`) and mobile strip (`~L1908`) in `page.tsx` provide non-intrusive entry points for a dynamically loaded `GeoGamesModal` without altering `SatelliteComparePanel` or `LandWatchModal`.
- **Verified Local Earth Observation Assets Reusable Without Extra Downloads:**
  - **6-Continent Satellite Pilot Archive (`.cache/global_intel/pilot_chips/*.npz`):** `10` coregistered multi-continent sites (`Bengaluru`, `Dhubri`, `Munich`, `Swiss Alps`, `Nairobi`, `Nile Delta / Cairo`, `Manaus Amazon`, `Iowa Cropland`, `Florida Everglades`, `Perth Coastal`) containing **real Sentinel-2 L2A bitemporal `B02..B12` reflectance, `ESA WorldCover 10m` reference labels, and `Copernicus GLO-30 DEM` elevation** (`2.144 MB` total on `D:`).
  - **GeoShiftNet Checkpoints:** Newly benchmarked multi-continent `GeoShiftNet_Global_SpectralFusion_v1` (`48,778` params, `12.38 ms/tile`, `geoshiftnet_global_v1_fusion.pt`) plus preserved Bengaluru `GeoShiftNet V2.1` (`2.20 MB`).
  - **Routing & Geodesy Utilities:** [global-evidence.ts](file:///D:/orbinex-render-deploy/src/lib/landwatch/global-evidence.ts) WGS84 geodesic polygon math, `/api/directions` (OSRM + Valhalla), and `/api/geosearch` (Nominatim + Photon).
- **Persistence & Auth:** MongoDB Atlas fails TLS handshake (`SSL alert number 80`); all new `geogames_*` stores will implement atomic JSON fallback (`withStoreLock` at `.cache/orbinex-data/geogames-store.json`) with seamless MongoDB Atlas support (`geogames_players`, `geogames_sessions`, `geogames_scores`, `geogames_achievements`, `geogames_annotations`, `geogames_leaderboards`).

---

## 2. Implementation Phases & Scope Commitments

- **Isolated Namespace:** `src/lib/geogames/`, `src/app/api/geogames/`, `src/components/geogames/`, `public/geogames/` (generated real-EO challenge assets from `.cache/global_intel/pilot_chips/`).
- **Phased Execution Priority:**
  1. **Phase 1:** Modular GeoGames Center landing page (`Featured`, `Categories`, `Beginner/Intermediate/Expert`, `Daily Challenge`, `XP/Levels/Streaks`, `Badges`, `Leaderboard`, `Learning Progress`, `Recently Played`) + isolated server store & scoring APIs.
  2. **Phase 2 (Flagship Complete):** **GeoDetect — Satellite Change Detective** (real before/after Sentinel-2 imagery across 6 continents, interactive swipe slider, SVG/Canvas polygon drawing, change classification, real Precision/Recall/IoU server scoring against measured spectral change masks + separate `GeoShiftNet` AI overlay + explanation).
  3. **Phase 3 (Complete):** **GeoGuess AI — Global Location Challenge** (real global Sentinel-2 scenes across 6 continents, real GLO-30 elevation + biome/vegetation/river clues, interactive coordinate picker + region selectors, Haversine distance scoring & actual reveal).
  4. **Phase 4 (Complete):** **Disaster Commander — Rescue Mission** (clearly labeled simulated emergency scenarios informed by terrain slope/water features; road-network graph with hospitals, shelters, resource depots, blocked hazard edges, Dijkstra shortest safe-path & deadline/efficiency scoring).
  5. **Phases 5–8 (Modular Expandable Cards):** **GeoCity Builder**, **Wildfire Guardian**, **Terrain Explorer**, and **LandCover Challenge** integrated into the 7-game registry and transparently flagged **`PLANNED`** until their dedicated phases execute (zero fake completion).
