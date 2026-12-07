# ORBINEX LandWatch — Known Limitations & Landowner Pilot Readiness

> **Date:** 2026-12-07

---

## 1. Scientific & Satellite Constraints

1. **No Literal Continuous "24/7 Video" Surveillance:** Sentinel-2 (optical, `~5-day` revisit) and Sentinel-1 (SAR, `~6–12 day` revisit) captures are periodic and gated by cloud cover, swath overlap, and provider availability (`Element84` / `Planetary Computer` STAC).
2. **Spatial Resolution (`10 m` GSD):** Small urban residential plots (`e.g., 100 sq ft / 9.29 m²`) cover less than 1 Sentinel-2 pixel and are correctly blocked (`UNSUITABLE_FOR_PROPERTY_ANALYSIS`) from automated encroachment alerts without commercial VHR (`<= 2.5 m`).
3. **Regional AI Validation Scope (Phase 9 Verified):**
   - **Bengaluru:** Supervised holdout accuracy `~75.2–75.7% OA` (`Macro-F1 ~0.58`).
   - **Dhubri:** Experimental OOD `~56.2–57.3% OA` (`2021`) and `~34.8–36.7% OA` (`2020`).
   - **Other Regions / Global:** Unseen multi-biome pilot mean is `~0.44 OA` / `~0.27 Macro-F1` (`0.00 Wetland F1`). LandWatch never treats model confidence as accuracy and displays explicit outside-coverage notices.
4. **Physical Change ≠ Legal Encroachment:** Satellite changes cannot identify occupants, boundary disputes, or illegal occupation. Uploaded deeds in the private vault do not constitute verified legal title.

## 2. Operational & Infrastructure Blockers

1. **MongoDB Atlas Blocked (`HTTP 503`):** TLS/network issue persists against external Atlas in this environment; all LandWatch personal protection data currently persists reliably in the mutex-locked `ISOLATED_LOCAL_STORE`.
2. **External Messaging Credentials Not Provisioned:** `RESEND_API_KEY`, `TWILIO_*`, `WHATSAPP_*`, and `FIREBASE_SERVICE_ACCOUNT_JSON` are unset in local env; `in_app` notifications deliver live while external channels record `NOT_CONFIGURED`.
3. **Host Compute & Storage:** CPU-only host with `C:` low free disk (`~0.16 GB`); heavy Spark/PyTorch runs share commit space cleanly only when run separately from Turbopack `next dev`.

## 3. Pilot Readiness Verdict

**Verdict: READY for controlled local/experimental individual landowner pilot (Bengaluru / Peri-urban test parcels with disclosed local storage and unconfigured SMS/WhatsApp/Email notice); NOT ready for commercial production SLA** until MongoDB Atlas TLS, live SMTP/SMS/WhatsApp credentials, and external server cron/worker orchestration are provisioned.
