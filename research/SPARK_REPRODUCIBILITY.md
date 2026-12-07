# GeoShiftNet + PySpark Reproducibility Guide

---

## 1. Exact Software & Runtime Versions (Verified Local Environment)

* **Platform:** Windows (`12` logical CPUs, CPU-only PyTorch)
* **Virtual Environment:** `D:\orbinex-render-deploy\.venv-geoshift\` (`Python 3.11.9`)
* **Editable / Source Path Link:** `.venv-geoshift\Lib\site-packages\geoshiftnet_src.pth` -> `D:\orbinex-render-deploy\src`
* **Java Runtime:** Eclipse Adoptium OpenJDK `17.0.17+10` (`openjdk version "17.0.17" 2025-10-21`)
* **Big Data Stack:** `pyspark==3.5.5`, `py4j==0.10.9.7`, `pyarrow==26.0.1`
* **ML & Geospatial Stack:** `torch==2.10.0+cpu`, `scikit-learn`, `lightgbm`, `xgboost`, `rasterio`, `pyproj`
* **Dependency Manifests:**
  * `requirements-geoshift.txt` (human-curated packages including `pyspark==3.5.5` and `pyarrow>=15,<27`)
  * `requirements-geoshift-lock.txt` (exact `pip freeze` snapshot)

---

## 2. Important Windows Runtime Conditions

1. **Driver & Worker Interpreter Pinning:** `SparkSessionManager.get_or_create()` always sets `PYSPARK_PYTHON = sys.executable` and `PYSPARK_DRIVER_PYTHON = sys.executable` so Spark executors run inside `.venv-geoshift` rather than system Python.
2. **Loopback & Socket Binding:** Spark sessions bind explicitly to `127.0.0.1` with ephemeral ports (`spark.driver.port=0`, `spark.blockManager.port=0`). Run only one Spark JVM test/job at a time to avoid local port contention.
3. **Outside-Sandbox Execution on Windows:** Both Spark loopback sockets (`WinError 10013`) and browser-accessible Next.js dev servers (`http://localhost:3000`) require running outside restrictive terminal network isolation on Windows.

---

## 3. Deterministic Reproduction Commands

Run all commands from `D:\orbinex-render-deploy`:

### A. Verify Environment Probe
```powershell
.\.venv-geoshift\Scripts\python.exe -c "from src.geoshiftnet.bigdata import probe_spark_environment; import json; print(json.dumps(probe_spark_environment(), indent=2))"
```

### B. Reproduce Full Real-Data End-to-End Pipeline (`spark-gs-real-v1`)
Requires existing Phase 18 cache in `.cache/geoshiftnet/phase18_real/`.
```powershell
.\.venv-geoshift\Scripts\python.exe -c "from src.geoshiftnet.bigdata import run_spark_geoshift_end_to_end; r = run_spark_geoshift_end_to_end(job_id='spark-gs-real-v1', seeds=(42, 43, 44), epochs=8, include_mllib_baseline=True); print(r['job_id'], r['status'], r['ingest_summary']['tiles_count'])"
```

### C. Run Automated Python Test Suite (All 5 Files, 16 Cases)
```powershell
.\.venv-geoshift\Scripts\pytest.exe -p no:cacheprovider -v src/geoshiftnet/tests/
```

### D. Run TypeScript, ESLint, and ORBINEX API Route Tests
```powershell
npx.cmd tsc --noEmit --incremental false
npx.cmd eslint src/lib/research src/app/api/research src/components/geointel/GeoShiftResearchModal.tsx src/components/geointel/GeeIntelligencePanel.tsx
npx.cmd vitest run --fileParallelism=false src/app/api/research/spark/spark-routes.test.ts src/app/api/research/research-routes.test.ts src/lib/gee/gee.test.ts src/app/api/gee/gee-routes.test.ts
```

### E. Live Web Server & API Probes
Start Next.js on Windows outside sandbox (`npm.cmd run dev`), then check:
* `GET http://localhost:3000/api/research/spark/health` -> HTTP `200` (Spark/Parquet metadata)
* `GET http://localhost:3000/api/research/spark/status` (no token) -> HTTP `401` (`AUTH_NOT_CONFIGURED`)
