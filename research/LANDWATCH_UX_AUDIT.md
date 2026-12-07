# ORBINEX LandWatch — UX & Plain-Language Audit (Phase 3 Baseline -> Upgrade Plan)

**Audit Date:** 2026-12-07  
**Component Audited:** [LandWatchModal.tsx](../src/components/geointel/LandWatchModal.tsx)

---

## 1. Strengths Verified in Current Baseline
- Clean authentication boundary with zero leaked secrets and an explicit `Atlas Offline (Local Store)` storage badge.
- Working 5-step logical progression (Location search/GeoJSON -> Paired Dates + Availability check -> Monitoring Goal -> Run Check -> Before/After/Heatmap Results + PDF/JSON export).
- Honest resolution suitability gate (`100 sq ft` / `10m` block) and `INCONCLUSIVE` quality disclosure.

---

## 2. Usability & Plain-English Gaps Found

| ID | UX Gap for First-Time Users | Planned Upgrade (Priority 1) |
|---|---|---|
| **UX-01** | No post-login **Dashboard Overview Strip** summarizing Saved Areas, Recent Analyses, Satellite Data Availability, Processing Status, Alerts, and Help/Tutorial at a glance. | Add a compact 5-tile Dashboard Overview Strip above the workspace with `Start New Monitoring` CTA, Alerts badge, Storage indicator (Local vs Atlas), and expandable Help guide. |
| **UX-02** | Step 2 forces users to guess good date pairs manually; no one-click recommended seasonal pair presets. | Add **"Last 12 Months (Same Season)"**, **"6-Month Comparison"**, and **"Devanahalli Demo (2018 -> 2026)"** preset buttons with automatic preview clearing. |
| **UX-03** | Step 3 currently offers 4 categories; master spec expects clear plain-English choices for **Vegetation**, **Water Bodies**, **Urban Expansion**, **Construction**, **Flood Impact**, **Land Clearing**, and **General Monitoring**. | Add 7 clear categories mapped safely onto existing `IntendedChangeType` / sensor policies (`vegetation_shift`, `water_inundation`, `structural_boundary`, `earthwork_clearing`, `general_land_cover`) with plain one-sentence explanations and optical-only guards for Sentinel-1 SAR. |
| **UX-04** | Step 4 lacks a clear **Pre-Run Review Summary** card & expected runtime note, and Spark status looks cryptic (`SUBMITTED`) without showing `Waiting / Submitted / Processing / Completed / Failed`. | Add a Step 4 Pre-Run Review box (Selected Area, Date Pair, Goal, Image Readiness, Measured CPU runtime ~25–60s) + explicit 5-stage Spark pipeline indicator. |
| **UX-05** | Step 5 mixes internal lifecycle names instead of clearly showing **`CONFIRMED` / `PRELIMINARY` / `INCONCLUSIVE`** + answers to the 6 core user questions (*What changed? Where? How much area? Evidence? Reliability? Limitations?*). | Add explicit 3-state Result Classification badge + structured 6-question Plain-English Summary card + accessible tooltips defining *Selected Area*, *Image Alignment*, *Confidence Calibration*, and *New/Unseen Region* while moving technical jargon into `Advanced Details`. |
