# GeoShiftNet + PySpark Experimental & Benchmark Results

**Run Identifier:** `spark-gs-real-v1`  
**Artifact Source:** `.cache/geoshiftnet/lake/experiments/metrics/latest_spark_geoshift_result.json`  
**Hardware:** Windows local host (`12` CPUs, `cuda_available: false`, `device: cpu`, `torch 2.10.0+cpu`, `pyspark 3.5.5`, `master: local[2]`)  
**Dataset Provenance:** Real Sentinel-2 L2A multispectral scenes (`B02, B03, B04, B08, B11, B12`) paired with **ESA WorldCover 10m v100/v200** (`experimental_reference_worldcover` — ~74–77% global OA, **not** field-surveyed ground truth).

---

## 1. Spark SQL Spatial Registry & Tile Quality Summary

All `4` Sentinel-2 scene archives were ingested into `satellite_scene_registry.parquet` and validated across `256` non-overlapping `32x32` GeoTiles in `satellite_tile_manifest.parquet`:

| Region ID | Domain Role | Year | Total Tiles | Validated Ready | Mean Valid Fraction | Cloud / NoData Fraction | Mean NDVI |
|---|---|---:|---:|---:|---:|---:|---:|
| `bengaluru_peri_2021` | `source_domain` | 2021 | 64 | 64 | 0.9987 | 0.0013 | 0.6001 |
| `bengaluru_urban_2021` | `source_domain` | 2021 | 64 | 64 | 0.9948 | 0.0052 | 0.4590 |
| `dhubri_2020` | `temporal_comparison` | 2020 | 64 | 64 | 0.9955 | 0.0045 | 0.3756 |
| `dhubri_2021` | `ood_target_domain` | 2021 | 64 | 64 | 0.9538 | 0.0462 | 0.5222 |

* **Manifest Split Audit (`validate_manifest_and_splits`):** `72` train tiles / `40` val tiles / `16` in-domain test tiles (from `128` Bengaluru source tiles), `64` Dhubri 2021 OOD target tiles, `64` Dhubri 2020 temporal tiles.
* **Leakage Checks:** `spatial_leakage_violations: []`, `temporal_leakage_violations: []`.

---

## 2. Model Evaluation: Bengaluru (Source) → Dhubri 2021 (OOD Target)

Results below are 3-seed means ± sample standard deviation (`seeds = [42, 43, 44]`, `epochs = 8` for deep models; PySpark MLlib RF executed on seed `42` over `96,384` Spark-SQL-extracted pixels across `12` partitions):

| Model | Family | In-Domain OA | In-Domain Macro-F1 | OOD OA (Dhubri) | OOD Macro-F1 (Dhubri) | OOD ECE | Mean Train Time (s) |
|---|---|---:|---:|---:|---:|---:|---:|
| `Spark MLlib RF (seed 42)` | Distributed Spark MLlib | 0.7703 | 0.6505 | 0.2003 | 0.1353 | 0.4452 | 30.79 (fit) + 50.72 (ETL) |
| `random_forest` | Classical (sklearn) | 0.7671 ± 0.0036 | 0.6665 ± 0.0051 | 0.2239 ± 0.0467 | 0.1630 ± 0.0216 | 0.3811 | 35.04 |
| `xgboost` | Classical | **0.8009 ± 0.0013** | **0.6833 ± 0.0101** | 0.2614 ± 0.0125 | 0.1840 ± 0.0042 | 0.4504 | 8.71 |
| `lightgbm` | Classical | 0.7600 ± 0.0255 | 0.5903 ± 0.0479 | 0.2180 ± 0.0083 | 0.1611 ± 0.0099 | 0.6669 | 6.00 |
| `unet` | Deep Learning | 0.7562 ± 0.0253 | 0.5826 ± 0.0349 | 0.2080 ± 0.0194 | 0.1400 ± 0.0130 | 0.3965 | 6.07 |
| `siamese_unet` | Deep Learning | 0.7150 ± 0.0500 | 0.5414 ± 0.0389 | **0.3602 ± 0.1134** | **0.2220 ± 0.0448** | **0.1509** | 9.12 |
| `geoshiftnet_full_coral` | GeoShiftNet (CORAL) | 0.7385 ± 0.0054 | 0.5739 ± 0.0076 | 0.2343 ± 0.0193 | 0.1679 ± 0.0177 | 0.5072 | 52.56 |

