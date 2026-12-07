# ORBINEX Phase 6 — Identical-Split CPU Benchmark & Model Comparison

**Benchmark Script:** `run_phase6_benchmarks()` in [`pretrained_eval.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/phase6/pretrained_eval.py)  
**Hardware:** CPU-only (`torch 2.10.0+cpu`, 4 threads) • **Training From Scratch:** `False` • **Dhubri Target Leakage:** `False`

---

## 1. Suite A — `phase18_real` 6-Class Land-Cover Segmentation (`Bengaluru` vs `Dhubri 2021 OOD`)

All models evaluated on identical `get_frozen_splits()` (`val=40`, `in_test=16` Bengaluru 2021 tiles, `dhubri_2021=64` OOD tiles @ `32×32`). Pretrained TorchGeo backbones remained 100% frozen with only a 1-layer linear probe fit strictly on `Bengaluru train` (`72` tiles).

| Model | Val Macro-F1 | In-Test OA | In-Test Macro-F1 | In-Test Mean IoU | In-Test ECE | Dhubri OOD OA | Dhubri OOD Macro-F1 | Dhubri OOD Mean IoU | Dhubri OOD ECE | Latency (ms/tile) | Peak RSS (MB) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **GeoShiftNet V2.1 (MultiSeed AdaBN C8 RadJitter)** | **0.6962** | 0.7609 | 0.5902 | 0.4730 | 0.09962 | **0.3635** | **0.2314** | **0.1516** | **0.12213** | 5.79 | 718.80 |
| **Siamese U-Net Baseline (ep12)** | 0.6744 | 0.7386 | 0.5727 | 0.4592 | 0.07043 | 0.3400 | 0.2214 | 0.1409 | 0.17340 | **4.55** | 776.53 |
| **GeoShiftNet V2.1 (C10 SoftAdaBN)** | 0.6671 | **0.7675** | 0.5871 | 0.4742 | 0.09143 | 0.3397 | 0.2172 | 0.1386 | 0.20951 | 5.70 | 727.75 |
| **GeoShiftNet V2.1 (C0 Uniform)** | 0.6671 | **0.7675** | 0.5871 | 0.4742 | 0.09143 | 0.3397 | 0.2172 | 0.1386 | 0.20951 | 5.31 | 752.29 |
| **TorchGeo ResNet18 (`S2_ALL_MOCO`, 6→13ch) + Linear** | 0.6397 | 0.7332 | **0.6067** | **0.4744** | **0.02469** | 0.2508 | 0.2076 | 0.1286 | 0.47530 | 5.66 | 1767.96 |
| **GeoShiftNet V2.1 (C1 12ch Physics)** | 0.6326 | 0.7430 | 0.5717 | 0.4568 | 0.07256 | 0.2703 | 0.1926 | 0.1186 | 0.28618 | 5.25 | 758.08 |
| **TorchGeo ResNet18 (`S2_RGB_MOCO`) + Linear** | 0.4667 | 0.6639 | 0.4854 | 0.3518 | 0.01692 | 0.3128 | 0.1857 | 0.1118 | 0.30468 | 4.82 | 1735.94 |
| **TorchGeo ResNet50 (`S2_RGB_SECO`) + Linear** | 0.4803 | 0.6756 | 0.4562 | 0.3397 | 0.13686 | 0.2937 | 0.1784 | 0.1083 | 0.54626 | 17.51 | 1912.80 |
| **GeoShiftNet (Phase 18 CORAL Baseline)** | 0.6254 | 0.7294 | 0.5689 | 0.4558 | 0.04757 | 0.2174 | 0.1516 | 0.0922 | 0.51640 | 6.84 | 866.80 |
| **GeoShiftNet V2.1 (C9 GroupNorm)** | 0.6197 | 0.7571 | 0.5688 | 0.4529 | 0.08050 | 0.2001 | 0.1456 | 0.0843 | 0.44781 | 5.01 | 752.51 |

### Ensemble Check (Selected Strictly on Bengaluru `val`)

| Ensemble Candidate | Val Macro-F1 vs Best Single | Improves Val? | In-Test Macro-F1 | Dhubri OOD Macro-F1 | Decision |
|---|---:|---|---:|---:|---|
| **GeoShiftNet V2.1 (C8) + Siamese U-Net (50/50)** | `0.6864` vs `0.6962` | **No** | 0.5832 | 0.2269 | **Not Recommended** (single `C8` higher & lower OOD ECE `0.1221` vs `0.1538`) |
| **GeoShiftNet V2.1 (C8) + TorchGeo R50 SeCo Linear (50/50)** | `0.5692` vs `0.6962` | **No** | 0.5162 | 0.1851 | **Rejected** (3-band linear probe dilutes 6-band spatial accuracy) |

---

## 2. Suite B — `OSCD` Sentinel-2 6ch Binary Urban Change (`19` Held-Out Test Cities @ `256×256`)

| Model | Downstream Head | Precision | Recall | F1 | IoU | OA | ECE | Latency (ms/chip) | RSS (MB) |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **TorchGeo ResNet50 (`S2_RGB_SECO`) + OSCD-Train Linear Head** | `1-Layer` Linear Head (fit on `35` OSCD train chips only) | 0.1076 | 0.1352 | **0.1199** | **0.0637** | 0.8903 | 0.09543 | 273.65 | 2310.58 |
| **GeoShiftMultiTaskNet (Strategy B OSCD)** | End-to-End Trained OSCD Head | 0.0738 | **0.1855** | 0.1056 | 0.0557 | 0.8264 | 0.11884 | **155.62** | 2057.46 |
| **GeoShiftNet V2 (`s2_6ch stem`)** | End-to-End Trained OSCD Head | **0.3291** | 0.0367 | 0.0660 | 0.0341 | 0.9427 | **0.01887** | 830.22 | 2247.64 |
| **TorchGeo ResNet50 (`S2_RGB_SECO`) — Zero-Shot Cosine** | None (untrained cosine change) | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.9448 | 0.03769 | 299.52 | 2246.88 |
| **TorchGeo ResNet18 (`S2_RGB_MOCO`) — Zero-Shot Cosine** | None (untrained cosine change) | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.9448 | 0.05087 | 122.80 | 2333.46 |
| **TorchGeo ResNet18 (`S2_ALL_MOCO`, 6→13ch) — Zero-Shot Cosine** | None (untrained cosine change) | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.9448 | 0.03855 | 147.42 | 2358.35 |

---

## 3. Suite C — Sentinel-1 SAR Pretrained Representation (`SEN12MS-CR test_season_ood`, `12` chips)

- **`TorchGeo ResNet50 (SENTINEL1_ALL_MOCO)`** (`2ch [VV, VH]` dB normalization): Verified strict loading (`25,553,896` params), **`all_finite: true`**, `(12, 768, 128, 128)` dense features, **`107.01 ms/sample`**, `rss_mb: 3301.77 MB` (`+921.75 MB` delta). Requires downstream SAR binary change decoder before emitting SAR pixel masks.

---

## 4. Scientific Recommendation (Step 6)

1. **Preserve & Retain `GeoShiftNet V2.1 (MultiSeed AdaBN C8 RadJitter)`** as ORBINEX's primary **cross-region multispectral land-cover / shift-resilient research model**: it achieves the strongest Dhubri OOD Macro-F1 (**`0.2314`**), Mean IoU (**`0.1516`**), and OOD calibration (**`ECE = 0.12213`**) at **`5.79 ms/tile`** (`0.54M` params, `~719 MB` RSS).
2. **Adopt `TorchGeo ResNet18 (SENTINEL2_ALL_MOCO)`** for **in-domain / multi-band feature extraction** where `Macro-F1 = 0.6067` (`ECE = 0.02469`) outperforms V2.1 in-domain, while noting its severe OOD drop (`0.2076`) without domain adaptation.
3. **Adopt `TorchGeo ResNet50 (SENTINEL2_RGB_SECO)` + Linear/U-Net Change Head** for **Sentinel-2 urban change detection (`OSCD`)**, where even a 1-layer linear probe over frozen SeCo embeddings (**`F1 = 0.1199`**) beats end-to-end custom baselines (**`0.1056`**), while strictly rejecting zero-shot cosine thresholding (`F1 = 0.0000`) and keeping zero unverified ensemble dilution.
