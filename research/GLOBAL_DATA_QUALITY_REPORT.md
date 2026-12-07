# ORBINEX — Global Data Quality & Pre-Inference Gate Report

**Pipeline Modules:** [pilot_acquisition.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/pilot_acquisition.py), [equal_area.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/equal_area.py), [evidence_engine.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/evidence_engine.py), [spark_global_etl.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/spark_global_etl.py)

---

## 1. Mandatory Quality Control & Radiometric Integrity

1. **Sentinel-2 Processing Baseline (`PB >= 04.00`) Offset Handling:**
   - EarthSearch L2A COGs acquired after `2022-01-25` incorporate the Copernicus `+1000` (`+0.1000` surface reflectance) radiometric offset. `_scale_s2_reflectance()` checks both DN scaling and baseline date so before (`2020/2021`) vs after (`2024/2025`) reflectance comparisons do not create artificial brightness bias.
2. **SCL Cloud, Shadow & Defect Masking:**
   - Excludes Sentinel-2 `SCL` classes `[0: nodata, 1: defective, 3: cloud shadow, 8: cloud medium, 9: cloud high, 10: cirrus]` alongside non-finite/zero borders before any pixel metric is computed.
   - Example impact verified on Amazonia (`south_america_manaus_forest`): persistent cloud masking cleanly flagged `10.28%` pixels invalid (`89.72%` joint valid overlap) rather than misreporting clouds as land-cover change.
3. **Worldwide WGS84 Equal-Area Calculation (`pyproj.Geod` & TS Spherical Excess):**
   - Verified `0.01° × 0.01°` WGS84 quadrangle drops from `~1.23 km²` at `0°` Equator to `~0.618 km²` at `60°N`. Global chips automatically reproject onto local UTM (`EPSG:326xx/327xx`) or Polar Stereographic (`EPSG:3413/3031`), yielding consistent `0.4095–0.4097 km²` per `64×64` (`10 m`) parcel worldwide.
4. **Pre-Inference Gate Rejection Thresholds:**
   - Rejects (`REJECTED`) all analysis when `valid_overlap_pct < 25.0%` or `coreg_rmse_px > 1.5 px`.
   - Marks `DEGRADED` when `valid_overlap_pct < 70.0%` or `cloud_pct > 45–50%`.
   - Blocks optical indices strictly on Sentinel-1 SAR inputs and blocks individual building footprint assertions when `gsd_m > 2.5 m`.

---

## 2. PySpark 3.5.5 (`local[2]`) Quality Indexing Summary

Executed cleanly against `.cache/global_intel/lake/manifests/global_scene_manifest.parquet`:

| Continent | Sites | Mean Valid Overlap % | Mean Geodesic Area (km²) | Total Labeled Pixels |
| :--- | :---: | :---: | :---: | :---: |
| Africa | `2` | `99.90%` | `0.4096` | `8,192` |
| Asia | `2` | `100.00%` | `0.4095` | `8,192` |
| Australia | `1` | `100.00%` | `0.4097` | `4,096` |
| Europe | `2` | `98.20%` | `0.4096` | `8,192` |
| North America | `2` | `100.00%` | `0.4095` | `8,192` |
| South America | `1` | `89.72%` | `0.4096` | `4,096` |

*(Execution strictly verified in `local[2]` mode; no distributed Spark cluster claimed.)*
