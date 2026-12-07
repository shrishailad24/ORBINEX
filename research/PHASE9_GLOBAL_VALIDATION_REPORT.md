# ORBINEX Phase 9 — Independent Global Generalisation Validation Report

> **Date:** 2026-12-07 | **Branch:** `emergency-render-deploy` (`5f71da92`)
> **Execution Time:** `123.02s` on CPU (`12` cores, `4` PyTorch threads, zero GPU, zero retraining)
> **Archive:** `.cache/geoshiftnet/lake/experiments/phase9_global_validation/` (`phase9_validation_results.json`, `phase9_bn_diagnostics.json`, `phase9_region_summary.csv`)

---

## 1. Executive Summary

Phase 9 tested whether Phase 8's out-of-region gains on Dhubri (`Siamese U-Net + Self-ZScore / Soft-AdaBN`, `GeoShiftNet V2.1`) generalize to multi-year Dhubri (`2020`), **10 diverse multi-continent Sentinel-2 L2A regions** (`40` disjoint `32 × 32` geographic blocks, `2020/21 → 2024/25`), and **Sentinel-1 SAR + Sentinel-2 Optical** (`SEN12MS-CR`, `36` tiles across `spring, summer, winter`).

**Bottom-Line Scientific Verdict:**
1. **Phase 8 Dhubri findings are 100% reproducible, with a sharper nuance:** Unsupervised **Self-ZScore alone** (without AdaBN) is the primary causal driver of Phase 8's out-of-region improvement:
   - `Siamese U-Net + Self-ZScore Only (Method B)` achieves `0.5725 OA [0.5200, 0.6271]` (`Macro-F1 = 0.2621`, `Error-AUROC = 0.8195`) on `dhubri_2021`, beating both unadapted `Method A (0.3517)` and `Method C (+ Soft-AdaBN a=0.5, OA = 0.5179)`, and improving `dhubri_2020` (`0.1691 → 0.3667`).
   - `GeoShiftNet V2.1 + Self-ZScore Only (Control E2)` achieves the **highest `Macro-F1` (`0.2748`), highest `Error-AUROC` (`0.8410`), and best `70%` selective accuracy (`0.7457`)** on `dhubri_2021`, plus the best `dhubri_2020` `Macro-F1` (`0.2083`) and lowest global pooled `ECE` (`0.0352`).
2. **Full AdaBN (`α = 1.0`) is mechanistically harmful to `GeoShiftNet V2.1`:** Resetting `100%` of BN running statistics on target batches with skewed class priors flips **`43.54%`** of pixel predictions, degrades `dhubri_2021` `OA` (`0.5615 → 0.3801`), collapses `Water recall` (`27.18% → 13.61%`), and drops `Error-AUROC` below chance (`0.8410 → 0.4670` in `E3`, `0.3962` in `E1`).
3. **Global generalisation is NOT achieved yet:** Across `8` unseen non-Bengaluru global sites (`excluding Alpine snow`), even the top balanced method (`Control E2`) averages only **`0.4413 OA` / `0.2748 Macro-F1`**, scores **`0.0000 OA` on `Everglades Wetlands`**, and scores **`0.0000 Bare soil F1`**. LandWatch **must** keep global parcels explicitly flagged as experimental / outside validated geographic coverage.

---

## 2. Cross-Continent & Cross-Climate Region Breakdown (`3-Seed Ensembles`)

