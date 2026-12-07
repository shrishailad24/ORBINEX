# ORBINEX Phase 9 — Dataset, Sensor & Reference Label Audit

> **Audit Date:** 2026-12-07
> **Machine-Readable Archive:** `.cache/geoshiftnet/lake/experiments/phase9_global_validation/phase9_validation_results.json`
> **Preserved Legacy Files:** `phase8_generalisation_results.json` and `global_multicontinent_benchmark.json` were read-only and never modified.

---

## 1. Frozen Phase 8 Geographic Splits (`32 × 32` GeoTiles, `T = 3`, `6` S2 Bands)

Verified via `get_frozen_splits()` (`test_frozen_splits_geographically_and_id_disjoint` passed):

| Split | Tiles (`N`) | Valid Pixels | Region ID(s) | Temporal Stack | Reflectance Range `[min, max]` & Mean | Purpose |
|---|---|---|---|---|---|---|
| `train` | `72` | — | `bengaluru_peri_2021`, `bengaluru_urban_2021` | `3 × 6 × 32 × 32` | `[0.0000, 0.8552]`, mean `0.1123` | Frozen supervised training only |
| `val` | `40` | `40,960` | `bengaluru_peri_2021`, `bengaluru_urban_2021` | `3 × 6 × 32 × 32` | Source Bengaluru | Validation-only `T_val` fitting |
| `in_test` | `16` | `16,384` | `bengaluru_peri_2021`, `bengaluru_urban_2021` | `3 × 6 × 32 × 32` | Source Bengaluru | In-region held-out test (`58.5%` Built, `36.7%` Veg, `18.8%` Crop, `0.8%` Water, `0.7%` Bare) |
| `dhubri_2021` | `64` | `65,536` | `dhubri_2021` | `3 × 6 × 32 × 32` | `[0.0000, 1.0000]`, mean `0.0923` | Out-of-region OOD (`51.9%` Crop, `23.3%` Water, `16.0%` Veg, `7.3%` Bare, `1.4%` Built) |
| `dhubri_2020` | `64` | `65,536` | `dhubri_2020` | `3 × 6 × 32 × 32` | Multi-year shifted Dhubri | Cross-year out-of-region OOD stress test |

### Bengaluru → Dhubri Radiometric Shift (`B02..B12`)
- **Dhubri 2021 vs Bengaluru Train (`mean_z_shift`, `std_ratio`):**
  - `B02`: `-0.1933σ` (`std × 0.7713`) | `B03`: `-0.1864σ` (`std × 0.8112`) | `B04`: `-0.2227σ` (`std × 0.8604`)
  - **`B08 (NIR)`**: **`-0.5833σ`** (`std × 0.6158`) | **`B11 (SWIR1)`**: **`-0.4035σ`** (`std × 0.8123`) | `B12`: `-0.1075σ` (`std × 1.0543`)
- **Dhubri 2020 vs Bengaluru Train:**
  - `B02`: `+0.3462σ` (`std × 1.0455`) | `B03`: `+0.2794σ` | `B04`: `+0.1552σ` | `B08`: `-0.3804σ` (`std × 0.8601`) | `B11`: `-0.2387σ` | `B12`: `+0.1460σ`
- Notice `Dhubri 2020` shifts visible bands **brighter** (`+0.16σ` to `+0.35σ`) while NIR remains darker (`-0.38σ`), explaining why raw Source-Norm models degrade sharply on `dhubri_2020` (`OA = 0.1563–0.1691`).

---

## 2. Independent Global Multi-Biome Pilot Regions (`10` Sites → `40` Disjoint `32 × 32` Blocks)

Each `64 × 64` Sentinel-2 L2A chip (`[B02, B03, B04, B08, B8A, B11, B12]` before/after, `10 m`) was partitioned cleanly into `4` non-overlapping `32 × 32` quadrant blocks (`(4, 2, 6, 32, 32)` matching Phase 8 checkpoint input shape). Harmonized `ESA WorldCover 10m v200` labels were remapped via `GLOBAL10_TO_PHASE18_6`.

### Critical Audit Finding: City-Center Label Skew & Ontology Gaps
Inspection of actual coordinates (`lat, lon`) and pixel histograms revealed a crucial sampling bias in the cached `global_intel/pilot_chips` benchmark:

