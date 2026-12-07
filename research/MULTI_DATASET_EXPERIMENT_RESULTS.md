# GeoShiftNet + ORBINEX — Multi-Dataset Experiment Results

**Primary Multi-Modal Experiment Output:** `.cache/geoshiftnet/lake/experiments/metrics/multimodal_experiment_results.json`  
**Preserved Baseline Output:** `.cache/geoshiftnet/lake/experiments/metrics/latest_spark_geoshift_result.json` (`spark-gs-real-v1`)  
**Seed / Epochs / Hardware:** `seed = 42`, `epochs_per_task = 3` (Strategies B–D) & `8` (Bengaluru->Dhubri ablation), `12` CPUs (`cuda: False`, `torch 2.10.0+cpu`), total base suite duration **`615.449s`**.

---

## 1. Cross-Strategy Benchmark Results (Independent Unseen Splits Only)

| Dataset / Task | Unseen Test Protocol | Strategy B (Dataset-Specific) | Strategy C (Shared Multi-Task) | Strategy D (Pretrain + Fine-Tune) | Net Gain / Drop (Best vs. B) |
|---|---|---:|---:|---:|---|
| **`spacenet_buildings`** (`SN2`) | Paris (`8` unseen city chips) | F1=`0.2991`, IoU=`0.1758`, OA=`0.3451` | F1=`0.3902`, IoU=`0.2424`, OA=`0.8002` | **F1=`0.4747`, IoU=`0.3112`, OA=`0.8111`** | **`+0.1756` F1 (`1.77×` IoU)** |
| **`spacenet_roads`** (`SN3`) | Vegas (`5` spatial holdout tiles) | F1=`0.5391`, IoU=`0.3691`, OA=`0.8116` | **F1=`0.6230`, IoU=`0.4524`, OA=`0.8853`** | `—` | **`+0.0839` F1** |
| **`oscd_s2_change`** | `9` unseen OSCD test cities | F1=`0.1056`, IoU=`0.0557`, P=`0.0738` | F1=`0.0093`, IoU=`0.0047`, P=`0.5201` | **F1=`0.2468`, IoU=`0.1408`, P=`0.3479`** | **`+0.1412` F1 (`2.53×` IoU)** |
| **`xview2_damage`** (`5` classes) | `14` unseen Tsunami & Wildfire tiles | Macro-F1=`0.2565`, mIoU=`0.2165`, OA=`0.8713` | **Macro-F1=`0.2635`, mIoU=`0.2246`, OA=`0.8931`** | Macro-F1=`0.2627`, mIoU=`0.2223`, OA=`0.8773` | **`+0.0070` Macro-F1** (Minor F1 `0.0 -> 0.0123`) |
| **`levir_building_change`** | Official LEVIR-CD test (`20` chips) | F1=`0.0008`, IoU=`0.0004`, OA=`0.8382` | **F1=`0.0533`, IoU=`0.0274`, OA=`0.7982`** | `—` | **`+0.0525` F1** |
| **`bigearthnet_19`** | Unseen country (`Portugal`, `48` patches) | **mAP=`0.4079`, Micro-F1=`0.3097`** | mAP=`0.3462`, Micro-F1=`0.3038` | `—` | **`-0.0617` mAP** (Neg. transfer vs spatial heads) |
| **`sen12ms_sar_opt`** (`4` spectral states) | Unseen `winter` cloudy S2+S1 (`12` chips) | OA=`0.9281`, Macro-F1=`0.2407` (`SAR ON == OFF`) | OA=`0.0587`, Macro-F1=`0.0279` | `—` | Majority class (`Vegetation 92.81%`) dominance under 3 unweighted epochs |

---

## 2. Preserved Baseline vs. Multi-Modal Bengaluru -> Dhubri LULC Ablation (`epochs=8`, `seed=42`)

| Model / Variant | In-Domain OA | In-Domain Macro-F1 | OOD OA (Dhubri 2021) | OOD Macro-F1 | OOD ECE |
|---|---:|---:|---:|---:|---:|
| **Preserved `spark-gs-real-v1` Siamese U-Net** (3 seeds) | `0.7150` | `0.5414` | **`0.3602`** | **`0.2220`** | **`0.1509`** |
| **Preserved `spark-gs-real-v1` GeoShiftNet CORAL** (3 seeds) | `0.7385` | `0.5739` | `0.2343` | `0.1679` | `0.5072` |
| **New `GeoShiftMultiTaskNet` (Scratch, S2-only)** | `0.7576` | `0.5674` | `0.2653` | `0.1793` | `0.4035` |
| **New `GeoShiftMultiTaskNet` (Multi-Dataset Pretrained, S2-only)** | `0.7536` | `0.4396` | `0.1629` | `0.0847` | `0.4788` |
| **New `GeoShiftMultiTaskNet` (Pretrained + Copernicus DEM & JRC GSW)** | `0.7542` | `0.4397` | `0.1582` | `0.0820` | `0.4895` |

---

## 3. Training Curves & Checkpoints Saved
- All 8 checkpoints saved under `.cache/geoshiftnet/lake/models/checkpoints/multimodal/` (`strategy_b_*_seed42.pt` ×7 + `strategy_c_shared_multitask_seed42.pt`).
- Strategy C per-epoch losses dropped monotonically across every task (e.g. `spacenet_buildings: 0.7964 -> 0.6999 -> 0.6323`; `spacenet_roads: 0.8209 -> 0.6442 -> 0.5875`; `oscd_s2_change: 0.7121 -> 0.6553 -> 0.6200`; `sen12ms_sar_opt: 1.4762 -> 1.0807 -> 0.8686`).
- Full per-class xView2 `5×5` confusion matrices and per-epoch curves are stored verbatim in `multimodal_experiment_results.json`.
