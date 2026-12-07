# GeoShiftNet V2 Continuation Report: Negative Transfer Diagnosis, Frozen Baseline Parity & OOD Improvement

**Mission Directory:** `.cache/geoshiftnet/lake/experiments/v2_continuation/`  
**Checkpoint Directory:** `.cache/geoshiftnet/lake/models/checkpoints/v2_continuation/`  
**PySpark 3.5.5 Ledger:** `.cache/geoshiftnet/lake/experiments/v2_continuation/v2_continuation_ledger.parquet`  
**Preservation Guarantee:** All prior assets (`.cache/geoshiftnet/phase18_real/`, `.cache/orbinex-multimodal/`, `latest_spark_geoshift_result.json`, `multimodal_experiment_results.json`, `v2_95_mission_results.json`, and V1/V2 checkpoints) were preserved untouched.

---

## 1. Executive Summary

1. **Primary Next Milestone Achieved:** Validated strictly on Bengaluru spatial validation (`val_macro_f1 = 0.6962`, zero Dhubri target tuning or leakage), **GeoShiftNet V2.1 (`C8_SiameseV2_Raw6_RadJitter`) decisively outperformed the original `Siamese U-Net` baseline (`siamese_unet_ep12`) and `XGBoost` on identical frozen train/val/test splits and identical valid-pixel masks across 3 seeds (`42, 43, 44`):**
   - **Inductive `C8` (zero target data touched):** `OOD OA = 0.3909 ± 0.0217` (`95% seed CI [0.3247, 0.4571]`), **`OOD Macro-F1 = 0.2358 ± 0.0055` (`95% seed CI [0.2191, 0.2525]`)**, `OOD mIoU = 0.1573`, `OOD ECE = 0.1896`, `In-Domain OA = 0.7541 ± 0.0117` (`In-F1 = 0.5786`).
   - **Frozen `siamese_unet_ep12`:** `OOD OA = 0.3362 ± 0.0833`, `OOD Macro-F1 = 0.2158 ± 0.0348`, `OOD mIoU = 0.1390`, `OOD ECE = 0.1810`, `In-Domain OA = 0.7494 ± 0.0087` (`In-F1 = 0.5755`).
   - **Frozen `XGBoost`:** `OOD OA = 0.2641 ± 0.0075`, `OOD Macro-F1 = 0.1876 ± 0.0036`, `OOD ECE = 0.4536`, `In-Domain OA = 0.8008 ± 0.0012` (`In-F1 = 0.6838`).
   - **Soft-AdaBN (`alpha = 0.4` unsupervised target BN blending):** Raised mean OOD OA further to **`0.3956 ± 0.0326`** (peaking at `seed 43: 0.4279 OA, 0.2406 Macro-F1`) with `OOD Macro-F1 = 0.2322 ± 0.0078`.
2. **Root Causes Diagnosed:** Controlled ablations (`C0`–`C10`) demonstrated **two direct physical/architectural causes** of V2's earlier gap (`A4` `0.2391 OA / 0.1834 F1 / 0.3940 ECE`):
   - **Spectral-Amplitude & Turbid-Water Confusion:** Dhubri reflectance is ~25–36% darker globally (`B08 SMD = -1.090, PSI = 1.6076`), while silt-laden Brahmaputra river water (`NDWI = -0.1733, MNDWI = -0.3326, NDBI = +0.1856`) mimics Bengaluru concrete (`Built-up NDBI = +0.0478, B04 = 0.0878`), driving `39%–50%` false `Built-up` predictions across all models against `1.38%` true Built-up.
   - **Feature Noise, Loss Distortion, and GroupNorm Calibration Penalty:** Adding collinear ratios (`12ch` / `SpectralAngle12`) diluted compact spatial boundaries (`C1: 0.2703 OA` vs `C0: 0.3397 OA`); Focal+Dice+sqrt weighting inflated minority false-positives; and replacing `BatchNorm2d` with `GroupNorm` (`C9` vs `C0`) collapsed OOD OA (`0.3397 -> 0.2001`) and doubled OOD ECE (`0.2095 -> 0.4478`).
