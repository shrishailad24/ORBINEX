# GeoShiftNet — Final Scientific & ML Methodology Audit

**Primary Benchmark:** `spark-gs-real-v1` (`latest_spark_geoshift_result.json`)  
**Audited Modules:** `src/geoshiftnet/models/*.py`, `src/geoshiftnet/training/{losses.py,trainer.py}`, `src/geoshiftnet/evaluation/metrics.py`, `src/geoshiftnet/change/transition_matrix.py`, `src/geoshiftnet/data/splits.py`

---

## 1. Zero-Leakage & Split Separation Verification

1. **Spatial Block & Cross-Region Isolation (`splits.py`, `split_validation`):**
   - Source domain (`bengaluru_peri_2021` + `bengaluru_urban_2021`, `128` tiles): partitioned cleanly into `72` train tiles, `40` validation tiles, and `16` in-domain test tiles.
   - Out-of-distribution (OOD) target test (`dhubri_2021`, `64` tiles) and temporal comparison baseline (`dhubri_2020`, `64` tiles) share zero spatial overlap with Bengaluru.
   - Verified `spatial_leakage_violations: []` and `temporal_leakage_violations: []`.
2. **Preprocessing Statistics (`trainer.py` lines 85–86):** `fit_channel_stats` computes per-channel mean/std exclusively from `train_tiles`; validation and test sets are strictly transformed.
3. **Post-Hoc Calibration (`trainer.py` lines 289–318):**
   - `fit_temperature_scaling` fits scalar `T` strictly on `val_tiles` logits/labels.
   - `GeoApplicabilityEstimator.fit(train_embeddings, val_embeddings)` computes standardized Mahalanobis/Euclidean Dissimilarity Index (`DI`) and reference validation threshold on source/val embeddings only.
   - `calibrate_dual_gate_thresholds` optimizes `(T, u_th, aoa_th)` strictly on `val_tiles`. **Zero test-set label leakage exists.**
4. **Unsupervised Domain Adaptation Boundary:** `train_geoshiftnet` receives `target_unlabeled_tiles` (`dhubri_2021` spectral/temporal tensors without ESA WorldCover labels) solely for unsupervised `ClassConditionalDomainAdapter` CORAL/MMD alignment at confidence threshold `>= 0.70` (`domain_adapter.py` line 52). No target labels are exposed during training.
5. **Reference Product Limitation (`reference_label_disclaimer`):** ESA WorldCover 10m v100/v200 (CC BY 4.0, ~74–77% global overall accuracy) serves strictly as an `experimental_reference` benchmark, not independent field-surveyed ground truth.

---

## 2. Statistical Evaluation & Uncertainty-Aware Change Math

- **Spatial Block Bootstrap (`metrics.py` lines 176–222):** `geo_block_bootstrap_ci` resamples independent `32×32`-pixel spatial tiles (`bootstrap_units = 64`, `n_boot = 100`) rather than pixel-level i.i.d. resampling, preserving within-tile spatial autocorrelation when reporting 95% confidence intervals (OOD OA `[0.1588, 0.2327]`, Macro-F1 `[0.1009, 0.1517]`).
- **Strictly Gated Change Matrix (`transition_matrix.py` lines 31–115):** `compute_uncertainty_aware_change` requires `both_valid & (before_gate_status == GATE_ACCEPTED) & (after_gate_status == GATE_ACCEPTED)` (`43.83%` of pixels on `spark-gs-real-v1` seed 42). Abstained pixels (`53.35%` low confidence, `2.82%` geographic shift) are excluded from the stable/changed area accounting (`changed_accepted_pct = 18.88%`, `4.4976 km²` under WGS-84 geodesic pixel area `0.000829 km²/px` across `54.3523 km²` total Dhubri AOI).

---

## 3. Primary Empirical Findings & Honest Diagnosis of Failure Modes

### 3.1 Quantitative Model Comparison (`spark-gs-real-v1`, 3 seeds `[42, 43, 44]`)

