# ORBINEX AI — System Architecture

**Platform:** ORBINEX — Global Geospatial Intelligence & Satellite Change Detection Platform  
**Active Workspace:** `ORBINEX-feat-satellite-foundation`  
**Runtime Stack:** Next.js 16.5.0 (App Router, Turbopack), React 19, TypeScript 5, MapLibre GL 6.7, Python 3.11.9  

---

## 1. High-Level Layered Architecture

```mermaid
flowchart TD
    subgraph UI["Presentation Tier (React 19 + MapLibre GL 6.7 WebGL)"]
        Map["OsirisMap.tsx (3D Globe / 2D GPU Layers)"]
        Compare["SatelliteComparePanel.tsx"]
        Viewer["ProfessionalComparisonViewer.tsx (Swipe / Side-by-Side / Overlay)"]
        Draw["DrawingToolbar.tsx (AOI Rectangle / Polygon + GeoJSON Export)"]
        Catalog["DatasetCatalogueModal.tsx"]
        Ops["OperationsCenterModal.tsx (Phases 9-16 Analytics, Alerts, Audit)"]
        Alerts["LiveAlerts.tsx & GlobalAssistantBar.tsx"]
    end

    subgraph API["Application & API Gateway (Next.js 16.5.0 App Router)"]
        Proxy["/api/proxy-tiles (CARTO Basemap Proxy)"]
        SatAPI["/api/satellite/* (search, compare, process, align, analyse, ai/infer, report, stream)"]
        DataAPI["/api/datasets/* (catalog, discover, acquire, manifest)"]
        OpsAPI["/api/geointel/ops (Analytics, Alert Rules, RBAC, Audit Log)"]
        Health["/api/health & /api/stats"]
        IntelAPI["OSINT, Flights, CCTV, Earthquakes, Fires, Weather, GDELT, OI"]
    end

    subgraph Workers["Python 3.11 Geospatial & AI Workers (Local CPU)"]
        Proc["processor.py (AOI Crop, 2-98% Stretch, RGBA Nodata Mask)"]
        Align["aligner.py (FFT Phase Correlation, UTM/WGS84, Tie-Point RMSE)"]
        Anal["analyzer.py (Visible RGB VGRR/VGBR/Bri Proxy Delta & Heatmap PNG)"]
        Spec["specialist_ai.py (Spectral Forest/Building/Water/Land Proxies)"]
        PDF["report_generator.py (ReportLab Multi-Page PDF Dossier)"]
    end

    subgraph LocalAdapters["Local Storage, Event & Governance Adapters (.cache/)"]
        Store[".cache/orbinex-data/manifest.json & .cache/satellite-*"]
        Bus["PlanetaryEventBus (In-Memory Ring Buffer + SSE)"]
        AlertStore[".cache/orbinex-data/alert-rules.json & alerts.jsonl"]
        AuditStore[".cache/orbinex-data/audit.jsonl"]
    end

    subgraph External["External Open Data Sources (Live Keyless APIs)"]
        STAC["Element84 Earth Search STAC (Sentinel-2 L2A, Sentinel-1 GRD, Landsat)"]
        S3["AWS S3 Open COGs & NASA GIBS"]
        LiveFeeds["OpenSky, USGS, NASA FIRMS/EONET, Public CCTV, CARTO"]
    end

    UI --> API
    SatAPI --> Workers
    SatAPI --> External
    DataAPI --> Store
    OpsAPI --> LocalAdapters
    SatAPI --> Bus
    Proxy --> LiveFeeds
```

---

## 2. Satellite Change Intelligence & GIS Data Flow

```mermaid
sequenceDiagram
    actor Analyst
    participant Panel as SatelliteComparePanel
    participant CompareAPI as /api/satellite/compare
    participant ProcessAPI as /api/satellite/process
    participant Resolver as resolveSatelliteInputToPath
    participant Workers as Python Workers (aligner / analyzer / specialist_ai)
    participant Ops as /api/geointel/ops + PlanetaryEventBus

    Analyst->>Panel: Select Location / Draw AOI + Dates
    Panel->>CompareAPI: Query Sentinel-2 / Sentinel-1 / Landsat scenes
    CompareAPI-->>Panel: Matched BEFORE & AFTER scenes + bboxes
    Panel->>Panel: Compute viewerAoiBbox (AOI ∩ Scene Coverage)
    Panel->>ProcessAPI: Request cropped, stretched RGBA PNGs
    ProcessAPI-->>Panel: 1:1 aligned BEFORE & AFTER PNGs
    Analyst->>Panel: Run Co-Registration / Change Detection / Specialist AI
    Panel->>Workers: POST /api/satellite/{align,analyse,ai/infer}
    Workers->>Resolver: Resolve /api/satellite/process URL to cached PNG path
    Workers-->>Panel: RMSE metrics, heatmap, metrics, GeoJSON vectors
    Panel->>Ops: Evaluate alert rules & publish event to PlanetaryEventBus
    Analyst->>Panel: Export Multi-Page PDF Dossier (/api/satellite/report)
```

---

## 3. AI-08C Foundation Model Workflow vs. Local Operations

- **Operational Local Pipeline:** Uses `processor.py`, `aligner.py`, `analyzer.py`, `specialist_ai.py`, and `report_generator.py` on local CPU (`Python 3.11.9`, `Pillow`, `NumPy`, `SciPy`, `ReportLab`).
- **AI-08C Foundation Training Pipeline (Currently `BLOCKED`):** Defined structurally in `src/lib/satellite/prithvi_cloud/prithvi_model.py` (`Prithvi-EO-2.0-300M` + `Change-UperNet`) and `ORBINEX_Prithvi_Cloud_Training_Colab.ipynb`, targeting Google Colab T4 GPU. Execution is blocked locally because the `1.33 GB` checkpoint, `154.9 MB` dataset archive, `step5q_runtime_preflight.py`, Revision 7.1.0 harness, and CUDA GPU (`torch 2.15.0+cpu`, `cuda: False`) are absent.

---

## 4. Infrastructure Adapter Boundaries (Phases 9–16)

| Subsystem | Architecture Target | Active Implementation in Workspace | Limitation |
|---|---|---|---|
| **Storage (Phase 9)** | Distributed HDFS / Object Lakehouse | Local filesystem & SHA-256 manifest under `.cache/orbinex-data/`, `.cache/satellite-processed/`, `.cache/satellite-aligned/` | `hdfs`, `mongod`, `psql` not installed locally (`distributedClusterAvailable: false`) |
| **Streaming (Phase 10)** | Apache Kafka + Spark Structured Streaming | In-memory `PlanetaryEventBus` ring buffer (`1000` events) + SSE endpoint `/api/satellite/stream` | `kafka-topics`, `spark-submit` not installed locally (`kafkaAvailable: false`, `sparkAvailable: false`) |
| **Alerts & Governance (Phases 13 & 16)** | Policy-enforced alerting & audit trail | `src/lib/geointel/operations.ts` + `/api/geointel/ops` with RBAC (`viewer` < `analyst` < `admin`), secret redaction, JSONL audit log | Header-based demo RBAC (`x-orbinex-role`); no external IdP/SSO wired |