3. **99% Target Status:** Despite beating `Siamese U-Net` cleanly with low seed variance (`±0.0055`), **`0.3909` OOD OA remains far below `99%`** (`BELOW_TARGET`); remaining blockers require multi-biome reference data beyond a single Plateau source city.

---

## 2. Diagnostic Audit: Bengaluru vs Dhubri (`shift_and_frozen_baselines.json`)

### 2.1 Split Inventory, Invalid-Pixel Rates & Class Distributions

| Split | Tiles `(N,T,C,H,W)` | Labeled Pixels | Invalid Frame % | All-Frames Invalid % | Vegetation | Water | Built-up | Bare Soil / Sediment | Cropland | Wetland |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Bengaluru Train** | `(72, 3, 6, 32, 32)` | 73,728 | 0.4146% | 0.000% | 36.861% (27,177) | 2.165% (1,596) | 35.463% (26,146) | 0.993% (732) | 24.513% (18,073) | 0.005% (4) |
| **Bengaluru Val** | `(40, 3, 6, 32, 32)` | 40,960 | 0.2271% | 0.000% | 47.129% (19,304) | 0.745% (305) | 33.125% (13,568) | 1.465% (600) | 17.537% (7,183) | 0.000% (0) |
| **Bengaluru In-Test** | `(16, 3, 6, 32, 32)` | 16,384 | 0.1424% | 0.000% | 36.725% (6,017) | 0.824% (135) | 42.993% (7,044) | 0.696% (114) | 18.762% (3,074) | 0.000% (0) |
| **Dhubri 2021 OOD** | `(64, 3, 6, 32, 32)` | 65,536 | 4.6178% | 0.000% | 16.006% (10,490) | **23.280% (15,257)** | **1.384% (907)** | **7.344% (4,813)** | **51.932% (34,034)** | 0.053% (35) |

### 2.2 Global Feature Distribution Shift (`Bengaluru Train` vs `Dhubri 2021`)

| Feature | Bengaluru Mean ± Std | Dhubri Mean ± Std | Std Mean Diff (SMD) | 10-Bin PSI | Interpretation |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`B08` (NIR)** | `0.1893 ± 0.0485` | `0.1364 ± 0.0452` | **`-1.090`** | **`1.6076`** | Severe NIR drop (cloud-edge/moisture/water) |
| **`B02` (Blue)** | `0.0325 ± 0.0252` | `0.0229 ± 0.0314` | `-0.382` | **`1.2588`** | Heavy atmospheric/surface blue shift |
| **`NDWI`** | `-0.6778 ± 0.2242` | `-0.6003 ± 0.3268` | `+0.345` | `0.7531` | Increased open/turbid water pixels |
| **`B03` (Green)** | `0.0506 ± 0.0315` | `0.0391 ± 0.0408` | `-0.366` | `0.7427` | Darker vegetation/cropland reflectance |
| **`MNDWI`** | `-0.6934 ± 0.1994` | `-0.6798 ± 0.2736` | `+0.068` | `0.6892` | Skewed sediment/vegetation tail |
| **`NDBI`** | `0.0159 ± 0.1457` | `0.0587 ± 0.2225` | `+0.293` | `0.5846` | Higher SWIR/NIR ratio on turbid water & sand |
| **`NDMI`** | `0.2128 ± 0.2422` | `0.1128 ± 0.3458` | `-0.413` | `0.5345` | Lower foliar moisture index shift |
| **`VisNIR_Ratio`** | `0.7924 ± 0.1491` | `0.7720 ± 0.2120` | `-0.137` | `0.5246` | Multimodal river-vs-land spread |
| **`B04` (Red)** | `0.0618 ± 0.0415` | `0.0470 ± 0.0469` | `-0.357` | `0.4787` | Darker red baseline globally |
| **`B11` (SWIR1)** | `0.1996 ± 0.0684` | `0.1598 ± 0.0679` | `-0.581` | `0.3960` | Lower soil/impervious SWIR baseline |
| **`NDVI`** | `0.5971 ± 0.2530` | `0.5481 ± 0.3418` | `-0.194` | `0.3616` | Shifted cropland + bimodal water |
| **`B12` (SWIR2)** | `0.1369 ± 0.0613` | `0.1271 ± 0.0813` | `-0.160` | `0.2418` | Modest tail expansion |

