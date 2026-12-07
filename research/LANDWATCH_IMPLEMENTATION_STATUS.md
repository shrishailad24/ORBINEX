# ORBINEX LandWatch — Personal Protection Implementation Status

> **Date:** 2026-12-07 | **Branch:** `emergency-render-deploy` (`5f71da92`)

---

## 1. Feature & API Implementation Matrix

| Module / Capability | Status | Implemented Location(s) | Notes |
|---|---|---|---|
| **Extended Domain Schema & Collections** | **Implemented** | `src/lib/landwatch/types.ts`, `src/lib/db/schemas.ts`, `src/lib/landwatch/store.ts` | Preserves 18 canonical Mongo collections + adds `LANDWATCH_PROTECTION_COLLECTIONS` & mutex-locked local fallback |
| **Boundary Validation (GeoJSON + KML + KMZ + Dedup)** | **Implemented** | `src/lib/landwatch/geometry.ts`, `src/lib/landwatch/documents.ts`, `src/app/api/properties/route.ts`, `src/app/api/properties/[id]/boundary/route.ts` | Client `.geojson/.json/.kml` + server `.kmz` PKZIP inflate + duplicate-vertex deduplication + `INSIDE/EDGE/BUFFER` geometry classifier |
| **Private Encrypted Document & Ground Photo Vault** | **Implemented** | `src/lib/landwatch/documents.ts`, `src/app/api/properties/[id]/documents/route.ts`, `src/app/api/properties/[id]/documents/[docId]/route.ts`, `src/app/api/documents/route.ts` | AES-256-GCM encrypted files outside `public/`, `<= 5 MB`, MIME allow-list, owner-only authenticated download |
| **Georeferenced Change Polygons & Analyzer Hotspots** | **Implemented** | `src/lib/satellite/analyzer.py`, `src/lib/landwatch/geometry.ts`, `src/lib/landwatch/workflow.ts` | Real `8×8` changed-cell `candidate_change_boxes` projected to WGS-84 `affectedPolygon` + saved to `change_detection_results` |
| **Alert Engine & Duplicate Suppression** | **Implemented** | `src/lib/landwatch/workflow.ts`, `src/app/api/alerts/route.ts`, `src/app/api/alerts/[id]/route.ts` | Rule-based priority severity (`informational/low/medium/high`) + merges repeat unresolved detections via `dedupSignature` |
| **Scheduled Monitoring Sweep** | **Implemented** | `src/lib/landwatch/workflow.ts` (`runScheduledMonitoringSweep`), `src/app/api/monitor/run/route.ts` | Checks cadence (`daily/weekly/on_new_pass`), avoids duplicate concurrent jobs via idempotency keys |
| **Owner Verification Lifecycle** | **Implemented** | `src/lib/landwatch/verification.ts`, `src/app/api/alerts/[id]/verify/route.ts` | Immutable append-only events (`DETECTED` through `RESOLVED`/`FALSE_ALARM`), strict role guard for `EXPERT_FINDING` |
| **Consent-Gated Notification Engine** | **Implemented** | `src/lib/landwatch/notifications.ts`, `src/app/api/notifications/route.ts` | Real `in_app` delivery + REST/SDK adapters for FCM Push, Email, Twilio SMS, WhatsApp Business API |
| **Evidence-Separated Dossier Reports** | **Implemented** | `src/app/api/properties/[id]/report/route.ts` | Separates `observedPhysicalChange`, `aiInterpretation`, `ownerStatement`, `expertVerification`, `legalDetermination` |
| **12-Section Personal Protection UI** | **Implemented** | `src/components/geointel/LandWatchModal.tsx`, `PersonalProtectionWorkspace.tsx`, `PropertyRegistrationWizard.tsx`, `AlertDetailsPanel.tsx` | Full wizard (with vertex Undo/Redo), Alert Details before/after swipe + SVG map, plus `Quick 5-Step Compare` toggle |

---

## 2. Implemented vs External/Configured Capabilities

- **Implemented & Live Locally:** Property registration & validation, AES-256-GCM private document vault, STAC Sentinel-2/1 availability checks, phase-correlation alignment, `analyzer.py` heatmap & polygon extraction, duplicate-alert suppression, immutable owner verification workflow, PDF/JSON reports, in-app notifications, and `ISOLATED_LOCAL_STORE` persistence.
- **Requires External Credentials / Connectivity (Honesty Disclosed):**
  - `MongoDB Atlas`: Currently unreachable (`HTTP 503` TLS/network error in this environment); local store fallback active.
  - `Email / SMS / WhatsApp / FCM Push`: Adapters execute live HTTP/SDK requests **only** when provider env keys (`RESEND_API_KEY`, `TWILIO_*`, `WHATSAPP_*`, `FIREBASE_SERVICE_ACCOUNT_JSON`) + consent + recipient addresses/tokens are configured; otherwise log `NOT_CONFIGURED` / `CONSENT_REQUIRED` cleanly.
