# ORBINEX Phase 5 — Sentinel-1 C-Band SAR Processing Pipeline Report

**Module:** `src/geoshiftnet/phase5/sentinel1_ingestion.py`  
**Separation Rule:** Optical indices (`NDVI`, `NDWI`, `MNDWI`, `NDBI`, `NDMI`, `NBR`, `VGRR`, `VGBR`) are strictly forbidden on Sentinel-1 SAR imagery (`assert_sar_optical_separation()` raises `SENSOR_SEPARATION_VIOLATION`).

---

## 1. Independent SAR Processing Pipeline Capabilities

1. **Product Metadata & Calibration Validation (`validate_s1_sar_metadata`):**
   - Tracks `product_type` (`GRD` | `RTC`), `instrument_mode` (`IW`), `polarizations` (`VV`, `VH`), `orbit_state` (`ascending` / `descending`), `relative_orbit`, `incidence_angle_deg`, `orbit_corrected`, `thermal_noise_removed`, `radiometric_calibration` (`sigma0` | `gamma0`), `terrain_corrected`, `representation` (`linear` | `db`), and `nodata_value`.
2. **Linear Power vs Decibel (`dB`) Isolation:**
   - Dedicated `linear_to_db()` and `db_to_linear()` helpers enforce explicit representation tracking so linear power intensities and logarithmic `dB` backscatter values are never mixed arithmetically.
   - Supports incidence-angle cosine normalization ($\gamma^0 \approx \sigma^0 / \cos\theta$) when converting `sigma0` products with valid incidence angle (`10°–65°`).
3. **Configurable Adaptive Lee Speckle Filter (`apply_sar_lee_speckle_filter`):**
   - Executes multiplicative noise suppression parameterized by `window_size` (odd `>= 3`, default `5`) and `num_looks` (default `4.4` for Sentinel-1 IW GRD).
   - Preserves `NaN` NoData margins strictly across filtering without bleeding border zeros into coastal/river pixels.
4. **Calibrated Backscatter Change (`compute_sar_backscatter_change`):**
   - Evaluates $\Delta \gamma^0_{\text{dB}} = \text{after}_{\text{dB}} - \text{before}_{\text{dB}}$ strictly in `dB` space, warns on ascending/descending `orbit_mismatch`, flags specular darkening ($\le -3.0\text{ dB}$) and rough surface gain ($\ge +3.0\text{ dB}$), and halts if valid overlap drops below `25%`.
