# ORBINEX — Dhubri Multi-Temporal Calibrated Change Analysis Report (V2)

**Audit Date:** 2026-12-06  
**AOI:** Dhubri Riverine & Border Sector, Assam, India (`26.0200°N, 89.9800°E`, `99.59 km²` WGS84 polygon; `104.35 km²` enclosing UTM `EPSG:32645` `10 m` grid)  
**Optical Pair:** `S2B_45RYJ_20200214_1_L2A` (`2020-02-14`) vs `S2B_45RYJ_20240210_0_L2A` (`2024-02-10`) — **`1,456` days (`4` days seasonal offset)**  
**SAR RTC Pair:** `S1A_..._20200220T120510_..._rtc` (`2020-02-20`) vs `S1A_..._20240223T120533_..._rtc` (`2024-02-23`) — **Ascending Orbit `114` (`gamma0` VV/VH dB)**  
**Status:** `VERIFIED` (Sensor-separated physical measurements with explicit uncertainty bounds)

---

## 1. Executive Summary

Independent, cross-sensor verification between **Sentinel-2 L2A Multispectral Optical (`10 m`)** and **Sentinel-1A C-Band SAR RTC (`10 m`, `γ0 dB`)** confirms extensive, dry-season-consistent fluvial geomorphological change across the braided Brahmaputra corridor near Dhubri between **February 2020** and **February 2024**:
- **Open Surface Water Contraction & Channel Migration (`MNDWI`):** Surface water area fell from **`24.2648 km²` (`2020-02-14`)** to **`12.1829 km²` (`2024-02-10`)** — a net surface water decrease of **`-12.0819 km²` (`-11.589%` of valid overlap)** driven by **`16.1113 km²`** of shallow channel abandonment / bar emergence offset by **`5.0297 km²`** of active thalweg scour & channel capture (`[4.9939–5.0535 km²]`).
- **Floodplain Char Greening & Agricultural Stabilization (`ΔNDVI > +0.15`):** Emerging mid-channel *char* islands and winter floodplain cultivation expanded vegetated cover across **`19.3454 km²` (`18.556%` valid, sensitivity `[14.1046–25.3946 km²]`)**, while localized riverbank erosion/clearing totaled **`0.6532 km²` (`0.627%` valid, sensitivity `[0.4038–0.9737 km²]`)**.
- **Independent SAR Structural Confirmation (`ΔVV γ0`):** Co-orbit Sentinel-1A RTC backscatter shows **`22.8269 km²`** of `> +3 dB` roughening (emergent dry sandbars / vegetation replacing smooth water) and **`5.8395 km²`** of `< -3 dB` specular darkening (new inundated channels below `-16 dB`), closely mirroring the optical `MNDWI` migration pattern.

---

## 2. Track A — Calibrated Sentinel-2 L2A Multispectral Results (`EPSG:32645`, `10 m`)

| Class / Metric | Definition (Disjoint Classification) | Pixel Count (`100 m²/px`) | % Valid Overlap (`1,042,530` px) | Measured Area (`km²`) | Threshold Sensitivity (`±0.03`) |
|---|---|---|---|---|---|
| **Active Channel Expansion (Water Gain)** | `~water_2020 & water_2024 & ΔMNDWI > +0.05` | `50,297` | `4.825%` | **`5.0297 km²`** | `4.9939 – 5.0535 km²` |
| **Channel Silting / Bar Emergence (Water Loss)** | `water_2020 & ~water_2024 & ΔMNDWI < -0.05` | `161,113` | `15.454%` | **`16.1113 km²`** | `15.6833 – 16.4471 km²` |
| **Vegetation / Canopy Loss** | `ΔNDVI < -0.15 & NDVI_2020 > 0.20` (non-water shift) | `6,532` | `0.627%` | **`0.6532 km²`** | `0.4038 – 0.9737 km²` |
| **Floodplain / Char Greening Gain** | `ΔNDVI > +0.15 & NDVI_2024 > 0.20` (non-water shift) | `193,454` | `18.556%` | **`19.3454 km²`** | `14.1046 – 25.3946 km²` |
| **Exposed Sandbar / Bare Soil / Built Brightening** | `ΔNDBI > +0.08` or `(ΔBri > +0.04 & NDVI_24 < 0.20)` | `178,551` | `17.127%` | **`17.8551 km²`** | `11.5895 – 26.9585 km²` |
| **Disjoint Union Changed Footprint** | Exact sum of the 5 disjoint classes above | **`589,947`** | **`56.588%`** | **`58.9947 km²`** | Unchanged/Stable: `45.2583 km²` (`43.412%`) |

