# ORBINEX — Sensor-Separated Remote Sensing Methodology (V2)

**Audit Date:** 2026-12-06  
**Scope:** Eliminating optical/SAR cross-contamination in the ORBINEX Satellite Intelligence & GeoShiftNet pipeline  
**Status:** `VERIFIED`

---

## 1. Critical Defect Found in V1 Pipeline

In the V1 pipeline (`src/app/api/satellite/report/route.ts` lines 306–314 and `src/lib/satellite/report_generator.py` lines 464, 508–511, 611, 653, 825–833, 852–887):
- Regardless of whether the upstream scene came from **Sentinel-1 C-band SAR** or **Sentinel-2 Optical**, the report generator hardcoded:
  - *"surface reflectance"* phrasing on Page 3
  - **`VGRR = (G - R) / (G + R + 1e-4)`** (`Visible Green-Red Ratio`)
  - **`VGBR = (G - B) / (G + B + 1e-4)`** (`Visible Green-Blue Ratio`)
  - **`Bri = (R + G + B) / 3`** (`Visible Brightness`)
  - Gateway attribution hardcoded to `Copernicus Sentinel-2 Previews`.

**Scientific Consequence:** Applying visible-band optical green/red/blue channel ratios to a grayscale/false-color Sentinel-1 SAR backscatter quick-look raster is **physically invalid**. SAR amplitude/dB values measure radar dielectric properties, surface roughness, and corner reflections — not chlorophyll absorption (`Red` vs `NIR`/`Green`) or water turbidity reflectance (`Green` vs `Blue`).

---

## 2. Strict Modality Separation Standard (V2 Architecture)

ORBINEX V2 enforces strict sensor-modality typing (`classify_sensor_modality` in `src/geoshiftnet/v2/dhubri_raster_audit.py`, mirrored in `report/route.ts` and `report_generator.py`) with explicit provenance badges:

| Modality Class | Required Input Data | Valid Mathematical Formulation | Provenance Badge | Prohibited Operations |
|---|---|---|---|---|
| **A. Sentinel-1 C-Band SAR (RTC Calibrated)** | Radiometrically Terrain-Corrected (`gamma0` / `sigma0`) VV & VH linear backscatter GeoTIFFs (`sentinel-1-rtc` or SNAP-calibrated GRD) | $\gamma^0_{\text{dB}} = 10\log_{10}(\gamma^0_{\text{lin}})$ <br> $\Delta \gamma^0_{\text{dB}} = 10\log_{10}\!\left(\frac{\text{VV}_{\text{after}} + \varepsilon}{\text{VV}_{\text{before}} + \varepsilon}\right)$ <br> $\text{RVI}_{\text{dual}} = \frac{4\,\text{VH}}{\text{VV} + \text{VH}}$ | `VERIFIED` (only if DEM RTC LUT + co-registered pair verified); otherwise `BLOCKED` / `UNVERIFIED` | **NEVER** compute VGRR, VGBR, NDVI, or *"optical surface reflectance"*; never quantify `km²` vegetation cover from uncalibrated PNG previews. |
| **B. Sentinel-2 L2A Multispectral Optical (Native COG)** | Level-2A Bottom-of-Atmosphere (BOA) Cloud-Optimized GeoTIFFs (`B02, B03, B04, B08` at 10 m; `B11, B12, SCL` at 20 m resampled to 10 m UTM grid) | BOA Scaling (`PB >= 04.00`):<br> $\rho = \operatorname{clip}\!\left(\frac{\text{DN} - 1000}{10000}, 0, 1\right)$ <br> $\text{NDVI} = \frac{B08 - B04}{B08 + B04}$ <br> $\text{NDWI} = \frac{B03 - B08}{B03 + B08}$ <br> $\text{MNDWI} = \frac{B03 - B11}{B03 + B11}$ <br> $\text{NDBI} = \frac{B11 - B08}{B11 + B08}$ <br> $\text{NDMI} = \frac{B08 - B11}{B08 + B11}$ | `VERIFIED` | **NEVER** omit the `-1000` BOA offset on `PB >= 04.00` scenes (produces `+0.10` reflectance bias); always mask `SCL` clouds/shadows/cirrus (`{0, 1, 3, 8, 9, 10}`). |
| **C. Visible Optical RGB Preview / TCI** | 8-bit `True Color Image` (`Red, Green, Blue` without NIR/SWIR/SCL) | $\text{VGRR} = \frac{G - R}{G + R + \varepsilon}$ <br> $\text{VGBR} = \frac{G - B}{G + B + \varepsilon}$ <br> $\text{Bri} = \frac{R + G + B}{3}$ | `EXPERIMENTAL` | Must be explicitly labeled as **non-calibrated visible proxy indicators** (`nir_swir_bands_used = false`), never equivalent to NDVI/MNDWI or field-validated accuracy. |
| **D. Cross-Sensor (S1 Before vs S2 After) or Missing Asset** | Mismatched physical modalities or unavailable calibration | Visual/metadata side-by-side archival inspection only | `BLOCKED` or `INSUFFICIENT EVIDENCE` | Direct pixel differencing, transition matrices, and changed `km²` totals are **disabled**. |

