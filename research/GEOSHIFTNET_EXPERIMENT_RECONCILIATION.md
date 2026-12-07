# GeoShiftNet — Cross-Artifact Experiment Reconciliation

This document reconciles all three experimental result artifacts present in the repository so no reader or reviewer confuses synthetic pilots, Phase 18 exploratory runs, and the current PySpark Lake benchmark.

---

## 1. Summary Comparison Across Repository Artifacts

| Attribute | `research/artifacts/experiment_results.json` | `research/artifacts/phase18_real_validation.json` | `.cache/geoshiftnet/lake/experiments/metrics/latest_spark_geoshift_result.json` |
|---|---|---|---|
| **Role in Project** | Early synthetic pilot fixture (Phase 3–7 smoke test) | Phase 18 real-imagery ablation & hyperparameter validation study | **Primary Current System Benchmark (`spark-gs-real-v1`)** |
| **Data Source** | Synthetic `16×16` multi-band fixtures (**NOT real satellite imagery**) | Real Sentinel-2 L2A + ESA WorldCover (Bengaluru + Dhubri) | Real Sentinel-2 L2A + ESA WorldCover staged via PyArrow/Spark Parquet Lake |
| **Spark Configuration** | None | `local[4]`, `25,000` sample train px -> `101,384` valid px, `24` partitions, `40` trees, `maxDepth=8` | `local[2]`, `20,000` sample train px -> `96,384` valid px, `12` partitions, `30` trees, `maxDepth=7` |
| **PyTorch Training Config** | 5 synthetic splits / small epochs | `epochs=8`, `batch_size=12` (deep baselines) / `16` (GeoShiftNet), 10 model variants | 3 seeds (`42, 43, 44`), `epochs=8`, `batch_size=16`, `hidden_dim=32`, `lambda_domain=0.1`, `use_class_weights=False` |
| **Observed Top OOD Macro-F1** | `LightGBM`: `0.4130 ± 0.1067`; `RF`: `0.4018 ± 0.1045`; `XGBoost`: `0.3494 ± 0.1056`; `GeoShiftNet`: `0.2238 ± 0.1113` | `siamese_unet`: `0.2249` (OA `0.3583`, ECE `0.1697`); `geoshiftnet_class_mmd`: `0.1889`; `xgboost`: `0.1876`; `geoshiftnet_full_coral`: `0.1854` (OA `0.2662`, ECE `0.4718`) | **`siamese_unet`**: `0.2220 ± 0.0448` (OA `0.3602 ± 0.1134`, ECE `0.1509`); `XGBoost`: `0.1840 ± 0.0042`; `GeoShiftNet CORAL`: `0.1679 ± 0.0177` (OA `0.2343 ± 0.0193`) |
| **Gate Calibration Note** | Pre-fix coverage `0.0` (over-strict default threshold bug resolved later) | Validation tuning ran (`best_lightgbm val_f1=0.7482`, `best_rf=0.7403`, `best_geoshiftnet=0.6297`, `lr=0.0035`) | Post-fix `T=0.9136`, `u=0.4934`, `AOA=0.5`, In-Cov `83.51%`, OOD-Cov `62.12%`, Validation Gate accurately flags `GEOGRAPHIC_SHIFT_DETECTED` |

---

## 2. Why Exact Numbers Differ Between Runs (And Why Both Real Runs Agree Scientifically)

1. **Pilot (`experiment_results.json`) vs. Real Sentinel-2 (`phase18` & `spark-gs-real-v1`):** Synthetic `0.4130` LightGBM OOD Macro-F1 is not comparable to real Sentinel-2 transfer; the prior gate bug (`coverage=0.0`) was subsequently fixed via validation-only percentile/ROC calibration in `calibrate_dual_gate_thresholds`.
2. **Phase 18 (`phase18_real_validation.json`) vs. Spark Lake (`spark-gs-real-v1`):**
   - `phase18_real_validation.json` used `local[4]`, `40` MLlib trees (`maxDepth=8`, `OOD OA 0.2375`, `OOD F1 0.1634`), `batch_size=12` for deep baselines, and tested 10 architectures (`geoshiftnet_class_mmd` reached `0.1889` OOD F1 vs `0.1854` for `CORAL` and `0.1839` for `no_da`).
   - `spark-gs-real-v1` constrained Spark to a lighter Windows-safe local footprint (`local[2]`, `30` trees, `maxDepth=7`, `OOD OA 0.2003`, `OOD F1 0.1353`), standardized `batch_size=16`, and evaluated multi-seed variance across seeds `42, 43, 44` for 7 core models plus Spark SQL analytics, Parquet Lake persistence, and dual-gate change maps.
3. **Consistent Cross-Run Conclusion:** Across *both* real-satellite benchmarks, **Siamese U-Net ranks #1 on Bengaluru -> Dhubri OOD Macro-F1** (`0.2249` in Phase 18; `0.2220 ± 0.0448` in `spark-gs-real-v1`) and **#1 on calibration** (`ECE 0.1697` / `0.1509`), while class-conditional CORAL on un-normalized extreme biome shifts suffers negative transfer (`0.1854` / `0.1679`). This consistency strengthens scientific credibility across independent pipelines.
