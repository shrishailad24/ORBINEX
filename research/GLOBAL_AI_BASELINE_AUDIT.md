# ORBINEX — Global AI Baseline Audit (Phase 0)

**Repository:** `D:\orbinex-render-deploy`  
**Git Branch / HEAD:** `emergency-render-deploy` at `5f71da9` (`docs(geoshiftnet): complete Phase 0-1 audit & gap analysis and fix AnimatePresence key`)  
**Audit Policy:** Strictly read-only inspection. Zero existing source files, datasets, checkpoints, MongoDB collections, or earlier reports were altered or overwritten.

---

## 1. Existing Scientific & Production Architecture Summary

- **Frontend (`Next.js 16.5.0`, React 19, TypeScript):** Primary spatial canvas in [page.tsx](file:///D:/orbinex-render-deploy/src/app/page.tsx) (`OsirisMap.tsx` MapLibre GL + `Cesium3DViewer.tsx` 3D), LandWatch 5-step modal ([LandWatchModal.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/LandWatchModal.tsx)) with isolated Firebase + local login ([LandWatchLoginPortal.tsx](file:///D:/orbinex-render-deploy/src/components/geointel/LandWatchLoginPortal.tsx)), Research modal, and Operations Center.
- **Authentication & Security:**
  - Global ORBINEX endpoints use HMAC-SHA256 tokens ([auth.ts](file:///D:/orbinex-render-deploy/src/lib/gee/auth.ts)) verified against `ORBINEX_AUTH_SECRET`.
  - LandWatch supports isolated Firebase Auth (Google + Email/Password via [firebase-admin.ts](file:///D:/orbinex-render-deploy/src/lib/landwatch/firebase-admin.ts)) plus offline local scrypt accounts ([auth.ts](file:///D:/orbinex-render-deploy/src/lib/landwatch/auth.ts)) with tenant ownership isolation.
- **Database & Storage:** MongoDB Atlas (`MONGODB_URI` configured in `.env.local`, database `orbinex_dev`) currently fails TLS handshake (`SSL alert number 80` on `cluster0.oz5oh00.mongodb.net`), so LandWatch and API stores operate on atomic `ISOLATED_LOCAL_STORE` JSON fallback (`withStoreLock`).
- **Apache Spark (`PySpark 3.5.5`):** Runs in **`local[2]`** development mode via [spark_config.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/bigdata/spark_config.py) with PyArrow Parquet lake tables under `.cache/geoshiftnet/lake/`. No distributed cluster is active or claimed.

---

## 2. Current LandWatch Workflow & Models Used

1. **Live Web Report Pipeline ([analyzer.py](file:///D:/orbinex-render-deploy/src/lib/satellite/analyzer.py) + [report_generator.py](file:///D:/orbinex-render-deploy/src/lib/satellite/report_generator.py)):**
   - Currently compares rendered before/after optical imagery using **visible RGB spectral proxy ratios** (`Visible Green-Red Ratio` and `Visible Green-Blue Ratio`, plus brightness delta) and masks invalid black/saturated pixels (`valid_overlap_pct < 25.0` triggers insufficient coverage warning).
   - **Critical Limitation Documented in Code:** `analyzer.py` explicitly notes RGB proxies are **NOT calibrated NIR/SWIR Sentinel-2 NDVI/NDWI**; and `ORBINEX_MASTER_PROJECT_AUDIT.md` noted earlier Dhubri runs mixed Sentinel-1 metadata with optical RGB heuristics unless routed through Phase 5 scientific modules.
2. **Phase 5 Scientific Pipeline ([landwatch_pipeline.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/phase5/landwatch_pipeline.py)):**
   - Enforces Resolution Suitability Gate first (`equivalent_pixels < 25.0` & `< 9.0` -> `IMAGE_UNSUITABLE`, inference blocked).
   - Separates Sentinel-1 SAR (`VV/VH`) from Sentinel-2 L2A (`CANONICAL_S2_BAND_ORDER`) ingestion.
   - Runs strict co-registration & overlap gating (`verify_and_coregister_arrays`, `max_rmse_pixels=1.0`, `INCONCLUSIVE` on CRS/alignment failure).
   - Enforces model provenance and band compatibility via [ai-boundary.ts](file:///D:/orbinex-render-deploy/src/lib/landwatch/ai-boundary.ts), explicitly rejecting `ChangeFormer MiT-B1`, `SAR Siamese ResNet-34`, and `Prithvi-EO-2.0-300M` when checkpoints are absent.

---

## 3. Recorded Baseline Metrics (Preserved Untouched)

All baseline numbers below are taken directly from existing Phase 5/6/8 evaluation artifacts (Bengaluru Spatial Block In-Domain -> Dhubri Brahmaputra 2021 Cross-Region OOD):

| Model / Experiment | Split | Overall Accuracy | Macro-F1 | Mean IoU | ECE | Artifact Source |
| :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **GeoShiftNet V2.1 (`C8`, 3 seeds)** | Bengaluru In-Test | `0.7541 ± 0.0117` | `0.5786 ± 0.0109` | `0.4629 ± 0.0109` | `0.0805 ± 0.0152` | [phase8_generalisation_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json) |
| **GeoShiftNet V2.1 (`C8`, 3 seeds)** | Dhubri 2021 OOD | `0.3909 ± 0.0217` | `0.2358 ± 0.0055` | `0.1573 ± 0.0057` | `0.1896 ± 0.0505` | [phase8_generalisation_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json) |
| **GeoShiftNet V2.1 (`C8` + Soft-AdaBN `a=0.5`)** | Dhubri 2021 OOD | `0.3932 ± 0.0364` | `0.2294 ± 0.0092` | — | — | [phase8_generalisation_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json) |
| **Siamese U-Net Baseline (`ep12` Source Norm)** | Bengaluru In-Test | `0.7494 ± 0.0087` | `0.5755 ± 0.0031` | — | — | [phase8_generalisation_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json) |
| **Siamese U-Net Baseline (`ep12` Source Norm)** | Dhubri 2021 OOD | `0.3362 ± 0.0833` | `0.2158 ± 0.0348` | — | — | [phase8_generalisation_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json) |
| **Siamese U-Net (`ep12` + Unsup Self-ZScore + AdaBN `a=0.5`)** | Dhubri 2021 OOD | `0.5072 ± 0.0090` | `0.2564 ± 0.0082` | — | — | [phase8_generalisation_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase8_generalisation/phase8_generalisation_results.json) |
| **GeoShiftNet V1 (`CORAL`, seed 42)** | Bengaluru In-Test | `0.7294` | `0.5689` | `0.4558` | `0.04757` | [phase5_benchmark_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase5_benchmark_results.json) |
| **GeoShiftNet V1 (`CORAL`, seed 42)** | Dhubri 2021 OOD | `0.2174` | `0.1516` | `0.0922` | `0.5164` | [phase5_benchmark_results.json](file:///D:/orbinex-render-deploy/.cache/geoshiftnet/lake/experiments/phase5_benchmark_results.json) |

### Prior Multimodal Benchmarks ([ORBINEX_MASTER_PROJECT_AUDIT.md](file:///D:/orbinex-render-deploy/research/ORBINEX_MASTER_PROJECT_AUDIT.md))

- **OSCD (Sentinel-2 Change):** `V2` achieved `F1=0.2780, IoU=0.1614, OA=0.9327`.
- **LEVIR-CD (VHR Building Change):** `V1 Strat C` achieved `F1=0.0533, OA=0.7982`.
- **BigEarthNet-19:** `V2` achieved `mAP=0.6027, micro-F1=0.3411, macro-F1=0.0503`.
- **SEN12MS-CR:** `V2 / V1 Strat B` achieved `OA=0.9281, Macro-F1=0.2407` (majority-class collapse onto `class_0`).
- **SpaceNet Buildings / Roads (`Vegas -> Paris`):** `F1=0.4747` (Buildings) and `F1=0.6230` (Roads).
- **xView2 Damage:** `OA=0.8931, Macro-F1=0.2635` (rare-class collapse).

---

## 4. Key Scientific Gaps Before Global Deployment

1. **Single-Region Training Bottleneck:** Supervised GeoShiftNet checkpoints were trained on Bengaluru + limited multimodal subsets, causing catastrophic domain drop across biomes (e.g., turbid Brahmaputra river vs Bengaluru concrete).
2. **Evidence Verification Gap:** Live `LandWatch` web analysis still relies partly on visual composite differencing (`analyzer.py`) without multi-date persistence checks, multi-sensor SAR/Optical cross-verification, or equal-area pixel projection statistics everywhere.
3. **Lack of Global Biome Benchmark Coverage:** No North/South America, Europe, Africa, Australia, boreal/snow, arid desert, or island test splits are currently integrated into `geoshiftnet/evaluation`.