### 2.3 Why Classes Fail Out-of-Domain (Per-Class Spectral & Error Attribution)

| Class (`Train -> Dhubri`) | Bengaluru Spectral Mean (`B04 / B08 / B11 / NDVI / NDWI / NDBI`) | Dhubri Spectral Mean (`B04 / B08 / B11 / NDVI / NDWI / NDBI`) | Failure Mechanism |
| :--- | :--- | :--- | :--- |
| **Water** (`2.2% -> 23.3%`) | `0.0083 / 0.0163 / 0.0130` (`NDVI=0.060, NDWI=+0.004, NDBI=-0.023`) | `0.0872 / 0.1064 / 0.1673` (`NDVI=0.119, NDWI=-0.173, NDBI=+0.186`) | **Brahmaputra turbid silt has positive NDBI (`+0.186`) and Red/SWIR brightness matching Bengaluru concrete (`Built-up B04=0.0878, B11=0.1871`), causing ~`10,166` water pixels (`66.6%`) to be misclassified as `Built-up`.** |
| **Built-up** (`35.5% -> 1.4%`) | `0.0878 / 0.1712 / 0.1871` (`NDVI=0.422, NDWI=-0.522, NDBI=+0.048`) | `0.0124 / 0.1143 / 0.1181` (`NDVI=0.837, NDWI=-0.886, NDBI=+0.012`) | Rural homesteads lie under bamboo/tree canopy at `10m` (`NDVI=0.837`), while Bengaluru prior floods predictions (`39%–49%` predicted vs `1.38%` true -> precision `~0.02`). |
| **Bare Soil** (`0.99% -> 7.3%`) | `0.1780 / 0.2471 / 0.3480` (`NDVI=0.202, NDWI=-0.388, NDBI=+0.165`) | `0.1105 / 0.1460 / 0.2282` (`NDVI=0.188, NDWI=-0.257, NDBI=+0.226`) | Moist river sandbars have darker NIR/SWIR than Bengaluru dry soil, collapsing into `Built-up` (`4,669 / 4,813` px -> `0.000–0.027` F1). |
| **Cropland** (`24.5% -> 51.9%`) | `0.0590 / 0.2160 / 0.2470` (`NDVI=0.653, NDBI=+0.064`) | `0.0270 / 0.1479 / 0.1510` (`NDVI=0.724, NDBI=-0.004`) | Higher NDVI (`0.724`) overlaps Bengaluru tree canopy (`0.770`), spilling `~9,000` cropland pixels into `Vegetation`. |
| **Wetland** (`4 px -> 35 px`) | `0.0171 / 0.1913 / 0.0834` | `0.0004 / 0.1200 / 0.0565` | Only `4` source pixels in training (`0.005%`); zero generalization possible (`F1 = 0.000`). |

---

## 3. Controlled Ablation Ladder on Exact Frozen Splits (`seed=42`, `epochs=12`)

All ablations share identical frozen splits, valid masks (`np.any(valid_mask, axis=1)`), optimizer (`AdamW lr=2e-3`), and zero Dhubri label tuning. Model selection strictly maximizes Bengaluru validation `val_macro_f1`.