### Per-Seed Detail (`geoshiftnet_full_coral`)
* **Seed 42:** In-OA `0.7353`, In-F1 `0.5665`, Out-OA `0.2122`, Out-F1 `0.1475`, Out-Selective-OA `0.2029` (Coverage `62.12%`)
* **Seed 43:** In-OA `0.7448`, In-F1 `0.5817`, Out-OA `0.2428`, Out-F1 `0.1767`, Out-Selective-OA `0.2452` (Coverage `60.62%`)
* **Seed 44:** In-OA `0.7355`, In-F1 `0.5734`, Out-OA `0.2480`, Out-F1 `0.1794`, Out-Selective-OA `0.2408` (Coverage `63.60%`)

---

## 3. Domain Shift Detection, Dual-Gate Selective Prediction & Validation Gate

GeoShiftNet is designed to surface unverified geographic transfer transparently rather than failing silently:

* **Spark SQL Feature PSI (Bengaluru Train vs. Dhubri OOD):** `B08_mean = 1.5965`, `NDBI = 0.7672`, `NDWI = 0.7471`, `MNDWI = 0.6460`, `B04_mean = 0.4653`, `NDVI = 0.4531`, `B11_mean = 0.3933`.
* **Latent Drift Analysis (`seed = 42`):** `severity = "SEVERE"`, `psi_max = 3.643251`, `psi_mean = 0.897574`, `mmd_score = 0.180249`, `aoa_out_of_domain_pct = 37.88%`.
* **Dual-Gate Breakdown on Dhubri 2021 (`calibrated temperature = 0.9136`, `uncertainty_threshold = 0.4934`, `aoa_threshold = 0.5`):**
  * Accepted (Passed Both Gates): `62.12%` (`40,712 / 65,536` valid pixels)
  * Abstained — Low Confidence (`Gate 1`): `26.96%`
  * Abstained — Geographic Shift (`Gate 2`): `2.31%`
  * Abstained — Insufficient Evidence (Both Gates Failed): `8.61%`
* **AURC Summary (`seed = 42`):** `applicability_only = 0.767901`, `dual_gate = 0.810784`, `uncertainty_only = 0.816100`.
* **Validation Gate Verdict:** **`GEOGRAPHIC_SHIFT_DETECTED` (`passed: false`)** — `in_domain_macro_f1 = 0.5665` dropped to `out_of_domain_macro_f1 = 0.1475` (`macro_f1_drop = 0.4190`), and bootstrap 95% CI across 64 OOD tiles (`100` samples) measured OA `[0.1588, 0.2327]` and Macro-F1 `[0.1009, 0.1517]`.

### Scientific Limitation & Failure Analysis
1. In-domain Bengaluru performance reaches `~0.74–0.80 OA`, whereas zero-target geographic transfer to rural floodplain Dhubri drops sharply (`0.21–0.36 OA` across all models, with `siamese_unet` showing highest cross-region OOD F1 at `0.2220` vs `geoshiftnet_full_coral` `0.1679`).
2. Selective dual-gate gating abstains `37.88%` of Dhubri pixels (`95%` confidence thresholds calibrated solely on Bengaluru validation tiles), yet `62.12%` of pixels still pass both gates while exhibiting `0.2029` selective accuracy vs `0.2122` unconditional — demonstrating that Euclidean feature-space AOA + MC-dropout entropy on Bengaluru representations remains overconfident on Dhubri cropland (`26,506` cropland pixels predicted as Vegetation on all pixels; `15,162` on accepted pixels).
3. Local fine-tuning with local Brahmaputra floodplain reference samples is required before operational deployment.

---

## 4. Geodesic Area & Dual-Gate Temporal Change (Dhubri 2020 → 2021)

* **AOI Bounding Box:** `[89.90, 25.96, 89.97, 26.03]` (EPSG:4326)
* **True WGS-84 Geodesic Area (`pyproj.Geod`):** **`54.3523 km²`** (`0.000829 km²/pixel` across `256 x 256` pixels)
* **Valid Observation Overlap:** `100.0%`
* **Dual-Gate Reliability Breakdown (`2020 -> 2021`):**
  * `accepted_transition_or_stable_pct`: `43.83%`
  * `low_confidence_abstained_pct`: `53.35%`
  * `geographic_shifted_abstained_pct`: `2.82%`
* **Accepted Class Transitions:** `18.88%` of accepted overlap (`4.4976 km²`), led by `Built-up -> Vegetation` (`3,945` px / `3.2718 km²`, `13.73%`) and `Built-up -> Water` (`1,187` px / `0.9844 km²`, `4.13%`). As noted in the transition metadata, these shifts reflect spectral/hydrological bias under zero-target transfer from urban Bengaluru rather than confirmed physical demolition or construction.
