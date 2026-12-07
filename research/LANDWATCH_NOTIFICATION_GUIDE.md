# ORBINEX LandWatch — Multi-Channel Notification Configuration Guide

> **Module:** `src/lib/landwatch/notifications.ts` & `/api/notifications`

---

## 1. Supported Channels & Required Environment Variables

| Channel | Implementation | Required Environment Variables & Owner Data | Fallback When Unconfigured |
|---|---|---|---|
| **In-App Notifications** | Stored in `landwatch_notifications` | None (built in) | Delivered immediately (`status: DELIVERED`) |
| **Firebase Push (FCM)** | `firebase-admin/messaging` (`getLandWatchAdminApp`) | `FIREBASE_SERVICE_ACCOUNT_JSON` (or `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`) + `consentGranted: true` + `fcmToken` | `NOT_CONFIGURED` / `CONSENT_REQUIRED` |
| **Email** | HTTP REST (`RESEND_API_KEY` or `ORBINEX_EMAIL_WEBHOOK_URL`) | `RESEND_API_KEY` + `RESEND_FROM_EMAIL` (or webhook URL) + owner email | `NOT_CONFIGURED` |
| **SMS** | Twilio Messages REST API | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` + `consentGranted: true` + `phoneE164` | `NOT_CONFIGURED` / `CONSENT_REQUIRED` |
| **WhatsApp Business** | Meta Graph `v20.0` Messages API | `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` + `consentGranted: true` + `whatsappE164` | `NOT_CONFIGURED` / `CONSENT_REQUIRED` |

## 2. Consent, Duplicate Suppression & Safe Wording

- **Consent:** Push, SMS, and WhatsApp dispatch is strictly blocked (`status: CONSENT_REQUIRED`) until the landowner explicitly grants consent in Registration Step 6 or Monitoring Settings.
- **Duplicate Suppression:** Repeat unresolved detections matching `${propertyId}:${category}:${boundaryRelation}` merge onto the open alert (`suppressedDuplicateCount++`) instead of triggering duplicate notifications.
- **Safe Template:** Every alert uses non-accusatory language: *"Possible encroachment / activity detected... Status: Requires verification. Open ORBINEX LandWatch to inspect before/after satellite evidence."*
- **Retries:** Transient HTTP/network failures (`status: QUEUED_RETRY`) can be retried via `POST /api/notifications` (`action: "retry"`), incrementing `attempts`.
