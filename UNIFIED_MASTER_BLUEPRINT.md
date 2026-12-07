# ORBINEX — Unified Architecture & Master Consolidation Blueprint

**Consolidated Scope:** Preserves 100% of existing ORBINEX (`emergency-render-deploy`, commit `5f71da9`) while unifiying four interconnected engineering streams into one coherent, phased architecture:
1. **Compulsory Big Data Foundation:** MongoDB (18 GeoJSON-indexed collections) + Apache Spark `3.5.5` (5 pipelines: Metadata, Historical SQL, Environmental, GeoShiftNet Batch, Structured Streaming).
2. **Multi-Modal Multi-Task AI Upgrade:** Preserves `GeoShiftNet V2/V2.1` (`0.2358 ± 0.0055` OSCD OOD F1) alongside independently versioned **Optical ChangeFormer (`MiT-B1`)**, **SAR Siamese ResNet-34 + Attention U-Net**, and **Confidence-Aware Late Fusion + Semantic Transition Head** (`open-cd` / `torchgeo` compatible, CPU fallback always enabled).
3. **ORBINEX LandWatch + Domain-Separated Product Suite:** Consumer **LandWatch** (`Basic` & `Plus`, Bengaluru `10–20` parcel pilot, mandatory **Resolution & Observability Gate** flagging `100 sq ft / 9.29 m²` plots as `UNSUITABLE_FOR_PROPERTY_ANALYSIS` under `10 m` Sentinel-2 pixels, optional customer cameras), sharing core platform services with **BuildWatch / AgriWatch / DisasterWatch / EcoWatch**, while keeping government **ORBINEX Sentinel** security workflows strictly isolated by database/tenant/security domain with mandatory human review.
4. **AWS `ap-south-1` (Mumbai) Pilot Deployment Blueprint:** CloudFront + WAF + ALB + ECS Fargate (`FastAPI` + `Worker` pool), private `S3` buckets (`imagery`, `derived`, `reports`), `MongoDB Atlas (ap-south-1)`, `SQS + DLQ + EventBridge`, `EMR Serverless` (on-demand Spark), AWS Batch GPU only when needed, `Secrets Manager` + `KMS`, GitHub Actions OIDC, and strict budget alerts (`50% / 80% / 100%`).

---

## 1. Existing Multi-Modal Foundation Already Verified vs New Work

| Component | Already Present in Repo (`D:\orbinex-render-deploy`) | What Must Be Added Incrementally |
|---|---|---|
| **Multi-Task Backbone & Encoders** | `src/geoshiftnet/multimodal/architecture.py` (`SARModalityEncoder`, `TerrainAuxEncoder`, `GeoShiftMultiTaskNet`) + `adapters.py` (`SpaceNet`, `XView2`, `OSCD`, `SEN12MS`) + `v2/` (`dhubri_raster_audit.py`) | Add `ChangeFormer MiT-B1` (multispectral 6-band adapted stem), separate `SAR Siamese ResNet-34 Attention U-Net`, `Model Registry` in MongoDB, and Open-CD benchmark harness (`timm`, `torchgeo`, `albumentations`, `smp`). |
| **Datasets Cached Locally** | `oscd`, `levir_cd`, `sen12ms`, `xview2`, `spacenet`, `bigearthnet` in `.cache/orbinex-multimodal/ai_benchmark/` + Dhubri/Bengaluru in `phase18_real/` | Download/verify `SECOND`, `WHU-CD`, `S2Looking`, `DSIFN-CD` if training; build Bengaluru geo-holdout parcel dataset without overlapping tile leakage. |
| **Resolution & Sensor Guardrails** | `small-area-evaluator.ts`, `classify_sensor_modality()`, `earthsearch:boa_offset_applied` guard | Formalize `UNSUITABLE_FOR_PROPERTY_ANALYSIS`, `SURROUNDING_AREA_ONLY`, `LIMITED_OBSERVABILITY`, `PROPERTY_ANALYSIS_POSSIBLE`, `HIGH_RESOLUTION_OBSERVATION` states in LandWatch observability engine. |
| **Big Data & Persistence** | `src/geoshiftnet/bigdata/` (`pyspark@3.5.5` local ETL/SQL/MLlib) + `.cache/orbinex-data/*.json` | Install `MongoDB`, `pymongo`/`motor`, npm `mongodb`; execute [DATABASE_MIGRATION_PLAN.md](./DATABASE_MIGRATION_PLAN.md) & [SPARK_INTEGRATION_PLAN.md](./SPARK_INTEGRATION_PLAN.md) cleanly. |
| **Cloud Infrastructure** | Legacy `docker-compose.yml` (`osiris` footprint) | Replace/upgrade local Docker Compose (MongoDB + Spark Master/Worker + Next.js + FastAPI) and author Terraform/CDK IaC for AWS Mumbai (`ap-south-1`) pilot. |

---

## 2. Consolidated Phase Order (Reconciling Existing Roadmap + LandWatch/AWS)

To prevent half-finished rewrites, execute one verified phase at a time on top of **Phase 0 & Phase 1 (Done)**:

1. **Infrastructure Prerequisite Gate:** Install local **MongoDB (`mongod` / `mongosh`)**, **Docker**, Python packages (`pymongo`, `motor`, `fastapi`, `uvicorn` in `.venv-geoshift`; optionally `timm`, `torchgeo`, `segmentation-models-pytorch`, `albumentations`), and Node `mongodb` driver.
2. **Phase 2–4 (Data Spine — MongoDB + Spark Core):** Set up MongoDB 18 collections (`users`, `organisations`, `properties`/`areas_of_interest`, `satellite_scenes`, `spark_jobs`, `change_results`, `model_registry`, `alerts`, `intelligence_reports`, `audit_logs`), migrate `.cache/orbinex-data/*.json`, connect PySpark `3.5.5` $\leftrightarrow$ MongoDB (`10.3.0` connector + PyMongo upsert fallback).
3. **Phase 5–9 (Spark Pipelines & Structured Streaming):** Run Jobs 1–5 (STAC/Dhubri metadata ingestion, Spark SQL history, sensor-separated environmental analytics, GeoShiftNet V2.1 batch coordination, and checkpointed alert/event streaming).
4. **Phase 10–11 (LandWatch Resolution Gate + Auth/Properties API + UI):** Customer registration/login, property polygon drawer, explicit `100 sq ft` / Sentinel-2 `UNSUITABLE_FOR_PROPERTY_ANALYSIS` gate, `Daily check` vs `New observation` separation, analysis history, and Spark monitor UI.
5. **Phase 12–13 (Multi-Modal AI Models & Evaluation):** Preserve GeoShiftNet V2.1 baseline, benchmark optical `ChangeFormer MiT-B1`, separate `SAR Siamese ResNet-34 U-Net`, confidence-aware late fusion, semantic transition head, CPU/GPU auto-detect, and versioned PDF V3 exports.
6. **Phase 14–16 (Containerization, AWS `ap-south-1` Pilot IaC, Security & E2E Tests):** Docker Compose local + distributed Spark cluster, AWS CDK/Terraform (`ap-south-1`, ECS Fargate, MongoDB Atlas, private S3, SQS+DLQ, EMR Serverless, budgets `50/80/100%`, OIDC CI/CD), full test matrix (tenant isolation, resolution gate, no-new-image honesty, backup restore), and separate domain blueprint for government **ORBINEX Sentinel**.
