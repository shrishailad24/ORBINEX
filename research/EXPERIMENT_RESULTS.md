# GeoShiftNet — Verified Experimental Results & Scientific Findings

**Artifact Source:** [experiment_results.json](file:///D:/orbinex-render-deploy/research/artifacts/experiment_results.json)  
**Data Regime:** `synthetic_test_fixture` (6-band multi-temporal shifted multi-region tiles; geographic block holdout)  
**Hardware:** CPU-only (`12` logical CPUs, `cuda_available: false`, `torch 2.10.0+cpu`)  
**Validation Gate Status:** **`LIVE_DATA_NOT_VERIFIED`** (`passed: false` — no real 6-class reference labels evaluated yet)

---

## 1. Multi-Seed Baseline & Ablation Benchmark (`seeds = 42, 43, 44`, `epochs = 10`)

Every model was trained and evaluated under identical spatially disjoint geographic splits:

| Model / Variant | In-Domain Macro F1 (mean ± std) | Out-of-Domain Macro F1 (mean ± std) | Out-of-Domain ECE (mean ± std) | Mean Train Time (s) |
|---|---|---|---|---|
| `random_forest` | `0.1667 ± 0.2887` | `0.4018 ± 0.1045` | `0.3454 ± 0.0847` | `0.4189` |
| `xgboost` | `0.1667 ± 0.2887` | `0.3494 ± 0.1056` | `0.4576 ± 0.0469` | `0.5775` |
| `lightgbm` | `0.1667 ± 0.2887` | **`0.4130 ± 0.1067`** | `0.4222 ± 0.1488` | `0.2473` |
| `unet` | `0.1214 ± 0.2103` | `0.1483 ± 0.1533` | `0.1537 ± 0.1101` | `0.5926` |
| `temporal_transformer` | `0.0000 ± 0.0000` | `0.2575 ± 0.0931` | `0.3520 ± 0.0998` | `0.3299` |
| `geoshiftnet_no_da` | `0.1111 ± 0.1924` | `0.2538 ± 0.1662` | `0.1785 ± 0.1420` | `0.7287` |
| `geoshiftnet_full_coral` | `0.1667 ± 0.2887` | `0.2238 ± 0.1113` | **`0.1423 ± 0.1093`** | `1.1696` |
| `geoshiftnet_no_temporal` | `0.1811 ± 0.2646` | `0.2873 ± 0.0811` | `0.2242 ± 0.0943` | `0.9625` |

### Honest Assessment of Negative & Mixed Results (Hypotheses H1–H6)
- **Raw OOD Macro-F1 (H1/H3 — Mixed/Negative under tiny-tile 10-epoch CPU regime):** Tree ensembles trained on per-pixel spectral+index features (`lightgbm` `0.4130`, `random_forest` `0.4018`) substantially outperformed all short-schedule 3-tile neural models (`geoshiftnet_full_coral` `0.2238`, `unet` `0.1483`) on raw un-abstained F1. With very small spatial training blocks (`3` training tiles, `10` epochs), gradient-based spatial/temporal models underfit compared to GBDTs.
- **Calibration Superiority (H4 — Positive):** `geoshiftnet_full_coral` achieved the **lowest Out-of-Domain Expected Calibration Error (`0.1423`)** of all 8 models — nearly **3× better calibrated** than `lightgbm` (`0.4222`) and `xgboost` (`0.4576`), avoiding silent overconfidence under regional shift.

---

## 2. Detailed Single-Seed Diagnostic Run (`seed = 42`, `geoshiftnet_full_coral`)

- **Out-of-Domain Un-abstained Metrics:** `overall_accuracy = 0.2217`, `macro_f1 = 0.0956`, `ece = 0.016147`, `brier_score = 0.823162`
- **Drift Detector Summary:** `severity = "SEVERE"`, `psi_max = 4.682338`, `mmd_score = 0.110423`, `aoa_out_of_domain_pct = 100.0%`
- **Default Fixed-Threshold Dual Gate (`uncertainty_threshold = 0.55`, `aoa_quantile = 0.95`):** `out_domain_coverage_rate = 0.0` (100% abstention — AOA + entropy correctly recognized that the entire severely shifted target domain fell outside training applicability).
- **Risk-Coverage Curve Comparison (H4/H5 — Strong Mechanistic Gain):** At matched **`coverage = 0.2012`** (top ~20% lowest-risk pixels ranked by score quantile):
  - **Entropy Only (`uncertainty_only`):** `selective_accuracy = 0.0683` (`risk = 0.9317`)
  - **Dual Gate (`dual_gate` — Uncertainty + AOA DI):** `selective_accuracy = 0.5728` (`risk = 0.4272`) — a **+50.45 percentage-point improvement** over predictive entropy alone under covariate shift.

---

## 3. Limited-Label Learning Curve & Threshold Sensitivity (`seed = 42`, Synthetic)

- **Limited-Label Curve (`labelled_pixels / 512` -> `out_macro_f1`):**
  - `25% (128 px)`: `RF = 0.3424`, `GeoShiftNet = 0.1266` (`coverage = 0.0`)
  - `50% (256 px)`: `RF = 0.3480`, `GeoShiftNet = 0.0474` (`coverage = 0.0`)
  - `100% (512 px)`: `RF = 0.3282`, `GeoShiftNet = 0.1222` (`coverage = 0.0`)
- **Dual-Gate Fixed-Threshold Sensitivity Sweep (`uncertainty ∈ {0.45, 0.65}`, `aoa_quantile ∈ {0.85, 0.95}`):**
  - Computed `aoa_di_threshold` = `0.8292` (q=0.85) and `0.9092` (q=0.95); under severe synthetic shift (`psi_max=4.68`), all four grid combinations cleanly maintained `coverage_rate = 0.0` (`abstention_rate = 1.0`), demonstrating fail-closed refusal to extrapolate.

---

## 4. Uncertainty-Aware Land-Cover Transition Demonstration (`aoi_area_km2 = 398.34`)

From `change_sample.change`:
- `valid_overlap_pct`: `95.31%` (`4.69%` cloud/invalid masked)
- `accepted_overlap_pct`: `89.06%` (`6.25%` abstained due to geographic shift; `0.0%` low-confidence abstained)
- `changed_accepted_pct`: `3.51%` -> **`changed_accepted_km2 = 12.4481 km²`** (`pixel_area_km2 = 0.389004`)
- Never treats masked or shifted pixels as "unchanged".
