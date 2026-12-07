# ORBINEX + GeoShiftNet — Multi-Dataset Integration & System Audit

**Repository Path:** `D:\orbinex-render-deploy`  
**Branch / HEAD:** `emergency-render-deploy` at `5f71da9` (+ uncommitted GeoShiftNet/PySpark, Satellite Intelligence, UI, and research docs)  
**Audit Timestamp:** 2026-12-04  

---

## 1. Hardware, Compute & Storage Envelope (Observed Directly)

| Resource | Measured Value | Operational Implication |
|---|---|---|
| **CPU** | `12` logical processors | Multi-worker CPU execution supported; no multi-node cluster |
| **GPU / CUDA** | `cuda: False` (`torch 2.10.0+cpu`) | No GPU / AMP mixed precision available; requires CPU-bounded patch budgets and compact backbones |
| **System RAM** | `16.42 GB` total (`~2.38 GB` free during Next.js dev server run) | Streaming Parquet/NPZ mini-batches mandatory (`batch_size <= 8-16`); Spark driver pinned at `2g`; never materialize full GB archives in memory |
| **Disk `D:`** | **`97.71 GB` free** (`97,707,458,560 B`) | **All dataset downloads, shards, and caches MUST reside under `D:\orbinex-render-deploy\.cache\`** |
| **Disk `C:`** | **`2.06 GB` free** (`2,059,210,752 B`) | **Strict safeguard: zero bulk writes or HuggingFace caches permitted on `C:`** (`HF_HOME` redirected to `D:`) |
| **Python Venv** | `.venv-geoshift\Scripts\python.exe` (Python `3.11.9`) | `torch 2.10.0`, `torchvision 0.25.0`, `pyspark 3.5.5`, `pyarrow 26.0.1`, `rasterio 1.4.4`, `geopandas 1.1.4`, `shapely 2.1.2`, `pystac-client 0.9.1`, `xgboost 3.2.0`, `lightgbm 4.7.0`, `scikit-learn 1.7.2` |

---

## 2. Classification of Existing Repository Components

### 2.1 IMPLEMENTED & VERIFIED
- **Core GeoShiftNet Baseline (`src/geoshiftnet/`):**
  - `MultiScaleSpatialEncoder` + `TemporalAttentionEncoder` (masked 4-head SITS attention) + `ClassConditionalDomainAdapter` (CORAL/MMD, `lambda_dom=0.1`, `tau_pl=0.70`) + Dual-Gate (`MC Dropout Entropy` + `GeoApplicabilityEstimator` DI).
  - Real Sentinel-2 L2A + ESA WorldCover cache in `.cache/geoshiftnet/phase18_real/` (`4` `.npz` multi-date cubes = `13.45 MB`: Bengaluru Peri-Urban 2021, Bengaluru Urban Mix 2021, Dhubri 2020, Dhubri 2021).
  - Apache Spark `3.5.5` (`local[2]`) + PyArrow `26.0.1` atomic Parquet Lake in `.cache/geoshiftnet/lake/` with verified benchmark `spark-gs-real-v1` (`latest_spark_geoshift_result.json`: Siamese U-Net `0.2220 ± 0.0448` OOD Macro-F1; XGBoost `0.1840 ± 0.0042`; GeoShiftNet CORAL `0.1679 ± 0.0177`). **Must remain untouched.**
- **OSCD Manifest & Test Scaffolding:** `src/lib/satellite/prithvi_cloud/oscd_multispectral_manifest.json` & `oscd-benchmark.ts` define official OSCD imagery/labels URLs and MD5 checksums, though raw archives were not yet cached locally.
- **38-Dataset Registry Schema (`src/lib/datasets/registry.ts`):** All **38** datasets across `satellite (7)`, `elevation (4)`, `landcover (4)`, `infrastructure (4)`, `hydrology (4)`, `environmental (5)`, `population (3)`, and `ai_benchmark (7)` are registered with provider, license, resolution, CRS, and endpoint metadata.

### 2.2 CRITICAL GAPS IDENTIFIED (STUB / INCOMPLETE / UNVERIFIED)
1. **Static Fallback Stubs in `src/lib/datasets/acquisition-engine.ts`:**
   - Currently, only `osm-infrastructure-vector` calls a live API (Overpass); on failure it falls back silently to `generateAoiVectorEnvelope`.
   - `copernicus-dem-glo-30`, `esa-worldcover-10m`, `jrc-global-surface-water`, `nasa-firms-active-fire`, `worldpop-global-100m`, and all remaining datasets in `acquireDatasetForAOI()` return hardcoded JSON metadata stubs (`minElevationMeters: 18, maxElevationMeters: 245`, `estimatedTotalPopulation: 48250`, etc.) yet stamp `status: 'verified_available'` in `.cache/orbinex-data/manifest.json` (`86d55834aabfefb5_esa-worldcover-10m.json`). **Must be fixed to distinguish `SYNTHETIC_ENVELOPE_DEPRECATED` / real downloaded raster/vector assets strictly.**
2. **Stale MPC Collection Slugs & Broken Academic Portals:**
   - Live STAC checks against Microsoft Planetary Computer returned `HTTP 404` for `gedi-l2b`, `modis-MCD12Q1-061`, `noaa-viirs-dnb-annual`, and `dfo-flood`; MPC actually serves `deltares-floods`, `modis-09A1-061`..`modis-64A1-061`, `sentinel-1-rtc`, `era5-pds`, `gpm-imerg-hhr`, `cop-dem-glo-30`, `landsat-c2-l2`, and `esa-worldcover`.
   - `http://www.captain-whu.com/project/SCD/` (SECOND) returned `HTTP 404`; active project portal `https://captain-whu.github.io/SCD/` hosts links on Google Drive behind virus-scan HTML confirmation (`Academic & Research Only`).
   - `mediatum.ub.tum.de/1474000` (SEN12MS full tarball host) timed out; official OSCD `partage.imt.fr` failed SSL certificate verification; `danielz01/BigEarthNet-S2-v1.0` returned `HTTP 401`.
