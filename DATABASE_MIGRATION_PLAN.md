# ORBINEX — MongoDB Database Architecture & Migration Plan (Phase 1)

**Target Database:** MongoDB (`7.x` Community / Atlas / Docker Compose `mongo:7`)  
**Database Name:** `orbinex` (configurable via `MONGODB_DB_NAME`)  
**Drivers:** Node.js `mongodb` (`^6.x`) in Next.js API routes; Python `pymongo` (`^4.x`) + `motor` (`^3.x`) in FastAPI/Spark/GeoShiftNet workers.  
**Security Rule:** `MONGODB_URI` lives strictly server-side (`.env` / server runtime), never exposed to browser bundles or client components.

---

## 1. Architecture Strategy: Flat JSON Cache $\to$ Operational MongoDB

Currently, ORBINEX persists mutable operational state across flat JSON/JSONL files under `.cache/orbinex-data/` and `.cache/geoshiftnet/lake/jobs/*.json`. Under the upgraded architecture:
- **MongoDB** becomes the **primary system of record** for metadata, GeoJSON AOIs, STAC scene inventories, Spark jobs, environmental analytics, alerts, AI inference metadata, report provenance, and audit logs.
- **Raster Assets & Checkpoints** (`.tif` COGs, `.npz` cubes, `.pt` PyTorch weights, `.parquet` intermediate data lake files, `.png` visuals, `.pdf` reports) remain on asset/object storage (`.cache/` / mounted Docker volumes / S3), referenced from MongoDB documents by URI/path, file size, CRS, and SHA-256 checksum (with GridFS reserved strictly for optional PDF/bundle attachment caching `< 64 MB` if object storage is unavailable).
- **Zero-Data-Loss Dual-Read / Idempotent Seed Migration:** Existing JSON files are imported via an idempotent upsert CLI script (`src/db/migrate_json_to_mongo.py`) using natural unique keys (`aoi_id`, `scene_id`, `job_id`, `experiment_id`, `report_id`) while preserving the original `.cache/` files intact.

---

## 2. Canonical Mapping from Existing Persistence Files

| Existing File / Directory | Target MongoDB Collection(s) | Upsert Key (`unique`) | Notes |
|---|---|---|---|
| `.cache/orbinex-data/shared-aois.json` | `areas_of_interest` | `aoiId` | Convert bbox `[minLon,minLat,maxLon,maxLat]` to GeoJSON `Polygon` (`geometry`) + geodesic `areaKm2`. |
| `.cache/orbinex-data/gee-jobs.json` + `135 gee-job-*.csv` | `processing_jobs` | `jobId` | Normalize legacy GEE/raster job states & CSV summary URI references. |
| `.cache/orbinex-data/research-datasets.json` | `data_provenance` / `satellite_scenes` | `datasetId` | Preserve `sourceType`, `license`, `sha256`, `bands`. |
| `.cache/orbinex-data/research-experiments.json` & `.cache/geoshiftnet/lake/experiments/` | `ai_inference_results` | `experimentId` | Preserve GeoShiftNet V2 / V2.1 OOD F1 (`0.2358 ± 0.0055`) & benchmark tags. |
| `.cache/orbinex-data/research-validations.json` & `research-evidence.json` | `change_detection_results`, `audit_logs` | `validationId`, `evidenceId` | Maintain spatial/geospatial coordinates + review status history. |
| `.cache/orbinex-data/alerts.jsonl` | `alerts` | `alertId` | Parse JSONL events cleanly with timestamp + severity indexes. |
| `.cache/geoshiftnet/lake/jobs/*.json` | `spark_jobs` | `jobId` | Unify Spark execution telemetry (`master`, `mode`, `records_processed`, `stage_metrics`). |
| `.cache/geoshiftnet/lake/experiments/dhubri_v2_audit/dhubri_provenance_manifest_v2.json` | `satellite_scenes`, `vegetation_analysis`, `water_analysis`, `change_detection_results`, `data_provenance` | `manifestId`, `sceneId` | Ingest verified Dhubri Sentinel-2 L2A & Sentinel-1 RTC audit records directly into MongoDB. |
| `reports/DHUBRI_INTELLIGENCE_REPORT_V2.pdf` & `/api/satellite/report` | `intelligence_reports` | `reportId` | Store `config_sha256`, Spark `jobId`, MongoDB `resultId` refs, PDF path/URI. |
| New Auth & Multi-Tenant Layer | `users`, `projects`, `audit_logs`, `system_metrics` | `userId` / `email`, `projectId` | Replace header-only mock RBAC with salted PBKDF2/Argon2 API tokens + DB roles (`viewer`, `analyst`, `admin`). |

---

## 3. Complete 18-Collection Schema, Indexes & `$jsonSchema` Validation

Every collection enforces `validationLevel: "moderate"` and `validationAction: "error"`, `createdAt`/`updatedAt` ISO-8601 BSON `Date` fields, and schema version stamps (`schemaVersion: "2.0"`):

