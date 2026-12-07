# ORBINEX LandWatch — Final Acceptance & Regression Audit Report

**Report Date:** 2026-12-07  
**Repository:** `D:\orbinex-render-deploy` (`emergency-render-deploy`)  
**Firebase Project:** `orbinex-c4d68` (`orbinex-c4d68.firebaseapp.com`)  
**MongoDB Atlas Database:** `orbinex_dev` (`cluster0.oz5oh00.mongodb.net`)  
**Live Dev Server:** Running cleanly on `http://localhost:3000`

> Security Note: No private keys, passwords, or `.env.local` credential contents are included in this report. `.env.local` is verified excluded by `.gitignore`, and client bundles contain zero admin or database secrets.

---

## 1. Acceptance & Integration Status Matrix

| Check / Component | Classification | Verified Evidence |
| :--- | :--- | :--- |
| **Firebase Web & Admin Configuration** | **PASS** | `NEXT_PUBLIC_FIREBASE_*`, `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` loaded in `.env.local`; `GET /api/customers/firebase-session` returns `firebaseClientConfigured: true, firebaseAdminConfigured: true, projectId: "orbinex-c4d68"`. Zero `firebase-admin` / `MONGODB_URI` imports in client bundles. |
| **Email/Password Registration & Login (Chromium UI)** | **PASS** | Chromium (`1440×900`, `0` console errors) registered `UI Acceptance User` cleanly, transitioned to the authenticated dashboard (`MongoDB Atlas: orbinex_dev` badge), verified Sign Out -> Sign In -> dashboard restoration. |
| **LandWatch UI Controls & Forgot Password** | **PASS** | Verified show/hide password toggle, HTML5 email/password validation, Create Account form, Forgot Password email reset dispatch message, and fixed post-sign-out status banner clearing in [LandWatchModal.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/LandWatchModal.tsx). |
| **Parcel Creation & Monitoring (Chromium UI + API)** | **PASS** | Created `UI Acceptance Test Plot` (`prop_00b7f4fc-999`, `POST /api/properties -> 201`), queued monitoring check (`GET /observations -> 200`), and verified `My Properties` & `Evidence Centre` rendering cleanly. |
| **Interactive Google OAuth Login (Chromium)** | **BLOCKED / NOT TESTED** | Google IdP is verified enabled server-side (`accounts:createAuthUri` returned `200`, `googleAuthUriReady: true`), and clicking `Continue with Google` in Chromium opened `https://orbinex-c4d68.firebaseapp.com/__/auth/handler?providerId=google.com`, but interactive human Google account consent could not complete inside the sandboxed browser (`blocked_origins: https://orbinex-c4d68.firebaseapp.com`). |
| **Cross-Tenant Isolation & Auth Security** | **PASS** | Verified via live API E2E against `orbinex_dev`: unauthenticated `/api/properties` -> `401`; tampered/revoked ID tokens -> `401`; User A parcel `201` / owner read `200`; User B sees `0` of Alice's parcels (`GET /api/properties`) and receives `403` on `GET`/`DELETE /api/properties/[id]`; `/api/customers/logout` clears cookie (`Max-Age=0`). (Cross-tenant check was verified at the live API/Firebase level rather than two separate Chromium browser profiles.) |
| **MongoDB Atlas Live Persistence After Restart** | **PASS** | Seeded `prop_3354bf5c-8fe` (`MONGODB_ATLAS`, `201`), stopped & restarted Next.js dev server (`task-6976`), verified `GET /api/database/health -> 200` (`connected: true`), and read `prop_3354bf5c-8fe` cleanly after restart (`foundAfterRestart: true`, `storageAfterRestart: "MONGODB_ATLAS"`) before cleanup. |
| **`/api/stats` & Critical API Endpoints** | **PASS** | Diagnosed prior `HTTP 500` in `/api/stats` (single feed returning gzip bytes / >2 MB cache error breaking `Promise.allSettled` `.json()`). Updated [stats/route.ts](file:///D:/orbinex-render-deploy/src/app/api/stats/route.ts); verified `GET http://localhost:3000/api/stats -> 200` (`["flights","sats","cctv","weather","nuclear","incidents"]`). |
| **Local Fallback Preservation** | **PASS** | `.cache/orbinex-data/landwatch-isolated-store.json` and `geogames-isolated-store.json` preserved untouched; transient MongoDB cooldown tuned to `5s` in [mongo.ts](file:///D:/orbinex-render-deploy/src/lib/db/mongo.ts). |
| **Git Secret & Client Bundle Scan** | **PASS** | `git grep` confirmed zero private keys or MongoDB credentials in `src/`, `research/`, `docs/`; `.env.local` confirmed git-ignored (`git check-ignore -v .env.local`). |

---

## 2. Automated Regression Audit

| Suite | Result | Details |
| :--- | :--- | :--- |
| **TypeScript (`tsc --noEmit --incremental false`)** | **PASS** | `0` errors (`TSC_EXIT=0` after final edit). |
| **Post-Fix Targeted Vitest (`8` files)** | **PASS (`8/8` files, `36/36` tests)** | `landwatch-firebase` (`3/3`), `landwatch-protection` (`2/2`), `landwatch-api` (`1/1`), `landwatch-core` (`9/9`), `landwatch-global-evidence` (`2/2`), `mongo.test.ts` (`8/8`), `stats/route.test.ts` (`8/8`), `spark-routes.test.ts` (`3/3`) (`VITEST_TARGETED_EXIT=0`). |
| **Complete 172-File Vitest Audit** | **`1,736 passed \| 5 failed \| 27 skipped` (`172` files)** | Audited all `5` sandboxed failures (`task-6943`): **(1–3)** `intel/server.test.ts` (`1`) & `cctv/proxy/route.test.ts` (`2`) failed solely due to sandbox `127.0.0.1` loopback block and passed **`21/21`** without loopback blocking; **(4)** `spark-routes.test.ts:40` timed out at `25_000 ms` under 172-file load -> timeout increased to `45s`/`60s` and confirmed **`3/3` PASS** in `task-6973`; **(5)** `oscd-multispectral.test.ts:79` **BLOCKED** by missing external `data/oscd_multispectral` ground-truth files on disk. |
| **Python `pytest` Regression (`15` files)** | **PASS (`61 passed, 1 skipped, 0 failed`)** | Non-Spark (`12` files, run post-`report_generator.py` edit): **`49 passed, 1 skipped`**; Spark/Mongo/Security (`3` files, Spark code unchanged): **`12/12` passed**. |

---

## 3. Files Modified During Final Acceptance Pass

- [src/components/geointel/LandWatchModal.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/LandWatchModal.tsx) — Clear `statusMsg` inside `handleSignOut` so "Signed in..." banner disappears upon Sign Out.
- [src/app/api/stats/route.ts](file:///D:/orbinex-render-deploy/src/app/api/stats/route.ts) — Added safe per-feed JSON parsing with `cache: 'no-store'` and `Accept-Encoding: identity` to eliminate `HTTP 500` on gzip/oversized internal feed responses.
- [src/lib/db/mongo.ts](file:///D:/orbinex-render-deploy/src/lib/db/mongo.ts) — Reduced circuit-breaker cooldown on transient connection timeouts from `30s` to `5s` (`TRANSIENT_COOLDOWN_MS`), keeping `30s` for permanent TLS Alert 80 / auth errors.
- [src/app/api/research/spark/health/route.ts](file:///D:/orbinex-render-deploy/src/app/api/research/spark/health/route.ts) & [src/app/api/research/spark/spark-routes.test.ts](file:///D:/orbinex-render-deploy/src/app/api/research/spark/spark-routes.test.ts) — Increased `spark_health` worker timeout from `25s` to `45s` (`60s` test timeout) for cold PySpark/PyTorch imports under heavy load.

---

## 4. Production Readiness & Remaining Blockers

- **Overall Readiness:** **Staging / Demo Ready for LandWatch** (`MongoDB Atlas + Firebase Email/Password + PySpark + LandWatch isolation verified live`), **NOT YET Full Production Ready** until:
  1. **Security Hygiene (Immediate):** Rotate & revoke Firebase service-account key `09fee68c3b952b0739e4e9dd6987acc348a0ba30` in Firebase Console -> **Service accounts** (since the JSON was pasted in chat), update `FIREBASE_PRIVATE_KEY` locally in `.env.local`, and restart Next.js.
  2. **Interactive Google OAuth Human Test:** Click **Continue with Google** in your own browser on `http://localhost:3000` -> **LandWatch** and complete account consent.
  3. **Optional Subsystems Outside Current Config:** Provision `KAFKA_BOOTSTRAP_SERVERS` if live Kafka ingestion is required, download `data/oscd_multispectral` only if running local multi-spectral OSCD verification, and note GeoShiftNet global multi-continent accuracy remains below research targets (`GLOBAL_BENCHMARK_RESULTS.md`).