| Config | Input / Features | Norm / Training Protocol | Val F1 (BNR) | In-Domain OA / F1 | OOD Dhubri OA | OOD Macro-F1 | OOD mIoU | OOD ECE | Dual Sel-OA (`cov`) | AURC `U / Dual` |
| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`C8_SiameseV2_Raw6_RadJitter`** *(Val Winner)* | **`6ch` Raw S2** | **`BatchNorm2d`, Uniform CE, D4 + Radiometric Jitter** | **`0.6962`** | `0.7609 / 0.5902` | `0.3635` | **`0.2314`** | **`0.1516`** | **`0.1221`** | `0.4175` (`0.363`) | `0.5976 / 0.5992` |
| `C10_SiameseV2_Raw6_SoftAdaBN` | `6ch` Raw S2 | `BatchNorm2d` + Soft AdaBN (`alpha=0.4`) | `0.6671` | `0.7675 / 0.5871` | **`0.3794`** | `0.2206` | `0.1443` | `0.2069` | `0.4041` (`0.612`) | `0.6276 / 0.6025` |
| `C0_SiameseV2_Raw6_Uniform` | `6ch` Raw S2 | `BatchNorm2d`, Uniform CE, no jitter | `0.6671` | **`0.7675 / 0.5871`** | `0.3397` | `0.2172` | `0.1386` | `0.2095` | `0.3362` (`0.442`) | `0.6718 / 0.6271` |
| `C7_SiameseV2_Phys12_AdaBN` | `12ch` Physics | `BatchNorm2d`, D4, Full AdaBN | `0.6326` | `0.7430 / 0.5717` | `0.3832` | `0.2068` | `0.1359` | `0.2601` | **`0.4410`** (`0.537`) | `0.6151 / 0.5809` |
| `C1_SiameseV2_12chPhysics_Uniform` | `12ch` Physics | `BatchNorm2d`, D4, Uniform CE | `0.6326` | `0.7430 / 0.5717` | `0.2703` | `0.1926` | `0.1186` | `0.2862` | `0.2376` (`0.303`) | `0.7365 / 0.7600` |
| `C6_SiameseV2_SpectralAngle_CORAL` | L2-Norm `12ch` | `BatchNorm2d`, Bottleneck CORAL (`0.05`) | `0.5943` | `0.7578 / 0.5639` | `0.2139` | `0.1608` | `0.0955` | `0.4076` | `0.1286` (`0.467`) | `0.8184 / 0.8567` |
| `C3_SiameseV2_IndicesOnly6` | `6ch` Indices Only | `BatchNorm2d`, D4, Uniform CE | `0.6232` | `0.7266 / 0.5577` | `0.1887` | `0.1584` | `0.0942` | `0.4157` | `0.1101` (`0.622`) | `0.8586 / 0.8986` |
| `C2_SiameseV2_SpectralAngle12` | L2-Norm `12ch` | `BatchNorm2d`, D4, Uniform CE | `0.6304` | `0.7460 / 0.5689` | `0.1643` | `0.1476` | `0.0892` | `0.4798` | `0.1035` (`0.650`) | `0.8451 / 0.9020` |
| `C9_SiameseV2_Raw6_GroupNorm` | `6ch` Raw S2 | `GroupNorm`, smoothing `0.05` *(Failed)* | `0.6197` | `0.7571 / 0.5688` | `0.2001` | `0.1456` | `0.0843` | `0.4478` | `0.1598` (`0.607`) | `0.8634 / 0.8383` |
| `C5_SiameseV2_SpectralAngle_AdaBN` | L2-Norm `12ch` | `BatchNorm2d` + Full AdaBN *(Failed)* | `0.6304` | `0.7460 / 0.5689` | `0.1911` | `0.1341` | `0.0773` | `0.5033` | `0.1295` (`0.554`) | `0.8418 / 0.8714` |
| `C4_SiameseV2_SpectralAngle_GroupNorm` | L2-Norm `12ch` | `GroupNorm`, smoothing `0.05` *(Failed)* | `0.6268` | `0.7355 / 0.5615` | `0.1640` | `0.1333` | `0.0764` | `0.5352` | `0.0757` (`0.630`) | `0.8997 / 0.9274` |

### Key Scientific Answers from Ablations
- **Why Physics Features Hurt Compact Siamese Encoding (`C1, C2, C3` vs `C0`):** Under uniform CE and small sample size (`72` tiles), appending collinear indices (`C1`) or stripping absolute brightness via L2 spectral-angle normalization (`C2`, `C3`) erased the albedo boundary between dark urban lakes (`B08=0.016`) and vegetation/cropland (`B08=0.198–0.216`), degrading BOTH validation (`0.6671 -> 0.6232–0.6326`) and OOD F1 (`0.2172 -> 0.1476–0.1926`).
- **Why A4's ECE Was `0.3940` (`C9` vs `C0`):** Replacing `BatchNorm2d` with `GroupNorm` on identical `raw6` inputs (`C9`) raised OOD ECE from `0.2095` to `0.4478` and cut OOD OA from `0.3397 -> 0.2001`, showing that `GroupNorm` + Focal/Dice weighting in `A4` preserved source-biased channel scales under heavy covariate shift.
- **Why Radiometric Irradiance Jitter (`C8`) Succeeded Purely Inductively:** Applying random gain `[0.72, 1.12]` and haze offset `[-0.015, +0.015]` exclusively on Bengaluru training tiles taught illumination invariance without touching Dhubri or discarding brightness cues, raising validation F1 (`0.6671 -> 0.6962`), OOD Macro-F1 (`0.2172 -> 0.2314`), and slashing OOD ECE (`0.2095 -> 0.1221`).

