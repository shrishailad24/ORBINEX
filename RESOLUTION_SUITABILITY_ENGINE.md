# ORBINEX LandWatch — Resolution-Aware Observability Engine (`src/lib/landwatch/suitability.ts`)

**Core Rule:** Catalog existence is NEVER proof of analytical suitability for property monitoring. Every observation must pass the Resolution-Aware Observability Engine *before* any change-detection or AI job is queued.

---

## 1. Documented Configurable Policy Defaults (`DEFAULT_SUITABILITY_POLICY`)

All thresholds are configurable per request via `policyOverrides` and documented explicitly as operational heuristics rather than universal physical constants:

| Parameter | Default Value | Engineering Rationale |
|---|---:|---|
| `minReliablePixelEquivalents` | `25` px-eq | Approximate `5 × 5` pixel extent so internal parcel pixels exist away from border mixed-pixel bleed. |
| `minConditionalPixelEquivalents` | `9` px-eq | Lower bound (`~3 × 3` px-eq) allowing coarse screening only, with automated structural alerts suppressed. |
| `minReliableWidthInPixels` | `3.0` px | Prevents thin strip parcels from being overwhelmed along their minor axis by adjacency bleed. |
| `minConditionalWidthInPixels` | `1.5` px | Minimum minor-axis width before rejecting elongated/sub-pixel geometry cleanly. |
| `minReliableCoveragePct` | `90%` | Minimum spatial overlap of the scene footprint over the property AOI for full analysis. |
| `minConditionalCoveragePct` | `50%` | Below `50%` intersection or valid pixels -> `INSUFFICIENT_IMAGE_COVERAGE`. |
| `maxReliableCloudPct` | `20%` | Standard optical ceiling for clear parcel comparisons. |
| `maxConditionalCloudPct` | `35%` | Above `35%` cloud cover -> `IMAGE_QUALITY_INADEQUATE`. |
| `maxCoRegistrationRmsePixels` | `0.5` px | Sub-pixel registration error threshold to prevent false structural edges. |
| `minTemporalGapHours` | `24` h | Prevents degenerate same-pass or same-day comparisons from claiming temporal change. |

---

## 2. Mandatory Small-Property Gate Verification (`100 sq ft` / Sentinel-2 `10 m`)

For a `100 sq ft` (`9.29 m²`, `~3.05 m × 3.05 m`) residential parcel evaluated under Sentinel-2 (`10 m` GSD = `100 m²` pixel area):

1. `equivalentPixelCount = 9.29 / 100 = 0.0929` pixels (**less than one-tenth of a single pixel**).
2. Even when grid alignment causes parcel corners to overlap `1–4` Sentinel-2 grid cells (`intersectingPixels >= 1`), `>= 90%` of the measured reflectance in every touching pixel comes from surrounding neighboring properties, streets, or vegetation.
3. Because `equivalentPixelCount (0.0929) < minConditionalPixelEquivalents (9)` and `minorWidthInPixels (0.305) < minConditionalWidthInPixels (1.5)`:
   - `evaluatePropertyObservationSuitability()` deterministically returns **`UNSUITABLE_FOR_PROPERTY_ANALYSIS`**, `canRunChangeDetection: false`, `canEmitAutomatedAlerts: false`, `reliabilityTier: 'NONE'`.
   - `runPropertyMonitoringCheck()` marks the observation **`IMAGE_UNSUITABLE`** and spawns **0** processing jobs and **0** alerts.

---

## 3. All 6 Suitability Outcomes Supported

1. `SUITABLE` — Passes pixel density, minor-axis span, spatial coverage, cloud/quality, temporal gap, and sensor suitability.
2. `CONDITIONALLY_SUITABLE` — Marginal sampling (`9–25` px-eq), moderate cloud (`20–35%`), partial swath (`50–90%`), or `>= 5m` optical/SAR GSD applied to fine structural/roof change types; permits coarse screening only (`canEmitAutomatedAlerts: false`).
3. `UNSUITABLE_FOR_PROPERTY_ANALYSIS` — Sub-pixel or narrow geometry under the sensor GSD (e.g., `100 sq ft` on `10 m` Sentinel-2).
4. `INSUFFICIENT_IMAGE_COVERAGE` — Scene overlaps `< 50%` of property AOI or valid non-nodata pixels `< 50%`.
5. `IMAGE_QUALITY_INADEQUATE` — Cloud cover `> 35%` (optical) or co-registration status `'FAILED'`/`'POOR'` / RMSE `> 0.5 px`.
6. `INSUFFICIENT_TEMPORAL_COVERAGE` — No matching imagery or baseline separation `< 24 h`.
