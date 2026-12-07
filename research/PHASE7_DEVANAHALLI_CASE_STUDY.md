# ORBINEX Phase 7 — Devanahalli, Bengaluru Case Study Report

**Date:** 2026-12-06  
**Area of Interest:** Devanahalli / Kempegowda North Corridor, Bengaluru, India  
**Coordinates:** Center `13.2107°N, 77.6762°E` | Bounding Box `[77.667, 13.202, 77.685, 13.220]` (`~3.9 km²`)

---

## 1. Live Satellite Observation Discovery & Co-Registration (`task-4968`)

LandWatch triggered a custom multi-date monitoring run (`POST /api/properties/prop_c3668a1e-586/observations`) against live **Element84 Earth Search STAC** (`sentinel-2-l2a`):

| Pass | Selected STAC Scene ID | Acquisition Date | Resolution | Co-Registration (`aligner.py`) |
|---|---|---|---|---|
| **Before (Historical)** | `S2B_43PGQ_20180114_0_L2A` | `2018-01-14` | `10 m` GSD | `coRegistrationStatus: "GOOD"` |
| **After (Comparison)** | `S2C_43PGQ_20260117_0_L2A` | `2026-01-17` | `10 m` GSD | Aligned PNGs generated (`.cache/satellite-aligned/aligned_*_3aa130d934e60ec9.png`) |

**Temporal Baseline:** `2,925 days` (`8.0 years`) between January 2018 and January 2026.

---

## 2. Automated RGB Composite Proxy Analysis vs Scientific Interpretation

Executed via `src/lib/satellite/analyzer.py` (`Visible RGB Multi-Temporal Proxy Analysis (Preview/Composite Raster)`):

| Indicator (Visible RGB Proxy) | Measured % Valid Pixels | Measured Area (`km²`) | Pixel Count | Physical Caveat |
|---|---:|---:|---:|---|
| **Visible Green-Red Decrease** *(vegetation browning / clearing proxy)* | `66.85%` | `2.61 km²` | `24,452 px` | Includes dry grass, harvested peri-urban cropland, and atmospheric/exposure variance — NOT true NIR NDVI. |
| **Visible Green-Red Increase** *(regrowth / greening proxy)* | `14.08%` | `0.55 km²` | `5,152 px` | Reflects localized irrigated plots / parks. |
| **Visible Green-Blue Moisture Shift** | `+3.73%` net | `0.15 km²` net | `+6,789` / `-5,426 px` | Sensitive to shallow puddles, shadows, and dark asphalt. |
| **Brightness / Bare-Surface Disturbance** | `20.52%` | `0.80 km²` | `7,506 px` | Captures exposed soil, construction grading, bright rooftops, and roads. |
| **Union Total Variance** | `95.1%` | `~3.71 km²` (`3,708,926.78 m²`) | Combined | Heatmap saved to `.cache/satellite-aligned/lw_heatmap_c0600cc84c53.png`. |

**Why LandWatch Correctly Gated Result as `INCONCLUSIVE` (`confidence: 0.1`):**
1. Over an `8.0`-year (`2,925`-day) interval, `95.1%` of pixels changed in visible 8-bit RGB brightness/ratio space even across stable agricultural parcels due to soil tillage, moisture differences, and contrast stretch.
2. As `limitations` explicitly discloses, visible RGB ratios (`VGRR`, `VGBR`, mean brightness) **do not use Sentinel-2 NIR/SWIR bands (`B08`, `B11`, `B12`)**. Field validation or multi-band GeoShiftNet inference is required before legal/enforcement escalation.

---

## 3. Preserved PyTorch GeoShiftNet V2.1 & Siamese U-Net Comparison (`task-4982`)

On **16 held-out Bengaluru urban/peri-urban Sentinel-2 6-band L2A tiles (`[B02, B03, B04, B08, B11, B12]` @ `32x32`)** (`phase18_real` `in_test`, same regional biome as Devanahalli):

| Model Checkpoint (Zero Retraining) | Overall Accuracy | Macro-F1 (Phase 6 `task-4820`) | CPU Latency | Predicted Bengaluru Class Mix (`task-4982`) |
|---|---:|---:|---:|---|
| **GeoShiftNet V2.1 (MultiSeed AdaBN C8)** | **`76.09%`** (`0.7609`) | **`0.5902`** | `6.6 ms/tile` | Built-up `41.63%`, Cropland `32.70%`, Vegetation `24.97%`, Water `0.68%`, Bare soil `0.01%` |
| **Siamese U-Net Baseline (ep12)** | `73.86%` (`0.7386`) | `0.5727` | `4.08 ms/tile` | `all_finite: true` |

*Key Contract Distinction:* `GeoShiftNet V2.1` requires all `6` L2A surface reflectance channels (`B02, B03, B04, B08, B11, B12`). `resolveVerifiedModelAndCheckBands()` correctly blocks applying it to 3-band RGB composite previews.

---

## 4. PDF Intelligence Dossier Generation (`task-4952`)

`POST /api/satellite/report` (mode: `FULL_INTELLIGENCE_DOSSIER`) succeeded for `Devanahalli, Bengaluru (Phase 7)`:
- **HTTP Status:** `200 OK`
- **Content-Type:** `application/pdf`
- **Size:** `13,003 bytes`
- **Signature Verified:** Starts with `%PDF-1.4`.
