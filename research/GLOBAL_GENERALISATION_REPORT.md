# ORBINEX — Cross-Continent Geo-Shift & Generalisation Analysis (Phase 5)

**Source Results:** `.cache/global_intel/benchmarks/global_multicontinent_benchmark.json`

---

## 1. Per-Continent Performance Matrix (Leave-One-Continent-Out, Zero Test Leakage)

| Held-Out Continent (Test Regions) | `GeoShiftNet V2.1` *(Bengaluru Zero-Shot, 6-cls)* | `TorchGeo ResNet18 S2` *(LOCO, 10-cls)* | `Prithvi-EO-2.0-tiny-TL` *(LOCO, 10-cls)* | `Prithvi + Physics14` *(LOCO, 10-cls)* | `GeoShiftNet-Global-Fusion` *(LOCO, 10-cls)* |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Africa** (`nairobi`, `nile_arid`) | `0.663` avg site OA | **`0.7314` OA** / `0.1932` F1 | `0.3733` OA / `0.1774` F1 | `0.4962` OA / `0.2240` F1 | `0.6985` OA / `0.1936` F1 (`0.1507` ECE) |
| **Asia** (`bengaluru`, `dhubri`) | `0.529` avg site OA | `0.3525` OA / `0.1454` F1 | `0.4266` OA / `0.1670` F1 | **`0.4407` OA** / `0.1808` F1 | `0.4327` OA / `0.1529` F1 (`0.2283` ECE) |
| **Australia** (`perth_coastal`) | `0.4890` OA / `0.2581` F1 | `0.8921` OA / `0.2901` F1 | `0.4800` OA / `0.2318` F1 | `0.6836` OA / `0.3085` F1 | **`0.9751` OA** / **`0.3381` F1** (`0.0796` ECE) |
| **Europe** (`munich`, `alps_snow`) | `0.371` avg site OA | `0.4406` OA / `0.1766` F1 | `0.4385` OA / `0.1866` F1 | `0.4396` OA / **`0.2001` F1** | **`0.4666` OA** / `0.1544` F1 (`0.1914` ECE) |
| **North America** (`iowa_crop`, `everglades`) | `0.210` avg (`0.000` Everglades!) | **`0.2968` OA** / **`0.2219` F1** | `0.0778` OA / `0.0674` F1 | `0.1056` OA / `0.1139` F1 | `0.0052` OA / `0.0771` F1 *(OOD fail)* |
| **South America** (`manaus_forest`) | `0.0901` OA (`0.0968` F1) | `0.4497` OA / `0.2189` F1 | **`0.4873` OA** / **`0.2836` F1** | `0.4407` OA / `0.2742` F1 | `0.0730` OA / `0.1143` F1 *(OOD fail)* |

---

## 2. Diagnostic Findings & Failure Cases

1. **Geographic & Biome Covariate Shift:**
   - **Everglades Subtropical Wetlands (`0.000`–`0.09` OA across multiple models):** Herbaceous flooded sawgrass marsh exhibits spectral mixing between `Water`, `Wetlands`, and `Cropland/Grass` absent from European/African/Australian training folds.
   - **Amazonian Closed Canopy (`south_america_manaus_forest`):** Prithvi-EO-2.0-tiny-TL and TorchGeo SSL features generalized significantly better (`44.97–48.73%` OA) than lightweight 14ch CNN (`7.30%` OA) or Bengaluru-trained GeoShiftNet V2.1 (`9.01%` OA), demonstrating the value of large-scale self-supervised geospatial pretraining in unseen forest canopies.
   - **European Alpine Snow & Ice (`europe_alps_snow`):** Preserved 6-class Bengaluru models cannot represent class `8: Snow and ice` at all without re-mapping into the 10-class global schema.
2. **Selective Prediction / Abstention Value:**
   - Abstaining on the highest-uncertainty `20%` of pixels across all 6 continents improved overall accuracy from `49.84% -> 54.95%` (`+5.11%`) on `TorchGeo_ResNet18_S2` and `43.15% -> 48.95%` (`+5.80%`) on `GeoShiftNet_Global_SpectralFusion_v1`.

*(Preserved Bengaluru In-Domain `75.41%` OA / `0.5786` Macro-F1 and Dhubri OOD `39.09%` OA / `0.2358` Macro-F1 remain untouched in `phase8_generalisation_results.json`.)*
