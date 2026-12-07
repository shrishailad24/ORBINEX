# ORBINEX Temporal Change Detection & Preprocessing Methodology

---

## 1. Preconditions Before Change Analysis

Enforced both in the UI and backend (`/api/satellite/analyse`, `analyzer.py`, `cog-reader.ts`):
1. Both Historical (`Before`) and Comparison (`After`) URLs / rasters must exist and pass SSRF allowlist validation ([security.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/security.ts)).
2. Dates must satisfy `Comparison Date > Historical Date` (`400 INVALID_DATE_RANGE` if violated).
3. Assets must represent distinct acquisitions (`400 IDENTICAL_OBSERVATIONS` if identical).
4. Spatial co-registration (`aligner.py` / `processor.py`) and valid non-nodata overlap check: if shared valid overlap drops below **`25%`**, change metrics set `metrics_available: false`, zero percent heuristic confidence, and abort area statistics.

---

## 2. Raster Preprocessing & Contrast Integrity (`processor.py`)

* Crops raw scene thumbnails / GeoTIFF renders precisely to intersecting WGS-84 AOI bounds (`crop_to_aoi`), padding unobserved swath margins cleanly with alpha `0` transparency (`valid_pixel_pct` logged in metadata sidecar).
* `apply_contrast_stretch(arr, 2.0, 98.0)` includes empty/all-NaN guards and writes `display_enhancement_only: true` so 2%–98% linear stretch is never confused with calibrated radiometric normalization.
* Sentinel-2 baseline (`>= 05.00`) is tracked (`pb05OffsetApplied`) across STAC discovery metadata.

---

## 3. Dual Analytical Paths

1. **Visible Composite Spectral Proxy Differencing ([analyzer.py](file:///D:/orbinex-render-deploy/src/lib/satellite/analyzer.py)):**
   * Computes Visible Green-Red Ratio (`VGRR`), Visible Green-Blue Ratio (`VGBR`), and Mean Brightness (`Bri`) strictly across valid non-masked pixels (`valid_mask = b_valid & a_valid`).
   * Accounts pixel area proportionally to valid overlapping surface area and documents explicitly that visible RGB proxies differ from NIR/SWIR indices.
2. **Multispectral HTTP 206 COG + Foundation / GeoShiftNet AI (`cog-reader.ts`, `src/geoshiftnet/bigdata/`):**
   * Extracts 10m/20m L2A reflectance bands (`B02`, `B03`, `B04`, `B8A`/`B08`, `B11`, `B12`, scaled `DN / 10000.0`) using byte-range requests (`Range: bytes=...`).
   * Computes true calibrated NDVI, NDWI, NDII, Prithvi-EO-2.0 change probability, and GeoShiftNet Dual-Gate uncertainty + Area of Applicability transitions using PyProj WGS-84 geodesic areas (abstaining pixels remain explicitly unclassified rather than labeled "unchanged").
