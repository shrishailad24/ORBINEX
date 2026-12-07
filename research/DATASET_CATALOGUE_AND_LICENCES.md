# ORBINEX + GeoShiftNet — Dataset Catalogue, Licences & Verified Acquisition Provenance

**Authoritative Runtime Manifest:** [multimodal_dataset_manifest.json](file:///D:/orbinex-render-deploy/.cache/orbinex-multimodal/multimodal_dataset_manifest.json)  
**Parquet Index:** `.cache/geoshiftnet/lake/metadata/multimodal_38_catalogue.parquet`

---

## 1. Summary State Counts Across All 38 Catalogue Entries

Verified via PySpark `3.5.5` SQL against the persisted registry:
- `READY_FOR_TRAINING`: **`10`** datasets (`384` processed training/eval scene units across SpaceNet, xView2, BigEarthNet-v2, SEN12MS-CR, OSCD, LEVIR-CD, Copernicus GLO-30 DEM, JRC GSW Water, Sentinel-2 L2A, and ESA WorldCover)
- `VALIDATED` (Stream / Context / Watershed Boundaries): **`3`** (`gdacs-disaster-alerts` 155 events, `nasa-firms-active-fire` 24h CSV stream, `hydrobasins-watersheds` 2,489 Asia polygons)
- `ACCESSIBLE` (Live endpoint/STAC indexed): **`8`** (`sentinel-1-grd`, `landsat-8-9`, `landsat-5-7-historical`, `worldpop-global-100m`, `ghsl-built-surface`, `ghsl-population-grid`, `ms-building-footprints`, `ecmwf-era5-reanalysis`)
- `DISCOVERED` (Catalogued on-demand / auth or MPC slug absent): **`11`**
- `BLOCKED_OR_GATED`: **`6`** (Commercial VHR ×3, `second-semantic-cd` Google Drive confirmation/404, `alos-world-3d` JAXA registration, `dlr-world-settlement-footprint` SSL certificate chain error)

---

## 2. Licence & Restriction Matrix (Key Research Datasets)

| Dataset | Verified Source / Mirror | Licence | Restriction / Attribution |
|---|---|---|---|
| `sentinel-2-l2a` / `sentinel-1-grd` | Element84 Earth-Search v1 STAC | Copernicus Open Access | Attribution: Contains modified Copernicus Sentinel data |
| `esa-worldcover-10m` | AWS S3 COG (`esa-worldcover.s3...`) | CC-BY-4.0 | Attribution required; experimental reference (~74–77% global OA) |
| `copernicus-dem-glo-30` | AWS S3 COG (`copernicus-dem-30m.s3...`) | Copernicus Open Access | Global DSM 30m attribution |
| `jrc-global-surface-water` | GCS COG (`global-surface-water`) | CC-BY-4.0 | EC JRC attribution |
| `hydrobasins-watersheds` | `data.hydrosheds.org` | CC-BY-4.0 | WWF / McGill attribution |
| `gdacs-disaster-alerts` / `nasa-firms-active-fire` | `gdacs.org/xml/rss.xml`, NASA LANCE | Public Domain / NASA | Real-time feeds only; non-training |
| `spacenet-buildings-roads` | `spacenet-dataset.s3.amazonaws.com` | **CC-BY-SA-4.0** | ShareAlike attribution to SpaceNet LLC / CosmiQ Works / Maxar |
| `xview2-disaster-damage` | `EVER-Z/torchange_xView2` (HF) | **CC-BY-NC-4.0** | Non-commercial research attribution to DIU / CMU SEI |
| `bigearthnet-multimodal` | `timm/bigearthnet-v2-rgb` (HF) | **CDLA-Permissive-1.0** | TU Berlin / BIFOLD attribution |
| `sen12ms-multimodal-dataset` | `Hermanni/sen12mscr` (HF) | **CC-BY-4.0** | Technical University of Munich attribution |
| `oscd-sentinel2-benchmark` | `blanchon/OSCD_MSI` (HF) | **CC-BY-NC-SA-4.0** | Non-commercial ShareAlike; Inria / ONERA |
| `levir-cd-benchmark` | `ericyu/LEVIRCD_Cropped_256` (HF) | **Academic & Research Only** | Beihang University LEVIR Lab |
| `second-semantic-cd` | `captain-whu.github.io/SCD/` | **Academic & Research Only** | Blocked locally (`HTTP 404` legacy + GDrive virus-scan confirm gate) |
| `planet-skysat-vhr` / `airbus-pleiades-neo` / `maxar-worldview` | Vendor Tasking APIs | **Commercial Tasking / Paid** | Strictly approval & credential gated (RSK-09) |
