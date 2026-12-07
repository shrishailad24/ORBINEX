# ORBINEX — GeoShiftNet 95% Accuracy & Cross-Biome Generalisation Improvement Plan

**Audit Baseline Date:** 2026-12-04  
**Versioned Output Paths:** `.cache/geoshiftnet/lake/experiments/v2_95_mission/` & `.cache/geoshiftnet/lake/models/checkpoints/v2_95_mission/` (all prior Phase 18 / `spark-gs-real-v1` / Multimodal v1 checkpoints and JSONs remain unmodified).

---

## 1. Phase 0 Baseline Inventory & Empirical Bottlenecks Diagnosed

| Task / Benchmark | OOD Test Condition | Prior Baseline Result | Root Cause Limiting Generalisation / Accuracy |
|---|---|---:|---|
| **`Bengaluru -> Dhubri` LULC** (`spark-gs-real-v1`) | Unseen Brahmaputra Floodplain (`64` tiles) | `GeoShiftNet CORAL` F1=`0.1679` (`OA=0.2343`, `ECE=0.5072`); `Siamese U-Net` F1=`0.2220` (`OA=0.3602`, `ECE=0.1509`); Scratch `MultiTask` In-OA=`0.7576`, OOD F1=`0.1793` | **1)** Severe class imbalance (`Water 1.55%`, `Bare 1.10%` vs `Built-up 35.7%` in Bengaluru; reversed in Dhubri `Water 23.3%`, `Cropland 51.9%`); **2)** Single-scale `32×32` encoder (`5px` receptive field) vs U-Net pyramid + early/late phenology delta; **3)** Missing scale-invariant indices (`NDVI, NDWI, MNDWI, NDBI`); **4)** RGB zero-padding corrupted NIR/SWIR filters (`-9.46 pts`); **5)** Unconstrained `T=0.9136 < 1` sharpened wrong OOD logits |
| **`SpaceNet Buildings`** (`SN2`) | `Vegas -> unseen Paris` (`8` tiles) | `F1 = 0.4747`, `IoU = 0.3112`, `OA = 0.8111` | Short `3`-epoch budget, no U-Net skip pyramid, BCE+Dice sub-optimal on sharp tiny roofs |
| **`SpaceNet Roads`** (`SN3`) | `Vegas` spatial holdout (`5` tiles) | `F1 = 0.6230`, `IoU = 0.4524`, `OA = 0.8853` | Narrow road connectivity penalized without Tversky/clDice-like recall balance + longer schedule |
| **`OSCD Sentinel-2 Change`** | `9` unseen test cities | `F1 = 0.2468`, `IoU = 0.1408`, `OA = 0.9355` | Only `3` epochs without 12-ch S2 indices (`NDVI/NDBI/NDWI`) or multi-scale Siamese skip decoder |
| **`LEVIR-CD Building Change`** | `20` test chips (`0.5m`) | `F1 = 0.0533`, `IoU = 0.0274`, `OA = 0.7982` | Insufficient capacity/schedule and severe ~`84%` unchanged imbalance |
| **`xView2 Damage`** | `14` unseen tsunami & wildfire tiles | `Macro-F1 = 0.2635`, `mIoU = 0.2246`, `OA = 0.8931` | `~85%` background dominates rare `Minor/Major/Destroyed` damage pixels |
| **`BigEarthNet-19`** | `Austria/Finland -> Portugal` | `mAP = 0.4079`, `Micro-F1 = 0.3097` | Shared spatial trunk interfered with global scene pooling |
| **`SEN12MS-CR`** (`S1+S2`) | `spring/summer -> winter` | `OA = 0.9281`, `Macro-F1 = 0.2407` (`SAR ON == OFF`) | `92.81%` class imbalance & clear winter optical made SAR unnecessary under unweighted CE |

---

## 2. Targeted Scientific Interventions (`GeoShiftNetV2`)

1. **Sensor-Isolated Stems (Zero Cross-Band Contamination):** Dedicated `Sentinel2MSIStem(12->48)` (6 raw bands + 6 scale-invariant spectral indices: `NDVI, NDWI, MNDWI, NDBI, NDMI, BrightRatio`), `VHRRGBStem(3->48)` (Maxar 0.3–0.5m RGB), and `SARModalityEncoder(2->48)`. Zero-padded RGB data never enters NIR/SWIR filters.
2. **Hierarchical Skip-Connected `ResidualUNet + Temporal Attention + Phenology Delta` (`GeoShiftNetV2`):** Combines `Siamese U-Net`'s 3-level downsampling pyramid (`H -> H/2 -> H/4`) and early-vs-late seasonal change features (`|z_last - z_first|`) with `GeoShiftNet`'s masked 4-head Temporal Attention + Channel Squeeze-Excitation (`SEBlock`).
3. **Imbalance & Domain-Shift Robust Objectives:** Smoothed square-root class weighting + Focal + Dice (`power=0.5`, capped `max_ratio=6.0`) for `Bengaluru -> Dhubri`; Tversky+Focal (`alpha=0.35, beta=0.65`) + dihedral augmentation (`D4` flips/90° rotations) + Cosine Warmup LR (`10–14` epochs) for infrastructure & change benchmarks.
4. **Honest Selective Calibration (`T >= 1.0` Constraint):** Constrains temperature scaling (`T >= 1.0`) so validation scaling never sharpens overconfident OOD logits, paired with Latent AOA Distance (`GeoApplicabilityEstimator`) returning `"Insufficient evidence — human verification required"` cleanly.
5. **Cloud-Blackout SAR Evaluation (`SEN12MS-CR`):** Evaluates `S1+S2` vs `S2-only (zero SAR)` specifically under **simulated 50% optical cloud blackout** on unseen winter scenes to measure real SAR rescue lift.
