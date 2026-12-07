# ORBINEX + GeoShiftNet — Multi-Modal & 7-Pipeline Data Architecture

**Source Modules:** [`src/geoshiftnet/multimodal/`](file:///D:/orbinex-render-deploy/src/geoshiftnet/multimodal/__init__.py)  
**Core Architectural Rule:** ORBINEX routes all **38** catalogued datasets across **7 separated operational and learning pipelines**, preventing incompatible modalities (e.g. weather grids, live hazard RSS feeds, vector roads, and post-disaster ordinal building masks) from being collapsed into a single image-classification pipeline.

---

## 1. Seven Logical Data Pipelines

| Pipeline | Datasets Assigned | Schema & Storage | Downstream Consumer |
|---|---|---|---|
| **A. Land Cover Intelligence** | `sentinel-2-l2a`, `esa-worldcover-10m`, `bigearthnet-multimodal`, `dynamic-world-v1`, `modis-landcover-mcd12q1`, `corine-land-cover` | Optical `(B,T,6,H,W)` + WorldCover `6`-class seg; BigEarthNet `(B,3,128,128)` + `19`-bit multi-label | `GeoShiftMultiTaskNet` (`head_landcover_6` + `head_ben19`) & Dual-Gate calibration |
| **B. Temporal & Semantic Change** | `oscd-sentinel2-benchmark`, `levir-cd-benchmark`, `second-semantic-cd` (`BLOCKED_OR_GATED`), `landsat-5-7-historical`, `dhubri 2020->2021` | Bi-temporal pairs `(B,2,6,H,W)` + binary / `7`-class semantic change masks | Siamese difference feature head (`head_change_bin` / `head_second_sem`) |
| **C. Infrastructure Intelligence** | `spacenet-buildings-roads` (`SN2` Vegas+Paris, `SN3` Vegas), `osm-infrastructure-vector`, `ms-building-footprints`, `google-open-buildings`, `ghsl-built-surface` | GeoTIFF VHR + rasterized GeoJSON polygons / 4m-buffered road centerlines (`0.5m` native) | Dedicated spatial heads (`head_building`, `head_road`) |
| **D. Disaster & Hazard Intelligence** | `xview2-disaster-damage`, `gdacs-disaster-alerts` (RSS), `nasa-firms-active-fire` (24h CSV), `global-flood-database`, `nasa-gpm-imerg-precipitation`, `ecmwf-era5-reanalysis` | Static VHR pre/post damage `(0..4)` separated from live event streams (timestamps + WGS-84 coordinates) | `head_xview2_5` + Real-time Streaming Hazard Associator (non-training stream) |
| **E. Population & Settlement Intelligence** | `worldpop-global-100m`, `ghsl-population-grid`, `dlr-world-settlement-footprint`, `ghsl-built-surface` | Continuous demographic/exposure rasters | Post-prediction AOI exposure overlays |
| **F. Hydrology & Terrain Intelligence** | `copernicus-dem-glo-30`, `jrc-global-surface-water`, `hydrobasins-watersheds`, `hydrosheds-drainage-network`, `srtm-30m-void-filled`, `alos-world-3d`, `nasa-gedi-canopy-height` | `/vsicurl/` COG `30m` elevation + water occurrence rasters & watershed shapefiles | `TerrainAuxEncoder` contextual features & catchment overlays |
| **G. Historical & Multi-Sensor Learning** | `sen12ms-multimodal-dataset`, `sentinel-1-grd`, `landsat-8-9`, `sentinel-2-l2a`, + Gated VHR (`planet-skysat-vhr`, `airbus-pleiades-neo`, `maxar-worldview`) | Paired Sentinel-1 `(B,2,H,W)` VV/VH + Sentinel-2 `(B,6,H,W)` optical (`SEN12MS-CR`) | `SARModalityEncoder` gated S1+S2 fusion |