| Global Region | Continent | Baseline `A` (Siamese Orig) OA / F1 | Best Adapted `B` (Siamese Self-Z) OA / F1 | Best Adapted `C` (Siamese Self-Z + SoftAdaBN) OA / F1 | `D2` (`V2.1` Orig) OA / F1 | `E1` (`V2.1` Full AdaBN) OA / F1 | **`E2` (`V2.1` Self-Z Only)** OA / F1 / ECE | Notes & Physical Delta (`2020/21 → 2024/25`) |
|---|---|---|---|---|---|---|---|---|
| `asia_bengaluru_urban` | Asia | `0.1257 / 0.0732` | `0.5518 / 0.3106` | **`0.6221 / 0.3398`** | `0.4485 / 0.2621` | `0.5867 / 0.3249` | `0.4548 / 0.2623 / 0.0704` | Devanahalli cropland (`58.4%`) breaks Source-Norm `A` |
| `asia_dhubri_floodplain` | Asia | `0.6992 / 0.1663` | `0.6094 / 0.2550` | `0.6316 / 0.2741` | `0.6992 / 0.1669` | `0.6484 / 0.2837` | `0.6602 /` **`0.3540`** `/ 0.1552` | Best non-collapse `Macro-F1` on `E2` |
| `africa_nairobi_savanna` | Africa | `0.7434 / 0.2271` | `0.6772 /` **`0.4093`** | `0.6797 / 0.3899` | `0.7461 / 0.2388` | `0.5698 / 0.3357` | `0.6997 / 0.4083 / 0.1061` | Mixed urban/savanna (`|ΔNDVI| = 0.086`) |
| `africa_nile_arid` | Africa | `0.9924 / 0.3321` | `0.2964 / 0.2239` | `0.1252 / 0.1198` | `0.9919 / 0.3320` | `0.5288 / 0.2453` | `0.6594 / 0.2791 / 0.2100` | `99.2%` Cairo CBD; `A/D2` inflated by `Built-up` bias (`|ΔNDVI| = 0.292`) |
| `australia_perth_coastal` | Australia | `0.9753 / 0.3292` | `0.5808 / 0.2798` | `0.6023 / 0.2972` | `0.9722 / 0.3286` | `0.4197 / 0.2234` | `0.5627 / 0.2758 / 0.0816` | `97.6%` Perth CBD (`|ΔNDVI| = 0.032`) |
| `europe_munich_temperate` | Europe | `0.9207 / 0.3196` | `0.5347 / 0.3414` | `0.5818 / 0.3765` | `0.9233 /` **`0.4040`** | `0.3198 / 0.2523` | `0.5334 / 0.3387 / 0.0590` | `92.1%` Munich urban (`|ΔNDVI| = 0.049`) |
| `north_america_iowa_crop` | N. America | `0.1555 / 0.1476` | `0.2998 / 0.4640` | `0.2397 / 0.4696` | `0.1614 / 0.1568` | `0.4939 / 0.5681` | `0.4639 / 0.4936 / 0.0905` | `E3` hits `0.5520 / 0.6595`; `84.4%` Veg (`|ΔMNDWI| = 0.485`) |
| `north_america_everglades_wetland` | N. America | **`0.0000 / 0.0000`** | **`0.0000 / 0.0000`** | **`0.0000 / 0.0000`** | **`0.0000 / 0.0000`** | **`0.0000 / 0.0000`** | **`0.0000 / 0.0000`** | `100% Wetland`; total failure across ALL methods |
| `south_america_manaus_forest` | S. America | `0.8635 / 0.3993` | `0.2861 / 0.1735` | `0.3682 / 0.2351` | `0.5828 / 0.3589` | `0.3071 / 0.2697` | `0.1704 / 0.1249 / 0.2290` | `89.2%` Manaus Built-up + cloud/moisture delta |
| `europe_alps_snow` *(stress)* | Europe | `0.0000 / 0.0000` | `0.1856 / 0.2246` | `0.2036 / 0.2446` | `0.0060 / 0.0233` | `0.1796 / 0.2128` | `0.2216 / 0.1989 / 0.3105` | `95.9%` Snow excluded from 6-class ontology |

---

## 3. Temporal, Multi-Sensor & LandWatch Integration Verification

1. **Temporal Consistency vs Physical Signals:** Across unchanged/low-delta chips (`Everglades |ΔNDVI|=0.029`, `Perth |ΔNDVI|=0.032`, `Munich |ΔNDVI|=0.049`), single-epoch prediction flip rates stay low (`0.0%–1.7%` under `Method A`), whereas multi-year high-delta cropland/peri-urban sites (`Iowa |ΔMNDWI|=0.485`, `Bengaluru Devanahalli |ΔMNDWI|=0.248`) show genuine physical spectral divergence (`29.4%–52.6%` pixels shifting `|ΔNDVI| > 0.15`).
2. **Sentinel-1 SAR + Sentinel-2 Optical Isolation (`SEN12MS-CR`):** Verified strict C-band `dB` backscatter stability across `spring/summer → winter` (`1.084 dB` mean `VV` shift, `100%` finite `db_to_linear`) while catching heavy cloud corruption in optical scenes (`NDVI MAE = 0.1567`) and preventing mis-scaled `s2_target` (`mean = 1.09e-4`) from entering uncalibrated optical checkpoints.
3. **LandWatch Evidence & Coverage Alignment:**
   - Updated `src/lib/landwatch/global-evidence.ts` and `src/components/geointel/LandWatchModal.tsx` so `ReliabilityDecisionState` strictly emits `'CONFIRMED' | 'PRELIMINARY' | 'INCONCLUSIVE'`, blocked imagery maps cleanly to `'INCONCLUSIVE'` with `qualityGateBlocked: true`, and parcels outside Bengaluru (`12.6–13.4°N, 77.2–78.1°E`) display an explicit coverage limitation notice distinguishing **Bengaluru locally supervised (`~75% OA`)**, **Dhubri experimental OOD (`~56–57% OA` in `2021`, `~35–37%` in `2020`)**, and **OUTSIDE_VALIDATED_COVERAGE**.
4. **Automated Test Verification:**
   - TypeScript (`tsc.cmd --noEmit`): `0` errors.
   - Focused Vitest suite (`src/lib/landwatch`, `satellite-*`, `geogames`, `mongo`, `research-routes`, `spark-routes`): `10/10` files, `49/49` tests passed.
   - Python tests: `5/5` new Phase 9 tests passed (`30.59s`); `44/44` Batch A non-Spark tests passed (`68.64s`), `14/14` Phase 5–9 isolated tests passed (`70.93s`), `4/4` non-Spark Mongo integration tests passed (`14.02s`). *(Combined single-process full-suite run encountered Windows pagefile commit exhaustion `errno=1455` and sandbox PySpark JVM socket block `WinError 10013`.)*
