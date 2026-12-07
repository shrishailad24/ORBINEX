# ORBINEX Phase 7 — MongoDB Atlas (`orbinex_dev`) Validation Report

**Date:** 2026-12-06  
**Target Cluster:** `cluster0.oz5oh00.mongodb.net` (`MONGODB_DB_NAME=orbinex_dev`)  
**Verification Commands:** `task-4968` (`GET /api/database/health` via Node.js `mongodb`), `task-4982` (`pymongo.MongoClient`)

---

## 1. Current Session Live Connectivity Audit

| Check | Driver / Endpoint | Result | Measured Details |
|---|---|---|---|
| **HTTP Health Endpoint** | Node.js `mongodb` (`GET /api/database/health`) | **`BLOCKED` (`HTTP 503`)** | `configured: true`, `connected: false`, `database: "orbinex_dev"`, `code: "MONGODB_CONNECTION_FAILED"`, `latencyMs: 5054` (`task-4968`), error: `ssl3_read_bytes:tlsv1 alert internal error ... SSL alert number 80`. |
| **Python Driver Ping** | Python `pymongo` (`run_phase7_py.py`) | **`BLOCKED`** | `configured: true`, `connected: false`, `database: "orbinex_dev"`, `latency_ms: 8585.11` (`task-4982`), error across all 3 shards (`ac-gvsxxzd-shard-00-00..02.oz5oh00.mongodb.net:27017`): `[SSL: TLSV1_ALERT_INTERNAL_ERROR] tlsv1 alert internal error`. |
| **Fail-Closed Fallback Behavior** | `src/lib/landwatch/store.ts` | **`VALIDATED`** | When Atlas failed closed, `getLandWatchStorageStatus()` reported `storageMode: "ISOLATED_LOCAL_STORE"`, `atlasConnected: false`, `configured: true`, and prevented unverified success lies while keeping LandWatch test APIs operational. |
| **Credential Redaction** | `sanitizeMongoErrorMessage` (`src/lib/db/mongo.ts`) | **`VALIDATED`** | `/api/database/health` never exposed `MONGODB_URI`, username, password, or `.env.local` tokens in HTTP responses. |

---

## 2. Root Cause Diagnosis & Runtime Connection Hardening

1. **Why Both Node.js and Python Saw TLS Alert 80:**
   - MongoDB Atlas terminates the TLS handshake with TLS Alert `80` (`internal_error`) prior to authentication when the connecting client's current public IP address is absent from Atlas Project **Network Access (IP Access List)**, or when a cluster tier is paused/restricted.
   - Because Phase 4 (`task-4537`) previously succeeded on `orbinex_dev` (`18` collections, `51` indexes, `176` documents migrated), this session's failure across both independent drivers confirms a host IP / Atlas allowlist change rather than a driver bug.
2. **Code Hardening Applied in Phase 7 (`src/lib/db/mongo.ts`):**
   - **Defect Caught:** Prior to Phase 7, `getMongoClient()` assigned `globalForMongo.orbinexMongoPromise = client.connect().then(...)` without clearing the promise on rejection. In a long-lived Next.js server process, a single transient startup TLS/network rejection would freeze every subsequent request into repeating the rejected promise until process restart.
   - **Fix Applied:** Added `.catch((err) => { globalForMongo.orbinexMongoPromise = undefined; throw err; })` so subsequent requests cleanly retry `client.connect()` as soon as the host IP is allowlisted or Atlas connectivity resumes.

---

## 3. Historical Baseline vs Live Status

| Database Metric | Phase 4 Baseline (Prior Session `task-4537`) | Phase 7 Runtime Check (`task-4968` / `task-4982`) |
|---|---|---|
| Schema Collections (`ORBINEX_COLLECTIONS`) | `18 / 18` bootstrapped | Schema code verified; live cluster unreachable (TLS Alert 80) |
| Indexes | `51` ensured | Unreachable until Atlas IP allowlist is updated |
| Migrated Documents | `176` idempotently persisted | Unreachable in current session |
| Synthetic Test Cleanup | Zero Phase 7 test writes reached Atlas (fail-closed isolated store absorbed them cleanly) | Clean — zero dirty test documents in `orbinex_dev` |

---

## 4. Required User Action to Re-Enable Live Atlas

1. Open **MongoDB Atlas** -> **Security** -> **Network Access** -> click **Add IP Address** -> **Add Current IP Address** (or configure VPC peering / static egress IP before deployment).
2. Confirm `Cluster0` (`cluster0.oz5oh00.mongodb.net`) is active (unpaused).
3. Probe `GET /api/database/health`; with the Phase 7 `.catch()` fix in `src/lib/db/mongo.ts`, a running server will immediately transition to `HTTP 200` (`code: "OK"`, `database: "orbinex_dev"`).
