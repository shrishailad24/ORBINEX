# ORBINEX — Deployment & Environment Baseline (`docs/deployment-baseline.md`)

**Baseline Captured:** 2026-12-06  
**Repository Path:** `D:\orbinex-render-deploy`  
**Git Branch & HEAD:** `emergency-render-deploy` at commit `5f71da9` (`docs(geoshiftnet): complete Phase 0-1 audit & gap analysis and fix AnimatePresence key`; prior `d4d0ec2`)  
**Note:** Working tree contains uncommitted V2 sprint & audit additions cleanly layered alongside preserved baselines (`git` reported bare/worktree configuration when invoked from non-root/symlink path).

---

## 1. Current Local Startup Commands, Ports & Live Health

| Service | Startup Command | Listening Port / URL | Observed Runtime Status |
|---|---|---|---|
| **Next.js App & APIs** (`next@16.5.0`) | `npm.cmd run dev` (in `D:\orbinex-render-deploy`) | `http://localhost:3000` | `GET /` → `200`, `GET /api/health` → `200`, `GET /api/research/health` → `200`, `GET /api/research/spark/health` → `200`, `GET /api/research/geoshift/results` → `401` (auth-gated) |
| **Python PDF & Satellite Engine** | Invoked by Next.js (`python` system binary) | Subprocess (`stdout`/`stderr`) | System `Python 3.11` (`reportlab@4.5.1`, `fastapi`, `uvicorn`, `pydantic`) |
| **GeoShiftNet + Spark Engine** | `.venv-geoshift\Scripts\python.exe` | Subprocess / CLI | `Python 3.11.9`, `pyspark@3.5.5`, `rasterio@1.4.4`, `pyproj@3.7.2`, `geopandas`, `shapely`, `xarray`, `torch`, `pyarrow`, `pytest` (`12` CPU cores, `cuda_available=False`) |
| **JVM Runtime** | `C:\Program Files\Eclipse Adoptium\jdk-17.0.17.10-hotspot\bin\java.exe` | Spark `local[2]` | Active (`OpenJDK 17.0.17`) |

---

## 2. Environment Variables Currently Consumed

Documented in [.env.example](../.env.example):
- Active runtime variables in upstream code: `SCANNER_URL`, `SCANNER_KEY`, `CLOUDFLARE_API_TOKEN`, `SHODAN_API_KEY`, `ETHERSCAN_API_KEY`, `HELIUS_API_KEY`, `GEOSHIFT_LAKE_ROOT`, `GEOSHIFT_SPARK_PROFILE`, `GEOSHIFT_SPARK_MASTER`, `HADOOP_HOME`.
- **Not yet configured / needed for upcoming phases:** `MONGODB_URI`, `MONGODB_DB_NAME`, `COPERNICUS_CLIENT_ID`, `COPERNICUS_CLIENT_SECRET`, `AWS_REGION=ap-south-1`, `AWS_S3_*`, `AWS_SQS_*`, `EMR_SERVERLESS_APPLICATION_ID`, `COMMERCIAL_IMAGERY_API_KEY`.

---

## 3. Existing Cached Datasets, Checkpoints & Reports (PRESERVE UNTOUCHED)

| Path | Observed Files & Sizes | Notes |
|---|---|---|
| `.cache/orbinex-multimodal/ai_benchmark/` | `oscd_change_chips.npz` (`78.1 MB`), `oscd/train-00000-of-00001.parquet` (`273.5 MB`), `oscd/test-00000-of-00001.parquet` (`124.3 MB`), `levir_cd_samples.npz` (`27.4 MB`), `sen12mscr_sar_opt_samples.npz` (`18.9 MB`), `xview2_disaster_samples.npz` (`13.6 MB`), `spacenet_samples.npz` (`12.5 MB`), `bigearthnet_v2_samples.npz` (`6.0 MB`) | **Preserved benchmark corpus** (`SECOND`, `WHU-CD`, `S2Looking`, `DSIFN-CD` not yet downloaded locally). |
| `.cache/geoshiftnet/phase18_real/` | Dhubri & Bengaluru Sentinel-2 L2A + WorldCover NPZ cubes (`manifest.json`) | Preserved Phase 18 real study cubes. |
| `.cache/geoshiftnet/lake/` | Spark Parquet manifests, `63+` model/experiment checkpoints, `experiments/dhubri_v2_audit/` | Verified Dhubri S2 (`2020 vs 2024`) + S1 RTC ($\gamma^0\text{ dB}$) outputs & manifest. |
| `.cache/orbinex-data/` | `gee-jobs.json` (`140 KB`), `research-experiments.json` (`88.6 KB`), `research-validations.json` (`40.5 KB`), `alerts.jsonl`, `shared-aois.json`, `135` CSV exports | Current flat-file persistence awaiting Phase 2 MongoDB migration. |
| `reports/` & `Downloads` | `reports/DHUBRI_INTELLIGENCE_REPORT_V2.pdf` (`6.45 MB`), original `2026-12-05` Dhubri PDF | Versioned report artifacts. |

---

## 4. Missing Local & Cloud Tooling / Packages Verified Absent

| Category | Missing Binaries / Packages | Required Action Before Phase |
|---|---|---|
| **Database** | `mongod`, `mongosh`, `pymongo`, `motor`, npm `mongodb` | Install before **Phase 2 (MongoDB)** |
| **Containers & Cloud IaC** | `docker`, `aws` CLI, `cdk`, `terraform` | Install before **Docker / AWS Pilot Phases** |
| **AI Model Libraries** | `torchgeo`, `segmentation_models_pytorch`, `timm`, `albumentations` (absent from `.venv-geoshift`) | Install in `.venv-geoshift` before **ChangeFormer / ResNet-34 SAR Training Phase** |
| **Unified Python Backend** | `fastapi`, `pydantic` absent from `.venv-geoshift` (present only in global Python 3.11) | Install into `.venv-geoshift` to avoid dual-interpreter split |
| **External Credentials Pending** | MongoDB Atlas / local URI, AWS IAM/OIDC, Copernicus Data Space (`CDSE`) client creds, commercial VHR API key (Planet) | Keep commercial providers gated/disabled until configured |
