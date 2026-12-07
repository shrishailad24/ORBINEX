# Geographic Generalisation, Calibration & Selective Abstention Results

This document evaluates geographic transfer under strict spatial and regional isolation (`Bengaluru 2021 -> Dhubri Brahmaputra Floodplain 2021`, plus city/disaster/country/season-disjoint OOD splits audited via Apache Spark `3.5.5` with `group_overlap = []`).

---

## 1. Per-Class Biome Transfer (`Bengaluru -> Dhubri`, OOD `65,536` px)

PySpark SQL drift analysis between Bengaluru and Dhubri measured extreme covariate shift (`B08_mean PSI = 1.5965`, `NDBI PSI = 0.7672`, `NDWI PSI = 0.7471`, `MNDWI PSI = 0.6460`, `NDVI PSI = 0.4531`) alongside severe class-prior divergence:
- **Bengaluru training/eval biome (`131,072` px):** Built-up `35.7%`, Vegetation `40.1%`, Cropland `21.6%`, Water `1.55%`, Bare soil `1.10%`, Wetland `0.003%` (`4` pixels).
- **Dhubri unseen floodplain (`65,536` px):** Cropland `51.9%`, Water `23.3%`, Vegetation `16.0%`, Bare/sediment `7.3%`, Built-up `1.38%`, Wetland `0.05%` (`35` pixels).

| Class Name | Spark RF OOD F1 | A1 (`6ch` Raw) | A2 (`+12ch` Phys) | A3 (`+BalLoss`) | A4 (`+Pheno+Aug`) | A5 (`+S2Pretrain`) | A6 (`+RelAux`) | A7 (`+CORAL`) |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Vegetation** | 0.3353 | 0.3248 | 0.3286 | 0.3288 | 0.3236 | **0.3675** | 0.3220 | 0.3308 |
| **Water** | 0.3351 | 0.2242 | 0.3882 | 0.3948 | 0.4191 | 0.4113 | 0.4215 | **0.4298** |
| **Cropland** | 0.1343 | 0.0698 | 0.1459 | 0.1027 | **0.2554** | 0.1575 | 0.2199 | 0.1377 |
| **Built-up** | 0.0067 | 0.0249 | **0.0325** | 0.0268 | 0.0282 | 0.0245 | 0.0257 | 0.0284 |
| **Bare soil / sediment** | 0.0000 | 0.0000 | 0.0000 | 0.0107 | **0.0740** | 0.0363 | 0.0506 | 0.0385 |
| **Wetland** | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 |

### Diagnosis
- **Water & Cropland gains drove V2 improvement:** Normalized physical indices (`MNDWI`, `NDWI`, `NDVI`) plus seasonal phenology deltas raised Dhubri `Water` F1 (`0.2242 -> 0.4298`) and `Cropland` F1 (`0.0698 -> 0.2554`).
- **Built-up & Bare Soil bottleneck:** Urban multi-story concrete signatures in Bengaluru (`35.7%`) differ radiometrically from low-density tin-roofed dwellings (`1.38%`, `mean_ndvi=0.8122` at 10m S2 scale due to sub-pixel vegetation mixing) and wet riverine sandbars (`Bare soil`), capping Built-up F1 at `~0.0325`.
- **Wetland impossible from 4 source pixels:** Neither V1 nor V2 can learn a `0.003%` minority class without additional wetland training regions.

---

## 2. Calibration & Dual-Gate Selective Abstention Behavior

In V1 (`latest_spark_geoshift_result.json`), unbounded temperature fitting selected `T = 0.9136`, which **sharpened logits below `1.0`** and inflated OOD ECE to `0.5072`. In V2 (`calibration_v2.py`), temperature scaling was bounded strictly to `[1.0, 4.0]`:

- All V2 ablations selected **`T = 1.0`** on Bengaluru validation logits, eliminating `T < 1.0` over-sharpening and lowering OOD ECE from **`0.5072` (V1)** to **`0.3657` (`Best_A5 seed 43`) / `0.3670` (`A3`) / `0.3940` (`A4`)**.
- **Risk-Coverage & Selective Tradeoff (`A4` & `Best_A5`):** Under `85%` validation target coverage, the dual entropy + AOA gate abstained on **46.3%–64.5%** of Dhubri pixels (accepting `35.5%–53.7%`), and triggered the honest abstention warning (`"Insufficient evidence — human verification required."`).
- **Critical Limitation Observed:** On `A4`, `selective_oa` (`0.1899` at `53.66%` coverage) remained lower than `all_oa` (`0.2391`), and `AURC_dual` (`0.8090`) slightly exceeded `AURC_uncertainty` (`0.7696`). Even bounded probabilities remain overconfident on covariate-shifted floodplain classes (e.g., confident misclassification of flooded cropland/sandbars), meaning **further post-hoc uncertainty recalibration (e.g., ensemble disagreement or Mahalanobis distance in un-normalized spectral space) is required before relying on selective accuracy lift across distinct biomes**.

---

## 3. Cross-Dataset Unseen-Domain Generalisation

| Dataset | Split Isolation Rule (`overlap=[]`) | V2 Test Metric | Comparison vs V1 Best |
| :--- | :--- | :--- | :--- |
| **OSCD** | City-disjoint (Europe/Middle East/Americas/Asia) | `F1=0.2780`, `OA=0.9327`, `IoU=0.1614` | **+0.0312 F1 over V1 Strategy D (`0.2468`)** |
| **BigEarthNet-19** | Country-disjoint across Europe | `mAP=0.6027`, `microF1=0.3411` | **+0.1948 mAP over V1 Strategy B (`0.4079`)** |
| **SpaceNet Buildings** | `Vegas -> Paris` cross-city | `F1=0.4688`, `OA=0.8038`, `IoU=0.3061` | `-0.0059` vs V1 Strategy D (`0.4747`); `+0.1697` vs V1 B (`0.2991`) |
| **SpaceNet Roads** | `Vegas -> Paris` cross-city | `F1=0.5706`, `Rec=0.8669`, `OA=0.7910` | `-0.0524` vs V1 Strategy C (`0.6230`); `+0.0315` vs V1 B (`0.5391`) |
| **xView2** | Disaster-disjoint | `MacroF1=0.2068`, `OA=0.6663` | `-0.0567` vs V1 Strategy C (`0.2635`) |
| **LEVIR-CD** | Official train/test split disjoint | `F1=0.0451`, `OA=0.7871` | `-0.0082` vs V1 Strategy C (`0.0533`) |
| **SEN12MS-CR** | Season-disjoint | `OA=0.9281`, `MacroF1=0.2407` | Restored V1 Strategy B score after Strategy C collapsed to `0.0279` |
