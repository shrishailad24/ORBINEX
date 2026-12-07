# ORBINEX — Global Dataset Catalog (Phase 1)

**Catalog Module:** [dataset_catalog.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/dataset_catalog.py)  
**Pilot Manifest:** `.cache/global_intel/pilot_chips/global_pilot_manifest.json` (`10` sites, `6` continents, `2.144 MB` compressed on `D:`)  
**Spark Lake Index:** `.cache/global_intel/lake/manifests/global_scene_manifest.parquet` (PySpark `3.5.5`, `local[2]`, `40,960` labeled pixels)

---

## 1. Global Reference & Training Datasets Evaluated

| Dataset ID | Category | License | Commercial | Resolution | Geography | Provenance | Local Status |
| :--- | :--- | :--- | :---: | :--- | :--- | :--- | :--- |
| `openearthmap` | Land Cover | Mixed Regional Open Licenses | No / Verify per subset | `0.25 - 0.50 m` | `44` countries, `97` regions | `supervised_gt` | `METADATA_INDEXED_NOT_BULK_DOWNLOADED` |
| `esa-worldcover-2020-2021` | Land Cover | `CC-BY-4.0` | Yes | `10.0 m` | Global (`3×3 deg` COGs) | `reference_map` | `LIVE_COG_STREAM_READY` |
| `dynamic-world-v1` | Land Cover | `CC-BY-4.0` | Yes | `10.0 m` | Global (`2015+`) | `model_pseudo_label` | `METADATA_INDEXED_API_GATED_WITHOUT_GEE` |
| `dynamicearthnet` | Change Detection | `CC-BY-4.0` (Planet terms) | No / Restricted | `3.0 m / 10.0 m` | `75` global AOIs | `supervised_gt` | `METADATA_INDEXED_BULK_EXCLUDED_BY_STORAGE` |
| `oscd` | Change Detection | `CC-BY-NC-SA-4.0` | No | `10.0 / 20.0 m` | `24` cities globally | `supervised_gt` | `LOCAL_CACHE_VERIFIED` (`475.85 MB`) |
| `levir-cd` | Building Change | Academic & Research Only | No | `0.50 m` | `20` Texas, US regions | `supervised_gt` | `LOCAL_SUBSET_CACHED` (`27.39 MB`) |
| `bigearthnet-mm` | Multispectral SSL | `CDLA-Permissive-1.0` | Yes | `10 / 20 / 60 m` | `10` European countries | `reference_map` | `LOCAL_SUBSET_CACHED` (`5.98 MB`) |
| `sen12ms-cr` | SAR + Optical | `CC-BY-4.0` | Yes | `10 m` S1/S2 (`500 m` MODIS) | Global ROIs | `reference_map` | `LOCAL_SUBSET_CACHED` (`18.94 MB`) |
| `spacenet` | Buildings & Roads | `CC-BY-SA-4.0` | Yes (ShareAlike) | `0.30 - 0.50 m` | Multi-city | `supervised_gt` | `LOCAL_SUBSET_CACHED` (`12.49 MB`) |
| `open-cities-ai` | Buildings | `CC-BY-4.0` | Yes | `0.05 - 0.30 m` | `10` African cities | `supervised_gt` | `METADATA_INDEXED` |
| `xbd-xview2` | Disaster Damage | `CC-BY-NC-4.0` | No | `0.50 m` | `15+` global disasters | `supervised_gt` | `LOCAL_SUBSET_CACHED` (`13.56 MB`) |
| `satlas-pretrain` | Land Cover / Infra | `ODC-BY-1.0` | Yes | `10.0 m` S2 / `0.6-1 m` NAIP | Global | `vector_osm` | `METADATA_INDEXED` |
| `orbinex-global-6continent-pilot` | Multi-Continent Pilot | Copernicus / `CC-BY-4.0` | Yes | `10.0 m` (`64×64` COGs) | `6` continents, `10` regions | `reference_map` | `VERIFIED_ACQUIRED` (`2.144 MB`) |

---

## 2. Acquired 6-Continent Real Satellite Pilot Sites

All `10` sites were streamed via STAC (`EarthSearch` Sentinel-2 L2A `B02,B03,B04,B08,B8A,B11,B12,SCL` + `Planetary Computer` ESA WorldCover `10 m` + Copernicus DEM GLO-30), co-registered into each site's exact local UTM CRS (`EPSG:326xx/327xx`):

- `asia_bengaluru_urban` (Asia, India, Tropical Savanna / Urban): `2021-03-14 -> 2025-02-06`, geodesic `0.409502 km²`, overlap `100.0%`
- `asia_dhubri_floodplain` (Asia, India, Riverine Floodplain): `2021-03-22 -> 2025-03-19`, geodesic `0.409573 km²`, overlap `100.0%`
- `europe_munich_temperate` (Europe, Germany, Temperate Broadleaf / Urban-Crop): `2020-08-21 -> 2024-07-31`, geodesic `0.409586 km²`, overlap `100.0%`
- `europe_alps_snow` (Europe, Switzerland, Alpine / Snow & Ice): `2020-09-13 -> 2024-09-15`, geodesic `0.409615 km²`, overlap `96.39%`
- `africa_nairobi_savanna` (Africa, Kenya, Tropical Highland): `2021-02-27 -> 2025-01-07`, geodesic `0.409557 km²`, overlap `99.80%`
- `africa_nile_arid` (Africa, Egypt, Arid Desert / Irrigated Delta): `2020-08-31 -> 2024-08-15`, geodesic `0.409641 km²`, overlap `100.0%`
- `south_america_manaus_forest` (South America, Brazil, Tropical Rainforest): `2020-09-19 -> 2024-08-27`, geodesic `0.409637 km²`, overlap `89.72%`
- `north_america_iowa_crop` (North America, USA, Temperate Cropland): `2020-08-19 -> 2024-08-01`, geodesic `0.409581 km²`, overlap `100.0%`
- `north_america_everglades_wetland` (North America, USA, Subtropical Wetlands): `2021-02-04 -> 2025-01-04`, geodesic `0.409510 km²`, overlap `100.0%`
- `australia_perth_coastal` (Australia, Australia, Mediterranean / Coastal Shrubland): `2021-02-15 -> 2025-03-11`, geodesic `0.409661 km²`, overlap `100.0%`
