# ORBINEX LandWatch — Personal Land Protection Baseline Audit (Phase 0)

> **Date:** 2026-12-07 | **Repository:** `D:\orbinex-render-deploy` | **Branch / HEAD:** `emergency-render-deploy` (`5f71da92a383c91ebece7d8051eec99ddb3b19cd`)
> **Constraint:** Preserve existing ORBINEX platform modules, main auth, GeoShiftNet Phase 1–9 checkpoints/experiments, Spark workflows, and isolated fallback storage.

---

## 1. Existing Implementation Inventory

| Layer | Existing Files Inspected | Verified Capabilities | Current Gaps for Personal Land Protection |
|---|---|---|---|
| **Auth & Isolation** | `src/lib/landwatch/auth.ts`, `firebase-admin.ts`, `firebase-client.ts`, `src/components/geointel/LandWatchLoginPortal.tsx`, `src/app/api/customers/*` | Scrypt salted password hashing, HMAC-SHA256 tokens, Firebase Google/Email linking, fail-closed prod secrets, `checkTenantOwnership()`, rate limiting | No cross-member/family/expert scoped authorization model; alert/document endpoints missing |
| **Geometry & Suitability** | `src/lib/landwatch/geometry.ts`, `suitability.ts`, `src/app/api/properties/route.ts`, `[id]/boundary/route.ts` | WGS-84 validation, self-intersection check, `512 KB` upload limit, spherical `areaM2/sqFt/acres/km2`, `perimeterM`, GSD resolution gate (`SUITABLE` / `CONDITIONALLY_SUITABLE` / `UNSUITABLE`) | No KML/KMZ upload parser; missing `propertyType`, `country/state/district/cityVillage/address`, `surveyNumber`; no vertex edit / undo-redo UI |
| **Persistence & DB** | `src/lib/landwatch/store.ts`, `src/lib/db/schemas.ts`, `src/lib/db/mongo.ts` | 18 MongoDB collection schemas + mutex-locked atomic local JSON fallback (`ISOLATED_LOCAL_STORE`), explicit storage status disclosure (`MONGODB_ATLAS` vs `ISOLATED_LOCAL_STORE`) | Missing dedicated storage for `landwatch_documents`, `landwatch_change_detections`, `landwatch_verifications`, `landwatch_notifications`, `landwatch_monitoring_configs`/`jobs` enhancements |
| **Monitoring & AI** | `src/lib/landwatch/workflow.ts`, `ai-boundary.ts`, `global-evidence.ts`, `src/lib/satellite/analyzer.py`, `alignment.ts`, `stac-client.ts` | Real STAC lookups, `ai_model_inventory.json` checkpoint guard (`GeoShiftNet V2.1`, blocks missing models), co-registration RMSE, `analyzer.py` heatmaps, job idempotency deduplication, 3-verdict scorecard (`CONFIRMED`/`PRELIMINARY`/`INCONCLUSIVE`) + Phase 9 coverage warnings | No georeferenced change-polygon extraction (`inside/boundary/buffer`), no multi-category disturbance classification (`construction`, `clearing`, `road`, `excavation`, `dumping`), no scheduled retry/lock orchestration, no duplicate-alert merge window |
| **Reports & Reviewer Feedback** | `src/app/api/properties/[id]/report/route.ts`, `[id]/feedback/route.ts` | Evidence-gated PDF dossier (`FULL_INTELLIGENCE_DOSSIER` / `AVAILABILITY_REPORT`) + JSON evidence export + quarantined reviewer feedback | Missing integrated alert verification trail, owner ground photo refs, immutable audit history, and separated AI vs Owner vs Expert vs Legal sections in reports |
| **Frontend UI** | `src/components/geointel/LandWatchModal.tsx` (`1,844` lines) | Guided 5-step AOI comparison modal, before/after scene previews, heatmap overlay, PDF/JSON download | Not structured into a personal property-protection portal (`Overview Dashboard`, `My Properties`, `Register New Property`, `Property Details`, `Live Protection`, `Security Alerts`, `Alert Details`, `Land History`, `Evidence Centre`, `Property Documents`, `Notifications`, `Monitoring Settings`) |

---

## 2. Installed Packages & Connected External Services Audit

