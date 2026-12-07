# ORBINEX LandWatch — Verification & Test Execution Report (Phase 3)

**Executed Date:** 2026-12-06  
**Environment:** Windows Workstation (`D:\orbinex-render-deploy`), Node/Vitest `v5.0.5`, TypeScript (`tsc --noEmit`), Python `.venv-geoshift` (`pytest 9.2.0`, PySpark `3.5.5`)  
**MongoDB Atlas Status:** **`MONGODB_URI` not configured** — LandWatch tests verified fail-closed offline honesty (`atlasConnected: false`, `storageMode: "ISOLATED_LOCAL_STORE"`). Live Atlas integration remains pending user `.env.local` provisioning.

---

## 1. Executed Test Summary (All Post-Final-Edit Runs)

| Verification Suite | Scope Covered | Result | Notes |
|---|---|---|---|
| `npx.cmd tsc --noEmit` | Full TypeScript & Next.js React 19 compile check (`task-4148`) | **Exit Code `0` (`0` errors)** | Clean compilation after all Phase 3 edits. |
| `src/lib/landwatch/landwatch-core.test.ts` | Precision parcel geometry (`100 sq ft` = `~9.29 m²`), bowtie/CRS validation, upload size/ext checks, **mandatory `100 sq ft` / Sentinel-2 `10m` `UNSUITABLE` gate**, all 6 suitability states, AI checkpoint & band mismatch boundaries, missing imagery, clouds, no-new-acquisition, failed co-registration (`INCONCLUSIVE`), duplicate-job idempotency suppression, offline MongoDB honesty | **`8 / 8 passed`** | `368 ms` |
| `src/lib/landwatch/landwatch-api.test.ts` | Customer registration (`/api/customers/register`), login, profile/preferences (`GET`/`PATCH`), dashboard, fail-closed auth (`401` on spoofed headers), strict multi-tenant `403` isolation across read/patch/archive/observations/monitoring, multipart `.geojson` upload, soft archival (`DELETE` preserves observation history & returns `409` on new monitoring checks) | **`1 / 1 passed`** (`end-to-end multi-step scenario`) | `765 ms` |
| `src/lib/db/mongo.test.ts` | 18-collection MongoDB schemas, `$jsonSchema` validators, `2dsphere` indexes, fail-closed `/api/database/health` | **`4 / 4 passed`** | `50 ms` |
| `src/lib/satellite/cog-streaming.test.ts` | GeoTIFF `.venv-geoshift` binary routing + COG vs overview proxy regex | **`3 / 3 passed`** | `18 ms` |
| `src/lib/satellite/satellite-workflow-fix.test.ts` | AOI validation, 16-tile mega-AOI, date range gating, STAC providers, evidence-gated PDF reports | **`9 / 9 passed`** | `1580 ms` |
| `src/lib/satellite/surrounding-buffer.test.ts` | Surrounding area bbox & small-area metrics | **`6 / 6 passed`** | `22 ms` |
| `src/lib/geointel/operations.test.ts` | RBAC roles, audit sanitization, alert rules | **`5 / 5 passed`** | `91 ms` |
| `src/app/api/satellite/report/report-call.test.ts` | Evidence-gated PDF generation (`REPORT RES STATUS: 200`) | **`1 / 1 passed`** | `1599 ms` |
| `src/app/api/research/spark/spark-routes.test.ts` | Spark + GeoShift routes auth & health contracts | **`3 / 3 passed`** | `12927 ms` |
| **Pytest Regression (`test_dhubri_v2_audit.py`, `test_geoshiftnet_v2.py`, `test_mongodb_and_spark_integration.py`)** | Dhubri S1/S2 scientific audit, GeoShiftNet V2 units, MongoDB specs & Spark `3.5.5` pipelines (`task-4150`) | **`16 / 16 passed`** | `189.91 s` |

> [!NOTE]
> An additional pre-existing route test, `src/app/api/satellite/align/route.test.ts`, passed `1 / 2` tests (`400` validation passed; its second test expected `scratch/live_dhubri_sentinel2_test.png`, which is absent from the workspace). Overall Vitest run across all `10` test files reported `41 passed, 1 failed` (`9` files fully passed).

---

## 2. Known Limitations Recorded Honestly

1. **MongoDB Atlas Live Connection Pending:** `MONGODB_URI` is not yet set in `.env.local`, so LandWatch customer/property records currently persist to `ISOLATED_LOCAL_STORE` until Atlas credentials are added.
2. **Missing AI Checkpoints Untouched:** `ChangeFormer MiT-B1` and standalone `SAR Siamese ResNet-34 + Attention U-Net` remain marked `CHECKPOINT_MISSING` and are explicitly blocked by `src/lib/landwatch/ai-boundary.ts`.
3. **Production Deployment Outside Scope:** AWS infrastructure (`ap-south-1`, ECS, S3, SQS, EMR Serverless) was intentionally not provisioned in Phase 3 per instructions.
