# ORBINEX Commercial VHR Archive Discovery & Safety Interlock Specification

---

## 1. Strict Public vs. Commercial Separation

Previously, unconfigured commercial provider queries mixed public 10m Sentinel-2 imagery into Pléiades Neo (30cm), Planet SkySat (50cm), and Maxar WorldView (31cm) comparison slots or overwrote UI cards with empty-thumbnail metadata specs, producing confusing `"NO OBSERVATION"` cards.

**Current Verified Behavior:**
* Selecting `Pléiades Neo`, `SkySat`, or `WorldView` in the main sensor bar without vendor credentials (`AIRBUS_API_KEY`, `PLANET_API_KEY`, `MAXAR_API_TOKEN`) returns **`COMMERCIAL_CREDENTIALS_MISSING`** (`hasValidObservation: false`) and never injects Sentinel-2 tiles under commercial branding.
* Unconfigured commercial adapters ([airbus.adapter.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/airbus.adapter.ts), [planet.adapter.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/planet.adapter.ts), [maxar.adapter.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/maxar.adapter.ts)) label capability metadata explicitly with `isSyntheticCatalogSpec: true`, `commercialState: 'ARCHIVE_DISCOVERY_AVAILABLE'`, and `providerStatusReason`, while the UI prevents applying unconfigured catalog specs into visual observation cards.
* When vendor keys are configured, live endpoints (`data.api.oneatlas.airbus.com/api/v1/records`, `api.planet.com/data/v1/quick-search`, `api.maxar.com/discovery/v1/search`) return `commercialState: 'ARCHIVE_RECORD_FOUND'` (`isSyntheticCatalogSpec: false`).

---

## 2. Workflow States & Human Authorization Boundary

Separated lifecycle states across [providers/types.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/providers/types.ts) and [vhr-safety.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/vhr-safety.ts):

1. `ARCHIVE_DISCOVERY_AVAILABLE` — Capability catalog & minimum-area pricing rules only (credentials unconfigured).
2. `ARCHIVE_RECORD_FOUND` — Live vendor API matched an authentic commercial archive item.
3. `QUOTE_AVAILABLE` — Price estimate calculated via `POST /api/satellite/vhr/quote` enforcing billable minimum areas (`25 km²` Airbus/Maxar, `5 km²` Planet).
4. `ORDER_PREPARATION_AVAILABLE` / `SAFEGUARD_LOCKED` — Validated via `POST /api/satellite/vhr/order`. Requires explicit `humanApprovalSigned: true` (`403 HUMAN_CONFIRMATION_REQUIRED` if unchecked).
5. **Audit Trail Persistence:** Authorized preparation requests are stored in `.cache/orbinex-data/vhr_order_authorizations.json` (`orderId`, `userId`, `aoiBbox`, `providerId`, `product`, `estimatedCostUsd`, `currency: 'USD'`, `authorizationTimestamp`, `authorizationScope: 'QUOTE_AND_ORDER_PREPARATION_ONLY (BILLING_LOCKED)'`), inspectable via `GET /api/satellite/vhr/order`.
6. Background billing and automated tasking execution remain disabled in code (`automatedBillingPrevented: true`, `backgroundTaskingPrevented: true`).
