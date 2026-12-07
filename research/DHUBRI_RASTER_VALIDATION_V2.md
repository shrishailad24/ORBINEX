# ORBINEX — Real Dhubri Satellite Raster Provenance & Geometric Validation (V2)

**Audit Date:** 2026-12-06  
**Target AOI:** Dhubri Riverine & Border Sector (`[89.930018, 25.975084, 90.029982, 26.064916]`, WGS84 geodesic `99.5878 km²`)  
**Machine-Readable Provenance Manifest:** `.cache/geoshiftnet/lake/experiments/dhubri_v2_audit/dhubri_provenance_manifest_v2.json`  
**Overall Acquisition Status:** `VERIFIED` (Both native `10 m` Sentinel-2 L2A Optical COGs and native `10 m` Sentinel-1A SAR RTC COGs independently acquired and validated)

---

## 1. Sentinel-2 L2A Multispectral Optical COG Verification

Both scenes were streamed via GDAL/Rasterio window reads directly from public AWS Earth Search v1 Cloud-Optimized GeoTIFFs (`sentinel-cogs.s3.us-west-2.amazonaws.com`) over MGRS tile `45RYJ`.

| Parameter | Historical Epoch (Before) | Comparison Epoch (After) | Verification |
|---|---|---|---|
| **STAC Item ID** | `S2B_45RYJ_20200214_1_L2A` | `S2B_45RYJ_20240210_0_L2A` | `VERIFIED` |
| **Acquisition Timestamp (UTC)** | `2020-02-14T04:51:23.496000Z` | `2024-02-10T04:51:32` / STAC `04:41:32.866Z` | Dry-winter anniversary (`1,456` days / `4` DOY offset = `0.13` mo) |
| **Platform / MGRS Tile** | `sentinel-2b` / `MGRS-45RYJ` | `sentinel-2b` / `MGRS-45RYJ` | Identical tile grid |
| **Coordinate Reference System** | `EPSG:32645` (WGS 84 / UTM 45N) | `EPSG:32645` (WGS 84 / UTM 45N) | `crs_match = true` |
| **Affine Transform (`10 m`)** | `[10.0, 0.0, 793140.0, 0.0, -10.0, 2886400.0]` | `[10.0, 0.0, 793140.0, 0.0, -10.0, 2886400.0]` | `0.0 m` sub-pixel co-registration shift |
| **Native Band Sizes & GSDs** | `B02/B03/B04/B08`: `10980×10980` (`10 m`) <br> `B11/B12/SCL`: `5490×5490` (`20 m`) | `B02/B03/B04/B08`: `10980×10980` (`10 m`) <br> `B11/B12/SCL`: `5490×5490` (`20 m`) | Resampled `20 m` SWIR (bilinear) & `SCL` (nearest) to `1019×1024` `10 m` window |
| **ESA Processing Baseline & BOA Flag** | `05.00` (`earthsearch:boa_offset_applied = true`) | `05.10` (`earthsearch:boa_offset_applied = true`) | Verified via `SCL=6` water & `SCL=4` veg DN medians: `0` double-subtraction |
| **Tile Cloud Cover (STAC)** | `0.3388%` | `0.0239%` | Near cloud-free |
| **AOI `SCL` Cloud/Shadow Mask** | `710` invalid pixels (`0.068%`) <br> `1,042,746` valid (`99.932%`) | `216` invalid pixels (`0.021%`) <br> `1,043,240` valid (`99.979%`) | **Joint valid overlap: `1,042,530` px (`99.911%`)** |

**UTM Grid Margin Note:** The enclosing UTM axis-aligned raster rectangle spans `793,140 m–803,380 m E × 2,876,210 m–2,886,400 m N` (`1024 × 1019 = 1,043,456` pixels = `104.3456 km²`) due to UTM grid meridian convergence (`~1.3°` at `90°E`) around the `99.5878 km²` WGS84 bounding rectangle.

---

## 2. Sentinel-1 C-Band SAR Provenance & RTC Calibration Verification

| Gateway / Collection | Audited Items / Probe | Georeferencing & Calibration Finding | Verdict |
|---|---|---|---|
| **Element84 Earth Search v1 (`sentinel-1-grd`)** | `S1A_IW_GRDH_1SDV_20200115T120511_..._030811_0388D1` <br> `S1A_IW_GRDH_1SDV_20240118T120533_..._052161_064E18` | STAC `proj:epsg = 4326`; raw `iw-vv.tiff` / `iw-vh.tiff` live on `s3://sentinel-s1-l1c/` in ground-range sensor geometry without DEM Radiometric Terrain Correction. Applying optical RGB `VGRR/VGBR` math to GRD quicklooks in V1 was **invalid**. | `UNVERIFIED` for direct pixel diff |
| **Microsoft Planetary Computer (`sentinel-1-rtc`)** | `S1A_IW_GRDH_1SDV_20200220T120510_..._031336_039B1C_rtc` <br> `S1A_IW_GRDH_1SDV_20240223T120533_..._052686_065FDC_rtc` | Both acquisitions are **`ascending` relative orbit**, `EPSG:32645`, `10.0 m × 10.0 m`, `(1019, 1024)` exact shape match, `100.0%` valid coverage (`1,043,456` px), radiometrically terrain-corrected linear $\gamma^0$ (`VV` & `VH`) accessed via live SAS token (`HTTP 200`). | **`VERIFIED_RTC_READY`** & Executed |

---

## 3. Local Repository Dataset Verification (`phase18_real`)

Existing repository cache `.cache/geoshiftnet/phase18_real/` (`dhubri_brahmaputra_2020.npz`, `dhubri_brahmaputra_2021.npz`, `manifest.json`) remains preserved untouched (`2020–2021` `S2A_45RYJ_20210322_2_L2A` & ESA WorldCover baseline). All V2 Dhubri outputs are stored cleanly under `.cache/geoshiftnet/lake/experiments/dhubri_v2_audit/`.

---

## 4. Radiometric Offset Discovery (`earthsearch:boa_offset_applied`)

Empirical sampling inside identical ESA `SCL` classes caught a critical STAC pitfall:
- `S2B_45RYJ_20200214_1_L2A` (`pb=05.00`, `earthsearch:boa_offset_applied=true`): `SCL=6` water Red median DN = **`1247.0`**, vs same-pass `pb=02.14` (`_0_L2A`, `offset=0`): **`1266.0`**.
- `S2B_45RYJ_20240210_0_L2A` (`pb=05.10`, `earthsearch:boa_offset_applied=true`): `SCL=6` water Red median DN = **`699.5`**, `SCL=4` vegetation Red median DN = **`613.0`**, NIR = **`2802.0`**.
- **Conclusion:** Although `raster:bands[0].offset` still reads `-0.1`, Element84 has **already subtracted `+1000`** in those COGs (`earthsearch:boa_offset_applied = true`). Subtracting `1000` again clamps dark water and canopy reflectance (`< 1000`) to `0.0`. ORBINEX V2 guards against this explicitly.
