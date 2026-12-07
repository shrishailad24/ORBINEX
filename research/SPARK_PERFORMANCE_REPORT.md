# GeoShiftNet + PySpark Performance & Optimization Report

**Measured Workload:** `spark-gs-real-v1` (`4` Sentinel-2 L2A scenes, `256` `32x32x6` GeoTiles, `3` training seeds × `8` epochs, PySpark MLlib RF baseline)  
**Environment:** Windows host (`12` CPUs, CPU-only PyTorch `2.10.0+cpu`, Apache Spark `3.5.5` `local[2]`, `driver_memory=2g`, `executor_memory=2g`, `arrow_enabled=true`)

---

## 1. Stage-by-Stage Execution Telemetry

Measured directly from `.cache/geoshiftnet/lake/experiments/metrics/latest_spark_geoshift_result.json` (`total_duration_seconds = 817.7535s`):

| Stage | Records (In → Out) | Duration (s) | Share of Total |
|---|---:|---:|---:|
| Non-distributed sequential scan baseline | `4` → `256` | `0.4286` | `0.05%` |
| `ingest_scenes_and_tile_slice` | `4` → `256` | `1.1655` | `0.14%` |
| `write_scene_registry_parquet` | `4` → `4` | `13.8057` | `1.69%` |
| `spark_distributed_tile_validation_parquet` | `256` → `256` | `49.7092` | `6.08%` |
| `spark_sql_analytics` | `4` → `4` | `13.2750` | `1.62%` |
| `hydrate_geotiles_from_parquet_manifest` | `256` → `256` | `14.3504` | `1.75%` |
| `spark_mllib_rf_baseline` (SQL ETL `50.7243s` + RF fit `30.7909s` + JVM setup/eval) | `72` → `64` tiles | `119.1485` | `14.57%` |
| `pytorch_models_seed_42` (RF, XGB, LGBM, U-Net, Siamese U-Net, GeoShiftNet + DualGate + Transitions) | `72` → `64` tiles | `194.3036` | `23.76%` |
| `pytorch_models_seed_43` | `72` → `64` tiles | `177.0495` | `21.65%` |
| `pytorch_models_seed_44` | `72` → `64` tiles | `174.8329` | `21.38%` |

*(Note: Remaining ~61s covers SparkSession JVM startup/shutdown and final experiment Parquet/JSON atomic persistence.)*

---

## 2. Honest Sequential vs. Spark Local Comparison

On a `256`-tile (`~13.5 MB` total `.npz` archive) dataset running on a single Windows workstation (`local[2]`):
* **Non-distributed local tile scan:** `0.4286s`
* **Spark distributed ingestion + partition validation + Parquet persistence + SQL query:** `77.9554s` across the ingestion/Parquet/SQL stages (`1.1655 + 13.8057 + 49.7092 + 13.2750`).

**Architectural Takeaway:** At 256 small tiles on one node, JVM startup (`~10–15s`), Python-to-JVM socket serialization, and per-partition worker spawn overhead dominate raw NumPy disk I/O (~180× slower than single-process array slicing). Spark provides **schema governance, fault-isolated Parquet lineage, distributed SQL filtering, and horizontal scaling headroom** once datasets scale across multi-scene multi-year regional archives (thousands of tiles / GBs), rather than raw speedup on small local caches.

---

## 3. Applied Phase L Optimizations

Before the final `spark-gs-real-v1` benchmark run, profiling the initial Spark tile ingestion (`test_spark_architecture.py` initially `197.67s`) identified two bottlenecks that were fixed in code:
1. **Lean Spark Worker Deserialization ([`_worker_fns.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/bigdata/_worker_fns.py)):** Extracted `inspect_tile_partition_worker` out of `spark_manifest.py` into a standalone leaf module importing only `numpy` and `pathlib`. Previously, `cloudpickle` caused Spark Python worker processes to import `src.geoshiftnet.bigdata.__init__`, loading `torch`, `lightgbm`, `xgboost`, `sklearn`, and `pyproj` inside every executor worker.
2. **Reduced Small-File Churn & CPU Compression Overhead ([`spark_manifest.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/bigdata/spark_manifest.py)):** Switched tile archives from zlib-compressed `np.savez_compressed` + duplicate `_mask.npy` writes (`512` small files) to single uncompressed `np.savez` tile files (`256` files) with `mask_path` pointing directly to the `.npz` tile, and tuned RDD slice count to `max(2, min(4, len(raw_tile_rows) // 32 or 2))`.

*Observed Runtime Impact:* Even with these fixes, running the full 16-test `pytest` suite (`16/16` tests across all 5 files including multiple SparkSession startups) completed in `217.87s` (`spark_distributed_tile_validation_parquet` in `spark-gs-real-v1` itself took `49.7092s`).

---

## 4. Memory Telemetry Note

Inside `SparkMetricsCollector`, the internal process RSS helper recorded `peak_driver_rss_mb: 0.0` (known Windows sandbox/WMI process lookup quirk). Direct OS measurement via PowerShell `Get-Process` during the `pytorch_geoshiftnet_training_and_dual_gate` stage on the live `python.exe` PID `20972` showed **`WorkingSet64 = 1,170,698,240` bytes (`~1,116.5 MB`)**, confirming comfortable headroom inside the configured `2g` driver and `2g` executor heaps.
