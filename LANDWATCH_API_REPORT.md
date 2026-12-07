# ORBINEX LandWatch — API Endpoints Report (Phase 3)

**Base Architecture:** Next.js App Router (`src/app/api/customers/*`, `src/app/api/properties/*`)  
**Authentication:** Bearer JWT/HMAC-SHA256 (`lw1.<payload>.<sig>`) or `HttpOnly` cookie (`orbinex_session`)  
**Database Target:** `orbinex_dev` (MongoDB Atlas — `MONGODB_URI` server-side only)

---

## 1. Customer & Tenant APIs

| Endpoint | Method | Auth & Tenant Scope | Purpose & Behavior |
|---|---|---|---|
| `/api/customers/register` | `POST` | Public (rate-limited `15/min`) | Validates email/password/tier, hashes password with per-user `scryptSync` salt, creates `users` tenant record (`usr_*`, `ten_*`), mints signed session cookie + token, logs `CUSTOMER_REGISTERED` audit entry. Returns `storage` honesty badge. |
| `/api/customers/login` | `POST` | Public (rate-limited `20/min`) | Timing-safe `scryptSync` verification, sets HttpOnly session cookie, returns sanitized profile + `storage` status. |
| `/api/customers/logout` | `POST` | Session cookie clear | Clears `orbinex_session` cookie. |
| `/api/customers/profile` | `GET`, `PATCH` | Authenticated customer | Reads/updates `displayName`, `subscriptionTier` (`basic`\|`plus`), and monitoring preferences (`defaultCadence`, `emailAlerts`, `maxCloudCoverPct`, `units`). |
| `/api/customers/dashboard` | `GET` | Tenant-isolated | Aggregates active vs archived properties, suitability counts, recent observations, unread alerts, and tenant audit logs. |

---

## 2. Property & Monitoring APIs

| Endpoint | Method | Auth & Tenant Scope | Purpose & Behavior |
|---|---|---|---|
| `/api/properties` | `GET`, `POST` | Authenticated tenant | Lists tenant properties (`?includeArchived=true` optional) or creates a new property from `geojson`, `coordinates`, or `bbox`; computes `m²`, `sq ft`, `acres`, dimensions, and baseline `SuitabilityAssessment`. |
| `/api/properties/[id]` | `GET`, `PATCH`, `DELETE` | Owner `tenantId` required (`403` otherwise) | `GET` returns property + full observation history + processing jobs; `PATCH` updates metadata/boundary; **`DELETE` performs soft archival (`archived: true`) preserving all historical records.** |
| `/api/properties/[id]/boundary` | `POST` | Owner `tenantId` required | Accepts JSON GeoJSON OR `multipart/form-data` (`.geojson`/`.json` `<= 512 KB`), validates WGS-84 polygon, recalculates geodesic area, updates DB & `audit_logs`. |
| `/api/properties/[id]/observations` | `GET`, `POST` | Owner `tenantId` required | `GET` returns observation ledger, suitability diagnostics, and jobs; `POST` executes catalog lookup -> Resolution-Aware Gate -> idempotent async `HTTP 202` processing job when suitable (returns `409` on archived properties). |
| `/api/properties/[id]/monitoring` | `GET`, `POST` | Owner `tenantId` required | `GET` returns monitoring schedule config, active/recent jobs, latest lifecycle state; `POST` updates cadence/sensor/cloud thresholds and optionally triggers a check (`runCheck: true`). |

---

## 3. Explicit 8-State Observation Lifecycle (`ObservationLifecycleStatus`)

| Lifecycle Status | Meaning Exposed to Frontend |
|---|---|
| `NEW_IMAGE_AVAILABLE` | Upstream STAC/provider confirmed a genuinely newer acquisition intersecting the parcel since prior checks. |
| `NO_NEW_IMAGE` | Catalog lookup succeeded, but no newer acquisition exists than the latest recorded scene (never presents old catalog hits as new passes). |
| `IMAGE_UNSUITABLE` | Imagery exists in catalog, but failed the Resolution-Aware Observability Gate (`UNSUITABLE_FOR_PROPERTY_ANALYSIS`, coverage, cloud, or alignment). Processing blocked. |
| `PROCESSING` | Resolution suitability passed; asynchronous background alignment + analysis job is `queued` or `running` (`HTTP 202`). |
| `ANALYSIS_COMPLETE` | Co-registration & change comparison succeeded with no change signal exceeding thresholds. |
| `POSSIBLE_CHANGE` | Change signal exceeded configured confidence & uncertainty gates (`SUITABLE` + `GOOD`/`ACCEPTABLE` co-registration required before alerts trigger). Human verification required. |
| `INCONCLUSIVE` | Co-registration failed (`POOR`/`FAILED`), model inference errored, checkpoint missing, sensor bands incompatible, or confidence < `0.40`. |
| `PROVIDER_FAILURE` | Upstream STAC/imagery catalog unreachable or errored (`HTTP 502` returned honestly). |
