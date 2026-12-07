# ORBINEX Phase 9 — Model Comparison & Mechanistic Adaptation Diagnosis

> **Source Data:** `.cache/geoshiftnet/lake/experiments/phase9_global_validation/phase9_validation_results.json`
> **Zero Retraining:** All evaluations load frozen Phase 5–8 checkpoints across seeds `42, 43, 44` (`2 × 3 = 6` checkpoints).

---

## 1. Exact Reproduction of Phase 8 Methods on Frozen Splits (`3-Seed Ensembles`)

### 1.1 Bengaluru `in_test` (`16` tiles, `16,384` valid px) vs `val` (`40` tiles, `40,960` px)

| Method ID | `val` OA / Macro-F1 / ECE | `in_test` Seed Mean OA ± std | `in_test` Ens OA `[95% CI]` | `in_test` Ens Macro-F1 `[95% CI]` | `in_test` mIoU / ECE / Brier | `in_test` Sel@80% / Sel@70% / AUROC |
|---|---|---|---|---|---|---|
| **A/B/C: Siamese U-Net** (`ep12`, Source) | `0.7704 / 0.6347 / 0.1073` | `0.7494 ± 0.0087` | `0.7524 [0.6552, 0.8409]` | `0.5776 [0.4705, 0.6193]` | `0.4637 / 0.0925 / 0.3385` | `0.8125 / 0.8430 / 0.7983` |
| **D1/D2/E: GeoShiftNet V2.1** (`C8`, Source) | `0.7819 / 0.6473 / 0.1191` | `0.7541 ± 0.0117` | `0.7573 [0.6567, 0.8450]` | `0.5766 [0.4534, 0.6241]` | `0.4623 / 0.0847 / 0.3346` | `0.8099 / 0.8402 / 0.7905` |

*Both `val`-fitted temperatures equal `T_val = 1.0`. Note: `MultiSeed_Ind_C8` (`D1`) and `MultiSeed_AdaBN_C8` (`D2`) produce identical predictions when evaluated with source BN (`adapt_alpha = None`).*

---

### 1.2 Dhubri Out-of-Region Geographic Splits (`dhubri_2021` & `dhubri_2020`, `64` tiles / `65,536` px each)

| Method | `dhubri_2021` Seed OA ± std | `dhubri_2021` Ens OA `[95% CI]` | `dhubri_2021` Ens Macro-F1 `[95% CI]` | `dhubri_2021` ECE / Brier / AUROC | `dhubri_2021` Sel@80% / 70% | `dhubri_2020` Ens OA `[95% CI]` | `dhubri_2020` Macro-F1 / ECE |
|---|---|---|---|---|---|---|---|
| **A: Siamese orig** | `0.3362 ± 0.0833` | `0.3517 [0.3223, 0.3838]` | `0.2240 [0.1982, 0.2492]` | `0.1764 / 0.7973 / 0.5048` | `0.3616 / 0.3585` | `0.1691 [0.1315, 0.2187]` | `0.1386 / 0.3602` |
| **B: Siamese + Self-ZScore Only** | **`0.5684 ± 0.0189`** | **`0.5725 [0.5200, 0.6271]`** | `0.2621 [0.2369, 0.2869]` | `0.1211 / 0.5538 / 0.8195` | `0.6755 / 0.7290` | **`0.3667 [0.3335, 0.4123]`** | `0.2034 / 0.1192` |
| **C: Siamese + Self-Z + Soft-AdaBN `a=0.5`** | `0.5072 ± 0.0090` | `0.5179 [0.4656, 0.5709]` | `0.2601 [0.2294, 0.2867]` | **`0.0376`** `/ 0.6343 / 0.7305` | `0.5929 / 0.6244` | `0.3450 [0.3109, 0.3854]` | `0.1935 / 0.2042` |
| **D1/D2: V2.1 orig (`Ind/AdaBN_C8`)** | `0.3909 ± 0.0217` | `0.3955 [0.3500, 0.4303]` | `0.2384 [0.2117, 0.2609]` | `0.1976 / 0.7729 / 0.4700` | `0.3946 / 0.3867` | `0.1563 [0.1233, 0.1986]` | `0.1319 / 0.4366` |
| **E1: V2.1 + SourceNorm + Full AdaBN `a=1.0`** | `0.3665 ± 0.0394` | `0.3757 [0.3314, 0.4167]` | `0.2030 [0.1727, 0.2253]` | `0.2833 / 0.8922 / 0.3962` | `0.3831 / 0.3645` | `0.2612 [0.2286, 0.2971]` | `0.1511 / 0.3751` |
| **E2: V2.1 + Self-ZScore Only (No AdaBN)** | `0.5524 ± 0.0133` | `0.5615 [0.5128, 0.6149]` | **`0.2748 [0.2465, 0.3002]`** | `0.1609 / 0.5709 /` **`0.8410`** | **`0.6829 / 0.7457`** | `0.3482 [0.3141, 0.3961]` | **`0.2083 / 0.0999`** |
| **E3: V2.1 + Self-Z + Full AdaBN `a=1.0`** | `0.3687 ± 0.0456` | `0.3801 [0.3351, 0.4150]` | `0.2168 [0.1877, 0.2386]` | `0.2442 / 0.8571 / 0.4670` | `0.3957 / 0.3884` | `0.2591 [0.2253, 0.2934]` | `0.1526 / 0.3703` |