| Model | Family | In-Domain OA | In-Domain Macro-F1 | OOD OA (Dhubri 2021) | OOD Macro-F1 | OOD ECE |
|---|---|---:|---:|---:|---:|---:|
| **XGBoost** | Classical | `0.8009 ± 0.0013` | `0.6833 ± 0.0101` | `0.2614 ± 0.0125` | `0.1840 ± 0.0042` | `0.4504` |
| **Random Forest (sklearn)** | Classical | `0.7671 ± 0.0036` | `0.6665 ± 0.0051` | `0.2239 ± 0.0467` | `0.1630 ± 0.0216` | `0.3811` |
| **LightGBM** | Classical | `0.7600 ± 0.0255` | `—` | `0.2180 ± 0.0083` | `0.1611 ± 0.0099` | `0.6669` |
| **Spark MLlib RF** (seed 42) | Distributed Classical | `0.7703` | `0.6505` | `0.2003` | `0.1353` | `0.4452` |
| **U-Net** | Deep Learning | `0.7562 ± 0.0253` | `—` | `0.2080 ± 0.0194` | `0.1400 ± 0.0130` | `0.3965` |
| **Siamese U-Net** | Deep Learning | `0.7150 ± 0.0500` | `0.5414 ± 0.0389` | **`0.3602 ± 0.1134`** | **`0.2220 ± 0.0448`** | **`0.1509`** |
| **GeoShiftNet (CORAL)** | Hybrid (Proposed) | `0.7385 ± 0.0054` | `0.5739 ± 0.0076` | `0.2343 ± 0.0193` | `0.1679 ± 0.0177` | `0.5072` |

### 3.2 Two Genuine Scientific Findings (Zero Fabrication)
1. **Severe Biome Shift Induces Class-Conditional Negative Transfer:**
   - Spark SQL analytics and latent drift prove an extreme biome shift between urban Bengaluru and the rural Brahmaputra floodplain in Dhubri 2021 (`PSI_max = 3.643251`, `PSI_mean = 0.897574`, `MMD = 0.180249`, `37.88%` pixels flagged out-of-AOA; Spark band/index PSIs: `B08_mean = 1.5965`, `NDBI = 0.7672`, `NDWI = 0.7471`, `MNDWI = 0.6460`).
   - Dhubri 2021 test support is dominated by `Cropland (34,034 px)` and `Water (15,257 px)` with only `907 Built-up px`. On seed 42, GeoShiftNet misclassifies `26,506` Cropland pixels as `Vegetation` and `10,546` Water pixels as `Built-up`. High-confidence pseudo-labels (`>= 0.70`) reinforce these wrong class correspondences during CORAL alignment, causing `GeoShiftNet (CORAL)` (`0.1679 ± 0.0177` OOD Macro-F1) to trail unadapted `Siamese U-Net` (`0.2220 ± 0.0448`) and `XGBoost` (`0.1840 ± 0.0042`).
2. **In-Domain Temperature Scaling Causes OOD Overconfidence & Hurts Selective Lift:**
   - Calibrating solely on Bengaluru validation yields sharpening temperature `T = 0.9136 < 1`, entropy threshold `u = 0.4934`, and `AOA = 0.5`.
   - Under Bengaluru->Dhubri transfer (seed 42), the validation gate accurately fails (`status: "GEOGRAPHIC_SHIFT_DETECTED"`, `passed: false`), abstaining on `37.88%` of OOD pixels (`62.12%` coverage vs `83.51%` in-domain).
   - However, because `T < 1` sharpens wrong predictions on high-confidence shifted classes (Water-as-Built-up, Cropland-as-Vegetation), Dual-Gate selective OA (`0.2029`, ECE `0.6523`) is slightly **worse** than unconditional OOD OA (`0.2122`), with `AURC(applicability) = 0.767901 < AURC(dual_gate) = 0.810784 < AURC(uncertainty) = 0.816100`. Thus, covariate AOA ranking (`DI`) outperforms source-calibrated entropy under extreme domain shift, demonstrating a falsifiable boundary condition of single-domain temperature scaling.
