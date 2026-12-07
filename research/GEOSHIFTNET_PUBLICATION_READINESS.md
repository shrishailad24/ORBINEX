# GeoShiftNet — Final Publication Readiness Assessment

## Readiness Scorecard

| Axis | Status | Verification Evidence |
|---|---|---|
| **Software & Pipeline Integrity** | **PASS** | Live `/api/health` (`200`), `/api/research/spark/health` (`200`), `/api/satellite/compare` (`400` validation & `200` valid AOI), zero duplicate `image_path_or_url` keys in `report/route.ts` |
| **Zero-Leakage ML Protocol** | **PASS** | `fit_channel_stats` train-only; `fit_temperature_scaling`, `GeoApplicabilityEstimator.fit`, and `calibrate_dual_gate_thresholds` val-only; `spatial_leakage_violations: []` |
| **Multi-Seed Reproducibility** | **PASS** | `spark-gs-real-v1` completed 3 seeds (`42, 43, 44`) in `817.7535s` with deterministic tile manifests & SHA-256 scene hashes |
| **Visual Figure Suite (10 Figures)** | **PASS** | `research/GeoShiftNet_Figures/fig1_*.png` .. `fig10_*.png` (`2268×1153` to `3214×1414` px) |
| **IEEE Manuscript Deliverables** | **PASS (upon Step 4 build)** | `GeoShiftNet_References.bib`, `GeoShiftNet_Research_Paper.md`, `GeoShiftNet_Research_Paper.docx`, `GeoShiftNet_Research_Paper.pdf` |
| **Target Venue Suitability** | **IEEE TGRS / JSTARS / IGARSS Workshop** | Framed honestly as a **negative-transfer & OOD selective-calibration empirical characterization + PySpark geospatial system paper**, NOT an accuracy SOTA claim |

## Recommended Disclosure Statements Required in Any Submission
1. **Local Execution Boundary:** Experiments ran on Apache Spark `3.5.5` `local[2]` + PyArrow atomic Parquet on Windows without HDFS/YARN/Kafka or distributed cluster nodes.
2. **Reference Label Boundary:** Evaluation relies on ESA WorldCover 10m v100/v200 (`experimental_reference`), not independent ground survey plots.
3. **Commercial VHR Scope:** Commercial VHR adapters in ORBINEX operate strictly in catalog/preview/quotation isolation (`vhr-safety.ts`).
