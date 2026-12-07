# GeoShiftNet + ORBINEX — Data Quality & Leakage Audit

**Verification Script:** [`src/geoshiftnet/multimodal/spark_multimodal.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/multimodal/spark_multimodal.py)  
**Machine Output:** `.cache/geoshiftnet/lake/experiments/metrics/spark_multimodal_inventory.json`

---

## 1. Zero-Overlap Split Isolation Verified Across All Benchmarks

Every benchmark split is verified programmatically for `group_overlap == []`:

| Dataset | Isolation Strategy | Verified Train Groups | Verified OOD / Test Groups | Overlap Count |
|---|---|---|---|---:|
| **`spacenet-buildings-roads` (Buildings)** | Cross-city holdout (`city_disjoint`) | `Vegas` (18 tiles) | `Paris` (8 unseen OOD tiles) | **`0`** |
| **`spacenet-buildings-roads` (Roads)** | Spatial tile-ID index holdout | First 70% Vegas road tiles (`11`) | Last 30% Vegas road tiles (`5`) | **`0`** |
| **`xview2-disaster-damage`** | Unseen disaster event holdout (`disaster_disjoint`) | `hurricane-florence`, `hurricane-harvey`, `hurricane-matthew`, `hurricane-michael`, `midwest-flooding` (`22` pairs) | `palu-tsunami`, `santa-rosa-wildfire`, `socal-fire` (`14` unseen event pairs) | **`0`** |
| **`bigearthnet-multimodal`** | Country holdout (`country_disjoint`) | `Austria`, `Finland` (`96` patches) | `Portugal` (48 unseen country patches) | **`0`** |
| **`sen12ms-multimodal-dataset`** | Unseen meteorological season (`season_disjoint`) | `spring`, `summer` (`24` SAR+S2 triplets) | `winter` (`12` unseen season triplets) | **`0`** |
| **`oscd-sentinel2-benchmark`** | City-disjoint (`city_disjoint`) | 14 official OSCD train cities | 9 official OSCD test cities | **`0`** |
| **`levir-cd-benchmark`** | Official split isolation | `official_train` (`40` chips) | `official_test` (`20` chips) | **`0`** |
| **`sentinel-2-l2a` + `esa-worldcover`** (`spark-gs-real-v1`) | Spatial block & regional holdout | `Bengaluru` (`72` train / `40` val / `16` in-test) | `Dhubri 2021` (`64` OOD) + `Dhubri 2020` (`64`) | **`0`** |

## 2. Safeguard Caught During Audit
During initial automated checking, HuggingFace `EVER-Z/torchange_xView2` `train` and `test` splits shared identical disaster slugs (`hurricane-florence`, `socal-fire`). Rather than permitting same-disaster scene leakage across train and test, `acquire_xview2_damage` was patched to assign whole disaster events strictly to either `train` (`5` events, `22` tiles) or `test` (`3` unseen events: tsunami & wildfires, `14` tiles), re-verified with PySpark (`group_overlap: []`).