3. **Single-Task Head & Single-Modality Model (`src/geoshiftnet/models/geoshiftnet.py`):**
   - Currently supports only `6`-channel optical Sentinel-2 sequences (`C_in=6`) and one `6`-class land-cover semantic head (`C_out=6`). It lacks modality encoders for Sentinel-1 SAR / DEM / RGB VHR, task heads for binary/multi-class change detection, building damage ordinal classification, building/road segmentation, and multi-label scene classification, as well as resolution-preserving dataset adapters.

---

## 3. Incremental Architecture & Validation Plan

1. **Preserve Existing Baseline:** Leave `.cache/geoshiftnet/phase18_real/`, `.cache/geoshiftnet/lake/`, and existing `src/geoshiftnet/models/geoshiftnet.py` untouched; add new multi-modal/multi-dataset modules cleanly alongside them (`src/geoshiftnet/multimodal/` + Spark + API wiring).
2. **Honest Acquisition State Machine & Real Bounded Caching (`D:\orbinex-render-deploy\.cache\orbinex-multimodal\`):**
   - Implement explicit states: `DISCOVERED`, `ACCESSIBLE`, `DOWNLOADED`, `VALIDATED`, `PREPROCESSED`, `READY_FOR_TRAINING`, plus explicit `BLOCKED_OR_GATED` reason recording.
   - Acquire genuine, SHA-256 checksummed, license-compliant AOI/benchmark subsets over verified public endpoints:
     - **SpaceNet (`SN2_buildings` Vegas + Paris/Shanghai + `SN3_roads` Vegas)** via public AWS S3 GeoTIFF + GeoJSON (`CC-BY-SA-4.0`).
     - **xView2 (`EVER-Z/torchange_xView2`)** pre/post-disaster VHR tiles + 5-level damage masks partitioned strictly by disaster event (`CC-BY-NC-4.0` research mirror).
     - **BigEarthNet v2 (`timm/bigearthnet-v2-rgb`)** Sentinel-2 patches + 19/43 multi-label annotations partitioned strictly by `country`/`tile` (`CDLA-Permissive-1.0`).
     - **SEN12MS-CR (`Hermanni/sen12mscr`)** co-registered Sentinel-1 Dual-Pol SAR (`2×256×256` float32) + Sentinel-2 13-band MS (`CC-BY-4.0`) + **Live Element84 Sentinel-1 GRD + Copernicus GLO-30 DEM + JRC GSW + GDACS + NASA FIRMS + WorldPop + HydroBASINS** over Bengaluru & Dhubri.
     - **OSCD (`blanchon/OSCD_MSI`)** & **LEVIR-CD (`ericyu/LEVIRCD_Cropped_256`)** change benchmarks with official city/scene holdouts.
     - **SECOND (`second-semantic-cd`)**: Record honest `ACCESSIBLE_REQUIRES_MANUAL_GDRIVE_CONFIRM` blocker (`Google Drive virus-scan HTML gate + multi-GB size`), implement full `SECONDChangeAdapter` tested with schema-faithful validation unit tests, and **never fabricate SECOND downloads or metrics**.
3. **Resolution-Preserving Adapters & Documented Label Ontology:** Separate dataset-specific heads (19-class Multi-Label BCE, 5-class xView2 Ordinal Damage Focal+Dice, Binary SpaceNet Building/Road BCE+Dice, Binary/Semantic Change BCE+Dice, 6-class WorldCover Seg + Dual-Gate) atop shared / modality-fused optical + SAR + terrain encoders, with zero blind label collapse.
4. **Spark 3.5.5 Multi-Modal Inventory & Controlled CPU Ablation Suite:** Compare Baseline GeoShiftNet vs. Multi-Sensor Sentinel-1+2+DEM vs. Shared Backbone vs. Pretrain->Fine-Tune across unseen geographies, unseen disasters, and unseen seasons.
5. **ORBINEX Full-Stack Integration & Audit Deliverables:** Wire `/api/datasets/*` and `/api/research/multimodal/*` + `DatasetCatalogueModal` / `GeoShiftResearchModal` to live manifests and genuine benchmark outputs.
