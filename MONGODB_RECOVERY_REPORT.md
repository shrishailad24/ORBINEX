# ORBINEX — MongoDB Atlas Post-Allowlist Recovery & Verification Report

**Report Date:** 2026-12-07  
**Repository:** `D:\orbinex-render-deploy`  
**Target Cluster / Database:** `cluster0.oz5oh00.mongodb.net` / `orbinex_dev`  
**Final Atlas Status:** **`PASS`** (TLSv1.3 connected & authenticated across both Python `pymongo` and Node.js `mongodb`; local JSON fallback preserved on disk for offline resilience)

> Zero database passwords, secrets, or complete connection strings are exposed in this report.

---

## 1. Post-Allowlist 8-Point Verification Results

| # | Check | Status | Verified Evidence |
| :--- | :--- | :--- | :--- |
| 1 | **DNS SRV Resolution** | **PASS** | `_mongodb._tcp.cluster0.oz5oh00.mongodb.net` resolved cleanly to `ac-gvsxxzd-shard-00-00..02.oz5oh00.mongodb.net:27017` |
| 2 | **TCP Port 27017 Connectivity** | **PASS** | Outbound TCP connected cleanly to Atlas shard `ac-gvsxxzd-shard-00-01.oz5oh00.mongodb.net:27017` |
| 3 | **TLS Handshake** | **PASS** | Negotiated `TLSv1.3` (`TLS_AES_128_GCM_SHA256`) cleanly; previous `TLSV1_ALERT_INTERNAL_ERROR` (`SSL alert number 80`) resolved after adding `157.50.207.138/32` to Atlas Network Access while `Cluster0` is Active |
| 4 | **Authenticated MongoDB Connection** | **PASS** | Both `pymongo` `admin.command('ping')` (`ok: 1`) and Next.js Node `mongodb` driver succeeded |
| 5 | **Access to Database `orbinex_dev`** | **PASS** | `orbinex_dev` accessible with `19` collections and `missingCollections: []` (`users`, `areas_of_interest`, `alerts`, `audit_logs`, etc.) |
| 6 | **Safe Temporary CRUD Test** | **PASS** | Isolated `_orbinex_health_probe` test verified `inserted: true`, `read: true`, `updated: true`, `deleted: true`, `absentAfterDelete: true` without touching existing data |
| 7 | **LandWatch Database Operations** | **PASS** | Live Atlas read verified (`users: 1`, `areas_of_interest: 5`), matching live LandWatch Firebase + parcel E2E (`POST /api/properties` `201`, cross-user `403`, owner `200`) |
| 8 | **Fallback Store Status** | **PASS** | Live app is actively using Atlas (`storageMode: "MONGODB_ATLAS"`, `atlasConnected: true`, `latencyMs: 122 ms` on `GET /api/database/health`); isolated JSON fallback files under `.cache/orbinex-data/` remain preserved untouched |

---

## 2. Hardening Retained in Codebase

- [src/lib/db/mongo.ts](file:///D:/orbinex-render-deploy/src/lib/db/mongo.ts) — Shared pool (`maxPoolSize: 20, minPoolSize: 2`), bounded exponential-backoff retries, `30_000 ms` circuit breaker, failure classifier, `verifyWriteAcknowledged()`, and `runIsolatedCrudSelfTest()`.
- [src/lib/db/schemas.ts](file:///D:/orbinex-render-deploy/src/lib/db/schemas.ts) & [src/lib/db/dal.ts](file:///D:/orbinex-render-deploy/src/lib/db/dal.ts) — `18` canonical + `3` LandWatch protection + `5` module collections (`geogames_*`, `user_preferences`, `geoguide_places`) with paginated DAL support.
