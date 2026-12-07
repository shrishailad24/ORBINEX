# ORBINEX — Global Multi-Continent Benchmark Results (Phase 8)

**Timestamp:** `2026-12-06T22:55:41Z`  
**Device:** CPU (`PyTorch 2.10.0+cpu`)  
**Evaluation Dataset:** `10` sites across `6` continents (`Africa`, `Asia`, `Australia`, `Europe`, `North America`, `South America`)  
**Reference Product:** ESA WorldCover 10m v200 (harmonized to 10 global classes; reported strictly as reference comparison, not authoritative GT)

---

## 1. Aggregate Global Benchmark Summary (`Leave-One-Continent-Out`)

| Model | Evaluation Protocol | Global OA | Global Macro-F1 | Mean IoU | ECE (Calibration) | Brier Score | OA @ 80% Coverage | Inference Speed |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`TorchGeo_ResNet18_S2_All_MoCo_Probe`** | LOCO (Zero Leakage) | **`0.4984`** | `0.1364` | `0.1009` | `0.3694` | `0.8533` | **`0.5495`** (`+0.0511`) | `43.94 ms/tile` |
| **`GeoShiftNet_V2_1_Bengaluru_ZeroShot`** | Zero-Shot (`6` cls, Snow excl.) | `0.4328` | `0.2000` | `0.1335` | **`0.0972`** | **`0.7321`** | — | `125.25 ms/tile` |
| **`GeoShiftNet_Global_SpectralFusion_v1`** | LOCO (`2` seeds `42,43`) | `0.4315 ± 0.0061` | `0.1153 ± 0.0032` | — | **`0.1593`** | — | `0.4895` (`+0.0580`) | **`12.38 ms/tile`** |
| **`Prithvi_Tiny_Plus_Physics14_HybridProbe`** | LOCO (Zero Leakage) | `0.4088` | `0.1191` | `0.0796` | `0.4592` | `1.0278` | `0.4285` (`+0.0197`) | `256.91 ms/tile` |
| **`Prithvi_EO_2_0_Tiny_TL_LinearProbe`** | LOCO (Zero Leakage) | `0.3600` | `0.1031` | `0.0670` | `0.4917` | `1.1046` | `0.3732` (`+0.0132`) | `256.91 ms/tile` |

---

## 2. Preserved Local Benchmarks (Untouched Baseline Record)

From `.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json`:
- **GeoShiftNet V2.1 (`MultiSeed_Ind_C8`, 3 seeds):** Bengaluru In-Test OA = **`0.7541 ± 0.0117`**, Macro-F1 = **`0.5786 ± 0.0109`**, Mean IoU = `0.4629 ± 0.0109`, ECE = `0.0805 ± 0.0152`; Dhubri 2021 OOD OA = **`0.3909 ± 0.0217`**, Macro-F1 = **`0.2358 ± 0.0055`**.
- **Siamese U-Net (`ep12` + Unsup Self-ZScore + AdaBN `a=0.5`, 3 seeds):** Dhubri 2021 OOD OA = **`0.5072 ± 0.0090`**, Macro-F1 = **`0.2564 ± 0.0082`**.

---

## 3. Target Acceptance Tracking (Honest Assessment)

| Research Target Goal | Current Best Observed Global LOCO Metric | Gap & Next Action |
| :--- | :---: | :--- |
| In-domain Macro-F1 `>= 0.75` | `0.5786` (V2.1 Bengaluru `6`-class) | Not yet met (`-0.17` F1); requires richer spatial/class balance |
| Unseen-region Macro-F1 `>= 0.60` | `0.1364` (10-class LOCO across rare-class continents; `0.338` Aus) | Not met yet because single-site Leave-One-Continent-Out withholds rare biome classes (`Snow`, `Wetlands`) completely from training |
| Improve ECE Calibration | **`0.1593`** (GeoShiftNet-Global) vs `0.4917` (Prithvi linear probe) | Significant calibration gain achieved cleanly without target label leakage |
| Minimize Unsupported Reports | Abstention gains `+5.1%` to `+5.8%` OA + automatic `INCONCLUSIVE`/`REJECTED` gates | Operationalized in `Model G` & LandWatch UI |
