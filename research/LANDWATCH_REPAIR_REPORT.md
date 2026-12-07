# LandWatch Complete Repair Report

**Date:** 2026-12-06  
**Baseline Audit:** [LANDWATCH_COMPLETE_AUDIT.md](./LANDWATCH_COMPLETE_AUDIT.md) (`LW-01` through `LW-10`)

---

## 1. Root-Cause Fixes Implemented

| Audit ID | Defect Before Repair | Implemented Fix & File(s) |
|---|---|---|
| **LW-01 / LW-03** | Monitoring reused fixed rolling 90-day lookback; users could not choose `Before` and `After` comparison dates, and re-running with unchanged `latestSceneId` short-circuited to `NO_NEW_IMAGE`. | Added `beforeDate`, `afterDate`, `windowDays`, and `allowCustomDateReanalysis` across [workflow.ts](../src/lib/landwatch/workflow.ts) and [observations/route.ts](../src/app/api/properties/%5Bid%5D/observations/route.ts); STAC adapter searches separate windows around both target dates. |
| **LW-02** | `analyzer.py` ran RGB optical green/red/blue proxies (`VGRR`, `VGBR`, Brightness) blindly on Sentinel-1 SAR amplitude renders. | Added `--sensor-family OPTICAL\|SAR` to [analyzer.py](../src/lib/satellite/analyzer.py) and passed sensor family from [workflow.ts](../src/lib/landwatch/workflow.ts). When `SAR`, `vegetation_loss_pct` & `vegetation_gain_pct` stay `0.0`, mode locks to `"Sentinel-1 SAR Backscatter Amplitude Shift (Optical Indices Disabled)"`, and optical NDVI/NDWI computation is disabled. |
| **LW-04** | LandWatch wrote no change heatmap PNG back into persisted observation records. | [workflow.ts](../src/lib/landwatch/workflow.ts) invokes `--output-heatmap` into `.cache/satellite-aligned/lw_heatmap_*.png`, serves it via `heatmapUrl` alongside `alignedBeforeUrl` / `alignedAfterUrl`, and persists all fields inside `LandWatchObservation` ([types.ts](../src/lib/landwatch/types.ts)). |
| **LW-05 / LW-06 / LW-07 / LW-10** | LandWatch UI exposed dense developer/remote-sensing jargon (`GSD`, `CO-REG RMSE`, STAC internals) with no guided workflow, pre-analysis availability preview, swipe/heatmap viewer, or plain-English takeaways. | Rebuilt [LandWatchModal.tsx](../src/components/geointel/LandWatchModal.tsx) into a clean **5-step guided flow**: (1) Choose Location (place/coord search, map draw, GeoJSON upload + archive confirm), (2) Pick Two Satellite Dates + live STAC scene preview, (3) Choose What to Monitor, (4) Run Land Analysis (with background job status tracking), and (5) View Results (Before/After/Heatmap overlay opacity slider, plain-English `plainSummary`, simple counts, PDF + JSON export, and collapsible Technical Details). |
| **LW-08 / LW-09** | `SatelliteComparePanel` date changes failed to invalidate cached imagery cleanly; Spark execution state needed transparent reporting. | Updated `SatelliteComparePanel.tsx` & `ProfessionalComparisonViewer.tsx` (`AbortController`, 350ms debounce on dates/AOI, `cache: 'no-store'`, keyed `<img>`); LandWatch explicitly surfaces `sparkStatus` & `sparkError` rather than hiding failures. |

---

## 2. Live Verification Evidence (`task-4968` on Devanahalli)

- `POST /api/properties/prop_c3668a1e-586/observations` (`beforeDate="2018-01-15"`, `afterDate="2026-01-15"`, `windowDays=30`, `allowCustomDateReanalysis=true`) settled `jobStatus: "completed"` cleanly.
- Selected real STAC scenes: `S2B_43PGQ_20180114_0_L2A` & `S2C_43PGQ_20260117_0_L2A`.
- Persisted `alignedBeforeUrl`, `alignedAfterUrl`, `heatmapUrl` (`lw_heatmap_c0600cc84c53.png`), `plainSummary`, `changeBreakdown`, and `sparkStatus: "SUBMITTED"`.
- **Atlas Blocker Noted:** Persistence used `ISOLATED_LOCAL_STORE` in this run because MongoDB Atlas (`cluster0.oz5oh00.mongodb.net`) returned TLS Alert `80` (`MONGODB_CONNECTION_FAILED`).
