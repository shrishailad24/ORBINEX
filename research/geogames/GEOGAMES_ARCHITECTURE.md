# ORBINEX GeoGames — System Architecture

**Module Scope:** Isolated geospatial challenge platform integrated cleanly alongside ORBINEX LandWatch (`Next.js 16.5.0`, React `19.2.4`, TypeScript)  
**Navigation Entry:** Top status bar (`GEOGAMES` desktop / `GAMES` mobile) in [page.tsx](file:///D:/orbinex-render-deploy/src/app/page.tsx) mounting dynamic [GeoGamesModal.tsx](file:///D:/orbinex-render-deploy/src/components/geogames/GeoGamesModal.tsx)

---

## 1. Frontend & Component Isolation

- **Hub (`GeoGamesModal.tsx`):** Displays Daily EO Challenge, Beginner/Intermediate/Expert difficulty filters, modular 7-game registry (transparently classifying Games 1–3 as `IMPLEMENTED` and Games 4–7 as `PLANNED`), player profile editor, XP/Level/Streak header, achievements, recent game log, and leaderboard.
- **Game 1 — GeoDetect (`GeoDetectGame.tsx`):** Real Sentinel-2 `Before` vs `After` imagery swipe comparison across `10` sites (`6` continents), interactive SVG polygon drawing over imagery, optional toggleable `GeoShiftNet` AI change mask overlay (labeled *"AI Suggestion Only — not ground truth"*), category classification, and Precision / Recall / IoU / F1 feedback.
- **Game 2 — GeoGuess AI (`GeoGuessGame.tsx`):** Blind Sentinel-2 mystery tiles with progressive verified Copernicus GLO-30 elevation/slope, NDVI, and MNDWI water clues, interactive WGS84 equirectangular coordinate picker, country selector bonus, and Haversine distance (`km`) reveal.
- **Game 3 — Disaster Commander (`DisasterCommanderGame.tsx`):** Explicitly labeled **Simulated Training Exercise** informed by GLO-30 elevation & basin imagery (`dhubri_monsoon_flood`, `alpine_rockslide_cut`, `dryland_wildfire_corridor`), clickable road-network nodes (`Depot`, `Stranded Clusters`, `Shelters`, `Hospitals`), hazard-blocked road warnings, and Dijkstra safe-path benchmarking.

---

## 2. Backend APIs, Server-Side Anti-Cheat & Isolated Persistence

- **`GET /api/geogames/catalog` ([catalog/route.ts](file:///D:/orbinex-render-deploy/src/app/api/geogames/catalog/route.ts)):** Strips `referenceChangeMaskBits`, `aiChangeMaskBits`, `centerLat/Lng`, `country`, `city`, and `region` before serving challenges so players cannot read ground truth from network payloads.
- **`GET / POST /api/geogames/player` ([player/route.ts](file:///D:/orbinex-render-deploy/src/app/api/geogames/player/route.ts)):** Manages isolated explorer stats and privacy-conscious leaderboard (`displayName`, `xp`, `level`, `gamesPlayed`, `achievementsCount` — no emails or session secrets exposed).
- **`POST /api/geogames/score` ([score/route.ts](file:///D:/orbinex-render-deploy/src/app/api/geogames/score/route.ts)):** Executes deterministic GIS scoring server-side ([engine.ts](file:///D:/orbinex-render-deploy/src/lib/geogames/engine.ts)) and updates XP, badges, annotations, and leaderboard via [store.ts](file:///D:/orbinex-render-deploy/src/lib/geogames/store.ts) (`geogames_*` MongoDB collections with `.cache/orbinex-data/geogames-isolated-store.json` atomic fallback).
