# GeoShiftNet V1 vs Baselines vs GeoShiftNet V2 — Comprehensive Model Comparison

**Experiment Artifacts:**
- Preserved V1 Spark/CORAL Benchmark: `.cache/geoshiftnet/lake/experiments/metrics/latest_spark_geoshift_result.json`
- Preserved Multimodal V1 Benchmark: `.cache/geoshiftnet/lake/experiments/metrics/multimodal_experiment_results.json`
- V2 Research Mission Output: `.cache/geoshiftnet/lake/experiments/v2_95_mission/v2_95_mission_results.json`
- PySpark 3.5.5 V2 Ledger: `.cache/geoshiftnet/lake/experiments/v2_95_mission/v2_benchmark_ledger.parquet`
- Hardware Profile: 12-core CPU (`cuda_available=False`, PyTorch `2.10.0+cpu`, Apache Spark `3.5.5`)

---

## 1. Bengaluru -> Dhubri Sentinel-2 LULC Model Comparison (3-Seed Protocol)

| Model | Family | In-Domain OA | In-Domain Macro-F1 | OOD Dhubri OA | OOD Dhubri Macro-F1 | OOD ECE | Train (s) | Infer / Tile | Size |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **XGBoost** | Classical GBDT | **0.8009 ± 0.0010** | **0.6833 ± 0.0083** | 0.2614 ± 0.0102 | 0.1840 ± 0.0034 | 0.4504 | 8.71s | N/A | N/A |
| **Random Forest** | Classical Tree | 0.7671 ± 0.0029 | 0.6665 ± 0.0042 | 0.2239 ± 0.0381 | 0.1630 ± 0.0176 | 0.3811 | 35.04s | N/A | N/A |
| **Spark MLlib RF** (seed 42) | Distributed Tree | 0.7703 | 0.6505 | 0.2003 | 0.1353 | 0.4452 | 30.79s | N/A | N/A |
| **LightGBM** | Classical GBDT | 0.7600 ± 0.0208 | 0.5903 ± 0.0391 | 0.2180 ± 0.0067 | 0.1611 ± 0.0081 | 0.6669 | 6.00s | N/A | N/A |
| **U-Net Baseline** | Deep CNN | 0.7562 ± 0.0206 | 0.5826 ± 0.0285 | 0.2080 ± 0.0158 | 0.1400 ± 0.0106 | 0.3965 | 6.07s | N/A | N/A |
| **Siamese U-Net** | Multi-scale CNN | 0.7150 ± 0.0408 | 0.5414 ± 0.0317 | **0.3602 ± 0.0926** | **0.2220 ± 0.0366** | **0.1509** | 9.12s | N/A | N/A |
| **GeoShiftNet V1 (CORAL)** | Domain-Adapted Net | 0.7385 ± 0.0044 | 0.5739 ± 0.0062 | 0.2343 ± 0.0158 | 0.1679 ± 0.0144 | 0.5072 | 52.56s | N/A | N/A |
| **GeoShiftNet V2 (3-Seed `Best_A5`)** | Physics-12ch + Isolated S2 UNet | 0.7496 ± 0.0016 | 0.6387 ± 0.0074 | 0.2268 ± 0.0147 | **0.1929 ± 0.0099** | 0.4056 | 195.8s avg* | ~18.3 ms | 3.31 MB (867,590 params) |
| **GeoShiftNet V2 (`A4` Seed 42 Single)** | Physics-12ch + PhenologyDelta + D4 | 0.7586 | 0.6532 | 0.2391 | 0.1834 | 0.3940 | 77.22s | 19.57 ms | 3.31 MB (867,590 params) |

\* Note: Multi-seed V2 runs operated over 12 epochs (`498.6s` when thread-capped at 4; `211.5s` and `177.7s` uncapped).

