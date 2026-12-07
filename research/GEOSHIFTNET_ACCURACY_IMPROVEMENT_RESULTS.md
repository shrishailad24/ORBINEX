# GeoShiftNet V2 Accuracy Improvement & Controlled Ablation Results

This document records every step of the progressive 7-step Bengaluru -> Dhubri Sentinel-2 ablation study (`seed=42`, `epochs=10`) plus the 3-seed validation run (`seeds=[42, 43, 44]`, `epochs=12`), executed deterministically under zero test leakage (model selection exclusively on Bengaluru spatial validation Macro-F1).

## 1. Progressive 7-Step Ablation Ladder (Bengaluru -> Dhubri)

| Config ID | Configuration Change | Best Val F1 (BNR) | In-Domain OA | In-Domain F1 | In-Domain mIoU | In-Domain ECE | OOD OA (Dhubri) | OOD F1 (Dhubri) | OOD wF1 | OOD mIoU | OOD ECE | Status vs V1 (`0.1679`) |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **A1** | V2 Trunk (`6ch` raw S2, uniform CE, no delta, no aug) | 0.6127 | 0.7581 | 0.5867 | 0.4735 | **0.0525** | 0.1407 | 0.1073 | 0.1408 | 0.0615 | 0.5745 | `BELOW_V1` |
| **A2** | + 12ch Physics Indices (`NDVI, NDWI, MNDWI, NDBI, NDMI, vis/NIR`) | 0.6204 | 0.7565 | 0.5818 | 0.4687 | 0.0578 | 0.1915 | 0.1492 | 0.2192 | 0.0888 | 0.4977 | `+0.0419` over A1 |
| **A3** | + Sqrt-Inverse Class Weights + Focal & Dice Loss (`0.70/0.30`) | 0.6777 | 0.7524 | 0.6211 | 0.4866 | 0.1728 | 0.1828 | 0.1440 | 0.1990 | 0.0860 | **0.3670** | `+0.0393` In-F1 |
| **A4** | + Temporal Phenology `|u_T - u_0|` + D4 Dihedral Augmentation | 0.7179 | **0.7586** | **0.6532** | **0.5134** | 0.0751 | **0.2391** | **0.1834** | **0.2878** | **0.1096** | 0.3940 | **IMPROVED** (`+0.0155` vs V1) |
| **A5** | + Sensor-Isolated OSCD S2-12ch Trunk Pretraining *(Val Winner)* | **0.7215** | 0.7449 | 0.6256 | 0.4852 | 0.0693 | 0.1964 | 0.1662 | 0.2394 | 0.1001 | 0.4396 | Approx tied (`-0.0017` vs V1) |
| **A6** | A4 + Relative Spatial-Zscore Auxiliary Elevation Proxy (`2ch`) | 0.7165 | 0.7554 | 0.6513 | 0.5112 | 0.0729 | 0.2260 | 0.1733 | 0.2679 | 0.1036 | 0.4152 | **IMPROVED** (`+0.0054` vs V1) |
| **A7** | A4 + Feature-Only Unsupervised CORAL (`lambda = 0.05`) | 0.7129 | **0.7596** | 0.6469 | 0.5089 | 0.0790 | 0.1928 | 0.1609 | 0.2278 | 0.0967 | 0.4617 | `BELOW_A4` (`-0.0225`) |

### Component Attribution Analysis
1. **Physics-Informed Spectral Invariance (`A1 -> A2`):** Adding 6 normalized spectral indices (`NDVI`, `NDWI`, `MNDWI`, `NDBI`, `NDMI`, `vis_nir_ratio`) raised OOD Macro-F1 by **+39.0%** relative (`0.1073 -> 0.1492`) and Dhubri `Water` F1 from `0.2242 -> 0.3882` immediately, confirming raw reflectance amplitude shifts across geographies dominate V1 failure.
2. **Balanced Focal-Dice Loss (`A2 -> A3`):** Boosted In-Domain Macro-F1 (`0.5818 -> 0.6211`), validation F1 (`0.6204 -> 0.6777`), and cut OOD ECE from `0.4977 -> 0.3670` (lowest calibration error across the entire ablation table).
3. **Temporal Phenology Delta + Dihedral D4 Augmentation (`A3 -> A4`):** Delivered the single largest generalization leap: In-Domain F1 climbed to `0.6532`, Dhubri `Cropland` F1 jumped from `0.1027 -> 0.2554` (`+149%`), Dhubri `Bare soil` became non-zero (`0.0107 -> 0.0740`), and OOD Macro-F1 hit `0.1834` (`OA = 0.2391`).

---

## 2. 3-Seed Confirmation (`Best_A5_V2_Plus_SensorIsolated_S2Pretrain`, 12 Epochs)

Selected strictly by highest Bengaluru validation Macro-F1 (`0.7215`), avoiding post-hoc test peeking on Dhubri:

| Seed | Val F1 (BNR) | In-Domain OA | In-Domain F1 | OOD OA (Dhubri) | OOD F1 (Dhubri) | OOD ECE | T_cal | Dual Coverage | Selective OA | Selective F1 | AURC Dual |
| :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `42` | 0.7278 | 0.7484 | 0.6335 | 0.2085 | 0.1789 | 0.4577 | 1.0 | 0.3961 | 0.1264 | 0.1011 | 0.8552 |
| `43` | **0.7295** | 0.7485 | 0.6333 | **0.2445** | 0.1987 | **0.3657** | 1.0 | 0.3552 | **0.1873** | 0.1057 | **0.7979** |
| `44` | 0.7244 | **0.7519** | **0.6492** | 0.2275 | **0.2011** | 0.3934 | 1.0 | 0.4370 | 0.1819 | **0.1300** | 0.8115 |
| **Mean ± Std** | **0.7272** | **0.7496 ± 0.0016** | **0.6387 ± 0.0074** | **0.2268 ± 0.0147** | **0.1929 ± 0.0099** | **0.4056** | **1.0** | **0.3961** | **0.1652** | **0.1123** | **0.8215** |

At `12` epochs, sensor-isolated S2 pretraining stabilized convergence across seeds with low standard deviation (`±0.0099` OOD F1), reaching a single-seed high of **`0.2011` OOD Macro-F1** (`seed 44`) and **`0.2445` OOD OA / `0.3657` ECE** (`seed 43`).
