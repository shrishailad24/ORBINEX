# ORBINEX — MongoDB Atlas Diagnostic & Recovery Report

**Report Date:** 2026-12-07  
**Repository:** `D:\orbinex-render-deploy`  
**Target Cluster / Database:** `cluster0.oz5oh00.mongodb.net` / `orbinex_dev`  
**Final Atlas Status:** **`BLOCKED`** (External TLS Alert 80 before authentication; isolated local fallback **`PASS`**)

> No secrets, database passwords, or full `mongodb+srv://` URIs are disclosed in this report.

---

## 1. Root-Cause Diagnosis (`TLSV1_ALERT_INTERNAL_ERROR` / `SSL alert number 80`)

| Diagnostic Step | Observed Result |
| :--- | :--- |
| `.env.local` Configuration | `MONGODB_URI` present (`mongodb+srv` scheme), `MONGODB_DB_NAME=orbinex_dev`, `MONGODB_MAX_POOL_SIZE=20` |
| DNS SRV & TXT Resolution | **PASS** — `_mongodb._tcp.cluster0.oz5oh00.mongodb.net` resolves cleanly to `ac-gvsxxzd-shard-00-00..02.oz5oh00.mongodb.net:27017` (`159.41.170.103`, `.118`, `.131`); TXT `authSource=admin&replicaSet=atlas-k3n9hq-shard-0` |
| TCP Port 27017 Reachability | **PASS** — Outbound TCP sockets connect cleanly to all 3 Atlas shard hosts |
| General Host TLS Stack | **PASS** — `HTTPS https://cloud.mongodb.com` returns `HTTP 200` cleanly |
| Python `ssl` + `certifi` (TLS 1.2 & TLS 1.3) | **BLOCKED** — Both `TLS1.2` and `TLS1.3` fail handshake with `[SSL: TLSV1_ALERT_INTERNAL_ERROR] tlsv1 alert internal error` |
| Node.js `tls.connect` & `mongodb@7.10.0` | **BLOCKED** — Fails handshake with `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR` (`SSL alert number 80`) |
| Current Egress IPv4 | `157.50.207.138` |

**Conclusion:** Failure occurs inside the TLS handshake before any authentication credentials or database commands are transmitted, isolating the cause to **MongoDB Atlas cluster/network state** (either public IP `157.50.207.138` is absent from Atlas **Network Access -> IP Access List**, or cluster `cluster0.oz5oh00.mongodb.net` is currently **Paused** / suspended).

---

## 2. Hardening Implemented in Connection & Data Access Layer

| File | Improvements Implemented |
| :--- | :--- |
| `src/lib/db/mongo.ts` | Centralized bounded exponential-backoff retries (`MAX_CONNECT_RETRIES = 2`) for transient network errors, `30_000 ms` circuit-breaker cooldown (`getMongoConnectionState()`, `resetMongoCircuitBreaker()`), structured error taxonomy (`classifyMongoFailure()` distinguishing `TLS_HANDSHAKE_ALERT_80`, `AUTH_FAILED`, `DNS_SRV_ERROR`, `NETWORK_TIMEOUT`), `resolveMongoDbWithStatus()`, `verifyWriteAcknowledged()`, and `runIsolatedCrudSelfTest()`. |
| `src/lib/db/schemas.ts` | Preserved all `18` canonical `ORBINEX_COLLECTIONS` + `3` `LANDWATCH_PROTECTION_COLLECTIONS` and added `ORBINEX_MODULE_COLLECTIONS` (`geogames_players`, `geogames_scores`, `geogames_annotations`, `user_preferences`, `geoguide_places`) + `ALL_ORBINEX_COLLECTIONS`. |
| `src/lib/db/dal.ts` | Added shared typed DAL for `user_preferences`, `geoguide_places`, and paginated queries (`listGeoGuidePlacesPaginated`) backed by Atlas or isolated local JSON fallback. |
| `src/lib/geogames/store.ts` | Migrated to shared `resolveMongoDbWithStatus()` + `verifyWriteAcknowledged()` and normalized `cleanId` on local fallback writes. |
| `src/lib/landwatch/store.ts` | Delegated connection/cooldown handling to shared `resolveMongoDbWithStatus()`. |

---

## 3. Verification Results

- **Unit & Mock-DB CRUD Self-Test (`src/lib/db/mongo.test.ts`):** **`8/8` passed** (in full run) covering TLS Alert 80 classification, write-acknowledgement guard, CRUD ping/insert/read/update/delete, pagination, and tenant isolation.
- **Local Fallback Inventory (Untouched & Preserved):**
  - `.cache/orbinex-data/landwatch-isolated-store.json`: `customers: 3`, `properties: 5`, `observations: 8`, `jobs: 5`, `alerts: 0`, `auditLogs: 15`, `feedback: 1`
  - `.cache/orbinex-data/geogames-isolated-store.json`: `players: 3`, `annotations: 1`
- **Live Atlas Ping & CRUD:** **`BLOCKED`** pending Atlas owner action (allowlist egress IP `157.50.207.138/32` or resume Cluster0 in MongoDB Atlas UI).
