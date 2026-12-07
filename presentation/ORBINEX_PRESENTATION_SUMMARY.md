# ORBINEX + GeoShiftNet V2.1 — Research & Engineering Presentation Summary

**Presenter Briefing Document — Honest, Audit-Verified Technical Walkthrough**  
**Date:** 2026-12-06 | **Repository Baseline Commit:** `5f71da92` | **AOI Case Study:** Dhubri Riverine & Border Sector (Assam, India)

---

## A. What ORBINEX Is & Problem Statement
ORBINEX is an integrated **Geospatial Intelligence & Multi-Temporal Satellite Change Detection Platform** combining a real-time web interface (Next.js / TypeScript), cloud-native Earth Observation discovery (STAC / Element84 / Planetary Computer), Big Data ETL (Apache Spark / PySpark 3.5.5), and domain-shift-aware deep learning (PyTorch GeoShiftNet + Dual-Gate abstention).

**Core Problem Solved:** Standard earth-observation dashboards blindly apply fixed visual formulas across incompatible sensors, obscure cloud/georeferencing flaws, and report overconfident AI metrics on unseen geographies. ORBINEX enforces **sensor separation, radiometric provenance verification, geodesic area accuracy, and selective abstention**.

---

## B. End-to-End Architecture Overview
1. **Satellite Acquisition & Discovery Layer:** Element84 Earth Search v1 STAC (`sentinel-2-l2a`, `sentinel-1-grd`), Microsoft Planetary Computer (`sentinel-1-rtc`), and commercial VHR catalog metadata.
2. **Geospatial Validation & Native Raster Processing Layer:** Rasterio / GDAL COG windowed reads in UTM (`EPSG:32645`), PyProj WGS84 geodesic verification (`Geod`), ESA Scene Classification Layer (`SCL`) cloud/shadow masking, and BOA offset checking (`earthsearch:boa_offset_applied`).
3. **Distributed Big Data Layer (Apache Spark / PySpark 3.5.5):** Spark RDD tile validation, Spark SQL spectral/feature analytics, Spark MLlib Random Forest baseline, and columnar Parquet experiment lake staging (`.cache/geoshiftnet/lake/`).
4. **Deep Learning & Uncertainty Layer (PyTorch GeoShiftNet V2.1):** Dual-stream spatial-temporal feature encoder + Siamese U-Net change head + radiometric invariance (`RadJitter`) + Dual-Gate selective prediction (predictive entropy / Area of Applicability abstention).
5. **Application & Reporting Layer:** Next.js App Router dashboard (`SatelliteComparePanel.tsx`) + server APIs + ReportLab 6-page cryptographic PDF Intelligence Dossier (`report_generator.py`).

---

## C. What Bugs & Scientific Gaps We Audited and Repaired in This Sprint

| # | Bug Discovered in V1 Report / Pipeline | Exact Root Cause | V2 Verification & Fix |
|---|---|---|---|
| **1** | **AOI Area vs BBox Mismatch (`99.59 km²` vs `88.72 km²` vs `398.34 km²`)** | `report_generator.py` line 408 printed BBox with `:.2f` (`[89.93, 25.98, 90.03, 26.06]` = `88.72 km²`), while Page 1 computed `99.59 km²` from unrounded `5 km` buffer (`[89.930018, 25.975084, 90.029982, 26.064916]`); `shared-aois.json` stores a separate `10 km` preset (`398.34 km²`). | Fixed PDF output to `6` decimal places (`:.6f`), documented enclosing `10 m` UTM `EPSG:32645` window (`104.35 km²`) vs WGS84 polygon (`99.59 km²`), and published `research/DHUBRI_AOI_AUDIT_V2.md`. |
| **2** | **Optical RGB Math (`VGRR / VGBR`) Applied to Sentinel-1 SAR Scenes** | `report/route.ts` and `report_generator.py` hardcoded `VGRR = (G-R)/(G+R)` and *"Copernicus Sentinel-2 Previews"* even when analyzing Sentinel-1 SAR imagery. | Enforced strict modality branching (`S1_SAR` vs `S2_L2A_MULTISPECTRAL` vs `VISIBLE_RGB_PROXY`) across `route.ts`, `report_generator.py`, and UI provenance badges. |
| **3** | **STAC Radiometric BOA Offset Pitfall (`earthsearch:boa_offset_applied`)** | Element84 `S2B_45RYJ_20240210_0_L2A` (`pb=05.10`) had `raster:bands.offset=-0.1`, tempting pipelines to subtract `1000` twice even though `earthsearch:boa_offset_applied=true` already stripped `+1000` (water Red `DN=699.5`, veg Red `DN=613`). | Caught via visual inspection of pitch-black water/vegetation in our first test run! Added `pb >= 4.0 and not earthsearch:boa_offset_applied` guard and verified against raw `SCL=4/6` medians. |

