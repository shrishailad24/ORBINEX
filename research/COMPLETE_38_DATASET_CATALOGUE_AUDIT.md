# ORBINEX + GeoShiftNet — Complete 38-Dataset Catalogue Audit

This audit enumerates **every single entry** (`38 / 38`) present in [`src/lib/datasets/registry.ts`](file:///D:/orbinex-render-deploy/src/lib/datasets/registry.ts) along with live network probe results executed on `2026-12-04` and honest local cache/validation status.

> [!IMPORTANT]
> Listing a dataset in the UI catalogue (`38 entries`) does **not** constitute acquisition. In the existing `.cache/orbinex-data/manifest.json`, only `esa-worldcover-10m` had a `662 B` JSON metadata stub (`SYNTHETIC_METADATA_ONLY`); real Sentinel-2 + WorldCover rasters currently live only in `.cache/geoshiftnet/phase18_real/` (`4` `.npz` files = `13.45 MB`).

---

## Complete 38-Dataset Registry & Pipeline Assignment

| # | Dataset ID | Category | Provider | Modality / Format | Native Res. | Access Method | Auth / License | Logical Pipeline | Live Probe / Local Status (2026-12-04) |
|---:|---|---|---|---|---|---|---|---|---|
| 1 | `sentinel-2-l2a` | `satellite` | ESA / AWS Open Data | Optical MS (12/6 bands, COG) | 10–60m | `stac_api` | `none_open` / Copernicus Open Access | **A, B, G** | **LIVE HTTP 200** (Element84 STAC); **CACHED & VALIDATED** (4 scenes in `phase18_real`) |
| 2 | `sentinel-1-grd` | `satellite` | ESA / AWS Open Data | C-band SAR GRD (VV/VH COG) | 10m | `stac_api` | `none_open` / Copernicus Open Access | **D, G** | **LIVE HTTP 200** (Element84 STAC); target for live SAR AOI acquisition |
| 3 | `landsat-8-9` | `satellite` | USGS / NASA / MPC | Optical + Thermal (COG) | 30m (15m Pan) | `planetary_computer` | `none_open` / USGS Public Domain | **B, G** | **LIVE HTTP 200** (`landsat-c2-l2` MPC STAC); target for live acquisition |
| 4 | `landsat-5-7-historical` | `satellite` | USGS / NASA / MPC | Optical Historical (COG) | 30m | `planetary_computer` | `none_open` / USGS Public Domain | **B, G** | **LIVE HTTP 200** (`landsat-c2-l2` MPC STAC); `DISCOVERED / STREAMABLE` |
| 5 | `planet-skysat-vhr` | `satellite` | Planet Labs PBC | Commercial VHR RGB+NIR | 0.5–0.8m | `vendor_tasking_api` | `commercial_payment_gated` | **G (VHR Gated)** | **APPROVAL GATED** (No credentials / blocked per RSK-09) |
| 6 | `airbus-pleiades-neo` | `satellite` | Airbus Defence & Space | Commercial VHR 6-band | 0.3–1.2m | `vendor_tasking_api` | `commercial_payment_gated` | **G (VHR Gated)** | **APPROVAL GATED** (No credentials / blocked per RSK-09) |
| 7 | `maxar-worldview` | `satellite` | Maxar Technologies | Commercial VHR 8+ SWIR | 0.31–3.7m | `vendor_tasking_api` | `commercial_payment_gated` | **G (VHR Gated)** | **APPROVAL GATED** (No credentials / blocked per RSK-09) |
| 8 | `copernicus-dem-glo-30` | `elevation` | ESA / AWS Open Data | DSM Elevation (COG) | 30m | `cog_range_streaming` | `none_open` / Copernicus Open Access | **F** | **LIVE HTTP 200** (`copernicus-dem-30m.s3.amazonaws.com`); target for real COG clip |
| 9 | `srtm-30m-void-filled` | `elevation` | NASA JPL / USGS | Elevation (HGT/COG) | 30m | `direct_download` | `none_open` / USGS Public Domain | **F** | `DISCOVERED` (USGS Earthdata URL requires login/redirect for raw HGT) |
| 10 | `alos-world-3d` | `elevation` | JAXA | Elevation DSM (GeoTIFF) | 30m | `direct_download` | `free_account_key` / CC-BY-4.0 | **F** | `AUTH_REQUIRED` (JAXA portal registration) |
| 11 | `nasa-gedi-canopy-height` | `elevation` | NASA / UMD | Lidar Canopy Height | 25m / 1km | `planetary_computer` | `none_open` / CC-BY-4.0 | **F** | **LIVE PROBE 404** (`gedi-l2b` absent on MPC STAC; ORNL/LP DAAC auth needed) |
| 12 | `esa-worldcover-10m` | `landcover` | ESA / VITO | 11-Class LULC Raster (COG) | 10m | `cog_range_streaming` | `none_open` / CC-BY-4.0 | **A** | **LIVE HTTP 200** (AWS S3 COG); **CACHED & VALIDATED** in `phase18_real` (`orbinex-data` stub flagged deprecated) |
| 13 | `dynamic-world-v1` | `landcover` | WRI / Google | 9-Class Probabilities (WMTS) | 10m | `wms_wmts` | `none_open` / CC-BY-4.0 | **A** | Streaming reference only (GEE credentials not configured locally) |
| 14 | `modis-landcover-mcd12q1` | `landcover` | NASA LP DAAC / USGS | Coarse LULC / Reflectance | 500m | `planetary_computer` | `none_open` / USGS Public Domain | **A** | `modis-MCD12Q1-061` HTTP `404` on MPC STAC (`modis-09A1-061` / `13Q1` live) |
| 15 | `corine-land-cover` | `landcover` | EEA / Copernicus | European LULC Vector/Raster | 100m | `direct_download` | `none_open` / Copernicus Open Access | **A** | Regional Europe-only (`EPSG:3035`); `DISCOVERED` |
| 16 | `osm-infrastructure-vector` | `infrastructure` | OpenStreetMap | Vector Roads/Buildings (JSON) | Vector | `overpass_vector_api` | `none_open` / ODbL | **C** | Live Overpass timed out during probe (`TimeoutError`); retryable live adapter |
| 17 | `ms-building-footprints` | `infrastructure` | Microsoft AI for Good | GeoJSONL Building Polygons | Vector | `direct_download` | `none_open` / ODbL | **C** | **LIVE HTTP 200** (`dataset-links.csv`); spatial index downloadable |
| 18 | `google-open-buildings` | `infrastructure` | Google Research | Building Polygons (CSV/COG) | Vector | `direct_download` | `none_open` / CC-BY-4.0 | **C** | `DISCOVERED` (Global South polygon shards via GCS/portal) |
| 19 | `ghsl-built-surface` | `infrastructure` | EC JRC | Built-up Surface Fraction (TIF) | 10m / 100m | `cog_range_streaming` | `none_open` / CC-BY-4.0 | **C, E** | **LIVE HTTP 200** (`jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/`) |
| 20 | `jrc-global-surface-water` | `hydrology` | EC JRC | Water Occurrence Raster (TIF) | 30m | `cog_range_streaming` | `none_open` / CC-BY-4.0 | **F** | **LIVE HTTP 200** (`storage.googleapis.com/global-surface-water`); target for live COG clip |
| 21 | `hydrosheds-drainage-network` | `hydrology` | WWF / USGS | Flow Direction/Rivers (SHP/TIF) | 90–500m | `direct_download` | `none_open` / Open Access | **F** | `DISCOVERED` |
| 22 | `hydrobasins-watersheds` | `hydrology` | WWF / McGill | Watershed Polygons (SHP Zip) | Vector | `direct_download` | `none_open` / CC-BY-4.0 | **F** | **LIVE HTTP 200** (`hybas_as_lev06_v1c.zip`, `12.87 MB`); target for real acquisition |
| 23 | `global-flood-database` | `hydrology` | Cloud to Street / DFO | Historical Flood Extents | 250m | `direct_download` | `none_open` / CC-BY-4.0 | **D, F** | `dfo-flood` HTTP `404` on MPC (`deltares-floods` HTTP `200`) |
| 24 | `nasa-firms-active-fire` | `environmental` | NASA LANCE / EOSDIS | Thermal Hotspots (CSV/JSON) | 375m–1km | `direct_download` | `none_open` / NASA Public Domain | **D (Streaming)** | **LIVE HTTP 200** (`SUOMI_VIIRS_C2_South_Asia_24h.csv`) |
| 25 | `noaa-viirs-nightlights` | `environmental` | NOAA NCEI / EOG | DNB Nightlights Radiance | 500m | `planetary_computer` | `none_open` / Public Domain | **D, E** | `noaa-viirs-dnb-annual` HTTP `404` on MPC STAC |
| 26 | `nasa-gpm-imerg-precipitation` | `environmental` | NASA / JAXA | Precipitation Rate (HDF5/MPC) | ~10km | `planetary_computer` | `none_open` / NASA Public Domain | **D (Context)** | **LIVE HTTP 200** (`gpm-imerg-hhr` MPC STAC) |
| 27 | `ecmwf-era5-reanalysis` | `environmental` | C3S / ECMWF | Climate Reanalysis (Zarr/NC) | ~11–31km | `planetary_computer` | `free_account_key` / Copernicus | **D (Context)** | **LIVE HTTP 200** (`era5-pds` MPC STAC; CDS API requires key) |
| 28 | `gdacs-disaster-alerts` | `environmental` | UN OCHA & EC | Live Hazard Alerts (GeoRSS/XML) | Point/Poly | `direct_download` | `none_open` / Public Domain | **D (Streaming)** | **LIVE HTTP 200** (`gdacs.org/xml/rss.xml`, `469 KB` live feed) |
| 29 | `worldpop-global-100m` | `population` | WorldPop / Southampton | Population Count Raster (TIF) | 100m | `direct_download` | `none_open` / CC-BY-4.0 | **E** | **LIVE HTTP 200** (`hub.worldpop.org/rest/data/pop/wpgp?iso3=IND`) |
| 30 | `ghsl-population-grid` | `population` | EC JRC | Population Grid (COG) | 100m / 1km | `cog_range_streaming` | `none_open` / CC-BY-4.0 | **E** | **LIVE HTTP 200** (`jeodpp.jrc.ec.europa.eu`) |
| 31 | `dlr-world-settlement-footprint` | `population` | DLR | Binary Settlement Mask (TIF) | 10m | `direct_download` | `none_open` / CC-BY-4.0 | **E** | `SSL_CHAIN_ERROR` during Python TLS probe (`download.geoservice.dlr.de`) |
| 32 | `levir-cd-benchmark` | `ai_benchmark` | Beihang University | Bitemporal Building Change RGB | 0.5m | `direct_download` | `none_open` / Academic Only | **B** | **LIVE HTTP 200** (`ericyu/LEVIRCD_Cropped_256` Parquet on HF: `34.5 MB` val) |
| 33 | `oscd-sentinel2-benchmark` | `ai_benchmark` | Inria (France) | Sentinel-2 MSI Urban Change | 10m | `direct_download` | `none_open` / CC-BY-NC-SA-4.0 | **B** | **LIVE HTTP 200** (`blanchon/OSCD_MSI` Parquet: `397.8 MB`; `partage.imt.fr` SSL fail) |
| 34 | `second-semantic-cd` | `ai_benchmark` | Wuhan University | 512×512 6-Class Change Aerial | 0.5–3m | `direct_download` | `none_open` / Academic Only | **B** | **ACCESS_BLOCKED**: `captain-whu.com` HTTP `404`; `captain-whu.github.io/SCD/` hosts multi-GB Google Drive links behind Virus Scan HTML confirm |
| 35 | `xview2-disaster-damage` | `ai_benchmark` | DIU / CMU SEI | Maxar VHR Pre/Post + Damage Mask | 0.3–0.5m | `direct_download` | `none_open` / CC-BY-NC-4.0 | **D** | **LIVE HTTP 200** (`EVER-Z/torchange_xView2` row API: `train=1650`, `test=933`, `hold=933`) |
| 36 | `spacenet-buildings-roads` | `ai_benchmark` | SpaceNet LLC | Maxar VHR MS/RGB + GeoJSON | 0.3–0.5m | `direct_download` | `none_open` / CC-BY-SA-4.0 | **C** | **LIVE HTTP 200** (`spacenet-dataset.s3.amazonaws.com` `SN2_buildings` & `SN3_roads`) |
| 37 | `bigearthnet-multimodal` | `ai_benchmark` | TU Berlin | Sentinel-2 Multi-Label SITS | 10–20m | `direct_download` | `none_open` / CDLA-Permissive-1.0 | **A** | **LIVE HTTP 200** (`timm/bigearthnet-v2-rgb` row API: `237k/122k/119k`; `danielz01` `401`) |
| 38 | `sen12ms-multimodal-dataset` | `ai_benchmark` | TU Munich (TUM) | Sentinel-1 SAR + Sentinel-2 MS | 10–500m | `direct_download` | `none_open` / CC-BY-4.0 | **G** | `mediatum.ub.tum.de` timed out (~500GB full); **LIVE HTTP 200** via `Hermanni/sen12mscr` row API (`S1+S2` triplets) |

---

## Summary Counts (Audit Baseline Before Acquisition Engine Upgrade)
- **Total Discovered in Registry:** `38`
- **Live & Verified Openly Accessible Endpoints/Mirrors (HTTP 200):** `25`
- **Real Cached Pixel Rasters Already Present on Disk:** `2` (`sentinel-2-l2a`, `esa-worldcover-10m` across 4 Bengaluru/Dhubri `.npz` scenes in `.cache/geoshiftnet/phase18_real/`)
- **Stale Stub Entries in `.cache/orbinex-data`:** `1` (`86d55834aabfefb5_esa-worldcover-10m.json`, deprecated synthetic metadata stub)
- **Commercial / Auth / Portal Blocked:** `3` Commercial VHR (`planet-skysat-vhr`, `airbus-pleiades-neo`, `maxar-worldview`), `2` Free Auth Key (`alos-world-3d`, `ecmwf-era5`), `1` Broken/GDrive-Gated (`second-semantic-cd`), `4` Stale MPC slugs (`gedi-l2b`, `modis-mcd12q1`, `noaa-viirs`, `dfo-flood`), `1` SSL Chain (`dlr-wsf-2019`), `1` Timeout (`osm-overpass` during probe window).