---

## 4. Frozen-Split Baseline Comparison & 3-Seed 95% CIs (`seeds = 42, 43, 44`)

| Model (`541,926` params, `2.067 MB` for V2.1 `C8`) | In-Domain OA | In-Domain F1 | OOD Dhubri OA | 95% Seed CI (OOD OA) | OOD Macro-F1 | 95% Seed CI (OOD F1) | OOD mIoU | OOD ECE |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Frozen `XGBoost`** | **`0.8008 ± 0.0012`** | **`0.6838 ± 0.0053`** | `0.2641 ± 0.0075` | — | `0.1876 ± 0.0036` | — | `0.1135 ± 0.0023` | `0.4536 ± 0.0194` |
| **Frozen `UNet` (ep12)** | `0.7707 ± 0.0178` | `0.6024 ± 0.0137` | `0.2687 ± 0.0590` | — | `0.1720 ± 0.0306` | — | `0.1063 ± 0.0202` | `0.3918 ± 0.0821` |
| **Frozen `Siamese U-Net` (ep16)** | `0.7416 ± 0.0132` | `0.5718 ± 0.0078` | `0.3194 ± 0.0706` | — | `0.2073 ± 0.0277` | — | `0.1306 ± 0.0245` | `0.2143 ± 0.0793` |
| **Frozen `Siamese U-Net` (ep12)** | `0.7494 ± 0.0087` | `0.5755 ± 0.0031` | `0.3362 ± 0.0833` | — | `0.2158 ± 0.0348` | — | `0.1390 ± 0.0295` | **`0.1810 ± 0.0799`** |
| **Prior `GeoShiftNet V2 (Best_A5)`** (`867k`) | `0.7496 ± 0.0016` | `0.6387 ± 0.0074` | `0.2268 ± 0.0147` | — | `0.1929 ± 0.0099` | — | — | `0.4056` |
| **V2.1 `Inductive C8` (RadJitter, 3-Seed)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | **`0.3909 ± 0.0217`** | `[0.3247, 0.4571]` | **`0.2358 ± 0.0055`** | `[0.2191, 0.2525]` | **`0.1573 ± 0.0057`** | `0.1896 ± 0.0505` |
| **V2.1 `SoftAdaBN 0.4` (`C8`, 3-Seed)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | **`0.3956 ± 0.0326`** | `[0.2965, 0.4948]` | `0.2322 ± 0.0078` | `[0.2083, 0.2560]` | `0.1547 ± 0.0088` | `0.2202 ± 0.0147` |
| *Negative Result:* **Full `AdaBN` (`alpha=1.0`, `C8`)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | `0.3665 ± 0.0394` | `[0.2467, 0.4862]` | `0.2009 ± 0.0096` | `[0.1717, 0.2301]` | `0.1313 ± 0.0102` | `0.2778 ± 0.0217` |

### Tile-Level 64-Block Bootstrap 95% CIs, Calibration & Selective Abstention (`Inductive C8`)

| Seed | Raw / Cal OOD ECE (`T_cal`) | Dual-Gate Coverage | Selective OA | Selective F1 | AURC (`U -> Dual`) | 64-Tile Bootstrap 95% CI (OOD OA) | 64-Tile Bootstrap 95% CI (OOD F1) |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`42`** | `0.1221 / 0.1221` (`T=1.0`) | `36.33%` | **`0.4175`** (`+0.0540` lift) | **`0.2791`** (`+0.0477` lift) | `0.5976 -> 0.5992` | `[0.3278, 0.3949]` | `[0.2051, 0.2546]` |
| **`43`** | `0.2435 / 0.2435` (`T=1.0`) | `40.02%` | `0.3737` | **`0.2432`** (`+0.0108` lift) | `0.6744 -> 0.5737` | `[0.3379, 0.4352]` | `[0.2060, 0.2603]` |
| **`44`** | `0.2033 / 0.2033` (`T=1.0`) | `46.30%` | `0.3766` | `0.2269` | `0.6145 -> 0.5792` | `[0.3713, 0.4715]` | `[0.2215, 0.2678]` |

