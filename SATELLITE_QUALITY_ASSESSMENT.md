# ORBINEX Phase 5 — Satellite Quality Assessment & Honest Scoring Report

**Modules:** `src/geoshiftnet/phase5/quality_assessment.py`, `src/lib/satellite/analyzer.py`, `src/lib/satellite/report_generator.py`, `src/lib/landwatch/workflow.ts`

---

## 1. Strict Separation: Measurable Image Metadata vs Heuristic Score

All quality outputs strictly separate verifiable physical measurements from heuristic quality indicators and enforce the exact display label **`Heuristic Input Quality Score`** across Python assessments, LandWatch JSON records (`qualityIndicators.heuristicInputQualityLabel`), and generated PDF dossiers (`report_generator.py` L536).

| Section | Fields Recorded | Interpretation Rule |
|---|---|---|
| **`measured_image_metadata`** | `sensor`, `before_acquisition_date`, `after_acquisition_date`, `temporal_interval_hours`, `native_gsd_m`, `target_gsd_m`, `cloud_cover_pct`, `cloud_shadow_mask_pct`, `valid_pixel_pct`, `spatial_overlap_pct`, `coregistration_rmse_px`, `resampling_history[]`, `processing_software_version` | Objective observable raster, STAC, and co-registration telemetry. |
| **`heuristic_assessment`** | `score_label: "Heuristic Input Quality Score"`, `heuristic_input_quality_score` (`0–98`), `tier` (`HIGH` \| `MODERATE` \| `LOW` \| `INSUFFICIENT`), `is_calibrated_probability: false`, `is_ground_truth_accuracy: false` | Ranks input suitability/completeness only. **Never presented as model accuracy or ground-truth classification confidence.** |
