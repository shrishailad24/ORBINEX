# ORBINEX LandWatch — Firebase Authentication Security Audit

**Audit Date:** 2026-12-07  
**Audited Scope:** `src/lib/landwatch/*`, `src/app/api/customers/*`, `src/app/api/properties/[id]/report/route.ts`, `src/components/geointel/*`

---

## 1. Strict LandWatch Isolation Verification

A recursive grep across `D:\orbinex-render-deploy\src` (`*.ts`, `*.tsx`) confirmed that `"firebase"` appears **only** in these 10 files:
- `src/app/api/customers/firebase-session/route.ts`
- `src/app/api/customers/login/route.ts`
- `src/components/geointel/LandWatchLoginPortal.tsx`
- `src/components/geointel/LandWatchModal.tsx`
- `src/lib/landwatch/auth.ts`
- `src/lib/landwatch/firebase-admin.ts`
- `src/lib/landwatch/firebase-client.ts`
- `src/lib/landwatch/landwatch-firebase.test.ts`
- `src/lib/landwatch/store.ts`
- `src/lib/landwatch/types.ts`

Zero main ORBINEX platform authentication files (`src/lib/gee/auth.ts`, `src/lib/research/auth.ts`), layouts, or unrelated dashboards were modified or coupled to Firebase.

---

## 2. Cryptographic & Session Controls

1. **Server-Side Token Verification (`firebase-admin`):**
   - `verifyFirebaseLandWatchToken(idToken)` calls `getAuth(app).verifyIdToken(idToken, true)` (checking signature, expiry, issuer, and revocation status).
   - Client-supplied `userId`, `tenantId`, and `role` fields in `POST /api/customers/firebase-session` are **completely ignored**; identity (`uid`, `email`, `emailVerified`, `signInProvider`) is extracted solely from the verified Admin SDK claims.
2. **Fail-Closed Missing-Config Guard:**
   - When server Firebase Admin credentials (`FIREBASE_SERVICE_ACCOUNT_JSON` or `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`) are absent, `POST /api/customers/firebase-session` fails closed with `HTTP 503 FIREBASE_ADMIN_NOT_CONFIGURED`.
   - `authenticateLandWatchRequest` rejects Firebase Bearer tokens with `HTTP 401 UNAUTHORIZED` when Admin verification is unavailable or invalid.
3. **Server/Client Secret Boundary (Bug Found & Fixed During Audit):**
   - **Finding:** `src/app/api/customers/firebase-session/route.ts` initially imported `getLandWatchFirebaseClientStatus` from the `'use client'` module `firebase-client.ts`, causing Next.js RSC/Route bundler to throw `Attempted to call getLandWatchFirebaseClientStatus() from the server` (`HTTP 500` on `GET /api/customers/firebase-session`).
   - **Resolution:** Replaced the client import with a dedicated server-side env-presence check (`getServerSideClientConfigStatus()`). Verified `GET /api/customers/firebase-session` returns `HTTP 200 OK` returning only safe boolean flags and missing key names — **zero secret values exposed**.
   - Client bundles contain only `NEXT_PUBLIC_FIREBASE_*` keys and never reference `firebase-admin` or private service account keys.
4. **Zero Password Storage for Firebase Accounts:**
   - Provisioned Firebase customer records omit `passwordHash` and `passwordSalt`, assign restricted role `'landwatch_user'`, and block password-based logins to `/api/customers/login` with `HTTP 401 FIREBASE_AUTH_REQUIRED`.

---

## 3. Account Takeover, Migration & Multi-Tenant Isolation

1. **Unverified Email Hijacking Protection (`HTTP 409`):**
   - If a Firebase user signs in with an **unverified** email (`emailVerified === false`) whose email already matches an existing customer record in MongoDB/local store, `POST /api/customers/firebase-session` **refuses to link or overwrite** the account (`HTTP 409 EMAIL_VERIFICATION_REQUIRED`).
   - Verified email linking verifies either `existingByEmail.firebaseUid` is unset or matches `decoded.uid`, returning `HTTP 409 ACCOUNT_LINK_CONFLICT` otherwise.
   - Safe verified-email migration preserves existing `userId`, `tenantId`, and all owned `properties`/`observations`.
2. **Cross-Tenant Property & Report Access (`401` / `403`):**
   - `GET /api/properties/[id]/report` and `POST /api/properties/[id]/report` call `resolveProtectedObservation()`, enforcing `authenticateLandWatchRequest()` (`401`), `ID_PATTERN` validation (`400`), `getPropertyById()` (`404`), and `checkTenantOwnership(auth.actor, property.tenantId)` (`403`).
   - Cross-user tests confirm User B cannot read or generate PDF dossiers for User A's property (`HTTP 403`) and unauthenticated callers receive `HTTP 401`.
3. **Disabled Account Enforcement & Rate Limiting:**
   - Disabled profiles (`!active || accountStatus === 'disabled'`) are rejected with `HTTP 403` during both Firebase session exchange and Bearer token authentication.
   - In-memory LandWatch rate limits (`enforceLandWatchRateLimit`) guard `firebase-session` GET/POST and `properties/[id]/report` GET/POST.

---

## 4. Unverified / Pending External Security Dependencies

- **Live Google JWK & Token Revocation Check:** Verified with `setFirebaseTokenVerifierForTest` (mocked verifier) because `.env.local` has no Firebase Admin service account yet. Must be re-verified once Firebase Console keys are supplied.
- **MongoDB Atlas Live Storage:** Atlas cluster (`cluster0.oz5oh00.mongodb.net`) currently fails TLS handshake (`SSL alert number 80`), so persistence runs on `ISOLATED_LOCAL_STORE`.