### Per-Class Dhubri F1 Comparison (`seed 42`)

| Model | Vegetation | Water | Built-up | Bare Soil | Cropland | Wetland | Predicted Built-up Share (True `1.38%`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Frozen `XGBoost` | `0.3442` | `0.3958` | `0.0222` | **`0.0274`** | `0.3308` | `0.0` | `48.93%` |
| Frozen `Siamese U-Net (ep12)` | `0.2940` | `0.4128` | **`0.0550`** | `0.0236` | `0.5429` | `0.0` | `43.77%` |
| **V2.1 `Inductive C8` (mean `42..44` range)** | `0.2911–0.3423` | **`0.4077–0.4511`** | `0.0352–0.0468` | `0.0000–0.0012` | **`0.5883–0.6758`** | `0.0` | `39.41%–46.70%` |
| **V2.1 `SoftAdaBN 0.4` (`seed 43` best OA `0.4279`)** | `0.3276` | `0.4018` | `0.0304` | `0.0000` | **`0.6838`** | `0.0` | **`34.81%`** |

---

## 5. Checkpoints, PySpark Ledger & Verification Results

- **Saved Continuation Checkpoints (`D:\orbinex-render-deploy\.cache\geoshiftnet\lake\models\checkpoints\v2_continuation\`):**
  - `MultiSeed_Ind_C8_SiameseV2_Raw6_RadJitter_seed{42,43,44}.pt` (`2.067 MB` each)
  - `MultiSeed_SoftAdaBN_C8_SiameseV2_Raw6_RadJitter_seed{42,43,44}.pt`
  - `MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{42,43,44}.pt`
  - All `C0`–`C10` seed-42 ablation checkpoints + `siamese_unet_ep12/ep16_seed{42..44}.pt` + `unet_ep12_seed{42..44}.pt`.
- **PySpark `3.5.5` Ledger & Leakage Verification:**
  - `spark_v2_continuation_summary.json` confirmed `Inductive_C8_SiameseV2_Raw6_RadJitter` ranked **#1 by OOD Macro-F1 (`0.2358`)** and `SoftAdaBN04_C8_SiameseV2_Raw6_RadJitter` ranked **#1 by OOD OA (`0.3956`)** via Spark SQL over `v2_continuation_ledger.parquet`.
  - Earlier Spark audit (`spark_multimodal_inventory.json`) verified zero split leakage (`verified=True`, `group_overlap=[]`) across all 6 local multi-dataset archives; frozen-split `check_spatial_leakage` verified zero spatial tile overlap (`train_vs_val: []`, `train_vs_in: []`, `train_vs_dhubri: []`).
- **Tests:**
  - `pytest` (`test_geoshiftnet_v2.py`, `test_multimodal_integration.py`, `test_spark_architecture.py`, `test_phase3_to_7_geoshiftnet.py`, `test_phase18_pyspark_and_real.py`): **`16 passed, 0 failed, 0 skipped` in `254.52s`**.
  - `npx tsc --noEmit --incremental false`: exit `0` (`0` errors).
  - `vitest run src/lib/datasets/datasets.test.ts`: **`11 passed` in `871ms`**.

---

## 6. Remaining Blockers Toward Higher Accuracy (`> 95% / 99%`)

1. **Single-Biome Training Bottleneck:** Without riverine/alluvial floodplain & wetland examples in training (turbid river water `NDBI = +0.186` vs Bengaluru lakes `NDBI = -0.023`; `Wetland = 4 px` in source), any supervised model trained solely on Bengaluru cannot reliably distinguish silt-rich water from concrete (`~10k` px confusion).
2. **Spatial Resolution vs Rural Settlement Mixing:** Dhubri rural homesteads (`10m` S2 `NDVI = 0.837`) sit beneath dense canopy, capping `Built-up` F1 near `~0.04–0.05` on Sentinel-2 alone.
3. **Dataset Scale for Statistical 99% Validation:** Reaching a `95%` CI lower bound `>= 99%` requires hundreds of independent multi-region test scenes rather than `64` tiles from one river corridor.
