# ORBINEX AI — Render Deployment Guide

**Deployment Target:** Render (Single Unified Docker Web Service via `render.yaml`)  
**Deployment Status:** `LIVE RENDER DEPLOYMENT: NOT COMPLETED (ISOLATED BUILD VERIFIED — DEPLOY PENDING)`

---

## 1. Architecture Decision: Single Unified Web Service

ORBINEX integrates its React 19 frontend, 100+ Next.js App Router API routes, and Python 3.11 geospatial workers (`processor.py`, `aligner.py`, `analyzer.py`, `specialist_ai.py`, `report_generator.py`) inside one Next.js standalone runtime. No external database is required (feeds are stateless/SWR, and local `.cache/` files are ephemeral unless a Render Persistent Disk is mounted at `/app/.cache`).

Therefore, [render.yaml](file:///c:/Users/shash/Downloads/ORBINEX-feat-satellite-foundation/ORBINEX-feat-satellite-foundation/render.yaml) deploys **one unified Web Service (`orbinex`)**:

- **Service Name:** `orbinex`
- **Type / Runtime:** `web` / `docker`
- **Dockerfile / Context:** `./Dockerfile` / `.`
- **Plan:** `free`
- **Build Inside Docker:** `npm ci` → `npm run build` (`next build` standalone) + Alpine Python 3 (`py3-numpy`, `py3-pillow`, `py3-scipy`, `py3-reportlab`)
- **Start Command:** `node server.js`
- **Health Check Path:** `/api/health`
- **Optional Sidecar (`INTEL_URL`):** Only `/api/entity/expand` uses the optional `intel/` Express service (`INTEL_URL`, `sync: false`); all satellite, map, AI, operations, alert, and PDF workflows run inside `orbinex` itself.

---

## 2. Safe Git & Render Deployment Steps

Because the active workspace was extracted from a ZIP (no `.git` metadata), follow these safe steps without overwriting or force-pushing existing history:

### Option A: Push to a New Deployment Branch on GitHub
```powershell
cd C:\Users\shash\Downloads\ORBINEX-feat-satellite-foundation\ORBINEX-feat-satellite-foundation
git init
git checkout -b render-submission
git add .
git commit -m "Prepare ORBINEX unified Render deployment and Phase 9-16 operations"
git remote add origin https://github.com/Shrishailad24/orbinex.git
git push -u origin render-submission
```
*(Or push to a new GitHub repository if you prefer not to add a branch to `Shrishailad24/orbinex`.)*

### Option B: Deploy on Render
1. In the Render Dashboard:
   - **If using Blueprint:** Click **New + → Blueprint**, connect your GitHub repository/branch (`render-submission`), and apply `render.yaml`.
   - **If already on "New Web Service":** Select **Docker** runtime, branch `render-submission`, Dockerfile path `./Dockerfile`, Health Check Path `/api/health`, Plan `Free`, and add `NODE_ENV=production`, `HOSTNAME=0.0.0.0`, `PORT=3000`, `NODE_OPTIONS=--dns-result-order=ipv4first`.
2. Wait for Render to finish building and report `Live`.
3. Verify the live URL (`https://<service>.onrender.com`) using the checklist in [ORBINEX_LIVE_DEPLOYMENT_TEST_REPORT.md](file:///c:/Users/shash/Downloads/ORBINEX-feat-satellite-foundation/ORBINEX-feat-satellite-foundation/submission/ORBINEX_LIVE_DEPLOYMENT_TEST_REPORT.md).