### Per-Class F1 Comparison on `dhubri_2021` (`Ensemble`)

| Method | Vegetation (`10,490`) | Water (`15,257`) | Built-up (`907`) | Bare soil (`4,813`) | Cropland (`34,034`) | Wetland (`35`) |
|---|---|---|---|---|---|---|
| **A: Siamese orig** | `0.2890` | `0.4370` | `0.0508` | `0.0000` | `0.5672` | `0.0000` |
| **B: Siamese + Self-Z** | `0.2057` | `0.4353` | **`0.0627`** | **`0.0235`** | **`0.8455`** | `0.0000` |
| **C: Siamese + Self-Z + Soft-AdaBN** | **`0.3591`** | `0.3598` | `0.0494` | `0.0000` | `0.7925` | `0.0000` |
| **D2: GeoShiftNet V2.1 orig** | `0.3196` | `0.4230` | `0.0439` | `0.0000` | `0.6440` | `0.0000` |
| **E1: V2.1 + Full AdaBN `a=1.0`** | `0.3356` | **`0.2396`** *(water crash!)* | `0.0150` | `0.0000` | `0.6281` | `0.0000` |
| **E2: V2.1 + Self-Z Only** | `0.3193` | **`0.4573`** | `0.0549` | `0.0000` | `0.8176` | `0.0000` |
| **E3: V2.1 + Self-Z + Full AdaBN `a=1.0`** | `0.3457` | `0.3261` | `0.0257` | `0.0000` | `0.6032` | `0.0000` |

---

## 2. Mechanistic Root-Cause Diagnosis: Why Self-ZScore Helps While Full AdaBN (`α = 1.0`) Harms

Using `diagnose_bn_and_activation_shift` (Seed `42`), Phase 9 establishes two clean mechanisms:

1. **Why Self-ZScore Unlocks `Siamese U-Net` & `GeoShiftNet V2.1` on Dhubri:**
   - Unadapted `B08 (NIR)` in `dhubri_2021` sits at `-0.5833σ` with only `0.6158×` the variance of Bengaluru, and `B11 (SWIR1)` at `-0.4035σ` (`0.8123×` std).
   - Under Source Normalization (`A`, `D1/D2`), the encoder receives compressed, negatively shifted NIR/SWIR activations, leaving `Cropland` recall stuck at `41.8%` (`Siamese A`) / `50.8%` (`V2.1 D2`), error detection random (`AUROC = 0.470–0.505`), and OOD confidence miscalibrated (`ECE = 0.176–0.198`).
   - **Self-ZScore alone** restores channel zero-mean/unit-variance on target inputs without modifying learned BN running moments:
     - `Siamese B`: `dhubri_2021 OA` jumps `+22.08 pp` (`0.3517 → 0.5725`), `Cropland F1` jumps `+27.83 pp` (`0.5672 → 0.8455`), `Error-AUROC` jumps `0.5048 → 0.8195`.
     - `V2.1 Control E2`: `dhubri_2021 OA` jumps `+16.60 pp` (`0.3955 → 0.5615`), `Macro-F1` hits **`0.2748`**, `Water F1` rises to `0.4573`, and `Error-AUROC` hits **`0.8410`**.
