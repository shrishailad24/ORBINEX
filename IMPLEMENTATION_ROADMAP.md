# ORBINEX — Gated Implementation Roadmap (Phases 0–16)

**Rule of Execution:** Strictly sequential phase progression. No phase advances until automated verification tests for the current phase pass cleanly.

---

## Current Status Overview

- **PHASE 0 — Existing Repository Audit:** **`COMPLETED`** ([PROJECT_ARCHITECTURE_AUDIT.md](./PROJECT_ARCHITECTURE_AUDIT.md), [EXISTING_FEATURES_INVENTORY.md](./EXISTING_FEATURES_INVENTORY.md))
- **PHASE 1 — Architecture, Database & Spark Design:** **`COMPLETED`** ([DATABASE_MIGRATION_PLAN.md](./DATABASE_MIGRATION_PLAN.md), [SPARK_INTEGRATION_PLAN.md](./SPARK_INTEGRATION_PLAN.md))
- **NEXT STEP — PHASE 2 Prerequisites (Infrastructure Setup):** Requires installing MongoDB (`mongod`, `mongosh`), Node `mongodb`, Python `pymongo`/`motor`/`fastapi`, and (for Phase 14/Cluster mode) Docker Desktop / Compose before modifying core runtime storage.

---

## Phase-by-Phase Execution Plan & Exit Gates

| Phase | Scope & Deliverables | Concrete Exit Gate (Tests Required) |
|---|---|---|
| **PHASE 0** | Full repo, binary, cache, S1/S2, GeoShiftNet V2/V2.1, PDF & test audit | Audit docs written; baseline tests verified (`pytest` 10/10, `vitest` 16/16, `tsc` 0). |
| **PHASE 1** | 18 MongoDB collections/indexes + 5 Spark job specs + 16-phase roadmap | Migration, Spark, and Roadmap docs approved. |
| **PHASE 2** | Install MongoDB, `pymongo`/`motor`, `mongodb` npm driver; create DB connection layer, `$jsonSchema` init script, `2dsphere`/compound indexes; migrate `.cache/orbinex-data/*.json` & Dhubri V2 manifest idempotently | `/api/database/health` returns 200; Mongo CRUD, validation, bulk upsert, and GeoJSON `2dsphere` query tests pass. |
| **PHASE 3** | Standardize Spark config (`local` vs `cluster`), explicit schemas (`spark/schemas/`), logging, error sanitization & local checkpoint dirs | PySpark `3.5.5` session, DataFrame & Spark SQL smoke suite passes reliably. |
| **PHASE 4** | Integrate MongoDB Spark Connector (`10.3.0`) + idempotent `pymongo` partition sink fallback, retry & dead-letter handling | Round-trip test: MongoDB read $\to$ Spark transform $\to$ MongoDB bulk upsert passes with zero duplicate keys. |
| **PHASE 5** | Implement Spark Job 1 (`metadata_ingestion.py`) reading STAC + `phase18_real` + Dhubri manifest into `satellite_scenes` & `data_provenance` | Real ORBINEX scene records validated in Spark and queryable via MongoDB `2dsphere` AOI filter. |
| **PHASE 6** | Implement Spark Job 2 (`historical_analytics.py`) using Spark SQL temporal grouping & seasonal offset statistics across S1/S2 | Multi-epoch SQL aggregations persisted and verified against Dhubri `2020 vs 2024` stats. |
| **PHASE 7** | Implement Spark Job 3 (`environmental_analytics.py`) aggregating `NDVI`, `NDWI`, `MNDWI`, `NDBI`, S1 RTC $\gamma^0\text{ dB}$, strictly sensor-separated | `vegetation_analysis`, `water_analysis`, `flood_analysis`, `infrastructure_analysis` populated & unit-tested. |
| **PHASE 8** | Integrate GeoShiftNet V2/V2.1 (`jobs/change_detection_geoshift.py`): pair selection, inference orchestration, Dual-Gate metadata in `ai_inference_results` & `change_detection_results` | Inference outputs persisted in MongoDB; preserves honest `0.2358` OOD F1 reporting & all 63 existing checkpoints. |
| **PHASE 9** | Implement Spark Job 5 (`streaming/event_stream.py`): Structured Streaming with checkpoints, deduplication, flood/change/failure alerts into MongoDB | Automated streaming integration test processes sample event files into MongoDB `alerts` idempotently. |
| **PHASE 10** | Implement DB-backed RBAC auth + unified Next.js API routes (`/api/database/health`, `/api/spark/*`, `/api/analytics/*`, `/api/aoi`, `/api/changes`, `/api/alerts`, `/api/reports`) + optional persistent FastAPI sidecar | Every API backed by real MongoDB + Spark queries; zero mock/hardcoded responses; auth/RBAC tests pass. |
| **PHASE 11** | Upgrade main dashboard & Satellite Intelligence UI with live MongoDB counts, Analysis History filter/compare browser (`AOI/date/sensor`), and provenance badges | UI end-to-end Playwright / Vitest tests pass; GeoShiftNet modal & Satellite Compare remain intact. |
| **PHASE 12** | Upgrade Big Data & Spark Monitoring dashboard showing real MongoDB status, `spark_jobs` ledger, duration, records I/O, stage status, checkpoint state, and honest `LOCAL` vs `CLUSTER` tag | UI matches real MongoDB `spark_jobs` telemetry without synthetic metrics. |
| **PHASE 13** | Extend `report_generator.py` & `/api/satellite/report` to record Spark `jobId`, MongoDB `resultId`, SHA-256 digest in `intelligence_reports` and export versioned PDFs (`V3+`) | Reproducible PDF generation from stored MongoDB + Spark IDs verified. |
| **PHASE 14** | Create production-ready `Dockerfile`s, updated `docker-compose.yml` (Next.js, FastAPI, MongoDB, Spark Master/Worker, optional Kafka, persistent volumes), `.env.example`, init scripts | Container stack configs validated (`docker compose config` & healthchecks). |
| **PHASE 15** | Full regression sweep: MongoDB tests, Spark batch/streaming tests, scientific S1/S2 tests, security/secret hygiene audit, `tsc --noEmit`, `vitest`, `pytest` | 100% test pass across backend, Python/Spark, scientific pipeline, and UI typecheck. |
| **PHASE 16** | Finalize setup/deployment guide, API docs (`/docs`), MongoDB + Spark demonstration guide, and final implementation report | Acceptance checklist 100% green and ready for live evaluation. |

---

## Immediate Pre-Phase-2 Infrastructure Checklist

Because the host inspection confirmed **`mongod`**, **`mongosh`**, **`docker`**, **`pymongo`**, **`motor`**, **`fastapi`**, and npm **`mongodb`** are not yet installed on this Windows workstation:
1. Install **MongoDB Community Server (`7.x` or `8.x`) + `mongosh`** (or Docker Desktop if running MongoDB + Spark Master/Workers in containers).
2. Install Python packages into `.venv-geoshift`: `pymongo`, `motor`, `fastapi`, `uvicorn`.
3. Install Node package in `D:\orbinex-render-deploy`: `mongodb`.
4. Configure `.env.local` with local `MONGODB_URI=mongodb://127.0.0.1:27017/orbinex` and `GEOSHIFT_SPARK_PROFILE=local`.