1. **`users`** — `{ userId, email, displayName, role ("viewer"|"analyst"|"admin"), passwordHash, apiKeyHash, active, createdAt, lastLoginAt }`
   - Indexes: unique `{ email: 1 }`, unique `{ userId: 1 }`.
2. **`projects`** — `{ projectId, ownerId, name, description, defaultAoiId, tags, createdAt, updatedAt }`
   - Indexes: unique `{ projectId: 1 }`, compound `{ ownerId: 1, updatedAt: -1 }`.
3. **`areas_of_interest`** — `{ aoiId, projectId, ownerId, name, sector, geometry: { type: "Polygon", coordinates: [...] }, center: { type: "Point", coordinates: [lng, lat] }, bbox: [minLon, minLat, maxLon, maxLat], geodesicAreaKm2, radiusKm, epsgNative, createdAt }`
   - Indexes: **`{ geometry: "2dsphere" }`**, `{ center: "2dsphere" }`, unique `{ aoiId: 1 }`, `{ ownerId: 1, createdAt: -1 }`.
4. **`satellite_scenes`** — `{ sceneId, collection ("sentinel-2-l2a"|"sentinel-1-rtc"|"sentinel-1-grd"|"landsat"|"vhr"), platform, constellation, sensorFamily ("OPTICAL"|"SAR"|"THERMAL"), acquisitionAt, cloudCoverPct, orbitState, relativeOrbit, mgrsTile, processingBaseline, boaOffsetApplied, epsg, resolutionM, geometry (GeoJSON Polygon), bbox, assets: { visual, red, green, blue, nir, swir16, swir22, scl, vv, vh }, stacSelfHref, dataGateway, sha256, ingestedAt }`
   - Indexes: **`{ geometry: "2dsphere" }`**, unique `{ sceneId: 1 }`, compound `{ collection: 1, acquisitionAt: -1 }`, `{ mgrsTile: 1, acquisitionAt: -1 }`.
5. **`satellite_observations`** — `{ observationId, sceneId, aoiId, slot ("before"|"after"|"monitor"), hasValidObservation, validPixelPct, cloudMaskPct, unavailabilityCode, radianceCalibrated, provenanceBadge ("VERIFIED"|"EXPERIMENTAL"|"UNVERIFIED"|"BLOCKED"|"INSUFFICIENT EVIDENCE"), sparkJobId, observedAt }`
   - Indexes: unique `{ observationId: 1 }`, compound `{ aoiId: 1, observedAt: -1 }`, `{ sceneId: 1 }`.
6. **`processing_jobs`** — `{ jobId, projectId, aoiId, ownerId, jobType, status ("queued"|"running"|"completed"|"failed"|"cancelled"), progressPct, inputRefs, outputRefs, error, retryCount, createdAt, startedAt, finishedAt }`
   - Indexes: unique `{ jobId: 1 }`, compound `{ status: 1, createdAt: -1 }`, `{ ownerId: 1, aoiId: 1 }`.
7. **`spark_jobs`** — `{ jobId, sparkAppId, appName, executionMode ("local"|"cluster"), master, sparkVersion, jobName ("metadata_ingestion"|"historical_analytics"|"environmental_analytics"|"change_detection_geoshift"|"structured_streaming"), status, recordsIn, recordsOut, inputBytes, outputBytes, partitionCount, stageMetrics, checkpointPath, driverHost, error, durationSeconds, startedAt, completedAt }`
   - Indexes: unique `{ jobId: 1 }`, compound `{ status: 1, startedAt: -1 }`, `{ jobName: 1, completedAt: -1 }`.
8. **`change_detection_results`** — `{ changeId, aoiId, projectId, geometry, beforeSceneId, afterSceneId, sensorFamily, methodologyMode, provenanceBadge, sparkJobId, totalChangePct, changedAreaKm2, validOverlapPct, temporalGapDays, netMetrics, grossTransitions, sensitivityBounds, uncertaintyKm2, heatmapAssetPath, scientificPanelPath, modelVersion, createdAt }`
   - Indexes: **`{ geometry: "2dsphere" }`**, unique `{ changeId: 1 }`, compound `{ aoiId: 1, createdAt: -1 }`, `{ sparkJobId: 1 }`.
9. **`vegetation_analysis`** — `{ recordId, aoiId, sceneId, aoiGeometry, acquisitionAt, sensorFamily, indices: { ndviMean, ndviMedian, ndviP10, ndviP90, ndmiMean, eviMean }, vegLossKm2, vegGainKm2, sensitivityRangeKm2, validPixelPct, provenanceBadge, sparkJobId }`
   - Indexes: unique `{ recordId: 1 }`, compound `{ aoiId: 1, acquisitionAt: 1 }`, `{ aoiGeometry: "2dsphere" }`.
10. **`water_analysis`** — `{ recordId, aoiId, sceneId, aoiGeometry, acquisitionAt, sensorFamily, indices: { mndwiMean, ndwiMean }, surfaceWaterKm2, netWaterShiftKm2, waterGainKm2, waterLossKm2, turbidityNote, validPixelPct, provenanceBadge, sparkJobId }`
    - Indexes: unique `{ recordId: 1 }`, compound `{ aoiId: 1, acquisitionAt: 1 }`, `{ aoiGeometry: "2dsphere" }`.
