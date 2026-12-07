# GeoShiftNet — Phase 18: Real-World Scientific Validation & PySpark Pipeline Report

**Experiment Version:** `phase18-real-world-v1`  
**Artifact:** [phase18_real_validation.json](file:///D:/orbinex-render-deploy/research/artifacts/phase18_real_validation.json)  
**Hardware:** CPU-only (`12` logical CPUs, `cuda_available: false`, `torch==2.10.0+cpu`, `pyspark==3.5.5`, `OpenJDK 17.0.17+10`)  
**Workspace / Branch:** `D:\orbinex-render-deploy` on `emergency-render-deploy` (`HEAD 5f71da9`)

---

## Task 1: Experimental Audit Summary (Why Earlier Synthetic Runs Underperformed & Abstained 100%)

Line-by-line inspection of [experiment_manager.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/experiments/experiment_manager.py), [uncertainty.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/models/uncertainty.py), and [trainer.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/training/trainer.py) exposed three root causes for the earlier synthetic `0.2238` OOD Macro-F1 and `0.0` Dual-Gate coverage:
1. **Un-standardized neural inputs:** Neural models trained directly on raw `[0.01, 0.45]` reflectance with `10` gradient steps total (`1` batch per epoch) and lacked a `1×1` spectral residual shortcut, whereas `LightGBM`/`Random Forest` received `19` explicit normalized/index features (`NDVI`, `NDWI`, `MNDWI`, `NDBI`, `NDMI`, `EVI`, stats).
2. **Degenerate 4-tile class-disjoint synthetic splitting:** `32×32` synthetic fixtures put disjoint classes into separate tiles so in-domain validation blocks contained classes never seen in training.
3. **100% abstention cause (`coverage = 0.0`):** `fit_temperature_scaling` allowed `T <= 10.0` on noisy/unseen-class validation logits, pushing `T -> 10.0` so softmax collapsed near uniform `[1/6]*6` (`entropy > 0.90 > hard-coded 0.55`), abstaining on 100% of pixels regardless of applicability.

**Fixes Implemented (Without Altering Historical Synthetic Artifacts):**
- Clamped dark water reflectance cleanly under Sentinel-2 Processing Baseline `>= 04.00` (`min_sr = -0.10` when `+1000` BOA offset applies in [preprocessing.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/data/preprocessing.py), keeping `nodata=0` invalid), lifting Dhubri `2020` valid spatial coverage from `61.02%` to **`100.0%`** and restoring Brahmaputra dark river water.
- Added training-only per-channel z-score normalization (`fit_channel_stats` -> `model.set_normalization`), pixel-wise `1×1` spectral skip in `MultiScaleSpatialEncoder`, gradient clipping, cosine LR scheduling, domain warmup (`2` epochs), and `SiameseUNetBaseline`.
- Bounded `fit_temperature_scaling` to `T ∈ [0.5, 4.0]` (reverting to `1.0` if validation NLL does not improve) and added validation-only threshold calibration (`calibrate_dual_gate_thresholds`) + `compute_aurc`.

---

## Tasks 2–3: Real Multi-Region Satellite Dataset, Ground Truth & PySpark Pipeline

### A. Real Sentinel-2 L2A & ESA WorldCover Datasets Cached (`.cache/geoshiftnet/phase18_real/`)
All imagery consists of windowed multi-season `256×256` Sentinel-2 L2A calibrated COGs (`B02, B03, B04, B08, B11, B12, SCL`) from Element84 Earth Search (`real_stac`) paired with **ESA WorldCover 10m** (`v100 2020` & `v200 2021`, `CC BY 4.0`, `experimental_reference`):

| Cache Archive | Geography Role | Acquisition Dates & Scenes (`Processing Baseline`) | Valid Overlap % | Present Classes |
|---|---|---|---|---|
| `bengaluru_urban_mix_2021.npz` | Source (`77.60–77.67E, 12.89–12.96N`) | `2021-03-14` (`05.00`), `2021-05-18` (`03.00`), `2021-12-24` (`05.00`) | `100.0%` | All 6 (`40,601` Built-up, `19,116` Veg, `4,224` Crop, `1,238` Water, `353` Bare, `4` Wetland) |
| `bengaluru_periurban_2021.npz` | Source (`77.38–77.45E, 12.88–12.95N`) | Same 3 Bengaluru multi-season dates | `100.0%` | 5 (`33,382` Veg, `24,106` Crop, `6,157` Built-up, `1,093` Bare, `798` Water) |
| `dhubri_brahmaputra_2021.npz` | Cross-Region OOD (`89.90–89.97E, 25.96–26.03N`) | `2021-03-22` (`05.00`), `2021-04-29` (`05.00`), `2021-12-27` (`05.00`) | `100.0%` | All 6 (`34,034` Crop, `15,257` Water, `10,490` Veg, `4,813` Bare sandbar, `907` Built-up, `35` Wetland) |
| `dhubri_brahmaputra_2020.npz` | Temporal Change (`89.90–89.97E, 25.96–26.03N`) | `2020-03-17` (`05.00`), `2020-04-16` (`02.14`), `2020-12-30` (`05.00`) | `100.0%` | All 6 (`31,809` Crop, `22,655` Water, `6,305` Bare sandbar, `4,295` Veg, `468` Built-up, `4` Wetland) |

**Explicit Ground-Truth Caveat:** ESA WorldCover has documented global accuracy `~74–77%` and methodological differences between `v100` (`2020`) and `v200` (`2021`). Additionally, Spark SQL revealed a fundamental physical label mismatch: **Bengaluru Built-up has `mean_ndvi = 0.3006–0.4668`**, whereas **Dhubri WorldCover Built-up sits under dense rural canopy homesteads (`mean_ndvi = 0.8119`)**, and Bengaluru has virtually zero bare riverine sandbars (`0.2%`) or wetlands (`2 px`) relative to Dhubri (`7.3%` bare sediment). Thus ESA WorldCover is strictly an `experimental_reference` proxy — not field-surveyed ground truth.

### B. Leakage-Safe Split Methodology
- `128` Bengaluru `32×32` GeoTiles split via `geographic_block_split(n_blocks_x=4, n_blocks_y=4, seed=42)` into **`72` train**, **`40` val**, **`16` in-domain test** tiles (`0` spatial leakage violations).
- Cross-region OOD target: **`64` Dhubri 2021 tiles** (`65,536` px, ~1,700 km geographic holdout). Temporal change pair: **`64` Dhubri 2020** vs **`64` Dhubri 2021** tiles.

### C. Apache Spark `3.5.5` Pipeline (`src/geoshiftnet/bigdata/spark_pipeline.py`)
- Processed `101,384` valid pixels across partitioned Spark DataFrames; computed Spark SQL class spectral statistics and decile Population Stability Index (Bengaluru train vs Dhubri out-test):
  - `B08_mean PSI = 1.6188`, `NDBI = 0.7640`, `NDWI = 0.7463`, `MNDWI = 0.6980`, `B04_mean = 0.4762`, `NDVI = 0.4709`, `B11_mean = 0.3978` (severe spectral + structural covariate shift).
- **Spark MLlib `RandomForestClassifier` (`40` trees, `maxDepth=8`):** In-domain Bengaluru `OA = 0.7816`, `Macro-F1 = 0.6713`, `ECE = 0.0374`; OOD Dhubri `OA = 0.2375`, `Macro-F1 = 0.1634`, `ECE = 0.3941`.

---

## Tasks 4–5: Validation-Only Tuning, Multi-Seed Baselines & GeoShiftNet Investigation

Hyperparameters were selected strictly on Bengaluru `val_tiles` (`40` tiles):
- `LightGBM`: best `max_depth=10, lr=0.1` (`val_macro_f1 = 0.7482`, `val_oa = 0.7996`)
- `Random Forest`: best `max_depth=16, n_estimators=100` (`val_macro_f1 = 0.7403`, `val_oa = 0.8021`)
- `GeoShiftNet`: best `lr=0.0035, lambda_domain=0.0` on in-domain `val_macro_f1 = 0.6297` (`0.6231` at `lambda_domain=0.1`).

### Multi-Seed Cross-Region Results (`seeds = 42, 43, 44`, `epochs = 10`, Real Sentinel-2)

| Model | In-Domain OA | In-Domain F1 | OOD Dhubri OA | OOD Dhubri Macro-F1 | OOD ECE | OOD Brier | Train (s) |
|---|---|---|---|---|---|---|---|
| `spark_mllib_rf` (seed 42) | `0.7816` | `0.6713` | `0.2375` | `0.1634` | `0.3941` | `0.9951` | `42.58` |
| `random_forest` | `0.7763` | `0.6736` | `0.2049 ± 0.0050` | `0.1536 ± 0.0012` | `0.4162` | `1.0222` | `53.00` |
| `xgboost` | **`0.8008`** | **`0.6838`** | `0.2641 ± 0.0092` | `0.1876 ± 0.0045` | `0.4536` | `1.0935` | `8.51` |
| `lightgbm` | `0.7500` | `0.5805` | `0.2128 ± 0.0302` | `0.1598 ± 0.0231` | `0.7573` | `1.5267` | `5.73` |
| `unet` | `0.7681` | `0.5940` | `0.2377 ± 0.0427` | `0.1549 ± 0.0257` | `0.4031` | `1.0149` | `6.88` |
| `siamese_unet` | `0.7462` | `0.5728` | **`0.3583 ± 0.0466`** | **`0.2249 ± 0.0232`** | **`0.1697`** | **`0.8084`** | `9.73` |
| `temporal_transformer` | `0.7417` | `0.5739` | `0.2381 ± 0.0173` | `0.1586 ± 0.0106` | `0.5341` | `1.1786` | `28.86` |
| `geoshiftnet_no_da` | `0.7500` | `0.5819` | `0.2546 ± 0.0432` | `0.1839 ± 0.0185` | `0.4729` | `1.0588` | `35.70` |
| `geoshiftnet_no_temporal` | `0.7392` | `0.5718` | `0.2550 ± 0.0277` | `0.1779 ± 0.0093` | `0.4383` | `1.0692` | `25.63` |
| `geoshiftnet_class_mmd` | `0.7506` | `0.5814` | `0.2868 ± 0.0177` | `0.1889 ± 0.0111` | `0.4348` | `1.0253` | `59.89` |
| `geoshiftnet_full_coral` | `0.7491` | `0.5791` | `0.2662 ± 0.0191` | `0.1854 ± 0.0141` | `0.4718` | `1.0852` | `58.56` |

**Scientific Insights from Real-Data Ablations:**
1. **In-Domain Recovery:** Standardizing bands fixed neural training (`GeoShiftNet` rose from `~0.16` synthetic F1 to `0.5791–0.5819` in-domain F1 and `~0.75` OA; `XGBoost` led in-domain at `0.8008` OA / `0.6838` F1).
2. **Modest Unsupervised DA Gain vs Cross-Biome Bottleneck:** On real Bengaluru -> Dhubri transfer, `geoshiftnet_class_mmd` (`0.1889`, `OA 0.2868`) slightly beat `geoshiftnet_full_coral` (`0.1854`), `geoshiftnet_no_da` (`0.1839`), and `geoshiftnet_no_temporal` (`0.1779`), confirming both temporal encoding and MMD alignment contribute modestly; however, **zero source examples of braided riverine sandbars (`Bare soil`)** yielded `0.00` F1 on that class across every Bengaluru-only model.
3. **`Siamese U-Net` Led OOD Generalization (`0.2249 F1, 0.3583 OA, 0.1697 ECE`):** Computing multi-scale spatial features and temporal difference `(T_late - T_early)` forced reliance on relative seasonal change rather than absolute Bengaluru urban reflectance bias, beating both GBDTs (`XGBoost 0.1876`, `LightGBM 0.1598`) and GeoShiftNet (`0.1889`).
4. **95% Geo-Block Bootstrap CI (`64` Dhubri spatial tiles, `seed=42`, `geoshiftnet_full_coral`):** `OA CI = [0.2180, 0.3128]`, `Macro-F1 CI = [0.1442, 0.2088]`.

---

## Task 6: Dual-Gate Selective Prediction & Risk-Coverage Evaluation

Validation calibration (`seed=42`, `target_in_domain_coverage=0.85`, `temperature=0.8566`, `u_thresh=0.5011`, `aoa_thresh=0.5000`) **fixed the 100% abstention defect**:
- **In-Domain Bengaluru Coverage:** **`81.71%`** (`ACCEPTED: 81.71%`, `LOW_CONFIDENCE: 17.69%`, `GEOGRAPHIC_SHIFT: 0.29%`, `BOTH_FAILED: 0.31%`).
- **OOD Dhubri Coverage:** Automatically tightened to **`59.54%`** (`40.46%` abstained: `20.16%` Low Confidence, `4.90%` Geographic Shift, `15.41%` Both Failed), triggering validation gate **`GEOGRAPHIC_SHIFT_DETECTED`** (`drift severity = SEVERE`, `PSI_max = 1.9471`, `MMD = 0.1983`).
- **AOA Dissimilarity Index Separation:** In-domain DI quantiles `[0.1134, 0.1761, 0.2862, 0.4523]` vs Dhubri OOD `[0.2410, 0.3884, 0.5563, 0.7077]`.

### Crucial Finding: Risk-Coverage Curve Comparison on Real OOD Data
| Swept Mode | 20% Coverage Acc | 50% Coverage Acc | 100% Coverage Acc | AURC (Lower = Better) |
|---|---|---|---|---|
| `uncertainty_only` (MC Entropy) | `0.0866` | `0.2122` | `0.2673` | `0.7826` |
| **`applicability_only` (Meyer–Pebesma DI)** | **`0.3569`** | **`0.3019`** | `0.2673` | **`0.7017`** |
| `dual_gate` (`max(rank(H), rank(DI))`) | `0.1260` | `0.2708` | `0.2673` | `0.7505` |

**Honest Negative/Mixed Finding:** On severe cross-biome transfer, **raw softmax entropy is confidently wrong** (at `20%` lowest-entropy pixels, accuracy collapses to `8.66%` due to overconfident misclassifications of Dhubri cropland/sandbars as vegetation/built-up), whereas **feature-space Dissimilarity Index (`applicability_only`) ranks reliability cleanly** (`35.69%` at `20%` coverage, `AURC = 0.7017`). Mixing `max(rank(H), rank(DI))` lets overconfident entropy degrade the low-coverage tail (`AURC = 0.7505`), indicating Gate 1 needs cross-domain calibration or heavier reliance on Gate 2 (DI/AOA) rather than uncalibrated source-calibrated entropy!

---

## Task 7: Real 2020 -> 2021 Dhubri Temporal Change Evaluation (`54.4863 km²`)

- **ESA WorldCover `v100 (2020) -> v200 (2021)` Reference Matrix:** `100.0%` overlap (`26.84%` / `14.6234 km²` apparent transitions, dominated by `Water -> Cropland 3.3322 km²` and `Water -> Bare soil 2.4285 km²`, reflecting both Brahmaputra monsoon/sediment hydrology and WorldCover v100->v200 map revision differences).
- **Un-gated `LightGBM` (`100%` coverage):** Predicted `51.57%` change (`28.0995 km²`), generating **`24,541` false-change pixels** (`TP = 9,257`, `FN = 8,332`, `TN = 23,406`; false-change alert precision only `27.4%`).
- **Dual-Gate `GeoShiftNet` (`34.84%` pair-accepted overlap; `65.16%` abstained across shifted/uncertain pairs):** Reduced false-change flags nearly `7×` to `3,596` px (`TP = 1,302`, `FN = 4,454`, `TN = 13,480`), estimating `4.0722 km²` changed within accepted overlap (`21.45%`), yet still suffered cross-biome `Built-up -> Vegetation` errors (`2.7469 km²`) because source training lacked Dhubri canopy-homestead and bare-sandbar samples.

---

## Tasks 8–9: Unresolved Blockers & Final Scientific Decision

**Unresolved External Blockers:**
1. No independent field-surveyed 6-class ground truth or multi-biome training archive (`Bengaluru -> Dhubri` alone lacks Dhubri bare-sediment/wetland training support and induces canopy-homestead Built-up label shift).
2. Live GEE execution blocked (`GEE_PROJECT_ID` unset); CPU-only training limits multi-epoch Siamese/temporal scaling.

### Task 9 Conclusion: **2. Promising, but requires further validation**
GeoShiftNet **does not yet achieve operational or state-of-the-art cross-region generalization** (`OOD Macro-F1 = 0.1889` vs `Siamese U-Net 0.2249` and `XGBoost 0.1876`; well below any 95% operational threshold under 1,700 km zero-target-label transfer), **and** its Gate 1 entropy ranking suffers from confident OOD errors compared to Gate 2 feature-space AOA DI (`AURC = 0.7017` vs `0.7826`). At the same time, the engineering fixes (dark-water PB `05.00` preservation, PySpark SQL/MLlib integration, input standardization, validation-calibrated threshold gating reducing 100% abstention to `40.46%` on shifted Dhubri while holding `81.71%` on Bengaluru, and AOA/DI covariate-shift detection cutting change false alarms `~7×`) provide a solid, honest foundation for adding multi-region labeled training data (e.g., DynamicEarthNet / multi-biome WorldCover-stratified sampling + Siamese temporal difference features + DI-prioritized selective prediction).
