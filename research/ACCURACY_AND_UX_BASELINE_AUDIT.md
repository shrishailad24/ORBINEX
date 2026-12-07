# ORBINEX Phase 0 — Accuracy, LandWatch & System Baseline Audit

**Audit Date:** 2026-12-07  
**Repository Path:** `D:\orbinex-render-deploy` (`Next.js 16.5.0`, `React 19.2.4`, `TypeScript 5`, `.venv-geoshift` Python `3.11.9`)  
**Git Metadata Check:** Running `git status --short` returned `fatal: this operation must be run in a work tree` (workspace is a packaged snapshot without `.git` history). Therefore, all existing checkpoints, datasets, and experiment directories must be preserved strictly by isolated directories and non-destructive edits.

---

## 1. Hardware & Storage Constraints

- **Compute:** CPU-only (`CUDA: False`, `12` logical CPU threads, no GPU).
- **Disk Free Space:** `C:` `2.25 GB` free, `D:` `96.34 GB` free (`TORCH_HOME` and `.cache/` reside on `D:`).
- **Training Safety Boundary:** Large ViT foundation retraining (`Prithvi-EO-2.0-300M` `1.33 GB`, `Clay v1.5` `5.16 GB`) or multi-day GPU pretraining cannot run cleanly on this CPU node without user approval / dedicated GPU hardware. Lightweight CPU experiments (unsupervised test-time AdaBN, entropy minimization/calibration, spectral index invariance, frozen linear/ridge/CORAL heads) are feasible cleanly within minutes.

---

## 2. Inventory of Existing Models, Checkpoints & Datasets

| Asset Category | Verified Inventory | Location |
|---|---|---|
| **PyTorch Checkpoints** | **`63`** preserved `.pt` files (`v1`, `multimodal`, `v2_95_mission`, `v2_continuation`) | `.cache/geoshiftnet/lake/models/checkpoints/` |
| **ONNX Runtime Weights** | **`1`** preserved `.onnx` artifact | `public/` |
| **Pretrained TorchGeo Weights** | **`4`** cached weights (`resnet18_sentinel2_rgb_moco`, `resnet18_sentinel2_all_moco`, `resnet50_sentinel2_rgb_seco`, `resnet50_sentinel1_all_moco`) | `.cache/torch/hub/checkpoints/` |
| **Domain-Shift Core Dataset** | `phase18_real`: `bengaluru_urban_mix_2021.npz`, `bengaluru_periurban_2021.npz`, `dhubri_brahmaputra_2020.npz`, `dhubri_brahmaputra_2021.npz` (6-band Sentinel-2 L2A `32x32` tiles, ESA WorldCover reference labels) | `.cache/geoshiftnet/phase18_real/` |
| **Multi-Modal Benchmark Datasets** | `oscd` (`oscd_change_chips.npz` + Parquets), `sen12ms` (`sen12mscr_sar_opt_samples.npz`), `levir_cd`, `bigearthnet`, `spacenet`, `xview2` | `.cache/orbinex-multimodal/ai_benchmark/` |
| **Preserved Experiment Logs** | `phase0_audit`, `v2_95_mission`, `v2_continuation`, `dhubri_v2_audit`, `phase5_benchmark_results.json`, `phase6_benchmark_results.json` | `.cache/geoshiftnet/lake/experiments/` |

---

## 3. Baseline Model Performance (`phase6_benchmark_results.json`, Frozen Splits)

### A. Phase 18 Real 6-Class Land Cover (`Bengaluru in_test` 16 tiles vs `Dhubri 2021` 64 OOD tiles)

| Baseline Model | Bengaluru `OA` | Bengaluru `F1` | Bengaluru `mIoU` | Bengaluru `ECE` | Dhubri OOD `OA` | Dhubri OOD `F1` | Dhubri OOD `mIoU` | Dhubri OOD `ECE` |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **GeoShiftNet V2.1 (MultiSeed AdaBN C8 RadJitter)** | **76.09%** | 59.02% | 47.30% | 0.0996 | **36.35%** | **23.14%** | **15.16%** | **0.1221** |
| **Siamese U-Net Baseline (ep12)** | 73.86% | 57.27% | 45.92% | 0.0704 | 34.00% | 22.14% | 14.09% | 0.1734 |
| **GeoShiftNet V2.1 (C10 SoftAdaBN)** | **76.75%** | 58.71% | — | 0.0914 | 33.97% | 21.72% | — | 0.2095 |
| **TorchGeo ResNet18 (S2_ALL_MOCO) + Train Linear** | 73.32% | **60.67%** | **47.44%** | **0.0247** | 25.08% | 20.76% | — | 0.4753 |
| **TorchGeo ResNet18 (S2_RGB_MOCO) + Train Linear** | 66.39% | 48.54% | — | 0.0169 | 31.28% | 18.57% | — | 0.3047 |
| **TorchGeo ResNet50 (S2_RGB_SECO) + Train Linear** | 67.56% | 45.62% | — | 0.1369 | 29.37% | 17.84% | — | 0.5463 |
| **GeoShiftNet (Phase 18 CORAL Baseline)** | — | — | — | — | 21.74% | 15.16% | — | 0.5164 |

