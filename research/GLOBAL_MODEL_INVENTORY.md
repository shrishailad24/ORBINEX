# ORBINEX — Global Model Inventory & Compatibility Audit (Phase 0)

**Repository:** `D:\orbinex-render-deploy`  
**Inventory Sources Inspected:** `.cache/geoshiftnet/lake/models/checkpoints/`, `.cache/torch/hub/checkpoints/`, `src/lib/landwatch/ai-boundary.ts`, `src/lib/satellite/prithvi-foundation.ts`, `src/geoshiftnet/phase6/pretrained_eval.py`

---

## 1. Local On-Disk Models & Weights (`59` Checkpoints + `4` TorchGeo + `1` ONNX)

| Model Group | Count / Size | Channels / Architecture | License / Provenance | Execution Feasibility (12-Core CPU, ~2 GB Free RAM) |
| :--- | :--- | :--- | :--- | :--- |
| **GeoShiftNet V1 (`geoshiftnet_coral_seed42..44.pt`)** | `3` `.pt` (`0.30 MB` each) | 6ch S2 lightweight CNN + CORAL | ORBINEX internal | Fast (`~6–8 ms/tile`) |
| **Multimodal Strategy B/C (`strategy_*.pt`)** | `8` `.pt` (`0.52 MB` each) | `GeoShiftMultiTaskNet` sensor-isolated stems | ORBINEX internal | Fast on CPU (`< 10 ms/tile`) |
| **GeoShiftNet V2 (`v2_95_mission/*.pt`)** | `17` `.pt` (`~3.52 MB` each) | `GeoShiftNetV2` UNet + 6ch/12ch/SAR-Opt ablations | ORBINEX internal | Fast on CPU |
| **GeoShiftNet V2.1 (`v2_continuation/*.pt`)** | `31` `.pt` (`1.90–2.20 MB` each) | `GeoShiftNetV2_1` (AdaBN, SoftAdaBN, GroupNorm, SpectralAngle) & `SiameseUNetBaseline` (`541,926` params) | ORBINEX internal | Fast on CPU (`~5–10 ms/tile`) |
| **TorchGeo SSL4EO-S12 / SeCo (`resnet18/50`)** | `4` `.pth` (`278.4 MB` total) | `resnet18_sentinel2_all_moco` (`13ch`), `resnet18_sentinel2_rgb_moco` (`3ch`), `resnet50_sentinel1_all_moco` (`2ch SAR`), `resnet50_sentinel2_rgb_seco` (`3ch`) | TorchGeo / Apache-2.0 or MIT (weight-specific upstream) | Feasible as frozen feature extractor / linear probe on CPU |
| **YOLOX Nano ONNX** | `1` `.onnx` (`3.66 MB`) | RGB object detector (`public/vendor/yolox/0.1.1rc0/yolox_nano.onnx`) | Apache-2.0 | Fast browser/CPU inference |

---

## 2. Candidate Pretrained Foundation & Change Models (Not Locally Cached Yet)

| Candidate Model | Official Source / Registry | License | Required Channels / Grid | Current Local Status | CPU Hardware Suitability |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **IBM/NASA Prithvi-EO-2.0 (`300M` / `600M` / `100M` variants)** | `huggingface.co/ibm-nasa-geospatial` (HTTP `200` reachable) | Apache-2.0 (model weights on HF) | `6` HLS bands (`B02,B03,B04,B8A,B11,B12`), temporal `T`, `30 m` | **`ARCHITECTURE_ONLY`**: wrapper in [prithvi-foundation.ts](file:///D:/orbinex-render-deploy/src/lib/satellite/prithvi-foundation.ts) & `src/lib/satellite/prithvi_cloud/`, weights absent; `terratorch` & `transformers` not installed | `300M` (`~1.33 GB` weights) & `600M` exceed `2.04 GB` current free RAM for training; `100M` or small frozen feature-extraction pilot requires RAM discipline & explicit download approval |
| **TerraMind (`IBM / ESA / Forschungszentrum Jülich`)** | HuggingFace / TerraTorch (`github.com/IBM/terratorch`) | Apache-2.0 | Multimodal EO tokens (S2, S1, LULC, DEM) | `NOT_INSTALLED` (`terratorch` absent) | Heavy multimodal foundation transformer; not suitable for local `2 GB` free-RAM CPU fine-tuning |
| **ChangeFormer (`MiT-B1`)** | `ai-boundary.ts` guard | MIT / Research | High-res bitemporal RGB (`LEVIR-CD`) | **`CHECKPOINT_MISSING`** (explicitly blocked in `ai-boundary.ts`) | Candidate for VHR RGB change benchmarks only |
| **SAR Siamese ResNet-34 + AttUNet** | `ai-boundary.ts` guard | Research | Sentinel-1 VV/VH | **`CHECKPOINT_MISSING`** | Candidate for dedicated radar flood/change task |
| **SegFormer (`MiT-B0` / `MiT-B2`) via `timm` / `transformers`** | HuggingFace / `timm` | Apache-2.0 / NVIDIA | Optical RGB/Multispectral (with adapted stem) | `timm` installed; weights not cached | `MiT-B0` (`~3.7M` params) is lightweight and **CPU-compatible** for pilot segmentation |
| **DINOv2 (`ViT-S/14`) / SigLIP (`ViT-B/16`)** *(GeoGuide Landmark Retrieval)* | HuggingFace / `timm` | Apache-2.0 | RGB photo embeddings | `timm` installed; weights not cached | `ViT-S/14` (`~21M` params) feasible on CPU for cached landmark embeddings |

---

## 3. Model Governance Constraints Enforced in Repo

1. [ai-boundary.ts](file:///D:/orbinex-render-deploy/src/lib/landwatch/ai-boundary.ts) hard-blocks missing checkpoints (`CHECKPOINT_MISSING`) and mismatched channels (`INCOMPATIBLE_SENSOR_BANDS`) rather than silently feeding 3-band previews into 6-band/12-band S2 models.
2. Prithvi-EO-2.0 requires Narrow NIR **`B8A` (`865 nm`)**, whereas `phase18_real` 6-band arrays use Broad NIR **`B08`** — any comparison MUST document this spectral band difference explicitly or fetch true `B8A` from Sentinel-2 STAC.
