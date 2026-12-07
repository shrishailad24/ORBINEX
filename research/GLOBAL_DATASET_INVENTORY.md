# ORBINEX — Global Dataset Inventory & License Audit (Phase 0)

**Repository:** `D:\orbinex-render-deploy`  
**Catalog Source Inspected:** `.cache/geoshiftnet/lake/metadata/multimodal_38_catalogue.parquet` (`38` rows) and local caches under `.cache/`

---

## 1. Locally Cached Datasets Already on Disk (`~584 MB` total Geo/AI data)

| Local Archive | Path | Size (MB) | Geographic Coverage | Notes |
| :--- | :--- | :---: | :--- | :--- |
| **Phase 18 Real Tiles** | `.cache/geoshiftnet/phase18_real/` (`4` `.npz` scenes) | `13.45 MB` | Bengaluru (India) & Dhubri (Assam, India) | Sentinel-2 6ch (`B02,B03,B04,B08,B11,B12`); 2-region Indian coverage only |
| **OSCD Change Chips & Parquet** | `.cache/orbinex-multimodal/ai_benchmark/oscd/` | `475.85 MB` | Multi-city Sentinel-2 pairs (Europe, US, Asia, Latin America) | `oscd_change_chips.npz` (`78.07 MB`), `train` (`273.53 MB`), `test` (`124.26 MB`) |
| **LEVIR-CD Samples** | `.cache/orbinex-multimodal/ai_benchmark/levir_cd/` | `27.39 MB` | Texas, US cities (`0.5 m` RGB buildings) | High-resolution building change benchmark subset |
| **SEN12MS-CR Samples** | `.cache/orbinex-multimodal/ai_benchmark/sen12ms/` | `18.94 MB` | Global sampled ROI subset (SAR + S2) | Sentinel-1 + Sentinel-2 cloud-removal / LULC |
| **xView2 / xBD Samples** | `.cache/orbinex-multimodal/ai_benchmark/xview2/` | `13.56 MB` | Multi-country disaster subset (`CC-BY-NC-4.0`) | Non-commercial restriction on disaster damage labels |
| **SpaceNet Samples** | `.cache/orbinex-multimodal/ai_benchmark/spacenet/` | `12.49 MB` | Selected cities (e.g., Vegas/Paris subset, `CC-BY-SA-4.0`) | ShareAlike license (`CC-BY-SA-4.0`) |
| **BigEarthNet v2 Samples** | `.cache/orbinex-multimodal/ai_benchmark/bigearthnet/` | `5.98 MB` | European countries (`CDLA-Permissive-1.0`) | Multi-label Sentinel-2 LULC |
| **Elevation & Hydrology Aux** | `.cache/orbinex-multimodal/{elevation,hydrology}/` | `0.20 MB` | Bengaluru & Dhubri crops | Copernicus DEM GLO-30 & JRC Global Surface Water |

---

## 2. Catalogue Inventory (`multimodal_38_catalogue.parquet` + Proposed Global Target Datasets)

### Already Catalogued (`38` entries in `multimodal_38_catalogue.parquet`)
- **Open/Permissive Public Domain & Copernicus:** `sentinel-2-l2a` (Copernicus/CC-BY-4.0), `sentinel-1-grd` (Copernicus), `landsat-8-9`, `landsat-5-7-historical`, `srtm-30m-void-filled`, `modis-landcover-mcd12q1`, `nasa-firms-active-fire`, `nasa-gpm-imerg-precipitation`, `noaa-viirs-nightlights`, `gdacs-disaster-alerts`, `copernicus-dem-glo-30`, `corine-land-cover`.
- **CC-BY-4.0 Reference & Auxiliary:** `esa-worldcover-10m` (reference map, **not ground truth**), `dynamic-world-v1` (**model pseudo-labels, not independent GT**), `jrc-global-surface-water`, `ghsl-built-surface`, `ghsl-population-grid`, `google-open-buildings`, `dlr-world-settlement-footprint`, `global-flood-database`, `nasa-gedi-canopy-height`, `alos-world-3d`, `hydrobasins-watersheds`, `sen12ms-multimodal-dataset`, `worldpop-global-100m`.
- **ODbL (`ShareAlike database obligations`):** `ms-building-footprints` (ODbL), `osm-infrastructure-vector` (ODbL).
- **Non-Commercial / Academic-Only Restrictions (Flagged!):**
  - `oscd-sentinel2-benchmark`: **CC-BY-NC-SA-4.0** (non-commercial research benchmark only).
  - `xview2-disaster-damage`: **CC-BY-NC-4.0** (non-commercial restriction).
  - `levir-cd-benchmark` & `second-semantic-cd`: **Academic & Research Only** (excluded from commercial deployment without separate licensing).
  - `spacenet-buildings-roads`: **CC-BY-SA-4.0** (ShareAlike attribution).
- **Commercial Tasking (`Gated / Paid`):** `planet-skysat-vhr`, `maxar-worldview`, `airbus-pleiades-neo`.

### Newly Proposed Global Datasets Needed for Phase 1
| Proposed Dataset | Role | License / Terms Note | Local Status |
| :--- | :--- | :--- | :--- |
| **OpenEarthMap** | High-res (`0.25–0.5m`) 8-class LULC across `44` countries / `97` regions | Must inspect per-region split licenses (mixed open/CC-BY/custom regional subsets) before inclusion | `NOT_DOWNLOADED` |
| **DynamicEarthNet** | Multi-temporal (`2018–2019`, `75` regions, daily PlanetFusion + weekly S2 + monthly LULC labels) | **CC-BY-4.0** / Planet academic terms check required before bulk archive retrieval | `NOT_DOWNLOADED` |
| **ESA WorldCover 2020 & 2021** | Global 10 m reference (`v100` 2020 / `v200` 2021 — version methodology differs; avoid naive year-to-year diffing) | **CC-BY-4.0** / ESA Copernicus | Network Reachable (`PlanetaryComputer STAC HTTP 200`), `NOT_DOWNLOADED` |
| **Dynamic World v1** | Global 10 m continuous probability predictions (`2015+`) | **CC-BY-4.0** (must filter by probability confidence & cloud probability; **pseudo-label only**) | Network Reachable, `NOT_DOWNLOADED` |
| **Open Cities AI / Satlas** | Global infrastructure / multi-continent building/land-cover | Check ODC/CC-BY licenses before ingestion | `NOT_DOWNLOADED` |