| Site ID | Continent | Center `(lat, lon)` | Dates (`Before` → `After`) | Paired Valid | Ref Class Composition (Phase 18 6-Class) | Mean `|ΔNDVI|` / `|ΔMNDWI|` | Audit Note |
|---|---|---|---|---|---|---|---|
| `africa_nairobi_savanna` | Africa | `-1.2921, 36.8219` | `2021-02-27 → 2025-01-07` | `99.80%` | `3059` Built, `763` Veg, `148` Crop, `126` Bare | `0.0862 / 0.0638` | Central Nairobi CBD + park |
| `africa_nile_arid` | Africa | `30.0444, 31.2357` | `2020-08-31 → 2024-08-15` | `100.0%` | `4065` Built, `28` Veg, `3` Bare | `0.2920 / 0.2519` | **Downtown Cairo (`99.2%` Built-up)**, despite `arid` name |
| `asia_bengaluru_urban` | Asia | `13.2107, 77.6762` | `2021-03-14 → 2025-02-06` | `100.0%` | `2394` Crop, `1199` Veg, `319` Built, `163` Bare, `21` Water | `0.1132 / 0.2482` | Devanahalli / Airport peri-urban belt |
| `asia_dhubri_floodplain` | Asia | `26.0200, 89.9800` | `2021-03-22 → 2025-03-19` | `100.0%` | `2864` Built, `901` Veg, `298` Crop, `27` Water, `6` Bare | `0.0764 / 0.0479` | Centered on Dhubri town (`69.9%` Built-up) |
| `australia_perth_coastal` | Australia | `-31.9505, 115.8605` | `2021-02-15 → 2025-03-11` | `100.0%` | `3996` Built, `87` Veg, `13` Bare | `0.0318 / 0.0595` | **Perth CBD (`97.6%` Built-up)** |
| `europe_alps_snow` | Europe | `46.5472, 7.9821` | `2020-09-13 → 2024-09-15` | `96.39%` | `129` Bare, `38` Veg (`3,929` **Snow excluded**) | `0.0443 / 0.2074` | `95.9%` Snow/Ice outside Phase 18 ontology |
| `europe_munich_temperate` | Europe | `48.1351, 11.5820` | `2020-08-21 → 2024-07-31` | `100.0%` | `3771` Built, `290` Veg, `35` Water | `0.0486 / 0.0528` | **Central Munich (`92.1%` Built-up)** |
| `north_america_everglades_wetland` | N. America | `25.8500, -80.7800` | `2021-02-04 → 2025-01-04` | `100.0%` | **`4096` Wetland (`100%`)** | `0.0289 / 0.0464` | Pure subtropical wetland stress test |
| `north_america_iowa_crop` | N. America | `42.0308, -93.6250` | `2020-08-19 → 2024-08-01` | `100.0%` | `3459` Veg (`3304` Trees + `155` Grass), `637` Built | `0.1771 / 0.4847` | Ames town/woodland in WorldCover |
| `south_america_manaus_forest` | S. America | `-3.1190, -60.0217` | `2020-09-19 → 2024-08-27` | `89.72%` | `3654` Built, `440` Veg, `2` Bare | `0.0621 / 0.3914` | **Manaus city center (`89.2%` Built-up)** |

**Why this matters:** Across all `37,031` valid global pilot pixels (`40,960` minus `3,929` Snow pixels), **`Built-up` accounts for `22,365` pixels (`60.4%`)**, `Vegetation` `7,205` (`19.5%`), `Wetland` `4,096` (`11.1%`, 100% in Everglades), `Cropland` `2,840` (`7.7%`), `Bare soil` `442` (`1.2%`), and `Water` `83` (`0.2%`). Any unadapted model that trivially over-predicts `Built-up` gets artificially high **pooled OA** (`~0.61`) while collapsing on non-urban biomes — which is why Phase 9 prioritizes **Macro-F1**, **Equal-Weight Region Mean**, and **Class-Prediction Collapse (`effective_num_predicted_classes`)**.

---

## 3. Sentinel-1 SAR + Sentinel-2 Optical Audit (`SEN12MS-CR`)

Audited `.cache/orbinex-multimodal/ai_benchmark/sen12ms/sen12mscr_sar_opt_samples.npz` (`36` tiles × `128 × 128`):
- **SAR (`sar`, shape `(36, 2, 128, 128)`):** Authentic C-band `VV` and `VH` in decibels `[-32.20, 0.00] dB`, `100%` finite after `db_to_linear()`.
  - `train` (`24` tiles, `spring`/`summer`, scenes `17, 19`): `VV = -9.741 dB`, `VH = -15.734 dB`, `VH - VV = -5.994 dB`.
  - `test_season_ood` (`12` tiles, `winter`, scene `84`): `VV = -10.825 dB`, `VH = -17.283 dB`, `VH - VV = -6.458 dB`.
  - Cross-season SAR `VV` backscatter shift is modest (`1.084 dB`).
- **Optical (`s2_target`, `s2_cloudy`, shape `(36, 6, 128, 128)`):**
  - **Radiometric Scale Anomaly Found:** Stored `s2_target` pixel values span `[5.93e-6, 2.22e-3]` (`mean = 1.090e-4`), roughly `~1000×` smaller than `[0, 1]` Sentinel-2 L2A reflectance used to train Bengaluru checkpoints. Accordingly, Phase 9 strictly **refuses** to evaluate raw Bengaluru optical weights directly on `SEN12MS-CR` without physical L2A rescaling.
  - Scale-invariant spectral indices confirm heavy optical cloud distortion in `train` (`s2_cloudy` vs `s2_target` NDVI MAE `= 0.1567` vs `0.0310` in winter OOD) while Sentinel-1 C-band SAR preserves `100%` surface observability.
- **Sensor Isolation:** `assert_sar_optical_separation("Sentinel-1 SAR", "ndvi")` raises `ValueError("SENSOR_SEPARATION_VIOLATION...")` (`verified = True`).
