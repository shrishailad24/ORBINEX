# ORBINEX — Final System-Wide Integration & Production-Readiness Acceptance Report

**Report Date:** 2026-12-07  
**Repository:** `D:\orbinex-render-deploy` (`emergency-render-deploy`)  
**Runtime Environment Inspected:** Local Windows dev/staging (`Node v24.12.0`, `Next.js 16.5.0`, `Python 3.11.9`, `PyTorch 2.10.0+cpu`, `Java 17.0.17`, `PySpark 3.5.5`, MongoDB Atlas M0 `orbinex_dev`, Firebase `orbinex-c4d68`)  
**Overall Verdict:** **PARTIAL / STAGING & DEMO READY — NOT YET FULL PRODUCTION READY**

> Zero secrets, credentials, or complete URIs are disclosed. Local data stores, model checkpoints (`64` files), datasets, and research artifacts remain preserved untouched.

---

## 1. System-Wide Module Classification

| Module / Capability | Classification | Verified Evidence & Distinction vs Production Infrastructure |
| :--- | :--- | :--- |
| **MongoDB Atlas (`orbinex_dev`)** | **PASS** | TLS 1.3 handshake (`TLS_AES_128_GCM_SHA256`), PyMongo + Node `mongodb@7.10.0` connectivity, `19` collections, `GET /api/database/health -> 200` (`latencyMs: 122`), CRUD self-test, and persistence across Next.js restart (`prop_3354bf5c-8fe`) verified live. Local JSON fallback preserved untouched for offline resilience. |
| **LandWatch Firebase Auth** | **PARTIAL** | Web SDK + Admin SDK active (`orbinex-c4d68`); Chromium verified live Email/Password signup, dashboard login, sign-out (`statusMsg` cleared cleanly), forgot-password dispatch, parcel registration & monitoring (`200`/`201`), plus live cross-tenant API isolation (`403` cross-user, `401` tampered/revoked). **Pending:** Interactive human Google OAuth popup consent in a non-sandboxed browser, plus mandatory security rotation of Firebase service-account key `09fee68c3b952b0739e4e9dd6987acc348a0ba30` shared earlier in chat. |
| **Satellite Ingestion, Co-Registration & Comparison** | **PASS** | Verified live in Chromium on Devanahalli (`2020-01-14` vs `2024-01-18` `10m COG`): `/api/satellite/compare`, `/api/satellite/process` (1280px Lanczos + highlight-safe tone mapping), `/api/satellite/align`, `/api/satellite/analyse` all returned `HTTP 200` (`99.46%` valid overlap, `GENERATE FULL INTELLIGENCE REPORT (PDF)` enabled; `aligner.py` `12/12` Vitest pass). *(Physical `10m` Sentinel-2 resolution constraints vs commercial VHR still apply.)* |
| **Main GIS Maps, Geographic Search & `/api/stats`** | **PASS** | Verified live in Chromium (`0` console errors, `0` HTTP `4xx`/`5xx`): geographic search centered map cleanly on Devanahalli (`Zoom 12.0`); `/api/stats` returned `HTTP 200` cleanly after per-feed JSON resilience fix. |
| **GeoGames** | **PARTIAL** | Verified live in Chromium (`MongoDB Atlas` active badge, `40` real/verified scene PNGs across `10` global locations): all `3` implemented games — **GeoDetect** (`307/1000`), **GeoGuess AI** (`4954/5000`), and **Disaster Commander** (`1000/1000`) — rendered imagery, scored interactions, and persisted XP via `POST /api/geogames/score -> 200` (`4/4` unit tests pass). Planned catalog games beyond those `3` and real-time WebSocket multiplayer remain **NOT IMPLEMENTED**. |
| **Apache PySpark (`3.5.5`)** | **PARTIAL** | Local mode (`local[2]`, Java `17.0.17`) verified cleanly: `ORBINEX-Verification-Spark` passed SQL aggregation (`[('bengaluru', 2, 0.88), ('dhubri', 1, 0.62)]`), 2-wave checkpoint recovery, and `12/12` Spark/Mongo/Security pytests; `/api/research/spark/health` `3/3` pass. Distributed cluster deployment and JVM connector JAR (`10.3.0`, using PyMongo bulk-upsert fallback locally) are **NOT IMPLEMENTED** in this runtime. |
| **Kafka Streaming Broker** | **BLOCKED / NOT CONFIGURED** | No Kafka broker running (`127.0.0.1:9092` closed), no `KAFKA_BOOTSTRAP_SERVERS` env configured, no Python Kafka client installed, and no Kafka container in `docker-compose.yml`. |
| **Global GeoShiftNet AI** | **PARTIAL** | `64` checkpoints discovered (`63 VALIDATED_FOR_INFERENCE`). In-domain Bengaluru OA is `0.7541 ± 0.0117` (Macro-F1 `0.5786 ± 0.0109`), while out-of-domain Dhubri and 6-continent LOCO generalization remain experimental and significantly below `>=0.75` / `>=0.60` F1 research goals. |
| **PDF / JSON Evidence Exports** | **PASS** | Verified in `gee-routes.test.ts` (`8/8`), `satellite-workflow-fix.test.ts` (`9/9`), `landwatch-global-evidence.test.ts` (`2/2`), and enabled in Chromium Evidence Centre (`AVAILABILITY_REPORT` fail-closed mode verified `>5 KB`). |
| **GeoGuide** | **PARTIAL** | Only saved-places DAL (`geoguide_places` schema & pagination in `dal.ts` + `research/geoguide/GEOGUIDE_ARCHITECTURE_AUDIT.md`) is implemented; full voice/landmark runtime is **NOT IMPLEMENTED**. |
| **Hosted Cloud Deployment & GPU Compute** | **NOT IMPLEMENTED** | Running on local `next dev --port 3000` + CPU-only (`cuda: False`). |

