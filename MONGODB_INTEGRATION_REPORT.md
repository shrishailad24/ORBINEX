# ORBINEX — MongoDB Atlas Integration Report (Phase 2)

**Report Date:** 2026-12-06  
**Target Development Database:** `orbinex_dev` (MongoDB Atlas — AWS `ap-south-1` recommended)  
**Overall Phase Status:** **`PARTIAL` (Implementation, 18-Collection Schemas, Indexes, Health API & Idempotent Migration Complete; Live Atlas Connection `BLOCKED` on `MONGODB_URI` Credential)**

---

## 1. Installed Drivers & Modules Created

- **Node.js Driver:** `mongodb` (`npm.cmd install mongodb`, `package.json` updated cleanly, Next.js preserved).
- **Python Driver (`.venv-geoshift`):** `pymongo==4.20.2`, `dnspython==2.9.2` (for `mongodb+srv://` Atlas URIs; global Python kept untouched).
- **Modules Implemented:**
  - `src/lib/db/schemas.ts`: Defines all **18 `$jsonSchema`-validated collections**, `2dsphere` GeoJSON indexes (`areas_of_interest`, `satellite_scenes`, `change_detection_results`, `vegetation_analysis`, `water_analysis`, `flood_analysis`, `alerts`), compound indexes, unique key constraints, and `bboxToGeoJsonPolygon()`.
  - `src/lib/db/mongo.ts`: Thread/HMR-safe singleton `MongoClient` pool (`maxPoolSize=20`, `minPoolSize=2`, `serverSelectionTimeoutMS=5000`, `retryWrites=true`, `retryReads=true`), `ensureAllCollectionsAndIndexes()`, and fail-closed `checkMongoHealth()`.
  - `src/app/api/database/health/route.ts`: Live `GET /api/database/health` endpoint returning `200 OK` when connected or `503` with explicit `code: "MONGODB_URI_NOT_CONFIGURED"` / `"MONGODB_CONNECTION_FAILED"` (verified live on `localhost:3000`).
  - `src/geoshiftnet/db/mongo_client.py` & `migrate_json_to_mongo.py`: Matching Python 18-collection specs, idempotent `UpdateOne(..., upsert=True)` bulk writer, and dry-run/live JSON cache importer.

---

## 2. Idempotent Migration Dry-Run Inventory (Preserves Originals)

Executed `.\.venv-geoshift\Scripts\python.exe -m src.geoshiftnet.db.migrate_json_to_mongo --dry-run`:

| Source Cache File / Directory | SHA-256 Prefix | Target Collection(s) | Prepared Documents |
|---|---|---|---:|
| `.cache\orbinex-data\shared-aois.json` + Canonical 5 km Dhubri | `9da3ca1249d5...` | `areas_of_interest` | `2` |
| `.cache\orbinex-data\gee-jobs.json` | `da38b658ad90...` | `processing_jobs` | `100` |
| `.cache\orbinex-data\research-datasets.json` | `5caeb678834c...` | `data_provenance` | `8` |
| `.cache\orbinex-data\research-experiments.json` | `cf06edd14df9...` | `ai_inference_results` | `8` |
| `.cache\orbinex-data\alerts.jsonl` | `830ea34082cc...` | `alerts` | `22` |
| `.cache\geoshiftnet\lake\jobs` | — | `spark_jobs` | `1` |
| `.cache\geoshiftnet\lake\experiments\dhubri_v2_audit\dhubri_provenance_manifest_v2.json` | `4f130fb34ef4...` | `satellite_scenes` (`4`), `vegetation_analysis` (`1`), `water_analysis` (`1`), `flood_analysis` (`1`), `change_detection_results` (`1`) | `8` |
| **TOTAL** | — | **11 Populated Collections (18 Schema-Ready)** | **`149`** |

All original `.cache/orbinex-data/*` files remain completely untouched on disk.

---

## 3. Executed Verification & Live Connectivity Status

- **`tsc --noEmit`:** Passed (`exit code 0`).
- **Vitest (`src/lib/db/mongo.test.ts`):** **`4 / 4 passed`** (18 collection validator coverage, `2dsphere` index definitions, GeoJSON polygon winding, safe pooling defaults, fail-closed `503` on missing `MONGODB_URI`).
- **Pytest (`test_mongodb_and_spark_integration.py`):** 18-collection spec parity, fail-closed health check, and migration dry-run **`PASSED`**.
- **Live HTTP Check (`GET http://localhost:3000/api/database/health`):** Returned HTTP **`503`** (`code: "MONGODB_URI_NOT_CONFIGURED"`, `database: "orbinex_dev"`, `missingCollections: 18`) cleanly without fabricating connectivity.
- **External Blocker:** Configure `MONGODB_URI` in `.env.local` pointing to MongoDB Atlas (`ap-south-1`, `orbinex_dev`), then run `python -m src.geoshiftnet.db.migrate_json_to_mongo` to switch `live connectivity` to `COMPLETE`.