### B. Binary Urban Change Detection (`OSCD` 19 Held-Out Cities @ 256×256)

| Baseline Model | F1 | IoU | OA | ECE | Notes |
|---|---:|---:|---:|---:|---|
| **TorchGeo ResNet50 (S2_RGB_SECO) + Linear Head** | **0.1199** | **0.0637** | 89.03% | 0.0954 | Requires supervised OSCD-Train probe. |
| **GeoShiftMultiTaskNet (Strategy B OSCD)** | 0.1056 | 0.0557 | 82.64% | 0.1188 | Supervised 6-band multi-task checkpoint. |
| **GeoShiftNet V2 (s2_6ch stem)** | 0.0660 | 0.0341 | 94.27% | **0.0189** | Conservative precision (`0.3291`), low recall (`0.0367`). |

---

## 4. Which Model LandWatch Actually Runs (Key Distinction)

- **LandWatch Production/Demo Monitoring (`src/lib/landwatch/workflow.ts`):** Calls **`src/lib/satellite/analyzer.py`** on aligned Sentinel-2 RGB preview renders (`--sensor-family OPTICAL`) or Sentinel-1 SAR amplitude renders (`--sensor-family SAR`) paired via `src/lib/satellite/alignment.ts` (`aligner.py`).
- **Why GeoShiftNet V2.1 Does NOT Run Directly on LandWatch Previews (`src/lib/landwatch/ai-boundary.ts`):** `GeoShiftNet V2.1` requires `6` calibrated L2A multispectral surface reflectance channels (`[B02, B03, B04, B08, B11, B12]`), so `resolveVerifiedModelAndCheckBands()` strictly rejects applying it to 3-band RGB composites.
- **Root Causes of Dhubri (`36.35%`) OOD Drop (`diagnose_shift_v2.py`):**
  1. **Severe Class-Prior Shift:** `Water` rises `10.8x` (`2.165% -> 23.280%`) while `Built-up` drops `25.6x` (`35.463% -> 1.384%`).
  2. **Turbid River Spectral Shift (`NDBI > 0`):** Brahmaputra silty river water exhibits higher Red/SWIR brightness (`NDBI = +0.1856` mean), causing optical built-up classifiers trained on clear Bengaluru tanks (`B04 = 0.0083` vs Dhubri `0.0872`) to misclassify turbid river water as `Built-up`.
  3. **`11 / 12` Spectral Features Have `PSI > 0.25`** (`B08 PSI = 1.6076`), plus noisy coarse ESA WorldCover built-up labels under riverine tree canopy (`NDVI = 0.8370`).

---

## 5. Current System, UX, MongoDB & Spark Baseline

- **LandWatch UX Baseline:** Working 5-step modal in `src/components/geointel/LandWatchModal.tsx`, though missing a clean project home dashboard summary (`Recent Analyses`, `Data Availability`, `Processing Status`), 7 distinct user-friendly change categories, recommended clear-pair date helpers, 3 clear result states (`CONFIRMED` / `PRELIMINARY` / `INCONCLUSIVE`), plain-English tooltip definitions for terms (`Selected Area`, `Image Alignment`, etc.), and explicit Spark lifecycle stages (`Waiting` -> `Submitted` -> `Processing` -> `Completed` -> `Failed`).
- **MongoDB Atlas Baseline:** Currently **`BLOCKED`** (`HTTP 503` TLS Alert `80` from host IP to `cluster0.oz5oh00.mongodb.net`), running cleanly on isolated fallback store (`ISOLATED_LOCAL_STORE`).
- **Spark Integration Baseline:** PySpark `3.5.5` (`local[2]`) works reliably via `worker.py --action spark_ingest` (`4` scenes, `256` tiles), while LandWatch currently dispatches it fire-and-forget (`SUBMITTED`) without polling worker completion status.
