# ORBINEX Phase 5 — Geospatial Raster Co-Registration Report

**Modules:** `src/geoshiftnet/phase5/coregistration.py` (`verify_and_coregister_arrays`) & `src/lib/satellite/aligner.py` (`co_register_raster_pair`)

---

## 1. Co-Registration Pipeline & Rejection Gates

| Verification Step | Implemented Safeguard | Rejection Outcome |
|---|---|---|
| **CRS Verification** | Checks `before_crs` & `after_crs` presence and equality before array differencing unless explicit reprojection enabled. | **`REJECTED_CRS_MISMATCH`** (`can_compute_change_mask: false`) |
| **Pixel-Grid Alignment & Resampling** | Aligns shapes onto common spatial grid, tracking `resampling_applied`, `resampling_method`, and `target_gsd_m`. | **`REJECTED_MISALIGNED`** if common grid `< 32 × 32` |
| **Valid-Data & NoData Propagation** | Combines finite masks, SCL clear masks, and shifted boundary masks across both dates (`valid_overlap_mask`). | **`REJECTED_MISALIGNED`** when `valid_overlap_pct < 25%` |
| **Sub-Pixel Phase Cross-Correlation** | 2D Hann-windowed FFT phase correlation + parabolic sub-pixel peak fit (`dx_px`, `dy_px`, `correlation_confidence`). | **Blocked** if shift magnitude `> 15.0 px` |
| **Tie-Point Block Residual RMSE** | 3 × 3 local block correlation checks deviation against global translation shift (`rmse_pixels`, `rmse_meters`). | **`REJECTED_MISALIGNED`** if `rmse_pixels > max_rmse_pixels` (`1.0 px`) |

**LandWatch Enforcement:** When co-registration rejects a pair (`ok == False` or `can_compute_change_mask == False`), `execute_landwatch_scientific_observation()` halts change mask generation immediately and sets `lifecycle_status = "INCONCLUSIVE"` with `alert_eligible = False`.
