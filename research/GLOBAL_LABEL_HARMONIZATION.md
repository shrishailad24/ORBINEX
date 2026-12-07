# ORBINEX — Global Label Harmonization Standard

**Implementation:** [label_harmonization.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/label_harmonization.py)

---

## 1. Canonical 10-Class Global Land Cover Schema (`GLOBAL_LULC_CLASSES`)

| Index | Canonical Class | Ecological / Physical Meaning |
| :-: | :--- | :--- |
| `0` | `Trees` | Closed/open forest canopy, tree cover, urban tree belts |
| `1` | `Grassland` | Natural herbaceous grassland, savanna grass, alpine pasture, tundra lichen |
| `2` | `Cropland` | Rainfed & irrigated seasonal/perennial agriculture |
| `3` | `Shrubland` | Woody scrub, chaparral, arid bushland |
| `4` | `Built-up` | Impervious settlements, paved transport corridors, structures |
| `5` | `Bare land` | Exposed soil, rock, desert sand, coastal flats, alluvial sandbars |
| `6` | `Water` | Lakes, rivers, coastal/marine inland water bodies |
| `7` | `Wetlands` | Herbaceous wetlands, mangroves, flooded swamp ecosystems |
| `8` | `Snow and ice` | Alpine glaciers, perennial/seasonal snowpack |
| `9` | `Other/unknown` | Unmapped/ambiguous surface class |

*(Masked/invalid pixels map explicitly to `GLOBAL_IGNORE_INDEX = -1` and are never included in training or metrics.)*

---

## 2. Explicit Source-to-Global Mapping Tables & Rules

`harmonize_labels(labels, source_schema)` refuses undocumented schemas (`ValueError`) to prevent silent semantic corruption:

1. **ESA WorldCover (`esa_worldcover` — `v100` 2020 & `v200` 2021):**
   - `10 -> 0 (Trees)`, `20 -> 3 (Shrubland)`, `30 -> 1 (Grassland)`, `40 -> 2 (Cropland)`, `50 -> 4 (Built-up)`, `60 -> 5 (Bare land)`, `70 -> 8 (Snow and ice)`, `80 -> 6 (Water)`, `90, 95 -> 7 (Wetlands)`, `100 -> 1 (Grassland)`, `0 -> -1 (Ignore)`.
   - **Provenance Warning:** Reference map (~74–77% global OA); v100 and v200 differ algorithmically, so v100->v200 differences cannot be equated with physical land change.
2. **Dynamic World (`dynamic_world` — Sentinel-2 NRT FCNN):**
   - `0 -> 6 (Water)`, `1 -> 0 (Trees)`, `2 -> 1 (Grassland)`, `3 -> 7 (Wetlands)`, `4 -> 2 (Cropland)`, `5 -> 3 (Shrubland)`, `6 -> 4 (Built-up)`, `7 -> 5 (Bare land)`, `8 -> 8 (Snow and ice)`.
   - **Provenance Warning:** Treated strictly as model pseudo-labels, never independent ground truth.
3. **OpenEarthMap (`openearthmap` — 0.25–0.5m 8-class GT):**
   - `1 (Bareland) -> 5`, `2 (Rangeland) -> 1`, `3 (Developed), 4 (Road), 8 (Building) -> 4 (Built-up)`, `5 (Tree) -> 0`, `6 (Water) -> 6`, `7 (Agriculture) -> 2`.
4. **DynamicEarthNet (`dynamicearthnet` — 7-class monthly GT):**
   - `0 (Impervious) -> 4`, `1 (Agriculture) -> 2`, `2 (Forest/Veg) -> 0`, `3 (Wetlands) -> 7`, `4 (Soil) -> 5`, `5 (Water) -> 6`, `6 (Snow/ice) -> 8`.
5. **Preserved ORBINEX Phase 18 (`orbinex_phase18_6ch`):**
   - Forward map: `0 (Veg) -> 0`, `1 (Water) -> 6`, `2 (Built-up) -> 4`, `3 (Bare) -> 5`, `4 (Cropland) -> 2`, `5 (Wetland) -> 7`.
   - Inverse projection helper `project_10class_probs_to_phase18_6class()` sums `[Trees + Grassland + Shrubland] -> Vegetation`, allowing fair evaluation against preserved Bengaluru/Dhubri 6-class ground truth without retraining or altering original datasets.
