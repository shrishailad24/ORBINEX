# ORBINEX Intelligence Dossier PDF Specification

**Generators:** [report/route.ts](file:///D:/orbinex-render-deploy/src/app/api/satellite/report/route.ts), [report_generator.py](file:///D:/orbinex-render-deploy/src/lib/satellite/report_generator.py)  
**Engine:** ReportLab PDF (`Two-Pass NumberedCanvas` for dynamic `"Page X of Y"`, PNG/JPEG Pillow normalization)

---

## 1. Evidence-Gated Report Modes (Mandatory Gating)

The backend and frontend (`SatelliteComparePanel.tsx`) enforce strict evidence gating before report assembly:

| `report_mode` | Precondition | Output Behaviour | UI Action |
|---|---|---|---|
| `FULL_INTELLIGENCE_DOSSIER` | Both `beforeObservation` and `afterObservation` pass validation (`hasValidObservation`, valid asset URLs, spatial alignment !== `'UNAVAILABLE'`) | Generates complete multi-page assessment: Executive Summary, AOI Geometry/Subdivision, Before Capture, After Capture, Side-by-Side Comparison + Change Heatmap, Quantitative Metrics Table, Limitations & Cryptographic SHA-256 Digest | `GENERATE FULL INTELLIGENCE REPORT (PDF)` (**Disabled** unless both epochs are verified; returns HTTP `422 REPORT_EVIDENCE_INCOMPLETE` if forced) |
| `SINGLE_OBSERVATION_REPORT` | Only one of Historical (`Before`) or Comparison (`After`) exists | Documents only the verified epoch and explicitly marks temporal change detection unavailable (`metrics_available: false`); never generates fake difference maps | `GENERATE SINGLE-OBSERVATION REPORT (PDF)` |
| `AVAILABILITY_REPORT` | Neither observation passes validation (`NONE` readiness) | Generates **Satellite Observation Availability Report** documenting requested target dates, AOI footprint/coordinates, exact error codes (`NO_SCENES_IN_TEMPORAL_WINDOW`, `CLOUD_THRESHOLD_EXCEEDED`, `COMMERCIAL_CREDENTIALS_MISSING`, etc.), and recovery guidance with **zero invented metrics** | `GENERATE OBSERVATION AVAILABILITY REPORT (PDF)` |

---

## 2. Safeguards Against Misleading Claims
* Distinguishes requested target dates (`target_date`) cleanly from actual sensor acquisition timestamps (`datetime`).
* Discloses visible RGB proxy ratios (`VGRR` / `VGBR` / `Brightness`) vs full multispectral NIR/SWIR indices.
* Never characterizes ESA WorldCover or heuristic coverage indicators as ground-truth accuracy.
* Never embeds unlicensed commercial VHR imagery.
* Computes a 64-character SHA-256 verification digest (`config_sha256`) over canonical AOI, observations, and normalized analysis metadata.
