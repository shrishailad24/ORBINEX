# ORBINEX AI — API Documentation

**Base URL (Local Dev):** `http://localhost:3000`

---

## 1. Core Platform & Operations Endpoints

### `GET /api/health`
Returns process liveness, memory usage, Nominatim cache stats, `PlanetaryEventBus` stats, and subsystem status.

**Sample Response (`200 OK`):**
```json
{
  "status": "serving",
  "scope": "process",
  "platform": "ORBINEX",
  "version": "2.0.0-verified",
  "event_bus": { "totalEventsEmitted": 1, "bufferedCount": 1 }
}
```

### `GET /api/geointel/ops`
Returns Phase 9–16 operational snapshot: local storage partitions, in-memory event stream, model registry (including honest `BLOCKED_MISSING_ASSETS_AND_GPU` status for Prithvi training), alert rules & history, continuous-learning feedback stats, and governance audit log.

- Optional header: `x-orbinex-role: viewer | analyst | admin` (defaults to `viewer`).

### `POST /api/geointel/ops`
Executes RBAC-protected operational actions (`analyst` required for alerts/events; `admin` required for `update_rule`) and records entries in `.cache/orbinex-data/audit.jsonl`.

**Examples:**
```json
// Evaluate alert rules (x-orbinex-role: analyst)
{
  "action": "evaluate_alerts",
  "aoiName": "Dhubri Riverine Border (DEMO)",
  "bbox": [89.73, 25.79, 90.09, 26.20],
  "metrics": { "canopy_loss_pct": 7.4, "new_construction_pct": 4.1 },
  "isDemo": true
}
```
```json
// Update rule threshold or enabled state (x-orbinex-role: admin)
{ "action": "update_rule", "ruleId": "rule-forest-loss", "enabled": true, "threshold": 5.0 }
```
**Error Responses:**
- `400 Bad Request` — Missing `action` or `ruleId`, or unsupported action.
- `403 Forbidden` — Insufficient role (`viewer` attempting `analyst` action, or `analyst` attempting `admin` `update_rule`).

---

## 2. Satellite Retrieval, Processing & Comparison

### `GET /api/satellite/compare`
Queries Element84 STAC (`Sentinel-2`, `Sentinel-1`, `Landsat`) for best cloud-filtered BEFORE and AFTER scenes around `lat`, `lng`, and `bbox`.
- Query params: `lat`, `lng`, `before` (`YYYY-MM-DD`), `after` (`YYYY-MM-DD`), `platform`, `radiusKm`, `bbox`.

### `GET /api/satellite/process`
Downloads (from SSRF-allowlisted origins), spatially crops to `aoiBbox` relative to `sceneBbox`, applies 2%–98% contrast stretch, masks nodata to RGBA alpha=0, and caches PNG + `.meta.json`.
- Query params: `url`, `sceneBbox`, `aoiBbox`, `stretch`, `platform`, `width`, `sceneId`, `datetime`.
- Errors: `400` missing URL, `403` untrusted host (`isAllowedSatelliteUrl`).

### `POST /api/satellite/align`
Executes `aligner.py` sub-pixel phase cross-registration, CRS normalization, and tie-point RMSE scoring.
- Body: `{ "beforePath": "...", "afterPath": "...", "aoiBbox": [minLng, minLat, maxLng, maxLat] }`.
- Errors: `400` missing paths or invalid `aoiBbox`.

### `POST /api/satellite/analyse`
Executes `analyzer.py` visible-band RGB spectral proxy change detection (`VGRR`, `VGBR`, Brightness), pixel accounting, and base64 change heatmap PNG generation.
- Body: `{ "beforeUrl": "...", "afterUrl": "...", "areaKm2": 100, "beforeDate": "2020-03-10", "afterDate": "2024-02-28" }`.
- Errors: `400` missing or invalid URL.

### `POST /api/satellite/ai/infer`
Executes `specialist_ai.py` multi-specialist inference (Prithvi adapter, Forest, Building, Water, Land) and publishes an event to `PlanetaryEventBus`.
- Body: `{ "beforePath": "...", "afterPath": "...", "areaKm2": 100, "bbox": [minLng, minLat, maxLng, maxLat] }`.

### `POST /api/satellite/report`
Generates a downloadable multi-page PDF intelligence dossier via `report_generator.py` (`Content-Type: application/pdf`).

### `GET /api/satellite/stream`
Server-Sent Events (`text/event-stream`) stream subscribed to `PlanetaryEventBus` topics (e.g. `?topic=geointel.change_detected`).

### `POST /api/satellite/ai/feedback`
Records analyst ground-truth verification (`TRUE_POSITIVE`, `FALSE_POSITIVE`, `BOUNDARY_ADJUSTED`, `MISSED_DETECTION`) to `.cache/model-registry/ground-truth.jsonl`.

---

## 3. Dataset Management & Map Proxy

- `GET /api/datasets/catalog` — Returns the 35+ curated geospatial dataset registry.
- `POST /api/datasets/discover` — Discovers matching datasets for an AOI.
- `POST /api/datasets/acquire` — Acquires/caches metadata & manifests under `.cache/orbinex-data/`.
- `GET /api/datasets/manifest` — Lists cached dataset manifest entries.
- `GET /api/proxy-tiles?url=...` — Proxies CARTO basemap style/vector tiles/sprites/fonts (`basemaps.cartocdn.com` allowlist only).
