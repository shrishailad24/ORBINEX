# ORBINEX AI — Project Report

**Project Title:** ORBINEX AI — Global Geospatial Intelligence & Satellite Change Detection Platform  
**Active Workspace:** `C:\Users\shash\Downloads\ORBINEX-feat-satellite-foundation\ORBINEX-feat-satellite-foundation`  
**Date:** 2026-12-03

---

## 1. Abstract
ORBINEX AI is a full-stack geospatial intelligence and satellite monitoring platform built with Next.js 16.5.0, React 19, MapLibre GL 6.7, and Python 3.11 geospatial workers. It unifies live global situational-awareness feeds with an end-to-end satellite workflow: AOI selection, STAC imagery discovery, spatial cropping and contrast enhancement, multi-mode visual comparison, sub-pixel co-registration, change detection, GIS statistics, operational alerting, RBAC governance, and automated PDF intelligence dossier export.

---

## 2. Problem Statement & Objectives
Manual inspection of multi-temporal satellite imagery across large areas of interest (AOIs) is slow, inconsistent across sensors, and fragmented across separate tools. ORBINEX addresses this by combining:
1. Automated retrieval of open-access Copernicus (`Sentinel-2 L2A`, `Sentinel-1 GRD`) and `Landsat` imagery via Element84 STAC alongside commercial VHR metadata/quoting adapters.
2. Synchronized visual inspection (Swipe, Side-by-Side, Overlay/Flicker/Difference) over geospatially cropped 1:1 imagery.
3. Quantitative alignment (`aligner.py`), change analysis (`analyzer.py`), specialist proxy scoring (`specialist_ai.py`), alert rule evaluation, and exportable PDF/GeoJSON intelligence outputs.

---

## 3. Proposed System & Implemented Modules
- **Presentation & GIS Map (`src/app/page.tsx`, `OsirisMap.tsx`, `DrawingToolbar.tsx`):** GPU-rendered MapLibre GL v6 interface with CARTO Dark Matter basemap proxied via `/api/proxy-tiles`, rectangle/polygon AOI drawing, geodesic area calculation, and GeoJSON export.
- **Satellite Comparison & Viewer (`SatelliteComparePanel.tsx`, `ProfessionalComparisonViewer.tsx`):** Date/sensor selection, `viewerAoiBbox` coverage intersection, and synchronized zoom/pan comparison across Swipe, Side-by-Side, and Overlay modes.
- **Python Geospatial Workers (`src/lib/satellite/*.py`):**
  - `processor.py` — AOI cropping, 2%–98% percentile stretch, RGBA alpha nodata masking.
  - `aligner.py` — FFT phase cross-correlation, UTM/WGS84 reprojection, tie-point RMSE scoring.
  - `analyzer.py` — Visible-band RGB proxy change detection (`VGRR`, `VGBR`, Brightness), pixel accounting, gross-vs-net reconciliation, and change heatmap generation.
  - `specialist_ai.py` — Multi-specialist spectral proxy suite and GeoJSON change vectors.
  - `report_generator.py` — Multi-page ReportLab PDF dossier generator with full 64-hex SHA-256 digest and embedded imagery.
- **Operations, Alerts, Analytics & Governance (`src/lib/geointel/operations.ts`, `/api/geointel/ops`, `OperationsCenterModal.tsx`):**
  - Local filesystem storage summary & SHA-256 manifest inspection (Phase 9 adapter).
  - In-memory `PlanetaryEventBus` + SSE stream `/api/satellite/stream` (Phase 10 adapter).
  - Honest model registry tracking local workers vs. blocked `Prithvi-EO-2.0-300M` GPU fine-tuning (Phase 11).
  - Configurable threshold alert rules & JSONL alert history (Phase 13), AOI change analytics (Phase 14), and RBAC (`viewer` / `analyst` / `admin`) + secret-redacted audit logging (Phase 16).

---

## 4. Technologies Used
- **Frontend:** Next.js `16.5.0` (App Router, Turbopack), React `19.2.4`, TypeScript `5`, Tailwind CSS `4`, MapLibre GL `6.7.0`, Framer Motion, Lucide React.
- **Backend / Workers:** Node.js `v24.12.0`, Python `3.11.9`, NumPy, Pillow, SciPy, ReportLab, PyTorch `2.15.0+cpu` (model definition only; GPU training blocked).
- **Testing & Quality:** Vitest `5.0.5`, ESLint `9`, TypeScript `tsc`.

---

## 5. Results & Honest Status Summary
- All core interactive workflows—basemap loading (`/api/proxy-tiles`), STAC comparison (`/api/satellite/compare`), raster cropping (`/api/satellite/process`), co-registration (`/api/satellite/align`), visible-proxy change detection (`/api/satellite/analyse`), specialist AI (`/api/satellite/ai/infer`), operations/alerts/RBAC (`/api/geointel/ops`), and PDF export (`/api/satellite/report` — `424,612` B verified Dhubri 6-page PDF)—were executed live against `http://localhost:3000` and verified `200 OK`.
- Full-project TypeScript check (`npx.cmd tsc --noEmit`) passed with `0` errors; `11/11` targeted satellite/report/dataset/ops test files (`58/58` tests) passed; isolated production standalone build (`NEXT_DIST_DIR=.next-prod-verify npm.cmd run build`) passed (`6.5s`, `74/74` static pages).
- AI-08C foundation model training (`Prithvi-EO-2.0-300M`), distributed HDFS/Kafka/Spark/MongoDB/PostGIS clusters, Google 3D Tiles / GEE integration, and **live Render deployment (`NOT COMPLETED`)** remain **BLOCKED / NOT IMPLEMENTED / PENDING DEPLOY** and are documented honestly.

---

## 6. Conclusion
ORBINEX AI delivers a stable, demonstrable, and verifiable satellite geospatial intelligence platform on `http://localhost:3000`, supported by comprehensive automated tests and transparent architectural boundaries between live local capabilities, demonstration adapters, and blocked cloud-GPU/cluster workstreams.
