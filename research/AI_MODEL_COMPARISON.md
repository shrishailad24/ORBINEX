# ORBINEX — Multi-Seed AI Model Comparison & Ablation Report

**Experiment Archive:** `.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json`  
**Evaluation Hardware:** `12`-thread CPU (`CUDA: False`) | Zero Retraining of Existing Checkpoints | **Zero Target Label Leakage**

---

## 1. Multi-Seed Comparison Matrix (`Seeds 42, 43, 44`, Identical `phase18_real` Frozen Splits)

All values reported as **Mean ± Std** across `3` seeds (`72` Bengaluru train, `40` Bengaluru val, `16` Bengaluru `in_test`, `64` untouched `dhubri_2021` OOD Sentinel-2 6-band L2A tiles).

| Model / Experiment | Bengaluru `in_test` OA | Bengaluru `in_test` Macro-F1 | Bengaluru `in_test` ECE | Dhubri 2021 OOD OA | Dhubri 2021 OOD Macro-F1 | Dhubri 2021 OOD mIoU | Dhubri 2021 OOD ECE |
|---|---:|---:|---:|---:|---:|---:|---:|
| **GeoShiftNet V2.1 (`MultiSeed_Ind_C8`, Source BN)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | `0.0805 ± 0.0152` | `0.3909 ± 0.0217` | `0.2358 ± 0.0055` | `0.1573 ± 0.0057` | `0.1896 ± 0.0505` |
| **GeoShiftNet V2.1 (`MultiSeed_AdaBN_C8`, No Adapt Eval)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | `0.0805 ± 0.0152` | `0.3909 ± 0.0217` | `0.2358 ± 0.0055` | `0.1573 ± 0.0057` | `0.1896 ± 0.0505` |
| **GeoShiftNet V2.1 (`MultiSeed_AdaBN_C8` + Unsup Soft-AdaBN `a=0.5`)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | `0.0805 ± 0.0152` | `0.3932 ± 0.0364` | `0.2294 ± 0.0092` | `0.1525 ± 0.0100` | `0.2287 ± 0.0112` *(worse)* |
| **GeoShiftNet V2.1 (`MultiSeed_AdaBN_C8` + Unsup AdaBN `a=1.0`)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | `0.0805 ± 0.0152` | `0.3665 ± 0.0394` | `0.2009 ± 0.0096` | `0.1313 ± 0.0102` | `0.2778 ± 0.0216` *(worse)* |
| **GeoShiftNet V2.1 (`MultiSeed_AdaBN_C8` + Self-ZScore + AdaBN `a=1.0`)** | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | `0.0805 ± 0.0152` | `0.3687 ± 0.0456` | `0.2122 ± 0.0146` | `0.1374 ± 0.0134` | `0.2468 ± 0.0408` *(worse)* |
| **Siamese U-Net Baseline (`ep12`, Source Norm)** | `0.7494 ± 0.0087` | `0.5755 ± 0.0031` | `0.0882 ± 0.0139` | `0.3362 ± 0.0833` | `0.2158 ± 0.0348` | `0.1390 ± 0.0295` | `0.1810 ± 0.0799` |
| **Siamese U-Net (`ep12` + Unsup Soft-AdaBN Only `a=0.5`)** | `0.7494 ± 0.0087` | `0.5755 ± 0.0031` | `0.0882 ± 0.0139` | `0.3877 ± 0.0234` | `0.2253 ± 0.0098` | `0.1537` *(ens)* | `0.1784 ± 0.0538` |
| **Siamese U-Net (`ep12` + Unsup Self-ZScore Only — Zero Labels)** | `0.7494 ± 0.0087` | `0.5755 ± 0.0031` | `0.0882 ± 0.0139` | **`0.5684 ± 0.0189`** | **`0.2754 ± 0.0142`** | **`0.1949`** *(ens)* | `0.0936 ± 0.0361` |
| **Siamese U-Net (`ep12` + Unsup Self-ZScore + Soft-AdaBN `a=0.5`)** | `0.7494 ± 0.0087` | `0.5755 ± 0.0031` | `0.0882 ± 0.0139` | `0.5072 ± 0.0090` | `0.2564 ± 0.0082` | `0.1866` *(ens)* | **`0.0761 ± 0.0283`** |
| **TorchGeo ResNet18 (`S2_ALL_MOCO`) + L2 Physics Probe (`src -> unsup`)** | `0.6914 ± 0.0016` | `0.5620 ± 0.0083` | — | `0.2489 -> 0.2845` | `0.2036 -> 0.2074` | — | `0.2587 ± 0.0017` |

