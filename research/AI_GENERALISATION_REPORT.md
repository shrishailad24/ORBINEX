# ORBINEX — Geographic Generalisation & Per-Class Diagnostic Report

**Source Data:** `.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json`  
**Protocol:** Zero target test label leakage across all supervised weights, probes, and temperature tuning.

---

## 1. Per-Class Performance Breakdown (`Bengaluru in_test` vs `Dhubri 2021 OOD`)

### A. Baseline (`GeoShiftNet V2.1 C8` 3-Seed Source-BN Ensemble on `Bengaluru in_test`, `16,384` pixels)

| Class | Precision | Recall | F1 | IoU | Pixel Support |
|---|---:|---:|---:|---:|---:|
| Vegetation | `0.8489` | `0.5558` | `0.6718` | `0.5057` | `6,017` |
| Water | `0.7177` | `0.6593` | `0.6873` | `0.5235` | `135` |
| Built-up | `0.9246` | `0.9087` | **`0.9166`** | **`0.8460`** | `7,044` |
| Bare soil / sediment | `0.0000` | `0.0000` | `0.0000` | `0.0000` | `114` |
| Cropland | `0.4767` | `0.8370` | `0.6074` | `0.4362` | `3,074` |
| Wetland | `0.0000` | `0.0000` | `0.0000` | `0.0000` | `0` |

### B. Dhubri 2021 OOD (`65,536` pixels): `Siamese U-Net` Baseline vs Unsupervised `Self-ZScore` Ablation

| Class (`Support`) | Baseline Source Norm (`F1 / IoU`) | `+ Self-ZScore Only` (`F1 / IoU`) | `+ Self-ZScore + Soft-AdaBN` (`F1 / IoU`) | Physical Diagnosis |
|---|---:|---:|---:|---|
| **Cropland (`34,034`)** | `0.5672 / 0.3959` | **`0.8455 / 0.7323`** | `0.7925 / 0.6564` | Radiometric z-score alignment removes `B08` NIR shift (`PSI=1.61`), stopping massive cropland-to-soil/water drift. |
| **Water (`15,257`)** | **`0.4370 / 0.2796`** | `0.4353 / 0.2782` | `0.3598 / 0.2193` | Precision remains high (`0.93–0.98`), but recall plateaus at `0.22–0.28` because silty Brahmaputra water reflects higher SWIR/Red (`NDBI = +0.1856`). |
| **Vegetation (`10,490`)** | `0.2890 / 0.1689` | `0.2057 / 0.1147` | **`0.3591 / 0.2188`** | `Soft-AdaBN` restores intermediate BN scale balance for vegetation vs crop separation. |
| **Built-up (`907`)** | `0.0508 / 0.0261` | **`0.0627 / 0.0324`** | `0.0494 / 0.0253` | Recall is high (`0.56–0.86`), but precision is only `0.02–0.03` due to false positives on bright sediment bars + tree-canopy occluded villages. |
| **Bare soil / sediment (`4,813`)** | `0.0000 / 0.0000` | **`0.0235 / 0.0119`** | `0.0000 / 0.0000` | Alluvial sandbars share RGB brightness with Bengaluru construction roofs; Bengaluru only has `114` validation/test pixels for this class. |
| **Wetland (`35`)** | `0.0000 / 0.0000` | `0.0000 / 0.0000` | `0.0000 / 0.0000` | Absent in Bengaluru `in_test` (`support = 0`). |

---

## 2. Why Input Radiometric Normalization Outperformed Layer-Wise AdaBN

1. **`Self-ZScore` Aligns Before First-Layer Non-Linearities:**
   - Re-centering & scaling unlabeled Dhubri reflectance bands directly prevents shifted `B08`/`B11` values from saturating early ReLU/GELU feature detectors.
   - Across `3` seeds (`42, 43, 44`), `Siamese U-Net + Unsup Self-ZScore` reduced cross-seed OOD variance (`±8.33% -> ±1.89%` OA) and produced **non-overlapping 95% confidence intervals** (`[52.00%, 62.71%]` vs baseline `[32.23%, 38.38%]`).
2. **Why `GeoShiftNet V2.1 C8` Regressed Under `AdaBN alpha=1.0`:**
   - `GeoShiftNet V2.1` encodes strict temporal/contrast inductive biases calibrated to urban Bengaluru feature variances; overwriting all BN stats with flood-heavy Dhubri batch statistics amplified dominant priors without fixing first-layer channel mismatches.
3. **Why Abstention Works After `Self-ZScore` (`AUROC 0.8203`) But Fails Without It (`0.4740`):**
   - Without input scale harmonization, overconfident errors (such as Brahmaputra sandbars classified confidently as `Built-up`) produce artificially *low* entropy. `Self-ZScore` restores monotonic uncertainty ranking so abstaining on the `30%` highest-uncertainty pixels lifts Dhubri selective accuracy to **`72.87%`** (`+15.62%` over full coverage).

---

## 3. Honest Research Boundaries Going Forward
- Neither unsupervised normalization nor Bengaluru-only training breaks through **`Bare soil` (`0.02 F1`)**, **`Built-up` (`0.06 F1`)**, or turbid **`Water` (`0.44 F1`)** confusion in Assam without:
  1. Integrating **Sentinel-1 SAR** (`VV/VH` backscatter water vs double-bounce separation) into multi-sensor training, AND
  2. Acquiring small, verified multi-region reference patches covering silty rivers and alluvial sandbars during training (never touching held-out test scenes).