2. **Why Full AdaBN (`α = 1.0`) Harms `GeoShiftNet V2.1`:**
   - Look at `bn_divergence_probes` on `dhubri_2021`:
     - Under **Soft-AdaBN `a=0.5`** on `Siamese U-Net`, bottleneck BN mean shift is mild (`0.0159`) and `21.95%` of pixels flip; accuracy drops moderately (`0.5725 → 0.5179`) while calibration improves (`ECE = 0.0376`).
     - Under **Full AdaBN `a=1.0`** on `GeoShiftNet V2.1 + Self-ZScore`, mean BN shift doubles (`0.1045`, bottleneck variance ratio `+9.8%`, `max_layer = enc1.net.1`), **flipping `43.54%` of all predicted pixels**!
   - **Architectural cause:** `GeoShiftNetV2_1` feeds the bottleneck `[p2_a, p2_b - p2_a]` through `BatchNorm2d` followed by decoder skip connections. Full AdaBN (`α = 1.0`) replaces source BN running moments completely using a target region whose **class priors** (`52% Crop, 23% Water, 1.4% Built`) differ sharply from Bengaluru (`43% Built, 37% Veg, 19% Crop`). Subtracting the target-batch mean inside intermediate `BatchNorm2d` layers destroys absolute dark-water magnitude cues in `p2_a` (`Water recall` collapses **`27.18% → 13.61%`** in `E1`) and breaks uncertainty ranking (`Error-AUROC` crashes **`0.8410 → 0.4670`** in `E3` and `0.3962` in `E1`).

---

## 3. Global 10-Region Validation Summary (`8` Unseen Scored Non-Bengaluru Sites + Bengaluru Pilot)

### 3.1 Pooled Global Aggregates & Class Collapse Trap

| Method | Pooled All-Global OA `[95% CI]` | Pooled Macro-F1 / ECE | Equal-Weight Unseen-8 OA / Macro-F1 | Pooled Predicted `Built-up` Share | Effective # Classes (`effK`) |
|---|---|---|---|---|---|
| **A: Siamese orig** | `0.6057 [0.5041, 0.7332]` | `0.1479 / 0.1081` | `0.5944 / 0.2135` | **`93.38%`** *(severe collapse!)* | `1.359` |
| **B: Siamese + Self-Z** | `0.4252 [0.3457, 0.5002]` | `0.1893 / 0.0765` | `0.3856 / 0.2635` | `41.02%` | `2.966` |
| **C: Siamese + Self-Z + Soft-AdaBN** | `0.4268 [0.3284, 0.5080]` | `0.1932 / 0.0958` | `0.3813 / 0.2674` | `40.01%` | `2.840` |
| **D1/D2: GeoShiftNet V2.1 orig** | **`0.6112 [0.5040, 0.7218]`** | **`0.2240`** `/ 0.0638` | `0.5648 / 0.2233` | **`83.47%`** *(severe collapse!)* | `1.828` |
| **E1: V2.1 + Full AdaBN `a=1.0`** | `0.4293 [0.3556, 0.4973]` | `0.2058 / 0.0454` | `0.3852 / 0.2657` | `36.08%` | `2.958` |
| **E2: V2.1 + Self-Z Only** | `0.4661 [0.3794, 0.5529]` | `0.2175 /` **`0.0352`** | `0.4413 /` **`0.2748`** | `45.06%` | **`3.010`** |
| **E3: V2.1 + Self-Z + Full AdaBN** | `0.3863 [0.3144, 0.4605]` | `0.2038 / 0.0858` | `0.3496 / 0.2699` | `29.36%` | `3.002` |

### Key Analytical Verdict
- Without **Self-ZScore** (`A`, `D1/D2`), global pilot `OA (~0.61)` is a **majority-class collapse artifact**: models predict `Built-up` on `83.5–93.4%` of pixels, succeeding by accident on city-center chips (`Cairo = 0.992`, `Perth = 0.975`, `Munich = 0.923`) while scoring **`0.126–0.449 OA`** on Devanahalli peri-urban cropland (`asia_bengaluru_urban`) and **`0.155–0.161 OA`** on Iowa (`north_america_iowa_crop`).
- With **Self-ZScore Only (`E2`, `B`)**, models recover multi-class diversity (`effK = 2.97–3.01`), lift Equal-Weight Unseen Global `Macro-F1` to **`0.2748` (`E2`)**, lift Devanahalli `asia_bengaluru_urban` (`0.126 → 0.552/0.622` Siamese, `0.455` E2), and cut pooled ECE (`0.0352` on `E2`).
- **Yet across every single method (`A–E3`), Everglades (`Wetland`) scores `0.0000 OA / 0.0000 F1`**, `Bare soil` scores `0.0000` (`0.0075` max), and **no Bengaluru-trained Phase 8 model reaches operational global reliability.**
