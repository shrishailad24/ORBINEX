# ORBINEX Phase 6 — Geographic Generalisation Diagnosis (Bengaluru vs Dhubri)

**Data Sources:** `.cache/geoshiftnet/phase18_real/*.npz`, `shift_and_frozen_baselines.json`, `v2_continuation_results.json`  
**Zero Target Leakage:** Zero Dhubri pixels or labels were used for training, normalization fitting, or checkpoint selection.

---

## 1. Why Does Dhubri OOD Macro-F1 Drop From `59.02%` (Bengaluru) to `23.14%`?

Empirical analysis across `73,728` Bengaluru training pixels vs `65,536` Dhubri 2021 pixels identifies **five compounding scientific causes**:

### Cause 1 — Extreme Land-Cover Prior Imbalance (`25×` & `10×` Regime Inversion)
| Class | Bengaluru Train (`N=73,728 px`) | Dhubri 2021 OOD (`N=65,536 px`) | Regime Shift |
|---|---:|---:|---|
| **Built-up** | **35.463%** (`26,146 px`) | **1.384%** (`907 px`) | **25.6× decrease** |
| **Water** | **2.165%** (`1,596 px`) | **23.280%** (`15,257 px`) | **10.8× increase** |
| **Bare soil / sediment** | **0.993%** (`732 px`) | **7.344%** (`4,813 px`) | **7.4× increase** |
| **Cropland** | 24.513% (`18,073 px`) | **51.932%** (`34,034 px`) | **2.1× increase** |
| **Vegetation** | 36.861% (`27,177 px`) | 16.007% (`10,490 px`) | 2.3× decrease |
| **Wetland** | **0.005%** (`4 px`, `0` in Val!) | 0.053% (`35 px`) | Near-zero supervision (`0.000` F1 across all models) |

### Cause 2 — Severe Physical Covariate Shift Across Every Spectral Band (`PSI >= 0.25`)
Measured 10-bin Population Stability Index (`PSI`) and standardized mean difference (`Bengaluru Train -> Dhubri 2021`):
- **`B08 (NIR)`**: `0.18934 -> 0.13643`, **`PSI = 1.6076`**, std diff `-1.0899` (extreme shift)
- **`B02 (Blue)`**: `0.03246 -> 0.02286`, **`PSI = 1.2588`**, std diff `-0.3817`
- **`NDWI`**: `-0.67778 -> -0.60033`, **`PSI = 0.7531`**
- **`B03 (Green)`**: `0.05059 -> 0.03907`, **`PSI = 0.7427`**
- **`MNDWI`**: `-0.69340 -> -0.67976`, **`PSI = 0.6892`**
- **`NDBI`**: `+0.01589 -> +0.05866`, **`PSI = 0.5846`**
- **`NDMI`**: `+0.21281 -> +0.11275`, **`PSI = 0.5345`**
- `11 / 12` spectral features exceed `PSI = 0.25` (critical distribution shift threshold).

### Cause 3 — Spectral Physics Inversion on Turbid River Water (`72.4%` Water Misclassified as Built-up)
In Bengaluru (`train`), **`Water`** consists of dark, low-turbidity urban tanks (`B04=0.0083`, `B11=0.0130`, `NDWI=+0.0043`, `NDBI=-0.0230`).  
In Dhubri, the Brahmaputra carries heavy Himalayan silt/sediment (`B04=0.0872`, `B08=0.1064`, `B11=0.1673`, **`NDWI=-0.1733`**, **`NDBI=+0.1856`**). Its bright Visible+SWIR1 signature overlaps directly with Bengaluru `Built-up` (`B04=0.0878`, `B11=0.1871`, `NDBI=+0.0478`), causing baseline models (`C0`) to misclassify **`11,045 / 15,257` (`72.4%`)** Dhubri Water pixels and **`4,731 / 4,813` (`98.3%`)** dry Brahmaputra sediment bar pixels as `Built-up`.

### Cause 4 — Coarse Label Noise & Settlement Canopy Conflation on Dhubri `Built-up`
In `phase18_real`, pixels labeled `Built-up` in `Dhubri 2021` (`907` pixels) exhibit mean **`NDVI = 0.8370`** and `NDWI = -0.8857` (dense green canopy mixed with small homesteads at `10m` coarse resolution), whereas Bengaluru `Built-up` has **`NDVI = 0.4223`**. Even an oracle pixel classifier trained on Bengaluru physical spectra cannot map `NDVI = 0.837` dense vegetation to `Built-up` without spatial/contextual priors or label cleanup.

### Cause 5 — Seasonal, Acquisition & Masking Differences + Uncertainty Miscalibration
- `Invalid frame percentage` differs across multi-temporal cubes (`dhubri_brahmaputra_2021.npz` contains `NaN` masked observations handled via `valid_mask`, whereas Bengaluru train has `0.41%` invalid frames).
- Under domain shift, `GeoShiftNet V1 CORAL` (`ECE = 0.5164`), `GroupNorm C9` (`ECE = 0.4478`), and `TorchGeo ResNet50 SeCo Linear` (`ECE = 0.54626`) become sharply overconfident on wrong predictions; only `GeoShiftNet V2.1 C8` (`ECE = 0.12213`) and adaptive normalization / uncertainty abstention (`AURC` `0.6718 -> 0.6271` dual entropy+AOA gate) flag unreliable regions honestly (`mean_entropy = 0.7761` in Dhubri vs `0.5580` in Bengaluru).

---

## 2. Actionable Scientific Conclusion

Because Dhubri OOD degradation stems from **both** genuine physical turbidity/sediment shift **and** coarse `10m` tree-occluded label noise, chasing synthetic `90%+` numbers would require overfitting Dhubri labels. The defensible research contribution for ORBINEX is **uncertainty-aware, shift-resilient prediction with explicit Area-of-Applicability (AOA) & abstention reporting** paired with fine-tuning **TorchGeo SeCo / SSL4EO encoders** on diverse multi-river/rural training regions (without touching Dhubri test holdouts).
