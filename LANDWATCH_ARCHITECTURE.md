# ORBINEX LandWatch — Phase 3 Architecture & System Design

**Last Updated:** 2026-12-06  
**Repository:** `D:\orbinex-render-deploy` (`Next.js 16.5.0`, `React 19.2.4`, `TypeScript 5`, `.venv-geoshift` Python)  
**Database Target:** MongoDB Atlas (`orbinex_dev`, AWS Mumbai `ap-south-1` recommended) — **Currently operating in `ISOLATED_LOCAL_STORE` mode (`atlasConnected: false`) because `MONGODB_URI` is not yet configured.**

---

## 1. Architectural Integration Principle

LandWatch is integrated cleanly into the existing ORBINEX platform without replacing Next.js, altering existing GeoShiftNet checkpoints (`AI_MODEL_INVENTORY.md`), or breaking existing `/api/satellite/*`, `/api/research/*`, or `/api/database/*` endpoints.

### Module Layout (`src/lib/landwatch/`)

| Module | Responsibility |
|---|---|
| `types.ts` | Canonical LandWatch domain types (`LandWatchCustomer`, `LandWatchProperty`, `SuitabilityAssessment`, `LandWatchObservation`, `LandWatchProcessingJob`, `LandWatchAlert`, `LandWatchAuditLog`, `LANDWATCH_BOUNDARY_DISCLAIMER`). |
| `geometry.ts` | Precision WGS-84 (`EPSG:4326`) spherical polygon validator, bowtie self-intersection check, area (`m²`, `sq ft`, `acres`, `km²`), perimeter, width/height extents, aspect ratio, and GeoJSON file upload validator (`<= 512 KB`, `.geojson`/`.json`). |
| `suitability.ts` | **Resolution-Aware Observability Engine**: configurable `SuitabilityPolicyConfig`, pixel footprint estimation, mandatory micro-plot (`100 sq ft` / `9.29 m²`) gate against Sentinel-2 `10 m` pixels, coverage/cloud/co-registration/temporal checks. |
| `auth.ts` | Salted `crypto.scryptSync` password hashing, timing-safe comparison, HMAC-SHA256 bearer/HttpOnly cookie session tokens, strict tenant isolation (`checkTenantOwnership`), sliding-window rate limiting. Never trusts spoofed client headers. |
| `store.ts` | Dual-mode repository mapping LandWatch entities onto ORBINEX's 18 MongoDB collections (`users`, `areas_of_interest`, `satellite_observations`, `processing_jobs`, `alerts`, `audit_logs`) when `MONGODB_URI` is configured, and explicitly falling back to `ISOLATED_LOCAL_STORE` (`.cache/orbinex-data/landwatch-isolated-store.json` or `ORBINEX_LANDWATCH_STORE_PATH`) when absent—never substituting local `mongod` or faking Atlas connectivity. |
| `ai-boundary.ts` | Reads `ai_model_inventory.json`, preserves GeoShiftNet V2/V2.1 checkpoints (`VALIDATED_FOR_INFERENCE`), blocks missing models (`ChangeFormer MiT-B1`, `SAR Siamese ResNet-34` -> `CHECKPOINT_MISSING`), and prevents running 3-band RGB imagery through 6-band/12-band cubes (`INCOMPATIBLE_SENSOR_BANDS`). |
| `workflow.ts` | Implements the 12-step monitoring workflow, real STAC catalog queries (`searchSatelliteScenes`), honest 8-state observation lifecycle, duplicate-job idempotency suppression (`propertyId:beforeSceneId:afterSceneId`), non-blocking HTTP `202` async background worker (`alignRasterPair` + `analyzer.py` + Spark ingest metadata job), and confidence/suitability-gated alerts. |

### UI Integration

- Integrated directly inside ORBINEX's existing [SatelliteComparePanel.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/SatelliteComparePanel.tsx) header via a **`LANDWATCH`** trigger button opening [LandWatchModal.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/LandWatchModal.tsx).
- Supports customer signup/sign-in, active Map AOI import, polygon drawing trigger, multipart `.geojson` upload, unit breakdown (`m²`, `sq ft`, `acres`), honest database mode badge, resolution suitability reasoning, before/after imagery comparison, observation history, model provenance, property archival (`DELETE`), and JSON dossier export.

---

## 2. Security, Multi-Tenancy & Legal Boundaries

- **Fail-Closed Auth:** Unauthenticated requests and forged `x-user-id` / `x-orbinex-role` headers return `401 Unauthorized`. Customer profiles strip `passwordHash` and `passwordSalt` via `sanitizeCustomerProfile`.
- **Tenant Isolation:** Every property read, patch, archive, boundary upload, monitoring check, and observation lookup checks `actor.tenantId === property.tenantId` and records an audit event (`TENANT_ACCESS_DENIED`, `403`) on cross-tenant access attempts.
- **Non-Destructive Archival:** `DELETE /api/properties/[id]` sets `archived: true`, stamps `archivedAt`, disables monitoring schedules, and preserves 100% of historical `observations`, `processingJobs`, `alerts`, and `audit_logs`.
- **Legal Ownership & Non-Accusatory Policy:** Every created property and analysis response includes `LANDWATCH_BOUNDARY_DISCLAIMER`. Automated signals remain in `POSSIBLE_CHANGE` or `INCONCLUSIVE` and never claim illegal occupation, encroachment, or unauthorized construction.
