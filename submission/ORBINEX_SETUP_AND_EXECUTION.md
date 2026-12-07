# ORBINEX AI — Setup and Execution Guide

**Active Workspace:** `C:\Users\shash\Downloads\ORBINEX-feat-satellite-foundation\ORBINEX-feat-satellite-foundation`

---

## 1. Prerequisites (Verified on Current Host)

- **Node.js:** `v24.12.0` (with `npm.cmd`)
- **Python:** `3.11.9` with `numpy`, `pillow`, `scipy`, `reportlab`, `torch` (`2.15.0+cpu`)
- **Network Access:** Required for live STAC imagery discovery (Element84), CARTO basemap proxy (`/api/proxy-tiles`), USGS/OpenSky/GDELT feeds.

---

## 2. Environment Configuration

Copy `.env.example` to `.env` if you want optional API keys. All core satellite, map, seismic, and operations features run **without paid API keys** using open/keyless endpoints:

- `SCANNER_URL` / `SCANNER_KEY` — Optional external RECON scanner backend (disabled -> `503` if unset).
- `CLOUDFLARE_API_TOKEN` — Optional Cloudflare Radar layers.
- `OPENSKY_CLIENT_ID` / `OPENSKY_CLIENT_SECRET`, `FIRMS_API_KEY`, `N2YO_API_KEY`, `AIS_API_KEY` — Optional rate-limit upgrades.

---

## 3. Installation & Startup

From the active workspace root:

```powershell
# 1. Install Node.js dependencies (if node_modules is absent)
npm.cmd install

# 2. Prepare MapLibre self-hosted worker files (also runs automatically via predev)
node tools/prepare-map-worker.mjs

# 3. Start the Next.js 16.5.0 (Turbopack) development server
npm.cmd run dev
```

On Windows PowerShell where script execution policy blocks `npm.ps1`, invoke `npm.cmd` and `npx.cmd`.

---

## 4. Accessing the Application

- **Main Dashboard:** http://localhost:3000
- **Documentation Page:** http://localhost:3000/docs
- **Health Endpoint:** http://localhost:3000/api/health
- **Operations & Governance Endpoint:** http://localhost:3000/api/geointel/ops

---

## 5. Verification Commands

```powershell
# TypeScript type-check
npx.cmd tsc --noEmit

# Unit tests (Vitest)
npm.cmd test

# Targeted satellite, report, dataset & Phase 9-16 ops suite
npx.cmd vitest run src/lib/geointel/operations.test.ts src/lib/satellite/phase3-ai.test.ts src/lib/satellite/phase4-streaming.test.ts src/lib/satellite/phase5-validation.test.ts src/lib/satellite/phase6-comparison.test.ts src/lib/satellite/phase1-audit.test.ts src/lib/satellite/satellite-integrity.test.ts src/lib/satellite/report.test.ts src/app/api/satellite/report/report-call.test.ts src/lib/datasets/datasets.test.ts src/app/api/proxy-tiles/route.test.ts
```

---

## 6. Known Local Environment Notes

- **Production build (`npm.cmd run build`) on sandboxed Windows:** Turbopack loader child processes may hit `connect EACCES 127.0.0.1:<port>` under restricted loopback environments. Running `npm.cmd run dev` works without loopback errors.
- **Full-repo `npm.cmd run lint`:** Running `eslint` unscoped without ignoring `public/vendor/` / `intel/node_modules/` / `runs/` can exceed default Node heap memory; run `npx.cmd eslint <target-files>` on source files instead.
