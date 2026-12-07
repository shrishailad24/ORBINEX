# GeoShiftNet + ORBINEX — Documented Unified Class Ontology & Task Taxonomy

**Source Implementation:** [`src/geoshiftnet/multimodal/ontology.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/multimodal/ontology.py)  
**Core Principle:** Incompatible datasets MUST NOT be blindly merged into a single softmax classification head. Where semantic equivalence cannot be rigorously established, GeoShiftNet uses task-specific output heads and loss functions while preserving `IGNORE_INDEX = -1` (never treating missing labels as background `0`).

---

## 1. Eight Separated Task Heads & Loss Objectives

| Task ID | Pipeline | Datasets | Native Class Semantics | Output Shape | Objective Function |
|---|---|---|---|---|---|
| `landcover_worldcover_6` | **A: Land Cover** | Sentinel-2 L2A + ESA WorldCover 10m | `0: Vegetation`, `1: Water`, `2: Built-up`, `3: Bare soil/sediment`, `4: Cropland`, `5: Wetland` | `(B, 6, H, W)` | `CrossEntropy(ignore_index=-1)` |
| `bigearthnet_multilabel_19` | **A: Land Cover** | BigEarthNet-S2 v2.0 | 19 CORINE multi-label scene classes (`Urban fabric`..`Marine waters`) | `(B, 19)` | `BCEWithLogitsLoss` |
| `binary_change_detection` | **B: Change Detection** | OSCD (10m) & LEVIR-CD (0.5m) | `0: Unchanged`, `1: Changed` | `(B, H, W)` | `0.65 * Weighted BCE + 0.35 * Dice` |
| `second_semantic_change_6` | **B: Semantic Change** | SECOND (`BLOCKED_OR_GATED` locally, adapter ready) | Dual `t1/t2` (`0..6`: `Unchanged`, `Non-veg ground`, `Tree`, `Low veg`, `Water`, `Building`, `Playground`) + Binary Change | `2 × (B, 7, H, W) + (B, H, W)` | Dual CE (`ignore_index=-1`) + Change BCE/Dice |
| `spacenet_building_extraction` | **C: Infrastructure** | SpaceNet `SN2_buildings` (`Vegas`, `Paris`) | `0: Non-building`, `1: Building polygon` | `(B, H, W)` | `0.65 * Weighted BCE + 0.35 * Dice` |
| `spacenet_road_extraction` | **C: Infrastructure** | SpaceNet `SN3_roads` (`Vegas`) | `0: Non-road`, `1: 4m-buffered road centerline` | `(B, H, W)` | `0.65 * Weighted BCE + 0.35 * Dice` |
| `xview2_building_damage_5` | **D: Disaster** | xView2 (`torchange_xView2`) | `0: No Bldg`, `1: No Damage`, `2: Minor`, `3: Major`, `4: Destroyed` | `(B, 5, H, W)` | Class-Weighted Focal CE (`gamma=1.5`, weights `[0.25,1,2.5,3,3]`) |
| `multisensor_sar_optical_lc` | **G: Multi-Sensor SAR+S2** | SEN12MS-CR (`S1 VV/VH + S2 6-band`) | Weak spectral water/veg/mixed proxy (`NDVI/NDWI` derived, clearly documented non-ground-truth) | `(B, 6, H, W)` | `CrossEntropy(ignore_index=-1)` |

---

## 2. Explicit Cross-Taxonomy Mapping Rules (Only Validated Correspondences)

- **Vegetation:** WorldCover `{10, 20, 30, 100}` corresponds broadly to SECOND `{2 (Tree), 3 (Low vegetation)}` and BigEarthNet `{8..13}`. **Not mapped to xView2** (background `0` in xView2 may contain forest, water, or roads; equating non-building with vegetation/background is invalid).
- **Water:** WorldCover `{80}` <-> SECOND `{4}` <-> BigEarthNet `{17, 18}` <-> JRC GSW occurrence `>= 50%`.
- **Built-up / Impervious:** WorldCover `{50}` contains buildings + paved roads (`SECOND {5 + part of 1}`; BigEarthNet `{0, 1}`), whereas SpaceNet `SN2/SN3` isolates **discrete vector building footprints / buffered road graphs** at `0.3–0.5m` VHR scale (`spacenet_building_extraction`, `spacenet_road_extraction`).
- **Missing Labels:** Unlabeled pixels in sparse/partially annotated patches carry `IGNORE_INDEX = -1`, masked cleanly out of cross-entropy and focal losses rather than silently assigned class `0`.