Audited `package.json` and `.env.example`:
- **Installed Relevant Packages:** `next@16.5.0`, `react@19.2.4`, `firebase@13.4.0`, `firebase-admin@14.5.1`, `mongodb@7.10.0`, `maplibre-gl@6.7.0`, `react-map-gl@8.1.1`, `geotiff@3.0.5`, `sharp@0.35.5`, `lucide-react@1.14.0`, `vitest@5.0.5`.
- **Satellite Catalog Providers:** Public STAC endpoints (`Element84 Earth Search`, Microsoft Planetary Computer fallback) via `src/lib/satellite/stac-client.ts`.
- **AI / Compute:**
  - Verified on-disk Phase 8/9 checkpoints (`GeoShiftNet V2.1`, `SiameseUNetBaseline`, `TorchGeo ResNet18 S2`) in `.cache/geoshiftnet/lake/` (CPU-only host; `C:` has `~0.16 GB` free, `D:` has `~95 GB` free).
  - Phase 9 proved **only Bengaluru (`~75% OA`)** is locally supervised; **Dhubri is experimental OOD (`~56–57% OA` 2021, `~35–37% OA` 2020)**; global unseen regions average `~0.27 Macro-F1` and `0.00 Wetland F1`. Models must **never** issue `CONFIRMED` verdicts or claim illegal occupation autonomously.
- **Notification Providers:**
  - `firebase-admin` (`FCM`) SDK is installed and ready **if** Firebase Admin credentials + client FCM registration tokens are configured.
  - **No** external Email (SMTP/Resend/SendGrid), SMS (Twilio), or WhatsApp Business SDK is configured in `.env.example`. Notification adapters must operate via explicit HTTP REST env configuration, record explicit consent, and honestly mark unconfigured channels as **`NOT_CONFIGURED`** / queued in local notification history—never faking live SMS/WhatsApp/email delivery.
- **Database Status:** MongoDB Atlas TLS/network connection is currently failing (`HTTP 503` in live probe); `ISOLATED_LOCAL_STORE` fallback (`store.ts`) handles persistence reliably with explicit UI/API labeling.

---

## 3. Security & Authorization Gaps Identified

1. **Tenant Isolation Consistency:** Existing `/api/properties/*` routes enforce `checkTenantOwnership(auth.actor, property.tenantId)` on the backend. Every new endpoint (`/api/properties/[id]/documents`, `/api/alerts`, `/api/alerts/[id]/verify`, `/api/notifications`, `/api/monitor/run`) **must** enforce `authenticateLandWatchRequest` + `checkTenantOwnership` + `ownerId` checks on the server—never trusting client headers or query params.
2. **Document Vault Security:** Ownership documents and ground inspection photos must validate MIME type + byte limits (`<= 5 MB`), strip path traversal, store private metadata + encrypted-at-rest (AES-256-GCM when `ORBINEX_DOC_SECRET` / `ORBINEX_AUTH_SECRET` is configured) blobs strictly outside `public/`, and serve only through authenticated short-lived owner-scoped download endpoints—never static `public/` URLs.
3. **Legal & Attribution Guardrails:** Satellite change detection measures physical reflectance/structural anomalies only. Every alert, notification template, UI badge, and PDF/JSON dossier must state **"Possible encroachment / surface change detected — verification required"** and must **never** label individuals as illegal occupants or treat uploaded deeds as verified legal title.

---

## 4. Recommended Implementation Sequence Adopted

Following Phases 1–11 cleanly while prioritizing an unbroken, test-verified end-to-end landowner flow:
1. **Domain Model, Schemas, Boundary Parsers (GeoJSON + KML/KMZ + Geometry Checks) & Extended Store (`store.ts` + `schemas.ts`)**
2. **Private Document & Ground-Evidence Vault (`/api/properties/[id]/documents`, encrypted private storage)**
3. **Georeferenced Change Polygon Extractor, Scheduled Monitoring Runner, Duplicate-Alert Suppression Engine (`/api/alerts`, `/api/alerts/[id]/verify`, `/api/monitor/run`)**
4. **Consent-Gated Notification Adapter Service (FCM Push, Email REST, SMS REST, WhatsApp Business REST + `/api/notifications`) & Evidence Report Pack Upgrade**
5. **Redesigned LandWatch Personal Protection Hub (12-section workspace integrated cleanly inside LandWatch without breaking existing ORBINEX navigation): Overview Dashboard, My Properties, 7-Step Registration Wizard, Interactive Alert Details with Synchronized Before/After Swipe & Georeferenced Polygons, Verification Workflow, Land History, Evidence Centre, Documents Vault, Notifications & Settings**
6. **Full Unit, Integration, Security, TypeScript, and Responsive Desktop/Mobile Browser Verification + Final Documentation Deliverables.**
