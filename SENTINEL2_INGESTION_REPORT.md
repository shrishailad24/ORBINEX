# ORBINEX Phase 5 — Sentinel-2 Level-2A Optical Ingestion Report

**Module:** `src/geoshiftnet/phase5/sentinel2_ingestion.py` (coupled with `src/geoshiftnet/v2/dhubri_raster_audit.py` & STAC adapters)  
**Target Product:** Copernicus Sentinel-2 L2A Bottom-of-Atmosphere (BOA) Surface Reflectance (`Element84 Earth Search STAC` / `Copernicus CDSE` compatible)

---

## 1. Band Ordering & Explicit Native Resolution Preservation

`S2_L2A_BAND_SPECS` and `assemble_s2_l2a_multispectral_cube()` enforce strict deterministic band ordering (`CANONICAL_S2_BAND_ORDER = ("B02", "B03", "B04", "B08", "B8A", "B11", "B12")`) while preserving native band spatial resolution metadata (`native_gsd_m` vs `target_gsd_m`):

| Band | Spectral Role | Native GSD (m) | Resampled onto 10 m Target? | Resampling Method Recorded |
|---|---|---:|---|---|
| `B02` | Blue (490 nm) | `10.0` | `false` | `native` |
| `B03` | Green (560 nm) | `10.0` | `false` | `native` |
| `B04` | Red (665 nm) | `10.0` | `false` | `native` |
| `B08` | NIR Broad (842 nm) | `10.0` | `false` | `native` |
| `B8A` | NIR Narrow (865 nm) | `20.0` | `true` (when paired on 10 m grid) | `bilinear` |
| `B11` | SWIR-1 (1610 nm) | `20.0` | `true` | `bilinear` |
| `B12` | SWIR-2 (2190 nm) | `20.0` | `true` | `bilinear` |
| `SCL` | Scene Classification Layer | `20.0` | `true` | `nearest` |

**No False 10 m Claims:** Every returned cube carries `resampling_history` detailing `native_gsd_m`, `target_gsd_m`, `was_resampled`, and `resampling_method` per band.

---

## 2. BOA Radiometric Scaling & Scene Classification Layer (SCL) Masking

1. **BOA Processing Baseline Offset (`scale_s2_dn_to_reflectance`):** Applies `-1000` Collection-1 BOA offset when `s2:processing_baseline >= 04.00` AND `earthsearch:boa_offset_applied == False`, avoiding double subtraction on Element84 COGs. Zero DN maps strictly to `NaN` (`NoData`).
2. **SCL Pixel Masking (`mask_s2_scl_pixels`):** Masks classes `0` (`NO_DATA`), `1` (`SATURATED_DEFECTIVE`), `3` (`CLOUD_SHADOW`), `8` (`CLOUD_MEDIUM_PROB`), `9` (`CLOUD_HIGH_PROB`), `10` (`THIN_CIRRUS`), and `11` (`SNOW_ICE`), propagating masked coordinates as `NaN` across all optical bands and spectral indices (`NDVI`, `NDWI`, `MNDWI`, `NDBI`, `NDMI`, `NBR`) with zero-denominator protection.
