# ORBINEX LandWatch — Personal Land Protection System Architecture

> **Product:** ORBINEX LandWatch — Personal Land Protection & Encroachment Monitoring System
> **Tagline:** *"Your Land. Your Boundary. Your Protection."*
> **Baseline Audit:** [LANDWATCH_PERSONAL_PROTECTION_BASELINE.md](file:///D:/orbinex-render-deploy/research/LANDWATCH_PERSONAL_PROTECTION_BASELINE.md)

---

## 1. End-to-End Architecture

```
Individual Landowner (LandWatchLoginPortal / Firebase Auth or Scrypt Session)
   │
   ▼
Personal Protection Hub (12 Sections in LandWatchModal + landwatch/* modules)
   ├── Property Registration Wizard (7 Steps: Info -> Map/KML/KMZ/GeoJSON -> Validation -> Vault Docs -> Focus -> Notification Consent -> Activate)
   ├── Property Store & Vault (areas_of_interest + landwatch_documents AES-256-GCM / ISOLATED_LOCAL_STORE fallback)
   │
   ▼
Satellite Monitoring Engine (src/lib/landwatch/workflow.ts & POST /api/monitor/run)
   ├── Real Catalog Availability Check (Element84 Earth Search / Planetary Computer STAC)
   ├── Resolution-Aware Observability Gate (pixel count, coverage, cloud, co-registration RMSE)
   ├── Model Boundary & Checkpoint Verification (ai_boundary.ts -> GeoShiftNet V2.1 / analyzer.py)
   ├── Georeferenced Change Polygon Extractor (analyzer.py candidate_change_boxes -> WGS-84 Polygon + INSIDE/EDGE/BUFFER classification)
   │
   ▼
Alert & Verification Engine (workflow.ts + verification.ts)
   ├── Documented Priority Severity (high / medium / low / informational)
   ├── Duplicate-Alert Suppression (merges repeat unresolved detections by property + category + boundaryRelation)
   ├── Immutable Verification Trail (DETECTED -> QUALITY_CHECK -> PRELIMINARY_ALERT -> OWNER_NOTIFIED -> OWNER_REVIEW / EVIDENCE_SUBMITTED / EXPERT_REVIEW -> RESOLVED / FALSE_ALARM)
   │
   ▼
Consent-Gated Notification Engine (src/lib/landwatch/notifications.ts)
   └── In-App (DELIVERED) | Firebase FCM Push | Email REST | Twilio SMS | WhatsApp Business API (NOT_CONFIGURED unless env keys + consent present)
```

---

## 2. Database Collections & Fallback Architecture

Preserves ORBINEX's canonical `18` `ORBINEX_COLLECTIONS` (`src/lib/db/schemas.ts`) while exporting `LANDWATCH_PROTECTION_COLLECTIONS`:
- `areas_of_interest` — Registered personal properties (`propertyType`, `locationDetails`, `geometry`, `metrics`, `monitoringFocus`, `notificationPreferences`, `nextScheduledCheckAt`).
- `landwatch_documents` — Private AES-256-GCM encrypted records (`ownership_document`, `survey_sketch`, `land_record`, `registration_document`, `ground_photo`, `other_evidence`). Never exposed on public URLs.
- `satellite_observations` — Observation lifecycle state, alignment RMSE, quality scores, before/after/heatmap asset paths.
- `change_detection_results` — Georeferenced `affectedPolygon` GeoJSON, `estimatedAffectedAreaM2`, `distanceFromBoundaryM`, `boundaryRelation`, model provenance.
- `alerts` — Encroachment/surface-change alerts with `verificationStatus`, `dedupSignature`, `suppressedDuplicateCount`, `evidenceImageRefs`.
- `landwatch_verifications` — Immutable append-only audit log separating `AI_DETECTION`, `SYSTEM_GATE`, `OWNER_STATEMENT`, and `EXPERT_FINDING`.
- `landwatch_notifications` — Per-channel delivery history, explicit `consentVerified` flag, `attempts`, `errorReason`, `readAt`.
- `audit_logs` & `processing_jobs` — Security audit events and idempotent async job tracking.
- **Storage Honesty:** Automatically writes to MongoDB Atlas when reachable, or mutex-locked `ISOLATED_LOCAL_STORE` JSON fallback when Atlas is offline, explicitly surfaced in UI badges and API payloads.

---

## 3. Information Architecture (`12` Sections)

Implemented cleanly across `LandWatchModal.tsx`, `PersonalProtectionWorkspace.tsx`, `PropertyRegistrationWizard.tsx`, and `AlertDetailsPanel.tsx` plus a `Quick 5-Step Compare` mode toggle:
1. **Overview Dashboard** (`6` KPI cards + open alert preview + periodic observation notice)
2. **My Properties** (search, sort by recency/area/open alerts, filter monitored/paused, miniature SVG polygon cards)
3. **Register New Property** (7-step guided wizard with Undo/Redo vertex editor & GeoJSON/KML/KMZ import)
4. **Property Details** (geodesic area/perimeter metrics, survey record, direct manual monitoring pair trigger)
5. **Live Protection** (scheduled protection sweep console + per-property cadence/next check view)
6. **Security Alerts** (`ALL | OPEN | RESOLVED | FALSE_ALARM` filters + duplicate-suppression counters)
7. **Alert Details** (synchronized Before/After swipe/side-by-side + heatmap overlay + georeferenced boundary/change SVG map + verification actions + immutable timeline)
8. **Land History** (chronological observations, scene IDs, alert links, and audit ledger)
9. **Evidence Centre** (global 3-verdict scorecard `CONFIRMED | PRELIMINARY | INCONCLUSIVE`, outside-validated-coverage notice, PDF/JSON downloads)
10. **Property Documents** (AES-256-GCM encrypted document upload & owner-only authenticated download)
11. **Notifications** (per-channel delivery log with mark-read and retry)
12. **Monitoring Settings** (cadence, cloud cover, sensitivity, explicit push/SMS/WhatsApp consent toggles).
