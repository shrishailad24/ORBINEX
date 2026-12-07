# ORBINEX Phase 4 — LandWatch Persistence & Integrity Report

**Report Date:** 2026-12-06  
**Persistence Architecture:** `src/lib/landwatch/store.ts` (`MongoLandWatchStore` over `users`, `areas_of_interest`, `satellite_observations`, `processing_jobs`, `alerts`, `audit_logs` + fail-closed `ISOLATED_LOCAL_STORE`)  
**Live Atlas Persistence Status:** **`BLOCKED` on `MONGODB_URI`; Mocked MongoDB Injection, Isolated Restart Persistence, Tenant Isolation & Soft Archival `VERIFIED`**

---

## 1. Verified Persistence, Security & Reliability Controls

| Test / Verification Scenario | Mechanism Verified | Result |
|---|---|---|
| **MongoDB Unavailable (Live)** | `MONGODB_URI` unset -> `/api/database/health` returns HTTP `503` (`MONGODB_URI_NOT_CONFIGURED`); `getLandWatchStorageStatus()` reports `atlasConnected: false`, `storageMode: "ISOLATED_LOCAL_STORE"`. | **PASSED** (live & Vitest) |
| **Credential Redaction** | `sanitizeMongoErrorMessage` (`mongo.ts`) & `sanitize_mongo_error` (`mongo_client.py`) mask embedded `user:pass@` credentials in malformed/failed URI exceptions. | **PASSED** (Vitest + Pytest) |
| **Customer Registration, Login, Profile & Preferences** | `scryptSync` per-user salt hashing + timing-safe comparison + signed `lw1.*` session cookies/Bearer tokens (`/api/customers/*`), `passwordHash`/`passwordSalt` stripped on all responses. | **PASSED** (`landwatch-api.test.ts`) |
| **Strict Tenant Isolation** | Customer B receives `403 FORBIDDEN` + `TENANT_ACCESS_DENIED` audit log on `/api/properties/[id]`, `/boundary`, `/observations`, `/monitoring`; spoofed `x-user-id`/`x-orbinex-role` headers receive `401`. | **PASSED** (`landwatch-api.test.ts` + `mongo.test.ts`) |
| **Concurrent Upsert & Soft Archival** | Concurrent `upsertProperty()` calls idempotently upsert single `areas_of_interest` record; `DELETE /api/properties/[id]` sets `archived: true` while preserving observations (`GET /observations` `200`, `POST /monitoring` `409`). | **PASSED** (`mongo.test.ts` + `landwatch-api.test.ts`) |
| **Resolution Suitability Persistence** | `100 sq ft` (`9.29 m²`) Sentinel-2 `10m` parcel persists `UNSUITABLE_FOR_PROPERTY_ANALYSIS` / `IMAGE_UNSUITABLE` with `0` jobs and `0` alerts spawned. | **PASSED** (`landwatch-core.test.ts` + `landwatch-api.test.ts`) |

---

## 2. Live Atlas Pending Steps

Once `MONGODB_URI` is placed in `D:\orbinex-render-deploy\.env.local`:
1. Confirm `GET http://localhost:3000/api/database/health` returns `200 OK` (`database: "orbinex_dev"`).
2. Restart the Next.js server (`npm.cmd run dev`) after creating/updating a LandWatch property via `/api/properties`, and verify persistence across restart directly in Atlas.
