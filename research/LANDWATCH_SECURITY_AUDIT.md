# ORBINEX LandWatch — Security & Authorization Audit

> **Date:** 2026-12-07

---

## 1. Access Control & IDOR Protections

- **Backend-Enforced Ownership:** Every LandWatch route (`/api/properties/*`, `/api/alerts`, `/api/alerts/[id]`, `/api/alerts/[id]/verify`, `/api/documents`, `/api/notifications`, `/api/monitor/run`) calls `authenticateLandWatchRequest()` and `checkTenantOwnership(auth.actor, resource.tenantId)` on the server. Client headers (`x-user-id`, `x-tenant-id`) are never trusted.
- **Expert Verification Escalation Fixed During Testing:** Our security test caught that self-registered accounts on `/api/customers/register` receive `role: 'analyst'`. `POST /api/alerts/[id]/verify` was hardened so **`EXPERT_FINDING` requires `auth.actor.role === 'admin'` OR an explicit email match in server env `ORBINEX_LANDWATCH_EXPERT_EMAILS` AND `alert.verificationStatus === 'EXPERT_REVIEW'`** (`403 FORBIDDEN_EXPERT_ACTION` otherwise).
- **Document Attachment Validation:** `POST /api/alerts/[id]/verify` intersects user-supplied `attachmentDocumentIds` against `listDocumentsForProperty(alert.propertyId, auth.actor.tenantId)` so an attacker cannot link another tenant's document IDs.

## 2. Encrypted Private Document Vault

- Files uploaded to `POST /api/properties/[id]/documents` are validated for MIME allow-list (`PDF, PNG, JPEG, WEBP, TXT, JSON, GeoJSON`), `<= 5 MB` size, filename sanitization (`sanitizeDocumentFilename`), and encrypted at rest using **AES-256-GCM** (`iv[12] + authTag[16] + ciphertext`) in `.cache/orbinex-data/landwatch-private-vault/` (never `public/`).
- Downloads via `GET /api/properties/[id]/documents/[docId]` require valid session auth + tenant verification, validate canonical path prefix (`fullPath.startsWith(vaultRoot + path.sep)`), and return `Cache-Control: private, no-store` + `X-Content-Type-Options: nosniff`.

## 3. Legal, Privacy & Platform Isolation Guardrails

- Main ORBINEX GEE/OSIRIS authentication and unrelated routes remain completely unmodified.
- External notifications (FCM Push, SMS, WhatsApp) are blocked with `CONSENT_REQUIRED` unless `notificationPreferences.consentGranted === true`.
- Public notification summaries contain no sensitive coordinates, survey numbers, or deed filenames and never accuse any party of illegal occupation.
