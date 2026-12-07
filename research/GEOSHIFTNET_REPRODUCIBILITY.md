# GeoShiftNet — Reproducibility & Environment Specification

## 1. Exact Software & Hardware Stack Verified
- **Host Hardware:** Windows 11, `12`-logical-CPU host, `cuda_available: false` (CPU execution).
- **Isolated Python Environment:** `D:\orbinex-render-deploy\.venv-geoshift\Scripts\python.exe` (Python `3.11.9`).
  - `torch 2.10.0+cpu`, `pyspark 3.5.5`, `pyarrow 26.0.1`, `matplotlib 3.10.9`, `Pillow 13.0.0`, `xgboost`, `lightgbm`, `scikit-learn`, `rasterio`, `pyproj`, `pytest`.
- **JVM Runtime:** Eclipse Adoptium OpenJDK `17.0.17` (`C:\Program Files\Eclipse Adoptium\jdk-17.0.17.10-hotspot\`).
- **System Python Publishing Tools:** `python-docx 1.2.0`, `reportlab 4.5.1`, `Pillow 12.2.0`.
- **Web Application Runtime:** Next.js `16.5.0` (Turbopack), TypeScript, Node.js.

## 2. Persistent Input Data & Checksums (`spark-gs-real-v1`)
All Sentinel-2 L2A + ESA WorldCover scenes are hashed (`SHA-256`) in `.cache/geoshiftnet/lake/metadata/satellite_scenes/satellite_scene_registry.parquet`:
- `bengaluru_periurban_2021` (`source_domain`): SHA-256 `6922e81e27de4e502f479e94df5fdc15d57a35abd06ff1e50c3af422e1fb7fe3` (`64` valid tiles)
- `bengaluru_urban_mix_2021` (`source_domain`): SHA-256 `e065d86718ed77d4551a2dc7520e54719329a0bfd54056ac57729ee2248ff19a` (`64` valid tiles)
- `dhubri_brahmaputra_2020` (`temporal_comparison`): SHA-256 `df970a2ae080093db2c6b66b56a7f593dfea50ccce88081efd746dd202c53548` (`64` valid tiles)
- `dhubri_brahmaputra_2021` (`ood_target_domain`): SHA-256 `7ed31f20a34945ff845fbbe25fc7c7dcdca2b057e32d815c523ed71a29abf5ef` (`64` valid tiles)

## 3. Deterministic Reproduction Commands
Run from `D:\orbinex-render-deploy`:
```powershell
# 1. Verify Spark & GeoShiftNet unit/architecture test suite
.\.venv-geoshift\Scripts\pytest.exe -p no:cacheprovider -v `
  src/geoshiftnet/tests/test_spark_architecture.py `
  src/geoshiftnet/tests/test_phase3_to_7_geoshiftnet.py `
  src/geoshiftnet/tests/test_phase18_pyspark_and_real.py

# 2. Verify TypeScript integrity
npx.cmd tsc --noEmit --incremental false

# 3. Inspect primary experiment JSON & generated Lake artifacts
Get-Item .cache\geoshiftnet\lake\experiments\metrics\latest_spark_geoshift_result.json
```
- **Seed Determinism:** Deep benchmarks execute across explicit random seeds `[42, 43, 44]` with shared train/val/in-test/ood spatial block partitions (`72 / 40 / 16 / 64` + `64` Dhubri 2020 temporal tiles).