---

## 2. Automated Verification Totals (Post-Final-Edit State)

| Suite | Result | Audit Notes |
| :--- | :--- | :--- |
| **TypeScript (`tsc.cmd --noEmit --incremental false`)** | **PASS (`0` errors)** | Exited `0` in final full run (`task-6993`). |
| **Complete Vitest Regression (`172` files, `1,768` tests)** | **`1,737 passed \| 4 failed \| 27 skipped`** (`167 passed \| 3 failed \| 2 skipped` files) | Zero code or timeout failures remain inside application code. The `4` sandboxed failures are strictly: **(1–3)** `intel/server.test.ts` (`1`) & `cctv/proxy/route.test.ts` (`2`) blocked on `127.0.0.1` inside command sandbox (verified **`21/21` PASS** outside socket sandbox in `task-6775` follow-up); **(4)** `oscd-multispectral.test.ts:79` **BLOCKED** by absent external `data/oscd_multispectral` ground-truth dataset on disk. |
| **Python `pytest` (`15` files)** | **`61 passed, 1 skipped, 0 failed`** | `12/12` Spark/Mongo/Security (`task-6689`, loopback sockets enabled, Spark code unchanged) + `49 passed, 1 skipped` non-Spark (`task-6918`, post-`report_generator.py` edit). |
| **Chromium E2E UI Checks** | **PASS (`0` console errors, `0` `4xx`/`5xx`)** | Verified in `08f1d738` (LandWatch email flow, parcel registration, dashboard, monitoring) & `93a6078a` (Devanahalli search, Sentinel-2 COG alignment/analysis, `/api/stats`, GeoGames `GeoDetect`, `GeoGuess AI`, `Disaster Commander`). |

---

## 3. AI Model Validation Summary

All metrics below are taken strictly from preserved workspace benchmark artifacts (`.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json`, `.cache/global_intel/benchmarks/global_multicontinent_benchmark.json`, and `ai_model_inventory.json`):

