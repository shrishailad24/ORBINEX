# ORBINEX Phase 9 — Independent Global Generalisation Validation Plan

> **Date:** 2026-12-07
> **Scope:** Non-destructive, zero-leakage reproducibility & multi-region validation of Phase 8 checkpoints and generalisation findings.
> **Constraint:** Zero retraining of frozen checkpoints; zero mutation of `phase8_generalisation_results.json` or `global_multicontinent_benchmark.json`; zero `C:` cache writes (pinned strictly to `D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\phase9_global_validation\`).

---

## 1. Scientific Objective

Phase 8 showed that unsupervised **Target Self-ZScore + Soft-AdaBN (`α = 0.5`)** improved `Siamese U-Net (ep12)` accuracy on Dhubri OOD (`64` tiles), whereas full **AdaBN (`α = 1.0`)** degraded `GeoShiftNet V2.1 (MultiSeed_AdaBN_C8)` across `3` seeds (`42, 43, 44`).

However, two regions (**Bengaluru** in-domain and **Dhubri 2021** out-of-region) are insufficient to claim India-wide or global accuracy. Phase 9 tests:
1. Whether Phase 8's exact improvements and regressions are **100% reproducible** across frozen splits (`val`, `in_test`, `dhubri_2021`, `dhubri_2020`).
2. **Why** (mechanistically, in BatchNorm statistics, activation shifts, class-prediction collapse, and calibration error) Self-ZScore helps `Siamese U-Net` while full `AdaBN (α = 1.0)` harms `GeoShiftNet V2.1`.
3. How all five normalization/adaptation methods (`A–E`) generalize—without retraining—to **10 geographically and climatically diverse unseen regions** across 6 continents, spanning 3–4 year temporal baselines (`2020/2021` vs `2024/2025`), plus **Sentinel-1 SAR + Sentinel-2 Optical** cross-season consistency (`SEN12MS-CR`).

---

## 2. Exact Methods Under Evaluation (Seeds `42, 43, 44`, Zero Retraining)

All weights are loaded directly from frozen Phase 5–8 checkpoints under `.cache/geoshiftnet/lake/models/checkpoints/v2_continuation/`:

| Method ID | Architecture & Checkpoint Pattern | Target Input Normalization | Target BatchNorm Adaptation | Target Labels Used |
|---|---|---|---|---|
| **Method A** | `SiameseUNetBaseline(6, 6)` (`siamese_unet_ep12_seed{42,43,44}.pt`) | Source (`bengaluru_train`) `μ, σ` | None (`alpha = None`, source BN) | **0** |
| **Method B** | `SiameseUNetBaseline(6, 6)` (`siamese_unet_ep12_seed{42,43,44}.pt`) | Unlabeled target **Self-ZScore** | None (`alpha = None`, source BN) | **0** |
| **Method C** | `SiameseUNetBaseline(6, 6)` (`siamese_unet_ep12_seed{42,43,44}.pt`) | Unlabeled target **Self-ZScore** | **Soft-AdaBN (`alpha = 0.5`)** | **0** |
| **Method D1** | `GeoShiftNetV2_1(6, 6, 32, "batch", 0.1)` (`MultiSeed_Ind_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt`) | Source (`bengaluru_train`) `μ, σ` | None (`alpha = None`, source BN) | **0** |
| **Method D2** | `GeoShiftNetV2_1(6, 6, 32, "batch", 0.1)` (`MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt`) | Source (`bengaluru_train`) `μ, σ` | None (`alpha = None`, baseline source BN) | **0** |
| **Method E1** | `GeoShiftNetV2_1` (`MultiSeed_AdaBN_C8_..._seed{s}.pt`) | Source (`bengaluru_train`) `μ, σ` | **Full AdaBN (`alpha = 1.0`)** | **0** |
| **Method E2** | `GeoShiftNetV2_1` (`MultiSeed_AdaBN_C8_..._seed{s}.pt`) | Unlabeled target **Self-ZScore** | **Full AdaBN (`alpha = 1.0`)** | **0** |
| **Control (E0)** | `GeoShiftNetV2_1` (`MultiSeed_AdaBN_C8_..._seed{s}.pt`) | Unlabeled target **Self-ZScore** | **Soft-AdaBN (`alpha = 0.5`)** vs None | **0** |

> **Strict Leakage Guard:** Target normalization statistics `(μ_target, σ_target)` and AdaBN running moments `(running_mean, running_var)` are computed **exclusively** from unlabeled imagery tensors `(x, mask)`. Validation temperature (`T ≥ 1.0`) for ensemble calibration is fit **only** on `bengaluru_val` (`40` tiles).

---

## 3. Geographic, Climate & Multi-Sensor Validation Benchmark

### 3.1 Frozen Phase 8 Geographic Splits (`32 × 32` GeoTiles, `T = 3` dates, `6` S2 bands)
- **`val` (`40` tiles):** Bengaluru urban/peri-urban (`2021`).
- **`in_test` (`16` tiles):** Bengaluru held-out geographic tiles (`2021`).
- **`dhubri_2021` (`64` tiles):** Assam Brahmaputra floodplain (`2021`, unseen state & biome).
- **`dhubri_2020` (`64` tiles):** Assam Brahmaputra floodplain (`2020`, cross-year unseen test).

### 3.2 Unseen Multi-Biome Global Pilot Regions (`64 × 64` → `4 × (32 × 32)` disjoint spatial quadrants per region, `T = 2` before/after dates, `6` matched S2 bands `[B02, B03, B04, B08, B11, B12]`)
1. **Tropical Urban (Asia):** `asia_bengaluru_urban` (`2021-03-14` vs `2025-02-06`) — Tropical Savanna / Dense Urban.
2. **Monsoon River Sediment / Floodplain (Asia):** `asia_dhubri_floodplain` (`2021-03-22` vs `2025-03-19`) — Riverine Floodplain / Wetland.
3. **Tropical Forest (South America):** `south_america_manaus_forest` (`2020-09-19` vs `2024-08-27`) — Tropical Rainforest / Amazon Basin.
4. **Agricultural Cropland (North America):** `north_america_iowa_crop` (`2020-08-19` vs `2024-08-01`) — Temperate Cropland / Midwest.
5. **Subtropical Wetland (North America):** `north_america_everglades_wetland` (`2021-02-04` vs `2025-01-04`) — Subtropical Wetlands / Coastal.
6. **Dry / Semi-Arid Savanna (Africa):** `africa_nairobi_savanna` (`2021-02-27` vs `2025-01-07`) — Tropical Highland / Grassland-Urban.
7. **Hyper-Arid Desert / Irrigated Delta (Africa):** `africa_nile_arid` (`2020-08-31` vs `2024-08-15`) — Arid Desert / Irrigated Delta.
8. **Mediterranean / Semi-Arid Coast (Australia):** `australia_perth_coastal` (`2021-02-15` vs `2025-03-11`) — Arid/Mediterranean Coastal Shrubland.
9. **Temperate Mixed Urban-Crop (Europe):** `europe_munich_temperate` (`2020-08-21` vs `2024-07-31`) — Temperate Broadleaf / Urban-Crop.
10. **Alpine Snow / Excluded-Ontology Stress Test (Europe):** `europe_alps_snow` (`2020-09-13` vs `2024-09-15`) — Alpine Snow & Ice (`snow` pixels excluded via `IGNORE_INDEX`, explicitly testing taxonomy coverage limits).

> **Reference Label Disclosure:** Global pilot reference maps use harmonized **ESA WorldCover 10m v200** (`~74–77%` reported global map OA) remapped via `GLOBAL10_TO_PHASE18_6` into `[Vegetation, Water, Built-up, Bare, Cropland, Wetland]`. ESA WorldCover is explicitly treated as an **imperfect external reference map**, not ground-truth field survey.

### 3.3 Sentinel-1 SAR + Sentinel-2 Optical Multi-Sensor Physics Audit (`SEN12MS-CR`)
- **Dataset:** `.cache/orbinex-multimodal/ai_benchmark/sen12ms/sen12mscr_sar_opt_samples.npz` (`36` `128 × 128` tiles across `spring`, `summer`, `winter`; `train` vs `test_season_ood` splits).
- **Physical Checks:** Strict unit separation (`SAR VV/VH` in `dB [-32.2, 0.0]`, never optical indices on SAR), cloud-free (`s2_target`) vs cloudy (`s2_cloudy`) NDVI/MNDWI distortion vs season-invariant SAR backscatter stability, plus audit of the stored `s2_target` radiometric scale anomaly (`mean ≈ 1.09e-4`).

---

## 4. Required Metrics & Statistical Rigor

Every experiment reports:
- **Overall Accuracy (`OA`)**, **Balanced Accuracy**, **Macro-F1**, **Weighted-F1**, **Mean IoU**.
- **Per-class** `Precision`, `Recall`, `F1`, `IoU`, and `Support` across all 6 canonical classes.
- **Full `6 × 6` Confusion Matrix** aggregated per split/region.
- **Calibration & Uncertainty:** `ECE` (Expected Calibration Error), multi-class `Brier Score`, `NLL`, `Mean Entropy`, `Mean Confidence`, **Error-Detection AUROC**, and **Selective Accuracy at `100%`, `80%`, `70%` Coverage**.
- **Confidence Intervals:** **95% Geographic Block-Bootstrap CIs** (`n_boot = 200`) resampling geographically independent tiles/blocks—never individual correlated pixels.
- **Mechanistic BN & Activation Diagnostics:** Input `(μ, σ)` shift `(Wasserstein / L2)`, per-layer BatchNorm `(running_mean, running_var)` divergence across `enc1 → enc2 → bottleneck → dec2 → dec1`, and predicted-class collapse fraction (share of predictions falling on the top-1/top-2 classes).

---

## 5. LandWatch Verdict & Coverage Alignment Plan

1. Align `src/lib/landwatch/global-evidence.ts` decision states strictly to the 3 plain-English verdicts: **`CONFIRMED` | `PRELIMINARY` | `INCONCLUSIVE`** (mapping quality-rejected or blocked runs to `INCONCLUSIVE`, never exaggerating certainty without independent ground-truth evidence).
2. Add explicit `validatedCoverageStatus` / `outsideValidatedCoverage` flagging whenever the parcel lies outside the locally supervised Bengaluru / experimental Dhubri scope, surfacing clear plain-English warnings in both `globalEvidence` JSON and `LandWatchModal.tsx`.
3. Never treat model confidence as measured accuracy.

---

## 6. CPU Compute Budget & Verification Plan

- **Estimated Runtime:** `< 90 seconds` on CPU (`12` cores, `PyTorch 2.10.0+cpu`, capped to `4` threads, `0` epochs of training).
- **Storage Overhead:** `< 2 MB` JSON/CSV summary artifacts strictly under `.cache/geoshiftnet/lake/experiments/phase9_global_validation/`.
- **Test Gates:** New `src/geoshiftnet/tests/test_phase9_global_validation.py` + full `pytest` + `tsc --noEmit` + Vitest LandWatch suite.
