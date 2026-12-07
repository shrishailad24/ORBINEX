# ORBINEX — Known Limitations & Honest Engineering Boundaries

**Date:** 2026-12-07

---

## 1. External Infrastructure Blockers
- **MongoDB Atlas Network Access (`BLOCKED` in Current Session):** `cluster0.oz5oh00.mongodb.net` rejects TLS handshakes (`SSL alert number 80`, `HTTP 503`) from the current host egress IP. Customer accounts, saved parcels, observations, and jobs currently persist only in the fail-closed local file store (`.cache/orbinex-data/landwatch-isolated-store.json`) and are clearly labeled `Atlas Offline (Local Store)` / `Local Storage Only`.
- **No `.git` Metadata in Workspace:** `D:\orbinex-render-deploy` is a deployment extract without a `.git` directory; file safety relies on isolated folders and non-destructive writes.

---

## 2. AI Research & Geographic Generalisation Limits
- **Unresolved Bare Soil / Built-Up / Turbid Water Ambiguity in Assam:** While zero-label `Self-ZScore` improved 3-seed Siamese U-Net Dhubri OOD Overall Accuracy (`33.62% -> 56.84%`) and Cropland F1 (`0.5672 -> 0.8455`), `Bare soil / sediment` (`0.0235 F1`) and `Built-up` (`0.0627 F1`) remain severely bottlenecked by turbid Brahmaputra sediment reflectance and tree-canopy occluded village labels in ESA WorldCover.
- **Selective Abstention Under Un-Normalized Domain Shift Fails:** Without input z-score harmonization, `GeoShiftNet V2.1 C8` produced overconfident wrong predictions on Dhubri (`Error Detection AUROC = 0.4740`, worse than random).
- **Hardware Boundaries on Foundation Models:** CPU-only host (`CUDA: False`, `2.25 GB` free on `C:`) prevents local fine-tuning or dense batch inference with large foundation models (`Prithvi-EO-2.0-300M`, `Clay v1.5`).

---

## 3. Operational LandWatch & Big Data Limits
- **LandWatch Visual RGB Screening ≠ Independently Validated Change:** Default automated LandWatch comparisons run visible-band composite proxies (`analyzer.py`) or radar backscatter delta (`±24 DN`), not `6`-band multispectral GeoShiftNet checkpoints. Multi-year comparisons (e.g., Devanahalli `2018-01-14` vs `2026-01-17`) reflect phenological/radiometric differences and stay flagged `INCONCLUSIVE`.
- **10 m Public Resolution Limit:** Parcels near or smaller than single Sentinel-2 pixels (`10 m` GSD, e.g. `100 sq ft`) cannot be analyzed physically and remain blocked as `IMAGE_UNSUITABLE`.
- **Apache Spark Scope:** Executes in `local[2]` single-machine mode via `worker.py` (`sparkStatus: "SUBMITTED"` triggers regional lake indexing asynchronously; not a distributed YARN/EMR cluster or synchronous per-parcel job tracker).
- **Unrelated Repo Modules:** `4` pre-existing non-LandWatch Vitest files (`newsroom.test.ts`, `phase2-alignment.test.ts`, `gee-routes.test.ts`, `oscd-multispectral.test.ts`) and `/api/stats` background telemetry (`HTTP 500`) remain outside this mission's scope.
