# ORBINEX Phase 7 — Security & Privacy Audit Report

**Date:** 2026-12-06  
**Scope:** LandWatch authentication, tenant isolation, HTTP SSR/API secret boundaries, MongoDB credential sanitization, and client-bundle static scan (`task-4968`, `task-4982`).

---

## 1. Live HTTP Security Verification (`task-4968`)

| Security Control | Probe Target | Expected | Measured Status | Result |
|---|---|---|---|---|
| **Unauthenticated Dashboard Gate** | `GET /api/customers/dashboard` (no cookie) | `401` | `401` | **`PASS`** |
| **Unauthenticated Properties Gate** | `GET /api/properties` (no cookie) | `401` | `401` | **`PASS`** |
| **Password Hash Stripping** | `POST /api/customers/register` JSON payload | No `passwordHash` / `passwordSalt` | Exposed: `false` | **`PASS`** |
| **Cross-Tenant Read Isolation** | Customer B -> `GET /api/properties/<CustomerA_ID>` | `403` | `403` | **`PASS`** |
| **Cross-Tenant Trigger Isolation** | Customer B -> `POST /api/properties/<CustomerA_ID>/observations` | `403` | `403` | **`PASS`** |
| **SSR Home Secret Leak Check** | `GET /` HTML check for URI / `ORBINEX_AUTH_SECRET` | `false` / `false` | `false` / `false` | **`PASS`** |
| **Mongo Error Redaction** | `sanitizeMongoErrorMessage` on Atlas TLS error | Credentials stripped | No URI/creds leaked | **`PASS`** |

---

## 2. Static Source Code Security Scan (`task-4982` + `Select-String`)

Scanned `src/**/*.ts` and `src/**/*.tsx`:

1. **`ORBINEX_AUTH_SECRET` Server Isolation:**
   - Used strictly server-side in `src/lib/landwatch/auth.ts` and `src/lib/gee/auth.ts` (min 16-char fail-closed enforcement; `x-orbinex-role` headers ignored).
   - Hit at `src/components/geointel/GeoShiftResearchModal.tsx:311` verified as harmless explanatory UI prose (`"Fail-Closed Security Active: ORBINEX_AUTH_SECRET is not set..."`) with zero secret access.
2. **`MONGODB_URI` Server Isolation:**
   - Zero hits inside `'use client'` components or `NEXT_PUBLIC_*` variables. Accessed strictly in `src/lib/db/mongo.ts` and backend Python tooling.
3. **`NEXT_PUBLIC_*` Audit Findings & Remediation Applied:**
   - **`NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY`**: Browser map tile rendering key; acceptable in production ONLY when restricted by HTTP Referer / domain allowlist in Google Cloud Console.
   - **`NEXT_PUBLIC_GROQ_API_KEY` (`src/components/oi/engine.tsx:127`) — `FIXED`:** Initially flagged in client scan (`task-4982`). Removed the client-side `process.env.NEXT_PUBLIC_GROQ_API_KEY` lookup from [engine.tsx](../src/components/oi/engine.tsx); blank Groq submissions already fall back server-side to `process.env.GROQ_API_KEY` inside [service.ts](../src/lib/oi/service.ts). Re-scan verified `0` remaining occurrences of `NEXT_PUBLIC_GROQ_API_KEY` under `src/`.

---

## 3. Residual Risk & Deployment Checklist

- Ensure `ORBINEX_AUTH_SECRET` (>= 32 random bytes), `MONGODB_URI`, and any LLM provider keys stay server-only environment variables in AWS / Render secret stores.
- Restrict MongoDB Atlas Network Access to known NAT/static egress CIDRs before enabling production traffic.
- Confirm cookie flags (`HttpOnly; SameSite=Lax; Secure` in HTTPS production) remain enforced on `buildSessionCookieHeader()`.
