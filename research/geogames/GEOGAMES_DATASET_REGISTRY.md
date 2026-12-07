# ORBINEX GeoGames — Dataset Registry & Provenance

**Asset Exporter:** [export_geogames_assets.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/export_geogames_assets.py)  
**Generated Imagery Assets:** `public/geogames/scenes/*.png` (`40` PNG files across `10` global scenes: `_before`, `_after`, `_ref_overlay`, `_ai_overlay`)  
**Challenge Metadata Store:** [real-eo-challenges.json](file:///D:/orbinex-render-deploy/src/lib/geogames/real-eo-challenges.json)

---

## 1. Datasets Powering GeoGames Phases 1–4

| Dataset | Role in GeoGames | Access & Caching | Quality Caveat Enforced in UI |
| :--- | :--- | :--- | :--- |
| **Copernicus Sentinel-2 L2A (`EarthSearch STAC`)** | Real bitemporal Before (`2020/2021`) & After (`2024/2025`) RGB images & spectral change masks (`GeoDetect`, `GeoGuess AI`) | Reuses already-acquired `2.144 MB` 6-continent chips on `D:` (zero extra downloads) | Spectral threshold masks reflect optical index deltas (`dNDVI`, `dMNDWI`, `dNDBI`, `dNBR`), not field survey GT |
| **ESA WorldCover 10m v200 (`Planetary Computer`)** | Contextual land-cover class breakdown & educational explanations | Cached per-chip inside `.cache/global_intel/pilot_chips/` | Documented `~74–77%` global OA reference product; shown as reference comparison, never infallible truth |
| **Copernicus DEM GLO-30 (`Planetary Computer`)** | Real elevation `[min, max] m` & mean terrain slope (`deg`) clues in `GeoGuess AI`, plus basin relief informing `Disaster Commander` | Cached per-chip inside `.cache/global_intel/pilot_chips/` | Regional terrain estimates only; never represented as current live road conditions |
| **Simulated Disaster Scenarios (`DISASTER_SCENARIOS`)** | Graph topologies modeling flood/rockslide/fire closures in `Disaster Commander` | Defined cleanly in [catalog.ts](file:///D:/orbinex-render-deploy/src/lib/geogames/catalog.ts) | Prominently badged **`TRAINING SIMULATION ONLY`** in UI & JSON |
