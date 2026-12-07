# Negative Transfer & Failure Mode Analysis

Strict engineering accounting requires reporting every configuration where V2 underperformed V1, degraded accuracy, or failed to produce useful signal. Below are the verified negative transfer cases observed across `v2_95_mission_results.json`.

---

## 1. Cross-Dataset Negative Transfer / Regression Cases (V2 vs V1 Best)

| Benchmark | V1 Best Result | V2 Result | Delta | Verified Root Cause from Confusion Matrix & Loss Behavior |
| :--- | :--- | :--- | :---: | :--- |
| **xView2 Building Damage (5-class)** | Strategy C: `Macro-F1=0.2635`, `OA=0.8931`, `mIoU=0.2246` | `Macro-F1=0.2068`, `OA=0.6663`, `mIoU=0.1592` | **`-0.0567` F1, `-22.68%` OA** | **Focal Class-Weight Over-Penalization:** Loss weights `[0.2, 1.0, 2.5, 3.0, 3.0]` downweighted background (`class_0`) too aggressively (`0.2`), causing `262,243` undamaged pixels (`31.3%` of `class_0`) to be misclassified as `class_1` (minor damage). Meanwhile rare `class_2/3/4` stayed `<0.005` F1. |
| **SpaceNet Roads (Vegas -> Paris)** | Strategy C: `F1=0.6230`, `Prec=0.6580`, `Rec=0.5915`, `OA=0.8853` | `F1=0.5706`, `Prec=0.4253`, `Rec=0.8669`, `OA=0.7910` | **`-0.0524` F1** (beat Strat B `+0.0315`) | **Asymmetric Tversky (`beta=0.65`) Over-Recall:** High false-negative penalty pushed recall to `86.69%`, but cut precision from `65.80% -> 42.53%` (`FPR = 0.2235` vs `0.0587` in Strategy C), over-segmenting urban shadows as roads. |
| **LEVIR-CD Building Change (0.5m VHR)** | Strategy C: `F1=0.0533`, `OA=0.7982` | `F1=0.0451`, `Prec=0.0820`, `Rec=0.0311`, `OA=0.7871` | **`-0.0082` F1** | **Weak VHR Bi-Temporal Feature Alignment & Few Epochs:** Without radiometric histogram matching or multi-scale spatial attention between pre/post `0.5m` aerial chips (`6` epochs), `|z2 - z1|` collapsed recall to `3.11%` (predicting almost all unchanged). |
| **SpaceNet Buildings (Vegas -> Paris)** | Strategy D: `F1=0.4747`, `OA=0.8111`, `IoU=0.3112` | `F1=0.4688`, `OA=0.8038`, `IoU=0.3061` | `-0.0059` F1 (roughly tied; beat B & C strongly) | Slightly fewer epochs (`8`) on a freshly initialized VHR stem without prior Vegas->OSCD warmup caused marginally lower precision (`0.4043` vs `0.4177`). |

---

## 2. Intra-LULC Negative Transfer Cases (`Bengaluru -> Dhubri`)

Compare against **`A4_V2_Plus_PhenologyDelta_Aug`** (`In-F1 = 0.6532`, `OOD OA = 0.2391`, `OOD F1 = 0.1834`):

1. **`A7_V2_Plus_FeatureCORAL` (`OOD F1 = 0.1609`, `-0.0225` vs `A4`):**
   Adding unsupervised feature-covariance CORAL (`0.05 * coral_loss`) using unlabelled Dhubri batches slightly hurt Dhubri `Cropland` F1 (`0.2554 -> 0.1377`) while leaving `In-OA` high (`0.7596`). Under strong label-prior skew (`51.9%` Dhubri Cropland vs `35.7%` Bengaluru Built-up), second-order covariance matching aligns source urban feature variance onto target agricultural floodplains.
2. **`A5` at 10 epochs (`OOD F1 = 0.1662` vs `A4 = 0.1834`):**
   OSCD binary-change pretraining initially biased high-frequency spatial edges at 10 epochs (`In-F1` dipped `0.6532 -> 0.6256`); only at `12` epochs across 3 seeds (`Best_A5`) did S2 pretraining surpass `A4` (`0.1929 ± 0.0099`, up to `0.2011`).
3. **`A6_Plus_RelDEM_GSW_Aux` (`OOD F1 = 0.1733` vs `A4 = 0.1834`):**
   While preventing V1's catastrophic collapse (`0.0820`), injecting noisy auxiliary channels mildly diluted spectral gradient signal (`-0.0101` OOD F1).
4. **Dual-Gate Selective Lift Failure Under Biome Shift:**
   In all A1–A7 runs and all 3 `Best_A5` seeds, Dhubri `selective_oa` (`0.1024–0.1930`) remained *below* `all_oa` (`0.1407–0.2445`), demonstrating negative risk-coverage correlation on pixels whose normalized spectra mimic source vegetation/cropland but correspond to flooded rural land cover.

---

## 3. PySpark Zero-Leakage Integrity Check

Across all 6 local multi-dataset archives audited by Apache Spark `3.5.5` (`spark_multimodal_inventory.json`), **zero negative results stemmed from data leakage (`verified = True`, `group_overlap = []`)** across SpaceNet (`city_disjoint`), xView2 (`disaster_disjoint`), BigEarthNet (`country_disjoint`), SEN12MS (`season_disjoint`), OSCD (`city_disjoint`), and LEVIR-CD (`official_split_index_disjoint`).