| Model & Checkpoint | Dataset & Split | In-Domain Metrics | Out-of-Domain / LOCO Metrics | Known Limitations |
| :--- | :--- | :--- | :--- | :--- |
| **GeoShiftNet V2.1 (`MultiSeed_Ind_C8 Source BN`, `3` seeds)** | Bengaluru & Dhubri 6-Class (`phase8_generalisation`) | **OA:** `0.7541 ± 0.0117` \| **F1:** `0.5786 ± 0.0109` \| **IoU:** `0.4629 ± 0.0109` \| **Prec/Rec:** `0.6596` / `0.5926` \| **ECE:** `0.0805` | **Dhubri 2021 OOD:** OA `0.3909 ± 0.0217`, F1 `0.2358 ± 0.0055`, IoU `0.1573 ± 0.0057`, Prec/Rec `0.3701` / `0.2996`, ECE `0.1896` | Drops sharply under riverine floodplain / cross-region covariate shift; not globally accurate. |
| **Siamese U-Net (`ep12 + Self-ZScore + AdaBN a=0.5`, `3` seeds)** | Bengaluru & Dhubri 6-Class (`phase8_generalisation`) | **OA:** `0.7494 ± 0.0087` \| **F1:** `0.5755 ± 0.0031` \| **IoU:** `0.4614 ± 0.0030` \| **Prec/Rec:** `0.5895` / `0.5991` \| **ECE:** `0.0882` | **Dhubri 2021 OOD:** OA `0.5072 ± 0.0090`, F1 `0.2564 ± 0.0082`, IoU `0.1816 ± 0.0044`, Prec/Rec `0.3894` / `0.3161`, ECE `0.0761` | Best Dhubri OOD baseline in lab, yet Macro-F1 `0.256` remains experimental (requires scene-level Z-score/AdaBN). |
| **GeoShiftNet Global SpectralFusion v1** (`.cache/global_intel/checkpoints/geoshiftnet_global_v1_fusion.pt`) | `10` global sites, `6` continents (LOCO, `2` seeds, ESA WorldCover ref) | N/A (evaluated under LOCO) | **LOCO OA:** `0.4315 ± 0.0061` (`0.4895` @ 80% coverage) \| **F1:** `0.1153 ± 0.0032` \| **ECE:** `0.1593` \| `12.38 ms/tile` | Fails on sparse-class biomes (`North America OA 0.0052`, `South America OA 0.0730`); abstains via confidence gating. |
| **TorchGeo ResNet18 S2 All-MoCo Probe** | `10` global sites, `6` continents (LOCO) | N/A | **LOCO OA:** `0.4984` (`0.5495` @ 80% coverage) \| **F1:** `0.1364` \| **IoU:** `0.1009` \| **ECE:** `0.3694` \| **Brier:** `0.8533` | Higher raw OA than SpectralFusion on majority classes, poor calibration (`ECE 0.3694`). |
| **Prithvi-EO-2.0 Tiny TL + Physics14 Hybrid / Linear Probes** | `10` global sites, `6` continents (LOCO) | N/A | **Hybrid LOCO:** OA `0.4088`, F1 `0.1191`, IoU `0.0796`, ECE `0.4592` \| **Linear:** OA `0.3600`, F1 `0.1031`, IoU `0.0670`, ECE `0.4917` | Slow CPU inference (`256.91 ms/tile`) and high calibration error; `Prithvi-EO-2.0-300M` checkpoint + GPU absent. |

---

## 4. Remaining Blockers (By Severity) & Recommended Next Steps

1. **HIGH (Security Hygiene):** Firebase service-account key `09fee68c3b952b0739e4e9dd6987acc348a0ba30` was pasted in chat earlier. **Action:** Rotate and revoke this key in Firebase Console -> **Service accounts**, update `.env.local` locally, and restart Next.js.
2. **MEDIUM (Auth Completeness):** Interactive **Google OAuth** consent popup could not be completed by headless automation. **Action:** Sign in once via Google popup in your local browser at `http://localhost:3000` -> **LandWatch**.
3. **MEDIUM (AI Accuracy):** Multi-continent and cross-region Macro-F1 (`0.12–0.26`) remains well below operational autonomous monitoring targets; confidence abstention & LandWatch evidence gates remain essential.
4. **LOW / OPTIONAL:**
   - **Production Hosting / Managed Infrastructure:** Currently running local `next dev`, free-tier MongoDB Atlas M0 (`144 / 512 MB`), and local `Spark [2]`. Production rollout needs `next build` / `next start` behind HTTPS, distributed Spark (if scaled), and a Kafka broker (`KAFKA_BOOTSTRAP_SERVERS`) if live topic streaming is required.
   - **Optional OSCD GeoTIFF Dataset:** Download `data/oscd_multispectral` only if running local `oscd-multispectral.test.ts` #7 gate.
