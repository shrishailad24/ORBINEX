# ORBINEX — Global LandWatch Report & Reliability Audit

**Audited Code Paths:** [global-evidence.ts](file:///D:/orbinex-render-deploy/src/lib/landwatch/global-evidence.ts), [evidence_engine.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/evidence_engine.py), [route.ts](file:///D:/orbinex-render-deploy/src/app/api/properties/%5Bid%5D/report/route.ts), [route.ts](file:///D:/orbinex-render-deploy/src/app/api/properties/%5Bid%5D/feedback/route.ts), [LandWatchModal.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/LandWatchModal.tsx)

---

## 1. Epistemic & Scientific Separation Audit

Every upgraded LandWatch JSON dossier (`GET /api/properties/[id]/report`) and global Python evidence bundle (`evaluate_global_evidence_bundle`) enforces explicit ontological separation:

- **`OBSERVED`:** Sensor name, native resolution (`gsd_m`), acquisition timestamps, valid overlap %, cloud/shadow mask %, co-registration RMSE, measured vegetation/water band summaries (`NDVI`, `EVI`, `SAR VV` cross-checks where supplied).
- **`PREDICTED`:** Model name, checkpoint/version provenance, channel compatibility confirmation, and lifecycle status.
- **`REFERENCE`:** Strictly separated external map comparison (`ESA WorldCover 10m` agreement ratio or explicit `UNAVAILABLE` notice when field survey reference data is absent — never falsely reported as verified ground truth).
- **`ESTIMATED`:** Worldwide WGS84 geodesic polygon & changed area (`km²` via `pyproj.Geod` in Python and spherical-excess WGS84 formula in TypeScript), per-category change breakdown (`vegetation_loss_km2`, `water_expansion_km2`, `impervious_increase_km2`, `burn_scar_km2`).
- **`UNCERTAIN`:** Mean prediction entropy, top-probability score (`confidenceScoreNotAccuracy`), abstention rate %, multi-model TV disagreement, spectral OOD z-score, and blocked capability explanations (`e.g., building_footprint_extraction UNSUPPORTED at 10 m`).

---

## 2. Separated Evidence Scorecard & Reliability Decision States

LandWatch intentionally **refuses to combine** Image Quality, Alignment, Confidence, Temporal Consistency, and Reference Validation into one single misleading percentage score. Instead it outputs:

- **`VALIDATED`:** Image quality `GOOD`, alignment `GOOD`, `>= 3` measured dates confirm persistence (`CONFIRMED_PERSISTENT`), and independent reference validation agrees (`MATCHED`).
- **`PRELIMINARY`:** Passes quality & alignment gates, but lacks `>= 3`-date persistence confirmation or independent reference sampling.
- **`INCONCLUSIVE`:** Triggered automatically on multi-sensor disagreement (`Optical vs SAR`), high spectral OOD uncertainty, high ensemble disagreement, long unverified baseline spans, or missing co-registration confidence.
- **`REJECTED`:** Fails `valid_overlap_pct >= 25%`, co-registration RMSE `<= 1.5 px`, required band compatibility, or sub-pixel resolution suitability.

---

## 3. Human-in-the-Loop Feedback Quarantine

`/api/properties/[id]/feedback` persists authenticated reviewer verdicts (`correct_detection | false_positive | missed_change | wrong_category | uncertain`) with `quarantineForTrainingReview: true` and `excludeFromHoldoutBenchmarks: true`, ensuring field/user feedback never silently leaks into held-out geographic test sets.
