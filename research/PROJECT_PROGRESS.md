# ORBINEX + GeoShiftNet Research Progress Tracker

| Phase | Status | Evidence | Blockers |
|---|---|---|---|
| Phase 0 | COMPLETED | `research/PHASE0_REPOSITORY_AUDIT_AND_PLAN.md`; baseline tests & ABI audit verified | Global Python ABI mismatch (`numpy 2.2.6` vs `sklearn 1.3.2`); CPU-only host (`cuda: false`) |
| Phase 1 | COMPLETED | `research/PHASE1_LITERATURE_REVIEW_AND_GAP_ANALYSIS.md`, `RESEARCH_NOVELTY_MATRIX.md`, `RELATED_WORK_REFERENCES.md` | None (literature verified) |
| Phase 2 | IN_PROGRESS | Setting up isolated `.venv-geoshift`, `src/geoshiftnet/data/`, STAC ingestion, splitters, leakage checks | `GEE_PROJECT_ID` unset for live EE calls; real 6-class labels external |
| Phase 3 | NOT_STARTED | Pending Phase 2 completion | Depends on `.venv-geoshift` + Phase 2 splitters |
| Phase 4 | NOT_STARTED | Pending Phase 3 baselines | CPU-only (use smoke/tile configs for fast iteration) |
| Phase 5 | NOT_STARTED | Pending Phase 4 model | Real-world 95% claims gated on real reference labels & GEE |
| Phase 6 | NOT_STARTED | Pending Phase 5 outputs | — |
| Phase 7 | NOT_STARTED | Pending Phase 6 validation engine | — |
| Phase 8 | NOT_STARTED | Pending Phase 7 + UI/API security wiring | Render free tier RAM limit requires worker isolation |
| Phase 9 | NOT_STARTED | Pending Phase 8 integration | Persistent Postgres/S3 & Docker validation |
| Phase 10 | NOT_STARTED | Pending Phase 9 | External labels needed before final empirical claims |
