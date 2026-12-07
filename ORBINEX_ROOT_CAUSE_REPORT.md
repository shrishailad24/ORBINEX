# ORBINEX — Root Cause Analysis & Recovery Report

**Date:** 2026-12-07  
**Repository:** `D:\orbinex-render-deploy` (`emergency-render-deploy`)  
**Safe Backup Commit Created Before Targeted Fixes:** `e80a1a4` (`chore(backup): snapshot working ORBINEX state before root-cause Vitest fixes`)

---

## 1. Infrastructure & Service Root Causes

| Subsystem | Observed Symptom | Verified Root Cause | Status |
| :--- | :--- | :--- | :--- |
| **MongoDB Atlas** | HTTP `503` on `/api/database/health`; `TLSV1_ALERT_INTERNAL_ERROR` (`SSL alert number 80`) | DNS SRV & TXT (`cluster0.oz5oh00.mongodb.net`) and TCP `27017` (`159.41.170.103/.118/.131`) succeed, and general outbound HTTPS (`https://cloud.mongodb.com`) returns `200`. Both Python (`pymongo 4.20.2`, `ssl` TLS 1.2 & TLS 1.3) and Node (`mongodb 7.10.0`, `tls`) fail during TLS handshake before auth, isolating the block to Atlas Network Access (current egress IPv4 `157.50.207.138` absent from allowlist) or cluster state (`Paused`). | **BLOCKED** |
| **Firebase (LandWatch-Only)** | `503 FIREBASE_ADMIN_NOT_CONFIGURED` on `/api/customers/firebase-session` | Client Firebase Web App keys (`NEXT_PUBLIC_FIREBASE_*` + `FIREBASE_PROJECT_ID=orbinex-c4d68`) are configured in `.env.local`, while server Admin service-account credentials (`FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY` / `FIREBASE_SERVICE_ACCOUNT_JSON`) are not yet provisioned. | **BLOCKED (Admin Creds Missing)** |
| **Kafka** | Absent broker connection | No `KAFKA_BOOTSTRAP_SERVERS` / `ORBINEX_KAFKA_BROKERS` env var, no Kafka Python client installed, no Kafka service in `docker-compose.yml`, and `127.0.0.1:9092` closed. | **NOT CONFIGURED** |
| **Apache PySpark (`3.5.5`)** | Earlier `PermissionError: [WinError 10013]` in command sandbox | Standard command sandbox blocked local Py4J loopback sockets (`127.0.0.1`). With loopback sockets permitted, `SparkSessionManager` binds `127.0.0.1` cleanly; SQL aggregation and 2-wave Structured Streaming checkpoint recovery pass cleanly. (`HADOOP_HOME`/`winutils.exe` warning is handled via `spark_microbatch_offset_fallback_no_winutils`.) | **PASS** |

---

## 2. Audit of All 11 Initial Vitest Failures (`1,768` total tests)

| # | Test File & Case | Initial Failure | Root Cause Category & Diagnosis | Resolution |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `intel/server.test.ts` (1 test) | `connect EACCES 127.0.0.1:55129` | **Environment Restriction:** Default sandbox blocks loopback `fetch` to local HTTP test server port. | Re-verified cleanly (`12/12` passed) without sandbox socket restriction. No code change needed. |
| 2–3 | `src/app/api/cctv/proxy/route.test.ts` (2 tests) | `expected 502 to be 200` (`connect EACCES 127.0.0.1`) | **Environment Restriction:** Same local loopback socket restriction against mock camera HTTP server. | Re-verified cleanly (`9/9` passed) without sandbox socket restriction. No code change needed. |
| 4 | `src/lib/oi/newsroom.test.ts:88` | `TypeError: Cannot read properties of undefined (reading 'title')` | **Date-Sensitive Test Defect:** Hardcoded RSS fixture `<pubDate>` (`2026-10-02`) fell past `rankStories` 45-day cutoff (`Date.now()` = `2026-12-07`). | Pinned fake clock to `2026-10-03T00:00:00Z` inside `searching the newsroom` test; **PASS (`8/8`)**. |
| 5–6 | `src/lib/satellite/phase2-alignment.test.ts` (lines 52, 74) | `Test timed out in 30000ms` | **Transient CPU Contention + Earlier Tie-Point Defect:** Tie-point 2-D gradient check was fixed in `src/lib/satellite/aligner.py`; timeouts occurred only under 172-file load. | Verified **`12/12` PASS** standalone. |
| 7 | `src/app/api/gee/gee-routes.test.ts:42` (`/api/gee/health`) | `expected 500 to be 200` | **Real Subprocess Timeout:** `15_000 ms` `runGeeWorker` timeout too tight under load. | Bumped `src/app/api/gee/health/route.ts` timeout to `30_000 ms`; **PASS**. |
| 8 | `src/app/api/gee/gee-routes.test.ts:369` (unavailability PDF) | `expected 4105 to be greater than 5000` | **Real Code Defect:** `AVAILABILITY_REPORT` early exit in `src/lib/satellite/report_generator.py` omitted limitations, findings list, recommendations, and provenance checklist when observations were absent. | Populated genuine limitations, findings, recommendations, and fail-closed provenance table in `AVAILABILITY_REPORT` without fabricating metrics; **PASS (`8/8`)**. |
| 9–10 | `src/app/api/research/research-routes.test.ts` (lines 41, 180) | `30802ms` timeout & `500` on `drift`/`change` | **Real Subprocess & Test Timeout Defect:** Cold `torch` import + Python worker execution takes `~9s` (`health`) to `~16.9s` (`drift_analyze`); route handlers used `30_000 ms` caps and `health` test had `30s` default timeout. | Raised worker timeouts to `60_000 ms` in `health`, `drift/analyze`, `change/analyze` routes and `health` test timeout to `60_000 ms`; **PASS (`5/5`)**. |
| 11 | `src/lib/satellite/prithvi_cloud/oscd-multispectral.test.ts:79` | `Gate 6 failed: 24 ground truth files missing from disk at data/oscd_multispectral!` | **Missing External Dataset:** Optional multi-spectral OSCD GeoTIFF/GT dataset not downloaded on disk. Assertions kept intact (never weakened/skipped). | Classified honestly as **BLOCKED (Missing External Dataset)**. |
