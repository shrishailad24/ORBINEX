# ORBINEX + GeoShiftNet Research Progress Tracker

*(Updated after Phase 18 Real-World Validation & PySpark 3.5.5 Integration)*

| Phase | Status | Evidence | Blockers / Honest Limits |
|---|---|---|---|
| Phase 0–1 (Audit, Literature & Gap Analysis) | **COMPLETED** | `PHASE0_REPOSITORY_AUDIT_AND_PLAN.md`, `PHASE1_LITERATURE_REVIEW_AND_GAP_ANALYSIS.md`, `RECOVERY_AUDIT.md` | — |
| Phase 2 (Isolated `.venv-geoshift` + `pyspark==3.5.5`) | **COMPLETED & VERIFIED** | `.venv-geoshift` (`OpenJDK 17.0.17`, `pyspark 3.5.5`, `torch 2.10.0+cpu`, `geoshiftnet_src.pth`), `requirements-geoshift-lock.txt`, `PHASE2_ENVIRONMENT_REPORT.md` | CPU-only host (`cuda: false`) |
| Phase 3–11 (Core GeoShiftNet Engine & Experiments) | **COMPLETED & VERIFIED** | `src/geoshiftnet/`, `src/geoshiftnet/bigdata/spark_pipeline.py`, `EXPERIMENT_RESULTS.md`, `pytest` `14/14` passed | Synthetic pilot metrics clearly tagged `synthetic_test_fixture` |
| Phase 12–14 (ORBINEX UI, Auth API, Security & Build) | **COMPLETED & VERIFIED** | `src/lib/research/`, `src/app/api/research/`, `GeoShiftResearchModal.tsx`, `tsc`/`eslint`/`build` 0 errors, `20/20` Research+GEE Vitest | Durable Postgres/S3 & Linux Docker worker pending deployment |
| Phase 15–17 (Paper, Model Card, Handover) | **COMPLETED (PRELIMINARY SCOPE)** | `MODEL_CARD.md`, `DATASET_CATALOG.md`, `REPRODUCIBILITY.md`, `RESEARCH_PAPER.md`, `FINAL_TECHNICAL_REPORT.md` | — |
| **Phase 18 (PySpark + Real Sentinel-2 L2A & ESA WorldCover Validation)** | **COMPLETED — VERDICT: PROMISING, REQUIRES FURTHER VALIDATION** | `PHASE18_REAL_WORLD_VALIDATION.md`, `research/artifacts/phase18_real_validation.json`, `test_phase18_pyspark_and_real.py` | Zero-target Bengaluru->Dhubri transfer `0.1889 F1` vs `Siamese U-Net 0.2249`; ESA WorldCover is `experimental_reference`, not field survey; Gate 1 entropy needs OOD calibration |
| **Phase A–O (Full Apache Spark 3.5.5 + Parquet Lake + ORBINEX UI Integration)** | **COMPLETED & VERIFIED LOCALLY** | `src/geoshiftnet/bigdata/`, `src/app/api/research/{spark,geoshift}/`, `SPARK_ARCHITECTURE.md`, `SPARK_BENCHMARK_RESULTS.md`, `SPARK_PERFORMANCE_REPORT.md`, `SPARK_INTEGRATION_REPORT.md`, `spark-gs-real-v1`, `16/16` pytest | CPU-only Spark `local[2]`; Windows uses atomic PyArrow Parquet (`hadoop_winutils_present=false`, no HDFS); Dhubri OOD validation gate honestly reports `GEOGRAPHIC_SHIFT_DETECTED` |
