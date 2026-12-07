# ORBINEX Phase 6 — Pretrained Foundation Model Audit & Integration Report

**Date:** 2026-12-06  
**Module:** [`src/geoshiftnet/phase6/pretrained_eval.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/phase6/pretrained_eval.py)  
**Benchmark Artifact:** `phase6_benchmark_results.json` (CPU-only, `training_from_scratch_performed: false`, `dhubri_labels_used_for_training_or_selection: false`)

---

## 1. Existing Checkpoints Audit (Preserved Untouched)

All Phase 1–5 models remain preserved untouched on disk (`63` verified `.pt` checkpoints under `.cache/geoshiftnet/lake/models/checkpoints/` plus `1` `.onnx` browser detector under `public/vendor/yolox/`):

| Family / Group | Count | Channels / Modality | Status | Notes |
|---|---:|---|---|---|
| `GeoShiftNet V2.1` (`v2_continuation`) | 35 | 6ch Raw / 12ch Physics Sentinel-2 | **`VALIDATED_FOR_INFERENCE`** | Includes `C0..C10`, `MultiSeed_AdaBN/Ind/SoftAdaBN`, `siamese_unet`, `unet` |
| `GeoShiftNet V2` (`v2_95_mission`) | 17 | Isolated stems (`s2_6ch`, `vhr_rgb`, `s1_sar`, `lulc`) | **`VALIDATED_FOR_INFERENCE`** | Multi-mission stems & `v2_oscd_s2_change_seed42.pt` |
| `GeoShiftMultiTaskNet` (`multimodal`) | 8 | 6ch Optical + 2ch SAR | **`VALIDATED_FOR_INFERENCE`** | Includes `strategy_b_oscd_s2_change_seed42.pt`, `sen12ms`, `xview2`, `spacenet`, `levir` |
| `GeoShiftNet V1 CORAL` (root) | 3 | 6ch Sentinel-2 Raw | **`VALIDATED_FOR_INFERENCE`** | `geoshiftnet_coral_seed42..44.pt` |
| `YOLOX Nano` (`public/vendor/yolox`) | 1 | `(1, 3, 416, 416)` RGB | **`TRAINED_AND_LOADABLE`** | Browser client-side object scanner |
| `ChangeFormer MiT-B1` | 0 | Sentinel-2 | **`CHECKPOINT_MISSING`** | Refused explicitly by `ai-boundary.ts` / `model_benchmark.py` |
| `SAR Siamese ResNet-34` | 0 | Sentinel-1 SAR (VV, VH) | **`CHECKPOINT_MISSING`** | Refused explicitly until trained SAR weights exist |
| `Prithvi-EO-2.0-300M` | 0 | 6 HLS bands `[B02,B03,B04,B8A,B11,B12]` | **`ARCHITECTURE_ONLY`** | PyTorch architecture in `src/lib/satellite/prithvi_cloud/prithvi_model.py`; `1.33 GB` HF weights absent |

---

## 2. Pretrained Earth Observation Candidate Evaluation

We evaluated `torchgeo 0.8.1` + `timm 1.0.31`, `IBM-NASA Prithvi-EO-2.0-300M`, and `Clay Foundation Model v1.5` across real weights, licenses, band contracts, preprocessing, and workstation constraints (`12` logical CPUs, no GPU, `C:` `0.72 GB` free, `D:` `96.81 GB` free):

| Candidate | Weights Size & License | Channels & Preprocessing | Downstream Head Needed? | Hardware Feasibility (This Node) | Integration Status |
|---|---|---|---|---|---|
| **TorchGeo `ResNet50_Weights.SENTINEL2_RGB_SECO`** | `94.34 MB` (`25.56M` params) • MIT / MIT-SeCo | `3ch ['B4','B3','B2'] @ 10m`; visual `[0,1]` -> ImageNet norm | **Yes** for 6-class LULC (`1-layer` train-only probe); optional cosine diff for change | **CPU feasible** (`17.5–22.5 ms/tile`, `~1.9 GB RSS`) | **`INTEGRATED_AND_BENCHMARKED`** |
| **TorchGeo `ResNet18_Weights.SENTINEL2_RGB_MOCO`** | `44.79 MB` (`11.69M` params) • MIT / CC-BY-4.0 | `3ch ['B4','B3','B2'] @ 10m`; native `[0,1]` reflectance | **Yes** for LULC; optional cosine diff | **CPU feasible** (`4.2–4.8 ms/tile`, `~1.7 GB RSS`) | **`INTEGRATED_AND_BENCHMARKED`** |
| **TorchGeo `ResNet18_Weights.SENTINEL2_ALL_MOCO`** | `44.92 MB` (`11.72M` params) • MIT / CC-BY-4.0 | `13ch ['B1'..'B12']`; `[0,1]` reflectance *(partial 7-band zero-fill on 6ch ORBINEX cubes)* | **Yes** (encoder-only) | **CPU feasible** (`4.9–6.2 ms/tile`, `~1.8 GB RSS`) | **`INTEGRATED_WITH_PARTIAL_BAND_DISCLOSURE`** |
| **TorchGeo `ResNet50_Weights.SENTINEL1_ALL_MOCO`** | `94.35 MB` (`25.55M` params) • MIT / CC-BY-4.0 | `2ch ['VV','VH']` SAR dB (`mean=[-12.59,-20.26], std=[5.26,5.91]`) | **Yes** (encoder-only; requires SAR change decoder) | **CPU feasible** (`107.01 ms` on `128×128` SEN12MS) | **`INTEGRATED_AND_FORWARD_VERIFIED`** |
| **TorchGeo `FCSiamDiff` / `ChangeStar`** | Encoder weights reusable (`MIT`) | Siamese bi-temporal (`B, T, C, H, W`) | **Yes** — decoder/ChangeMixin randomly initialized unless fine-tuned | Architecture audited | **`ARCHITECTURE_AUDITED`** *(decoder weights absent)* |
| **IBM-NASA `Prithvi-EO-2.0-300M`** | `1,326.28 MB` (`304.69M` ViT-L + `6.2M` decoder) • `Apache-2.0` | `6` HLS bands `[B02,B03,B04,B8A,B11,B12]`, `OFFICIAL_HLS_MEANS/STDS`, `T=2` | **Yes** — `ChangeUperNetDecoder` in `prithvi_model.py` has 0 trained weights | **Blocked on CPU node**: `C:` only `0.72 GB` free; dense 300M ViT-L multi-second latency on CPU without GPU | **`ARCHITECTURE_ONLY / WEIGHTS_NOT_LOCAL`** |
| **Clay Foundation Model v1.5** | `5,160 MB` (`clay-v1.5.ckpt`) • `Apache-2.0` | `10` Sentinel-2 bands conditioned via wavelength & GSD *(missing 4 Red-Edge/B8 bands in 6ch cubes)* | **Yes** — MAE encoder requires downstream segmentation/change head | **Infeasible on CPU node**: `6–8 GB RAM` load + `8–12 GB VRAM` GPU required | **`ASSESSED_INFEASIBLE_ON_CPU_NODE`** |

---

## 3. Downloaded & Verified Local Checkpoints (`.cache/torch/hub/checkpoints/`)

- `resnet18_sentinel2_rgb_moco-e3a335e3.pth` (`42.7 MB`, verified `strict` load + CPU forward pass)
- `resnet18_sentinel2_all_moco-59bfdff9.pth` (`42.8 MB`, verified `strict` load + CPU forward pass)
- `resnet50_sentinel2_rgb_seco-018bf397.pth` (`90.0 MB` compressed `.pth`, verified `strict` load + CPU forward pass)
- `resnet50_sentinel1_all_moco-906e4356.pth` (`90.0 MB`, verified `strict` load + `12/12` finite `SEN12MS-CR` `(2ch VV, VH)` dB outputs)
