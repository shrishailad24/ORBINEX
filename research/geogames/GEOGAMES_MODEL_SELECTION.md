# ORBINEX GeoGames — AI & Algorithmic Model Selection

---

## 1. Models & GIS Engines Used in Phases 1–4

1. **`GeoShiftNet_Global_SpectralFusion_v1` (`.cache/global_intel/checkpoints/geoshiftnet_global_v1_fusion.pt`):**
   - `48,778` parameters (`14`-channel Sentinel-2 + spectral indices + GLO-30 DEM), `~12.38 ms/tile` on CPU.
   - Exported offline into `public/geogames/scenes/{siteId}_ai_overlay.png` and `aiChangeMaskBits` for **GeoDetect** so players can toggle **Show GeoShiftNet AI Suggestion** with zero runtime Python latency in the browser and see explicit caveats that AI outputs are model predictions, not ground truth.
2. **Calibrated Spectral Change Physics (`NDVI`, `MNDWI`, `NDBI`, `NBR`):**
   - Computes physically gated multi-temporal masks (`water_chg` gated by `mndwi > 0.05` on at least one acquisition to avoid dry sand/crop baseline drift) exported as GeoDetect comparison masks.
3. **Deterministic GIS Algorithms (`src/lib/geogames/engine.ts`):**
   - Ray-casting normalized polygon rasterization -> pixelwise **Precision, Recall, IoU, F1**.
   - WGS84 spherical **Haversine Distance** (`km`) & exponential decay proximity scorer (`0–5000` pts).
   - **Dijkstra Shortest Safe-Path Optimizer** across simulated emergency road graphs avoiding hazard-blocked edges.

---

## 2. Candidate Models Deferred to Planned Modules (`Phases 5–8+`)

- **DINOv2 (`ViT-S/14`) / SigLIP Image Retrieval:** Planned for photo-based landmark guessing in expanded `GeoGuess AI` once user-approved disk space & embedding index build run cleanly on `D:\`.
- **NASA FIRMS Active Fire + SRTM 3D Three.js Terrain:** Planned for `Wildfire Guardian` (Phase 6) & `Terrain Explorer` (Phase 7).
