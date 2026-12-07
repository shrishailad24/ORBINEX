# ORBINEX Phase 4 — Safe JSON-to-MongoDB Migration Audit Report

**Audit Date:** 2026-12-06  
**Migration Script:** `src/geoshiftnet/db/migrate_json_to_mongo.py`  
**Live Atlas Migration Status:** **`BLOCKED` / NOT EXECUTED (`MONGODB_URI` absent; dry-run inventory & mocked partial/idempotent tests only)**

---

## 1. Dry-Run Inventory Classification (`--dry-run`)

Executed: `.\.venv-geoshift\Scripts\python.exe -m src.geoshiftnet.db.migrate_json_to_mongo --dry-run`

| Metric | Count | Scope / Details |
|---|---:|---|
| **Discovered files scanned** | `148` | `.cache/orbinex-data/`, `.cache/geoshiftnet/lake/jobs/`, `.cache/geoshiftnet/lake/experiments/dhubri_v2_audit/` |
| **Eligible source files** | `10` | `alerts.jsonl`, `gee-jobs.json`, `landwatch-isolated-store.json`, `research-datasets.json`, `research-evidence.json`, `research-experiments.json`, `research-validations.json`, `shared-aois.json`, `dhubri_provenance_manifest_v2.json`, `spark-gs-real-v1.json` |
| **Excluded non-DB artifacts** | `147` | `136` `.csv` exports (`gee-job-*.csv`), `8` dataset/raster subdirectories (incl. `ai_benchmark`), `.tmp_*` atomic files, auxiliary manifests, and `.pt` checkpoints (while `reports/`, `.cache/satellite-processed/`, and `.cache/orbinex-multimodal/` remain completely outside migration scope) |
| **Discovered & validated records** | `155` | `155` eligible, `0` rejected in workspace dry-run (`areas_of_interest`: 3, `processing_jobs`: 100, `alerts`: 26, `data_provenance`: 8, `ai_inference_results`: 8, `satellite_scenes`: 4, `change_detection_results`: 1, `spark_jobs`: 1, `vegetation_analysis`: 1, `water_analysis`: 1, `flood_analysis`: 1, `users`: 1) |
| **Imported / already present (live)** | `0` / `0` | Dry-run only; production import intentionally blocked until live Atlas health passes. |

---

## 2. Verified Safety & Idempotency Behaviour (Mocked Unit Tests)

In `test_migration_validation_rejects_bad_geojson_and_deduplicates` (`test_phase4_migration_and_security.py`):
- **Pre-validation Rejection:** Malformed geometry record (`type: "Point"` instead of `Polygon`) returned `rejected >= 1` (`"Collection 'areas_of_interest' requires valid GeoJSON Polygon geometry."`) without aborting valid records.
- **Duplicate Handling & Idempotency:** First mocked run inserted `imported >= 1`; immediate second run with identical deterministic keys (`aoiId`, `jobId`, `sceneId`, etc.) reported **`imported == 0`** and **`already_present >= 1`**.
- **Original Source Preservation:** Verified `.cache/orbinex-data/*`, benchmark datasets, checkpoints, and reports remain untouched on disk.