- **Mean Absolute Spectral Shifts:** `mean |ΔNDVI| = 0.1332`, `mean |ΔMNDWI| = 0.2210`.
- **Optical Visual Evidence:** `.cache/geoshiftnet/lake/experiments/dhubri_v2_audit/dhubri_v2_scientific_panel.png` and `dhubri_s2_change_heatmap_v2.png`.

---

## 3. Track B — Calibrated Sentinel-1A C-Band SAR RTC Results (`γ0 dB`, `10 m`)

Strictly separated from optical vegetation formulas, Microsoft Planetary Computer `sentinel-1-rtc` scenes (Ascending orbit, `3×3` speckle box filter, `1,043,456` valid pixels = `100.0%`) yield:
- **Median Scene Backscatter:**
  - `2020-02-20`: `VV = -11.905 dB`, `VH = -19.608 dB`
  - `2024-02-23`: `VV = -11.476 dB`, `VH = -19.237 dB`
- **Mean Absolute Log-Ratio Shifts:** `mean |ΔVV| = 2.743 dB`, `mean |ΔVH| = 2.255 dB`
- **Specular Water Shift (`ΔVV < -3.0 dB` & `VV_2024 < -16 dB`):** **`5.8395 km²`** (closely matches optical S2 water gain `5.0297 km²` within `±0.81 km²`!).
- **Rough Surface / Emergent Sandbar / Infrastructure Backscatter Increase (`ΔVV > +3.0 dB`):** **`22.8269 km²`**
- **Total Magnitude `|ΔVV| > 3.0 dB` Footprint:** **`35.5170 km²`**
- **SAR Visual Evidence:** `.cache/geoshiftnet/lake/experiments/dhubri_v2_audit/dhubri_s1_rtc_panel.png`

---

## 4. Explicit Uncertainty & Scientific Limitations

1. **Epistemic Mask Uncertainty (`SCL` Clouds/Shadows):** `926` pixels (`0.089%` of window = **`0.0926 km²`**) were masked in at least one Sentinel-2 epoch and excluded from percentages.
2. **Brahmaputra Hydrological Stage:** Although the two optical dates are anniversary-aligned (`Feb 14` vs `Feb 10`, `4`-day DOY offset), dry-season Brahmaputra discharge & water stage vary inter-annually; net surface-water decrease (`-12.08 km²`) blends permanent bar accretion with inter-annual river stage differences.
3. **Atmospheric Haze Contrast in 2020-02-14:** Mild boundary-layer haze in the `2020-02-14` L2A tile elevates shortwave visible bands (`Blue/Green`) relative to `2024-02-10`, widening the threshold sensitivity interval on brightness/NDBI sandbar deltas (`[11.59–26.96 km²]`), which is why **dual-sensor confirmation against Sentinel-1 C-band SAR (unaffected by haze)** is decisive.
4. **AI Model Performance Separation:** Thresholded spectral & backscatter shifts reflect deterministic geophysical observables. Deep domain-shift segmentation via **GeoShiftNet V2.1 (`C8_SiameseV2_Raw6_RadJitter`)** achieves **`0.2358 ± 0.0055` OOD F1** (`0.3909 ± 0.0217` OOD OA) on OSCD — outperforming frozen `Siamese U-Net` (`0.2220` F1) — but remains experimental research rather than 90%+ field-certified semantic classification.
