# ORBINEX — Apache Spark & PySpark Integration Report

**Repository:** `D:\orbinex-render-deploy` (`emergency-render-deploy` branch)  
**Verification Date:** December 4, 2026  
**Scope:** End-to-end integration of Apache Spark `3.5.5` + PyArrow `26.0.1` + Parquet lakehouse storage into GeoShiftNet and ORBINEX, preserving all existing ORBINEX routes, GEE security hardening, and Phase 18 cached real Sentinel-2 data.

---

## 1. Summary of Verified Deliverables

1. **Isolated Runtime Upgrade (`.venv-geoshift`):**
   * Verified `pyspark==3.5.5`, `py4j==0.10.9.7`, `pyarrow==26.0.1`, OpenJDK `17.0.17+10`, and `torch==2.10.0+cpu` with `geoshiftnet_src.pth` resolving cleanly.
   * Updated `requirements-geoshift.txt` and `requirements-geoshift-lock.txt`.
2. **Modular Big Data Package (`src/geoshiftnet/bigdata/`):**
   * Created 11 focused modules (`spark_config.py`, `spark_session.py`, `spark_errors.py`, `spark_storage.py`, `_worker_fns.py`, `spark_manifest.py`, `spark_sql.py`, `spark_validation.py`, `spark_monitor.py`, `spark_metrics.py`, `spark_jobs.py`) while preserving `spark_pipeline.py` intact.
3. **Parquet Data Lake & Real End-to-End Execution (`spark-gs-real-v1`):**
   * Ingested `4` real Sentinel-2 L2A scenes into `satellite_scene_registry.parquet` and validated `256` tiles via Spark RDD partitions into Hive-partitioned `satellite_tile_manifest.parquet`.
   * Executed Spark SQL analytics views (`satellite_scene_registry`, `satellite_tile_manifest`), Spark MLlib Random Forest baseline (`96,384` pixels across `12` partitions), 3-seed PyTorch GeoShiftNet + U-Net + Siamese U-Net + classical baselines, Dual-Gate calibration, and WGS-84 geodesic 2020–2021 Dhubri change analysis (`54.3523 km²`).
4. **ORBINEX Worker, Fail-Closed API Routes & Dashboard UI:**
   * Extended `src/geoshiftnet/api/worker.py`, `src/lib/research/client.ts`, and `src/lib/research/spark-store.ts`.
   * Added 9 routes under `src/app/api/research/spark/*` and `src/app/api/research/geoshift/*` enforcing token authentication (`401` on missing/spoofed headers), RBAC (`viewer` read vs. `analyst`/`admin` submit), and path-traversal checks (`400`).
   * Added the **`Spark Big Data`** tab to `src/components/geointel/GeoShiftResearchModal.tsx`.
5. **Documentation (`research/`):**
   * Created `SPARK_INTEGRATION_AUDIT.md`, `SPARK_ARCHITECTURE.md`, `SPARK_BENCHMARK_RESULTS.md`, `SPARK_REPRODUCIBILITY.md`, `SPARK_PERFORMANCE_REPORT.md`, and this report.

---

## 2. Verification Matrix (Observed Tool Outputs)

| Check | Command / Scope | Observed Outcome |
|---|---|---|
| Python Full Suite | `pytest -p no:cacheprovider -v src/geoshiftnet/tests/` | **16/16 passed** (`test_phase2_data.py`, `test_phase3_to_7_geoshiftnet.py`, `test_phase5_experiments_and_evidence.py`, `test_phase18_pyspark_and_real.py`, `test_spark_architecture.py`) in `217.87s` |
| End-to-End Real Spark Job | `run_spark_geoshift_end_to_end(job_id='spark-gs-real-v1', seeds=(42,43,44), epochs=8)` | **Completed (`status: completed`)**, `256` tiles, `0` leakage, `817.7535s` |
| TypeScript Compiler | `npx.cmd tsc --noEmit --incremental false` | **0 errors** (exit code `0`) |
| ESLint | `npx.cmd eslint src/lib/research src/app/api/research ...` | **0 errors, 0 warnings** (exit code `0`) |
| Spark API Security & Contract | `vitest run ... spark-routes.test.ts gee.test.ts` (Run 1) | **3/3 Spark** (`spark-routes.test.ts`) + **7/7 GEE unit** (`gee.test.ts`) passed |
| Research & GEE API Suites | `vitest run research-routes.test.ts gee-routes.test.ts` (Run 2) | **5/5 Research** + **8/8 GEE routes** = **13/13 passed** *(Note: initial combined 4-file Run 1 experienced 2 transient cold-start subprocess timeouts on `gee/health` 15s timeout and `research/change/analyze`; re-run passed 13/13)* |
| Live Local Server (`localhost:3000`) | `GET /api/research/spark/health` & `/api/research/spark/status` | **200 OK** on health (`pyspark 3.5.5`, `lake_artifacts: all true`); **401 AUTH_NOT_CONFIGURED** on unauthenticated status |

---

## 3. Known Gaps & Operational Honesties

* **HDFS & Multi-Node Cluster:** Not present in the local Windows environment (`hadoop_winutils_present=false`, `hdfs_configured=false`); Parquet uses atomic PyArrow staging locally and switches to native Spark JVM Parquet on Linux/cluster setups.
* **Out-of-Region Transfer & Gate Status:** Validation gate returned `GEOGRAPHIC_SHIFT_DETECTED` (`passed: false`) on Bengaluru → Dhubri (`20.0%–36.0%` OOD OA across tested baselines; `23.43%` mean OOD OA for `geoshiftnet_full_coral`), accurately flagging domain shift for human review and local target-region fine-tuning.
* **Persistent Production Storage & GEE Live Credentials:** Local JSON/Parquet cache sits under `.cache/geoshiftnet/lake/` (ephemeral on Render free/standard dynos without mounted disks or object storage), and live GEE credentials remain unconfigured (`GEE_NOT_CONFIGURED`).
