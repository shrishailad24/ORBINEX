# ORBINEX Phase 5 — Audited Checkpoint CPU Benchmark Report

**Generated:** `2026-12-06` (`phase5_benchmark_results.json`)  
**Hardware / Mode:** CPU (`torch`, `retraining_performed: false`, existing disk `.pt` checkpoints loaded with `strict=True`)  
**Memory Footprint Observed:** Process RSS `340.25 MB` initial $\to$ `4390.68 MB` peak across sequential multi-dataset loading (`gc.collect()` cleanup between datasets).  
**Leakage & Metric Separation Rule:** Normalization stats for `phase18_real` were fit exclusively on `splits["train"]`. All 6 cached benchmarks are reported strictly per dataset, split, sensor, and GSD — never averaged across incompatible tasks.

---

## 1. Measured Per-Dataset CPU Benchmark Table (Actual Checkpoint Forward Passes)

| Dataset & Disjoint Split | Sensor / GSD | Verified Model & Version | SHA-256 Prefix | Samples | Precision / P_macro | Recall / R_macro | F1 / Macro-F1 | IoU / mIoU | FPR | FNR | ECE | Entropy | Latency (ms/sample) |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`phase18_real` (`in_test` Bengaluru)** | S2 L2A (6ch, `10m`) | `GeoShiftNet V2.1` (`v2.1-cont`) | `3a0dbdad1d97` | 16 | `0.8067` | `0.5957` | `0.5902` | `0.4730` | `0.0646` | `0.4043` | `0.0996` | `0.5580` | `6.74` |
| **`phase18_real` (`in_test` Bengaluru)** | S2 L2A (6ch, `10m`) | `Siamese U-Net` (`baseline-v1`) | `59f19005123f` | 16 | `0.5992` | `0.5919` | `0.5727` | `0.4592` | `0.0699` | `0.4081` | `0.0704` | `0.5419` | `5.35` |
| **`phase18_real` (`in_test` Bengaluru)** | S2 L2A (6ch, `10m`) | `GeoShiftNet V1 CORAL` (`v1.0`) | `d81928234b39` | 16 | `0.5988` | `0.5866` | `0.5689` | `0.4558` | `0.0719` | `0.4134` | `0.0476` | `0.3746` | `6.51` |
| **`phase18_real` (`dhubri_2021` OOD)** | S2 L2A (6ch, `10m`) | `GeoShiftNet V2.1` (`v2.1-cont`) | `3a0dbdad1d97` | 64 | `0.4041` | `0.3149` | **`0.2314`** | `0.1516` | `0.1174` | `0.6851` | `0.1221` | `0.7761` | `5.67` |
| **`phase18_real` (`dhubri_2021` OOD)** | S2 L2A (6ch, `10m`) | `Siamese U-Net` (`baseline-v1`) | `59f19005123f` | 64 | `0.4064` | `0.3262` | `0.2214` | `0.1409` | `0.1219` | `0.6738` | `0.1734` | `0.7507` | `4.25` |
| **`phase18_real` (`dhubri_2021` OOD)** | S2 L2A (6ch, `10m`) | `GeoShiftNet V1 CORAL` (`v1.0`) | `d81928234b39` | 64 | `0.3327` | `0.1911` | `0.1516` | `0.0922` | `0.1459` | `0.8090` | `0.5164` | `0.4110` | `5.86` |
| **`OSCD` (`test` unseen cities)** | S2 L2A (6ch, `10m`) | `GeoShiftMultiTaskNet` (`strategy_b`) | `63052fe2b943` | 19 | `0.0738` | `0.1855` | `0.1056` | `0.0557` | `0.1361` | `0.8145` | `0.1188` | `0.7557` | `167.65` |
| **`OSCD` (`test` unseen cities)** | S2 L2A (6ch, `10m`) | `GeoShiftNet V2` (`s2_6ch stem`) | `d8d8d215a5f9` | 19 | `0.3291` | `0.0367` | `0.0660` | `0.0341` | `0.0044` | `0.9633` | `0.0189` | `0.3468` | `798.32` |
| **`SEN12MS-CR` (`test_season_ood`, weak ref)** | S1 (VV,VH) + S2 (6ch) | `GeoShiftMultiTaskNet` (SAR+Opt) | `4225afa74095` | 12 | `0.2320` | `0.2500` | `0.2407` | `0.2320` | `0.2500` | `0.7500` | **`0.5534`** | `0.9140` | `29.23` |
| **`SEN12MS-CR` (`test_season_ood`, weak ref)** | S2 (6ch only) | `GeoShiftMultiTaskNet` (Opt only) | `4225afa74095` | 12 | `0.2320` | `0.2500` | `0.2407` | `0.2320` | `0.2500` | `0.7500` | `0.5671` | `0.9270` | `17.64` |
| **`LEVIR-CD` (`test` split)** | VHR RGB (`3ch`, `0.5m`) | `GeoShiftNet V2` (`stem_vhr_rgb`) | `697d2d44300a` | 20 | `0.0820` | `0.0311` | `0.0451` | `0.0231` | `0.0671` | `0.9689` | `0.1292` | `0.9151` | `700.95` |
| **`xView2` (`test` disasters)** | VHR RGB (`0.5m`, 6ch pad) | `GeoShiftMultiTaskNet` (`damage5`) | `c3be7ab9b62a` | 14 | `0.2455` | `0.2754` | `0.2565` | `0.2165` | `0.1329` | `0.7246` | `0.5316` | `0.9504` | `223.68` |
| **`SpaceNet` (`non-Vegas OOD`)** | VHR RGB (`0.5m`, 6ch pad) | `GeoShiftMultiTaskNet` (`building`) | `f78d898fc44c` | 8 | `0.1793` | `0.9000` | `0.2991` | `0.1758` | `0.7569` | `0.1000` | `0.3490` | `0.8541` | `78.27` |

---

## 2. Scientific Conclusions from Real Checkpoints

1. **Geographic Domain Shift Remains Real:** `GeoShiftNet V2.1` holds `0.5902` Macro-F1 / `76.09%` OA in Bengaluru (`in_test`), dropping to `0.2314` Macro-F1 / `36.35%` OA in Dhubri OOD (`0.01` gain over `Siamese U-Net` `0.2214` F1). Neither checkpoint approaches 99% cross-region production readiness without geographic supervision/calibration.
2. **Low-Shot Benchmark Gaps (`OSCD`, `LEVIR-CD`, `xView2`, `SpaceNet`):** Existing lightweight CPU checkpoints (`v2_oscd`, `v2_levir`, `strategy_b`) show severe class-imbalance / high `FNR` (`0.81–0.97` on change classes) and high `ECE` (`0.12–0.55`).
3. **Multimodal `SEN12MS-CR` Ablation:** Adding Sentinel-1 `VV/VH` reduced `ECE` slightly (`0.5534` vs `0.5671` optical-only) on cloudy `test_season_ood` triplets, while weak spectral-index reference labels yield identical `0.2407` Macro-F1 — demonstrating that multimodal fusion models need manual reference labels before accuracy claims.
4. **Channel/Checkpoint Guards:** `verify_model_input_contract()` strictly blocks 3-band RGB inputs to 6-band models, mismatched SAR channel counts, and missing checkpoints (`ChangeFormer MiT-B1`, `SAR ResNet-34`).
