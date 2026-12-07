# ORBINEX AI — Final Submission & Deployment Checklist

---

## A. Completed & Verified Locally

- [x] **Security & Runtime Upgrade:** `next` & `eslint-config-next` updated to `16.5.0`; CARTO basemap proxy `/api/proxy-tiles` verified `200 OK`.
- [x] **Comparison Viewer & Crop Fit:** `viewerAoiBbox` AOI-swath intersection + dynamic aspect ratio in `SatelliteComparePanel.tsx` & `ProfessionalComparisonViewer.tsx`.
- [x] **End-to-End Satellite Pipeline:** `resolveSatelliteInputToPath` wired across `/api/satellite/{align,analyse,ai/infer,report}`; live `200 OK` verified.
- [x] **Dhubri PDF Pipeline Accuracy:** Hardcoded fake fallback metrics removed (`route.ts`, `SatelliteComparePanel.tsx`), image/heatmap embedding fixed, `VGRR`/`VGBR`/Brightness proxy labels corrected, pixel & gross-vs-net accounting added, real `Sentinel-2`-only provenance + full 64-hex SHA-256 enabled (`ORBINEX-Intelligence-Report-Dhubri_Riverine_Border-VERIFIED.pdf`).
- [x] **Phases 9–16 Operations & Governance Center:** Storage adapter, `PlanetaryEventBus` SSE, honest AI registry, alert rules + JSONL history, analytics UI (`OperationsCenterModal.tsx`), and RBAC (`viewer` `403` / `analyst` `200`) + secret-redacted audit logs.
- [x] **Google Earth 3D & GEE Audit:** Non-destructive architectural audit & setup steps documented in `submission/ORBINEX_GOOGLE_EARTH_GEE_ARCHITECTURE_AUDIT.md`.
- [x] **Quality Gates Verified After Final Edits:**
  - `npx.cmd tsc --noEmit`: `0` errors
  - `npx.cmd eslint` (new/modified TS files): `0` errors, `0` warnings
  - Targeted Vitest (`13/13` files): `63/63` passed (`/api/health` real runtime probe & `/api/entity/expand` fallback included)
  - Full Vitest (`157` files): `149` passed (`1665` tests), `6` failed (`7` tests — documented baseline/sandbox/missing-data), `2` skipped (`27` tests)
  - Isolated production build (`NEXT_DIST_DIR=.next-prod-verify npm.cmd run build`): `6.5s`, `74/74` pages
- [x] **Submission Package Reconciled (`submission/`):** `18` synchronized deliverables audited (`ORBINEX_REPORT_ACCURACY_AUDIT.md`, `ORBINEX_FINAL_VERIFIED_STATUS.md`, etc.).
- [x] **Safe Local Git Staging:** Clean changed/added files synced and committed locally on branch `emergency-render-deploy` in `D:\orbinex-render-deploy` (`feat/satellite-foundation` remote untouched; zero secrets committed).

---

## B. Pending User Actions (Not Executed Automatically)

- [ ] **Push Deployment Branch (User-Initiated):** Push `emergency-render-deploy` (or review diff vs `origin/feat/satellite-foundation` first) from `D:\orbinex-render-deploy`:
  ```powershell
  cd D:\orbinex-render-deploy
  git push -u origin emergency-render-deploy
  ```
- [ ] **Apply Render Blueprint (`render.yaml`):** Connect `Shrishailad24/orbinex` (`emergency-render-deploy`) in Render Dashboard → *New Blueprint* (unified Docker Web Service `orbinex`, health check `/api/health`) and verify live `https://<service>.onrender.com` against `submission/ORBINEX_LIVE_DEPLOYMENT_TEST_REPORT.md`.
- [ ] **Optional Google Earth 3D / GEE Integration:** Follow `submission/ORBINEX_GOOGLE_EARTH_GEE_ARCHITECTURE_AUDIT.md` when ready to provision GCP Map Tiles API + Earth Engine service account credentials.
- [ ] **Blocked AI-08C Foundation Training:** Re-acquire or re-upload `Prithvi_EO_V2_300M.pt` (`1.33 GB`), `154.9 MB` dataset archive, and Step 5Q / Rev 7.1.0 scripts to an authorized Google Colab GPU runtime before resuming Phase 8 training.