11. **`flood_analysis`** — `{ floodId, aoiId, aoiGeometry, sarBeforeSceneId, sarAfterSceneId, orbitState, calibrationType ("gamma0_rtc_dB"), vvMedianBeforeDb, vvMedianAfterDb, specularInundationKm2, roughEmergenceKm2, thresholdDb (-3.0), provenanceBadge, sparkJobId, analyzedAt }`
    - Indexes: unique `{ floodId: 1 }`, compound `{ aoiId: 1, analyzedAt: -1 }`, `{ aoiGeometry: "2dsphere" }`.
12. **`infrastructure_analysis`** — `{ infraId, aoiId, aoiGeometry, ndbiShiftKm2, brightnessShiftKm2, sarRoughnessGainKm2, disclaimer, sparkJobId, analyzedAt }`
    - Indexes: unique `{ infraId: 1 }`, `{ aoiId: 1, analyzedAt: -1 }`.
13. **`ai_inference_results`** — `{ inferenceId, modelName ("GeoShiftNet_V2.1"|"Siamese_UNet"|"Prithvi_EO_2.0"), modelVersion, evaluationScope ("in_domain"|"ood_benchmark"|"experimental_inference"), oodF1, oodOa, aurc, coveragePct, abstainedFractionPct, dualGateThresholds, checkpointPath, sparkJobId, benchmarkSplits, executedAt }`
    - Indexes: unique `{ inferenceId: 1 }`, `{ modelName: 1, executedAt: -1 }`.
14. **`alerts`** — `{ alertId, aoiId, geometry, eventType ("CHANGE_THRESHOLD"|"FLOOD_BACKSCATTER"|"CLOUD_BLOCKED"|"DRIFT_PSI"|"JOB_FAILED"), severity ("info"|"warning"|"critical"), title, message, acknowledged, triggeredAt, sourceStream ("spark_streaming"|"api") }`
    - Indexes: unique `{ alertId: 1 }`, compound `{ acknowledged: 1, severity: 1, triggeredAt: -1 }`, `{ geometry: "2dsphere" }`.
15. **`intelligence_reports`** — `{ reportId, reportVersion, aoiId, beforeSceneId, afterSceneId, sparkJobId, changeResultId, provenanceRefId, configSha256, reportMode, filePath, fileBytes, methodologySummary, generatedBy, generatedAt }`
    - Indexes: unique `{ reportId: 1 }`, unique `{ configSha256: 1 }`, compound `{ aoiId: 1, generatedAt: -1 }`.
16. **`data_provenance`** — `{ provenanceId, entityType, entityId, dataGateway, stacItemIds, boaOffsetHandled, sclClassesMasked, affineTransform, crs, subpixelRegistrationOffsetM, sourceSha256, verifiedStatus, recordedAt }`
    - Indexes: unique `{ provenanceId: 1 }`, `{ entityType: 1, entityId: 1 }`.
17. **`audit_logs`** — `{ auditId, actorId, actorRole, action, resourceType, resourceId, statusCode, ipHash, metadata, timestamp }`
    - Indexes: compound `{ actorId: 1, timestamp: -1 }`, `{ resourceType: 1, timestamp: -1 }`, optional TTL index on `timestamp` (`365d` retention configurable).
18. **`system_metrics`** — `{ metricId, component ("mongodb"|"spark"|"nextjs"|"python_worker"), cpuPct, memoryMb, mongoConnections, sparkActiveJobs, cacheBytes, recordedAt }`
    - Indexes: `{ component: 1, recordedAt: -1 }`, TTL index (`30d`).

---

## 4. Resilience, Connection Pooling & Geospatial Queries

1. **Node.js Singleton Pool (`src/lib/db/mongo.ts`):**
   - Caches `MongoClient` on `globalThis` (Next.js hot-reload safe) with `maxPoolSize: 20`, `minPoolSize: 2`, `serverSelectionTimeoutMS: 5000`, `retryWrites: true`, `retryReads: true`.
2. **Python PyMongo/Motor Pool (`src/geoshiftnet/db/mongo_client.py`):**
   - Connects lazily via `MONGODB_URI`, configures exponential backoff retry (`3` attempts), explicit health check `admin.command("ping")`, and idempotent `BulkWrite` upserts (`UpdateOne(filter, {"$set": doc}, upsert=True)`).
3. **Geospatial `2dsphere` Query Patterns:**
   - Retrieve all STAC scenes intersecting an AOI polygon:
     `satellite_scenes.find({ geometry: { $geoIntersects: { $geometry: aoiPolygon } } }).sort({ acquisitionAt: -1 })`
   - Retrieve historical change detections overlapping a viewport bbox:
     `change_detection_results.find({ geometry: { $geoIntersects: { $geometry: viewportGeoJson } } })`
