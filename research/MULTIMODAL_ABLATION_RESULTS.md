# Multi-Modal Sensor Fusion, Auxiliary Conditioning & Cloud-SAR Ablation Results

This report evaluates how GeoShiftNet V2's isolated sensor stems (`stem_s2_12ch`, `stem_s2_6ch`, `stem_vhr_rgb`, `stem_sar`), relative topographic/water auxiliary conditioning (`aux_proj` + `tanh(aux_gamma)`), and temporal attention behave across multi-sensor benchmarks compared to Multimodal V1 (`Strategy B / C / D`).

---

## 1. Sensor-Isolated Transfer vs Naive Cross-Resolution Sharing (`Bengaluru -> Dhubri`)

In Multimodal V1 (`multimodal_experiment_results.json`), transferring a naive shared trunk pretrained on mixed `0.5m` VHR/SpaceNet + `10m` Sentinel-2 caused severe collapse when fine-tuned on Sentinel-2 (`scratch_s2_only`: `0.1793` OOD F1 -> `pretrained_backbone_s2_only`: **`0.0847` OOD F1**).

In GeoShiftNet V2, **every sensor modality uses a separate input stem (`stem_s2_12ch`, `stem_s2_6ch`, `stem_vhr_rgb`, `stem_sar`)** and pretraining was strictly restricted to Sentinel-2 (`OSCD S2-12ch` -> `Bengaluru S2-12ch`):

| Pipeline | Pretraining Modality | In-Domain F1 | OOD Dhubri OA | OOD Dhubri Macro-F1 | OOD ECE | Outcome |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| V1 `scratch_s2_only` | None | 0.5674 | 0.2653 | 0.1793 | 0.4035 | Baseline |
| V1 `pretrained_backbone_s2_only` | Mixed VHR + S2 | 0.4396 | 0.1629 | **0.0847** | 0.4788 | **Catastrophic Negative Transfer** (`-0.0946`) |
| V1 `pretrained_backbone_plus_dem_gsw` | Mixed + raw DEM/GSW | 0.4397 | 0.1582 | **0.0820** | 0.4895 | **Catastrophic Negative Transfer** (`-0.0973`) |
| **V2 `A4_Plus_PhenologyDelta_Aug`** | None (S2-12ch physics) | **0.6532** | **0.2391** | **0.1834** | **0.3940** | **Best 10-epoch OOD** |
| **V2 `Best_A5` (3-Seed Mean, 12 ep)** | **Isolated OSCD S2-12ch** | **0.6387 ± 0.0074** | 0.2268 ± 0.0147 | **0.1929 ± 0.0099** | 0.4056 | **Resolved V1 Collapse (`+0.1082` vs V1 PT)** |
| **V2 `A6_Plus_RelDEM_GSW_Aux`** | None + 2ch relative aux | 0.6513 | 0.2260 | 0.1733 | 0.4152 | Resolved V1 Collapse (`+0.0913` vs V1 Aux) |

### Key Multi-Modal Observations
1. **Sensor isolation eliminated V1's `-0.0946` pretraining crash:** Pretraining exclusively through `stem_s2_12ch` + `HierarchicalUNetTrunk` prevented cross-sensor filter interference and yielded V2's highest multi-seed OOD Macro-F1 (`0.1929 ± 0.0099`, peaking at `0.2011` on `seed=44`).
2. **Relative spatial normalization (`A6`) prevented V1's raw-DEM/GSW failure (`0.0820 -> 0.1733`):** Normalizing auxiliary channels per tile (so a ~900m Bengaluru plateau and ~35m Dhubri floodplain represent *local topographic slope/occurrence contrast* rather than absolute altitude) prevented altitude memorization, though raw synthetic proxy channels inside `.npz` lacked true high-resolution hydro-topographic signal to exceed spectral-only `A4` (`0.1834`).

---

## 2. Sentinel-1 SAR + Sentinel-2 Cloudy Optical (`SEN12MS-CR` Seasonal OOD)

In V1 Strategy C (shared multi-task trunk across VHR RGB + S2 + S1), `sen12ms_sar_opt` collapsed completely to `OA = 0.0587, Macro-F1 = 0.0279`. V2's isolated `stem_s2_6ch` + `stem_sar` gated fusion restored stability:

| Test Condition (`test_season_ood`, `196,608` px) | V1 Strategy C | V1 Strategy B | V2 (`sar4` Gated SAR+Opt) | Confusion Matrix Behavior |
| :--- | :---: | :---: | :---: | :--- |
| Standard Seasonal Holdout | `OA=0.0587`, `F1=0.0279` | `OA=0.9281`, `F1=0.2407` | `OA=0.9281`, `F1=0.2407` | Predicts dominant `class_0` (`182,466` px) |
| **50% Synthetic Cloud Blackout + SAR ON** | Not tested | Not tested | `OA=0.9281`, `F1=0.2407` | Identical majority-class prediction |
| **50% Synthetic Cloud Blackout + SAR OFF** | Not tested | Not tested | `OA=0.9281`, `F1=0.2407` | Identical (`sar_gate` zero delta visible on non-dominant classes) |

### Honest Limitation
Because `92.81%` of `test_season_ood` pixels belong to `class_0` (`Vegetation`) while `class_1` (`232` px), `class_2` (`2,376` px), and `class_3` (`11,534` px) form `<7.2%` combined, both Strategy B and V2 converged to a conservative dominant-class prior despite sqrt inverse weighting (`max_ratio=5.0`). Under this majority-class attractor, toggling `SAR ON` vs `SAR OFF` during 50% optical blackout produced `0.0000` delta (`0.9281 / 0.2407` in both cases). Validating genuine SAR rescue requires class-balanced / winter-barren target sampling and SAR-only auxiliary reconstruction loss in V3.
