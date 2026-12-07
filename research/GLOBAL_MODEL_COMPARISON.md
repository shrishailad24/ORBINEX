# ORBINEX — Global Pretrained & Foundation Model Comparison (Phase 2)

**Evaluation Suite:** [prithvi_benchmark.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/prithvi_benchmark.py)  
**Verified Result File:** `.cache/global_intel/benchmarks/global_multicontinent_benchmark.json`  
**Hardware Environment:** 12-core CPU (`PyTorch 2.10.0+cpu`, `CUDA_AVAIL: False`, `~2.04 GB` free RAM, weights cached strictly on `D:\`)

---

## 1. Candidate Models Evaluated & Verified Weight Accounting

| Model Variant | Checkpoint Source & Size | Spectral Bands Required | Parameters | CPU Latency (`64×64` tile) | Hardware Compatibility |
| :--- | :--- | :--- | :---: | :---: | :--- |
| **`Prithvi-EO-2.0-tiny-TL`** | HuggingFace `ibm-nasa-geospatial/Prithvi-EO-2.0-tiny-TL` (**`129.26 MB` downloaded to `D:\`**) | `6` HLS (`B02,B03,B04,B8A,B11,B12`) + `[lat,lon]` + `[yr,doy]` | ViT-Tiny (`embed_dim=192, depth=12`) | `256.91 ms/tile` | Inference & frozen probing **feasible on CPU** |
| `Prithvi-EO-2.0-100M-TL` / `300M` | HuggingFace (`454.66 MB` / `1,326.66 MB`) | Same 6 HLS bands | `100M` / `300M` | Deferred | **Not trained locally** (`~2 GB` free RAM budget ceiling) |
| **`TorchGeo ResNet18 S2-All MoCo`** | Local `.cache/torch/.../resnet18_sentinel2_all_moco-59bfdff9.pth` (**`44.92 MB`**) | `13`-band Sentinel-2 slots (`B02..B12`) | `~11.2M` | `43.94 ms/tile` | **Excellent CPU speed & spatial fidelity** |
| **`GeoShiftNet V2.1 (C8 Seed 42)`** | Local preserved checkpoint (**`2.20 MB`**) | `6`-band S2 (`B02,B03,B04,B08,B11,B12`) | `~541K` | `125.25 ms/tile` | Fast CPU inference (Bengaluru-trained baseline) |
| **`GeoShiftNet-Global-SpectralFusion-v1`** | Newly trained CPU LOCO (`48,778` params, **`.cache/global_intel/checkpoints/geoshiftnet_global_v1_fusion.pt`**) | `14`ch (`7` S2 + `NDVI,EVI,NDWI,MNDWI,NDBI,NBR,RelDEM`) | `48,778` | **`12.38 ms/tile`** | **Fastest & best-calibrated (`0.1593` ECE)** |

---

## 2. Empirical Key Finding: Larger / Foundation ViT Does Not Automatically Win

Under strict **Leave-One-Continent-Out** CPU evaluation across 6 continents (`40,960` pixels):
1. **`TorchGeo_ResNet18_S2_All_MoCo_Probe`** outperformed **`Prithvi_EO_2_0_Tiny_TL_LinearProbe`** globally (`49.84%` OA vs `36.00%` OA, Macro-F1 `0.1364` vs `0.1031`, ECE `0.3694` vs `0.4917`, AND **`5.8×` faster** at `43.94 ms` vs `256.91 ms`).
   - **Technical Root Cause:** `Prithvi-EO-2.0-tiny-TL` uses `16×16` patches on a `224×224` grid (`14×14` latent tokens), which over-smooths fine `10 m` mixed land-cover transitions when evaluated via linear probing, whereas ResNet18 Stage-1/2 (`16×16`/`32×32` native spatial maps) preserves sharp boundaries.
2. **`Prithvi-EO-2.0-tiny-TL` excelled in homogeneous Tropical Rainforest (South America Manaus)** (`48.73%` OA, `0.2836` Macro-F1 — best of all models on South America!), showing genuine domain complementarity.
3. Combining Prithvi + Physics14 spectral features (`Prithvi_Tiny_Plus_Physics14_HybridProbe`) lifted Prithvi from `36.00%` -> **`40.88%` OA** (`+4.88%`) and `0.1031 -> 0.1191` Macro-F1.
4. **`GeoShiftNet-Global-SpectralFusion-v1`** achieved **best probability calibration (`0.1593` ECE)**, **`12.38 ms/tile`** runtime (`20×` faster than Prithvi), `97.51%` OA in Australia, and `69.85%` OA in Africa, while honestly struggling (`0.0052` OA) on unseen North America coastal wetlands (`everglades`) — reinforcing the necessity of **Model G Out-of-Domain Abstention**.