### Key Takeaways
1. **GeoShiftNet V2 decisively beats GeoShiftNet V1 (`CORAL`)** on both **In-Domain Macro-F1** (`0.6387` vs `0.5739`, **+6.48 percentage points**) and **OOD Dhubri Macro-F1** (`0.1929 ± 0.0099` vs `0.1679 ± 0.0144`, **+2.50 percentage points** / `+14.9%` relative) while reducing OOD Expected Calibration Error (`0.5072 -> 0.4056`).
2. **GeoShiftNet V2 surpasses LightGBM, Random Forest, Spark MLlib RF, Single-Scale U-Net, and XGBoost on OOD Macro-F1** (`0.1929` vs `0.1840` XGBoost, `0.1630` RF, `0.1611` LightGBM, `0.1400` UNet).
3. **Siamese U-Net (`0.2220 ± 0.0366` OOD F1, `0.1509` OOD ECE) remains ahead of GeoShiftNet V2 on OOD Dhubri**, albeit with higher variance (`±0.0366` vs `±0.0099` in V2) and lower in-domain accuracy (`0.7150` OA / `0.5414` F1 vs V2's `0.7496` OA / `0.6387` F1).
4. **XGBoost remains strongest on In-Domain Bengaluru** (`0.8009` OA / `0.6833` Macro-F1) across dense tabular pixels from the same biome.

---

## 2. Multi-Dataset Cross-Sensor Benchmark Comparison (Multimodal V1 vs GeoShiftNet V2)

| Benchmark | V1 Strategy B (Isolated) | V1 Strategy C (Shared Trunk) | V1 Strategy D (Pretrain/FT) | GeoShiftNet V2 (`867,590` params, 3.31 MB) | V2 Status vs V1 Best |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **OSCD S2 Change** (unseen cities) | F1=`0.1056`, IoU=`0.0557`, OA=`0.8264` | F1=`0.0093`, OA=`0.9448` | F1=`0.2468`, IoU=`0.1408`, OA=`0.9355` | **F1=`0.2780`, IoU=`0.1614`**, OA=`0.9327` | **IMPROVED** (`+0.0312` F1) |
| **BigEarthNet-19** (country disjoint) | mAP=`0.4079`, microF1=`0.3097`, macroF1=`0.0526` | mAP=`0.3462`, microF1=`0.3038`, macroF1=`0.0407` | N/A | **mAP=`0.6027`, microF1=`0.3411`**, macroF1=`0.0503` | **IMPROVED** (`+0.1948` mAP) |
| **SpaceNet Buildings** (Vegas -> Paris) | F1=`0.2991`, OA=`0.3451` | F1=`0.3902`, OA=`0.8002` | **F1=`0.4747`**, IoU=`0.3112`, OA=`0.8111` | F1=`0.4688`, IoU=`0.3061`, OA=`0.8038` | `BELOW_V1_BEST` (`-0.0059` vs D) |
| **SpaceNet Roads** (Vegas -> Paris) | F1=`0.5391`, OA=`0.8116` | **F1=`0.6230`**, IoU=`0.4524`, OA=`0.8853` | N/A | F1=`0.5706`, Rec=`0.8669`, OA=`0.7910` | `BELOW_V1_BEST` (`+0.0315` vs B) |
| **LEVIR-CD Buildings** (0.5m VHR) | F1=`0.0008`, OA=`0.8382` | **F1=`0.0533`**, OA=`0.7982` | N/A | F1=`0.0451`, IoU=`0.0231`, OA=`0.7871` | `BELOW_TARGET` (`-0.0082` vs C) |
| **xView2 Damage** (5-class disaster) | MacroF1=`0.2565`, OA=`0.8713` | **MacroF1=`0.2635`**, OA=`0.8931` | MacroF1=`0.2627`, OA=`0.8773` | MacroF1=`0.2068`, OA=`0.6663`, mIoU=`0.1592` | `NEGATIVE_TRANSFER` (`-0.0567`) |
| **SEN12MS-CR SAR+Opt** (seasonal OOD) | **OA=`0.9281`, MacroF1=`0.2407`** | OA=`0.0587`, MacroF1=`0.0279` (collapsed) | N/A | **OA=`0.9281`, MacroF1=`0.2407`** | **RECOVERED** (avoids C collapse, class-0 argmax) |