---

## D. What Is Actually Completed & Verified Today (`VERIFIED`)
- **Dhubri Canonical AOI Audit:** `[89.930018, 25.975084, 90.029982, 26.064916]`, WGS84 geodesic area **`99.5878 km²`**.
- **Native 10 m Sentinel-2 L2A Real COG Change Analysis (`2020-02-14` vs `2024-02-10`, `EPSG:32645`, `0.0 m` shift, `99.911%` SCL-valid):**
  - Open Water (`MNDWI`): `24.26 km²` → `12.18 km²` (**`-12.08 km²` net**; `+5.03 km²` channel migration / `-16.11 km²` silting bar emergence).
  - Vegetation (`ΔNDVI > +0.15`): **`+19.35 km²`** char greening vs **`-0.65 km²`** canopy loss.
  - Exposed Sandbar / Bare / Built (`ΔNDBI`): **`+17.86 km²`**; disjoint union changed footprint = **`58.99 km²`** (`56.59%`).
- **Independent Sentinel-1A C-Band SAR RTC Cross-Check (`2020-02-20` vs `2024-02-23`, Ascending Orbit, $\gamma^0$ dB):**
  - Specular Water Darkening ($\Delta \text{VV} < -3\text{ dB}$): **`5.84 km²`** (matches S2 MNDWI `+5.03 km²`).
  - Rough Surface / Emergent Bar Gain ($\Delta \text{VV} > +3\text{ dB}$): **`22.83 km²`**.
- **Corrected 6-Page PDF Intelligence Dossier:** `reports/DHUBRI_INTELLIGENCE_REPORT_V2.pdf` (with SHA-256 payload digest).

---

## E. GeoShiftNet AI Benchmark Reality (Strict Scientific Honesty)
We explicitly **do NOT claim 90%+ field-validated AI accuracy**:
- **`GeoShiftNet V2 (Best_A5)`:** `0.1929` OOD F1 (`0.2268` OA) on OSCD — initially lagged frozen `Siamese U-Net` (`0.2158–0.2220` F1).
- **`GeoShiftNet V2.1 (C8_SiameseV2_Raw6_RadJitter)`:** After fixing radiometric normalization & over-regularization (`continuation_v2.py`), surpassed `Siamese U-Net` on identical splits with **`0.2358 ± 0.0055` F1** (`0.3909 ± 0.0217` OA).
- Cross-city / disaster OOD remote-sensing change detection remains a genuinely hard research frontier (`SpaceNet`, `xView2`, `OSCD`, `Dhubri`), which is why **Dual-Gate abstention** and **deterministic physical index auditing** are combined in ORBINEX.

---

## F. Future Operational Roadmap
1. Integrate on-the-fly **Planetary Computer Sentinel-1 RTC** (`VV/VH` $\gamma^0$ dB) COG streaming directly into `/api/satellite/analyze` alongside the V2 offline pipeline.
2. Fine-tune unified multi-head GeoShiftNet V2.1 across `SECOND`, `xView2`, `SpaceNet`, `BigEarthNet`, and `SEN12MS` with terrain-aware SAR-optical fusion.
3. Add user-drawn shapefile/KML validation and human-in-the-loop field verification labels for statutory / operational use.
