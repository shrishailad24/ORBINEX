# GeoShiftNet — Dataset Catalog, Licensing & Provenance Status

Every dataset or reference product tracked by `DatasetRegistry` (`src/geoshiftnet/data/dataset_registry.py`) strictly records source URLs, license terms, sensor characteristics, spatial resolution, class mappings, and limitations. No large external datasets are auto-downloaded without authorization, and no synthetic or unlabelled assets are ever represented as verified ground truth.

---

## 1. Public Benchmark & Reference Datasets Investigated (Verified Metadata)

| Dataset | Citation / DOI / Identifier | License | Sensors & Bands | Temporal Coverage | Reference Labels & Suitability |
|---|---|---|---|---|---|
| **SEN12MS** | Schmitt et al. (2019), *ISPRS Annals* IV-2/W7, 153–160; DOI: `10.5194/isprs-annals-IV-2-W7-153-2019` (`arXiv:1906.07789`) | Open research / IEEE GRSS & TUM release | Sentinel-1 SAR (2 bands: VV, VH) + Sentinel-2 optical (13 bands) | Mono-temporal patches across 4 seasons (`SEN12MS-CR-TS` extends to ~30 timestamps in 2018) | Coarser MODIS-derived land cover labels; suitable for SAR-optical pretraining/fusion, **not** fine 10m validation ground truth without higher-res labels. |
| **BigEarthNet (v1 / reBEN)** | Sumbul et al. (2019), *IGARSS 2019*, 5901–5904; DOI: `10.1109/IGARSS.2019.8900532` | **CDLA-Permissive v1.0** | Sentinel-2 (12 core bands at 10m/20m/60m) + Sentinel-1 SAR (VV, VH in v2.0) | Snapshot patches collected June 2017 – May 2018 (Europe) | Multi-label scene tags from CORINE Land Cover (CLC2018); lacks dense multi-year change segmentation & South Asian riverine classes. |
| **DynamicEarthNet** | Toker et al. (2022), *CVPR*, 21126–21135; DOI: `10.1109/CVPR52688.2022.02048` (`arXiv:2203.12560`) | **CC BY-SA 4.0** | Planet Fusion daily (R, G, B, NIR at ~3m GSD) + auxiliary Sentinel-2 (13 bands) | Daily observations (Jan 2018 – Dec 2019), monthly masks | Monthly pixel-wise 7-class semantic change segmentation; strong benchmark candidate for future multi-temporal change evaluation. |
| **PASTIS / PASTIS-R** | Garnot & Landrieu (2021), *ICCV*; `arXiv:2107.07933` | Open research release (Zenodo / Hugging Face) | Sentinel-2 (10 bands) + Sentinel-1 ascending/descending SAR (`PASTIS-R`) | Variable sequence length (~38–61 optical, ~70 SAR observations/patch) | Panoptic & semantic agricultural parcel annotations (France); ideal for irregular SITS phenology tests, scoped to agriculture. |
| **ESA WorldCover (v100 / v200)** | Zanaga et al. (2021/2022); DOI: `10.5281/zenodo.5571936` (v100), `10.5281/zenodo.7254221` (v200) | **CC BY 4.0** | Derived from Sentinel-1 SAR + Sentinel-2 optical composites (10m) | Annual global maps for **2020 (v100)** and **2021 (v200)** | 11 global FAO LCCS classes (~74–77% reported global OA). Documented ambiguity on dynamic riverine sandbars vs cropland; treated strictly as noisy reference evidence. |

---

## 2. Live STAC Discovery Metadata Already Observed (Dhubri Approximate AOI)

Executed via `src/geoshiftnet/data/stac_client.py` (`search_stac_multispectral`, SSRF-allowlisted `https://earth-search.aws.element84.com/v1`, Sentinel-2 L2A COGs, native 10m bands `blue, green, red, nir, swir16, swir22, scl`; `thumbnail` & `visual` excluded) and saved in [experiment_results.json](file:///D:/orbinex-render-deploy/research/artifacts/experiment_results.json):

| STAC Item ID | Platform / Sensor | Acquisition UTC | Baseline | Cloud Cover (%) | Source Type |
|---|---|---|---|---|---|
| `S2A_46RBQ_20240329_0_L2A` | `sentinel-2a` / `msi` | `2024-03-29T04:36:59.024000Z` | `05.10` | `16.370000` | `real_stac` |
| `S2A_45RYK_20240319_0_L2A` | `sentinel-2a` / `msi` | `2024-03-19T04:41:28.347000Z` | `05.10` | `19.830000` | `real_stac` |
| `S2A_45RYJ_20240316_0_L2A` | `sentinel-2a` / `msi` | `2024-03-16T04:41:32.518000Z` | `05.10` | `4.952688` | `real_stac` |

*Boundary Note:* STAC discovery proves live metadata & COG accessibility, **not** labelled ground-truth accuracy. Local pilot boundary (`dhubri-assam`) remains marked `verified: false` (approximate bounding box).

---

## 3. Canonical 6-Class Taxonomy (`src/geoshiftnet/config.py`)

`0: Vegetation` | `1: Water` | `2: Built-up` | `3: Bare soil / sediment` | `4: Cropland` | `5: Wetland` (`-1: IGNORE_INDEX`).

---

## 4. Synthetic Test Fixtures (`synthetic_test_fixture`)

All quantitative training & ablation runs executed so far in [experiment_results.json](file:///D:/orbinex-render-deploy/research/artifacts/experiment_results.json) operate strictly on deterministic synthetic multi-domain 6-band spatiotemporal tiles (`[B, T, C, H, W]`, with injected cloud/nodata masks and synthetic regional spectral + covariate shift). Every validation outcome returned from these runs explicitly enforces `status="LIVE_DATA_NOT_VERIFIED"` (`passed: false`).