### Single-Seed Spectral-Angle Experiments (`seed 42`)

| Experiment | Bengaluru OA | Bengaluru Macro-F1 | Bengaluru ECE | Dhubri OOD OA | Dhubri OOD Macro-F1 | Dhubri OOD mIoU | Dhubri OOD ECE |
|---|---:|---:|---:|---:|---:|---:|---:|
| **`C5_SpectralAngle12_AdaBN` (Source Eval)** | `0.7460` | `0.5689` | `0.0760` | `0.1643` | `0.1476` | `0.0892` | `0.4798` |
| **`C5_SpectralAngle12_AdaBN` (`+ Soft-AdaBN a=0.5`)** | `0.7460` | `0.5689` | `0.0760` | `0.1959` | `0.1533` | `0.0905` | `0.4511` |
| **`C6_SpectralAngle12_CORAL` (Source Eval)** | `0.7578` | `0.5639` | **`0.0554`** | `0.2139` | `0.1608` | `0.0955` | `0.4076` |

---

## 2. Three-Seed Ensemble, Calibration & Error-Detection Ranking

| Ensemble (Val-Only Temp `T = 1.0`) | Split | OA (95% Geo-Bootstrap CI) | Macro-F1 (95% CI) | ECE | Selective OA @ 70% Cov | Error Detection AUROC |
|---|---|---:|---:|---:|---:|---:|
| **`GeoShiftNet V2.1 C8` 3-Seed Ens** | Bengaluru `in_test` | `0.7573` (`[0.6567, 0.8450]`) | `0.5766` (`[0.4534, 0.6241]`) | `0.0847` | **`0.8409`** (`+0.0836`) | **`0.7880`** |
| **`GeoShiftNet V2.1 C8` 3-Seed Ens** | Dhubri 2021 (Source BN) | `0.3955` (`[0.3500, 0.4303]`) | `0.2384` (`[0.2117, 0.2609]`) | `0.1976` | `0.3895` (`-0.0060`) | `0.4740` *(fails)* |
| **`Siamese U-Net` 3-Seed Ens** | Dhubri 2021 (Source Norm) | `0.3517` (`[0.3223, 0.3838]`) | `0.2240` (`[0.1982, 0.2492]`) | `0.1764` | `0.3603` (`+0.0086`) | `0.5108` |
| **`Siamese U-Net` + Unsup Self-ZScore** | Dhubri 2021 (Zero Labels) | **`0.5725`** (`[0.5200, 0.6271]`) | **`0.2621`** (`[0.2369, 0.2869]`) | `0.1211` | **`0.7287`** (`+0.1562`) | **`0.8203`** |
| **`Siamese U-Net` + Self-ZScore + Soft-AdaBN** | Dhubri 2021 (Zero Labels) | `0.5179` (`[0.4656, 0.5709]`) | `0.2601` (`[0.2294, 0.2867]`) | **`0.0376`** | `0.6280` (`+0.1101`) | `0.7330` |

---

## 3. Summary of Genuine Improvements vs Negative Results
- **Largest Genuine Out-of-Domain Gain (Non-Overlapping 95% CIs):** Applying **unsupervised target-region channel z-score standardization (`Self-ZScore`)** to the preserved 3-seed `Siamese U-Net` pushed Dhubri OOD Overall Accuracy from **`33.62% ± 8.33%` -> `56.84% ± 1.89%`** (`+23.22` points), Macro-F1 from **`21.58% -> 27.54%`**, and unlocked genuine misclassification ranking (**`Error Detection AUROC 0.5108 -> 0.8203`**; **`72.87%`** accuracy at `70%` coverage).
- **Best Calibration Under Domain Shift:** Combining `Self-ZScore + Soft-AdaBN (alpha=0.5)` cut Dhubri 3-seed Ensemble `ECE` by **`-78.7%`** (`0.1764 -> 0.0376`).
- **Negative Results Preserved Honestly:**
  - Full `AdaBN (alpha=1.0)` **degraded** `GeoShiftNet V2.1 C8` Macro-F1 (`23.58% -> 20.09%`) and calibration (`ECE 0.1896 -> 0.2778`).
  - `SpectralAngle12` variants (`C5`, `C6`) underperformed `raw6` on Dhubri (`16.43%–21.39%` OA).
  - Source-BN `GeoShiftNet V2.1 C8` error-detection AUROC collapsed to `0.4740` (worse than random) on Dhubri.