---

## 3. Why Processing Baseline (`PB >= 04.00`) Offset & `SCL` Masking Are Mandatory

1. **ESA Processing Baseline `04.00+` BOA Offset (`-1000` DN) & Element84 STAC Quirk (`earthsearch:boa_offset_applied`):**
   - Collection-1 ESA SAFE products (`s2:processing_baseline >= "04.00"`) add a `+1000` DN offset (`DN = reflectance * 10000 + 1000`).
   - **Critical Empirical Audit Finding:** On AWS Earth Search v1 COGs (`S2B_45RYJ_20200214_1_L2A` PB `05.00` and `S2B_45RYJ_20240210_0_L2A` PB `05.10`), the STAC property `earthsearch:boa_offset_applied` is **`True`**, meaning Element84's COG ingester **already stripped the `+1000` offset** (`2024-02-10` `SCL=6` water median DN = `699.5` in Red, `SCL=4` vegetation median DN = `613` in Red, `2802` in NIR) even though `raster:bands[0].offset` still reports `-0.1`.
   - Subtracting `1000` a second time when `earthsearch:boa_offset_applied == True` clamps valid dark water and vegetation reflectance (`DN < 1000`) to `0.0`, corrupting normalized difference indices. ORBINEX V2 checks `pb >= 4.0 and not earthsearch:boa_offset_applied` before subtracting `1000`.
2. **ESA Scene Classification Layer (`SCL`) Masking:**
   - Classes masked out prior to multi-temporal differencing: `0` (No Data), `1` (Saturated/Defective), `3` (Cloud Shadow), `8` (Cloud Medium Prob.), `9` (Cloud High Prob.), and `10` (Thin Cirrus).
   - Percentages and areas (`km²`) are normalized strictly over the **joint valid overlap** (`valid_before AND valid_after`), with masked pixels reported separately as **epistemic mask uncertainty** (`mask_epistemic_uncertainty_km2`).

---

## 4. Separation Between Physical Change Indicators & AI Model Evaluation

ORBINEX strictly separates:
1. **Unsupervised Physical Spectral Differencing (NDVI, MNDWI, NDBI):** Deterministic radiometric indicators over native `10 m × 10 m` (`100 m²/pixel`) pixels with threshold sensitivity bounds (`±0.03`).
2. **Learned Domain-Shift AI Models (GeoShiftNet V2.1 / Siamese U-Net / Dual-Gate):** Evaluated on held-out labeled benchmarks (`OSCD`, `SpaceNet`, `xView2`, `DynamicEarthNet`), where current out-of-distribution generalization remains **`0.2358 ± 0.0055` F1** (`GeoShiftNet V2.1 C8_SiameseV2_Raw6_RadJitter` vs **`0.2220` F1** frozen `Siamese U-Net`). Quantitative heuristics are never presented as 90%+ field-validated accuracy.
