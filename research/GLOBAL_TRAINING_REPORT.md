# ORBINEX — Global Multi-Region Training Strategy & Reproducibility Report (Phase 4)

**Training & Validation Script:** [prithvi_benchmark.py](file:///D:/orbinex-render-deploy/src/geoshiftnet/global_intel/prithvi_benchmark.py)  
**Saved Global Checkpoint:** `.cache/global_intel/checkpoints/geoshiftnet_global_v1_fusion.pt` (`sha256_prefix: 592abcc7ce3a3de4`, `48,778` parameters)  
**Preserved Prior Checkpoints:** Zero existing `v1`, `multimodal`, `v2_95_mission`, or `v2_continuation` checkpoints modified or overwritten.

---

## 1. Pre-Flight Hardware & Split Governance

- **Disk Pinning:** Because `C:\` has only `0.89 GB` free, all caches (`HF_HOME`, `TORCH_HOME`, `.cache/global_intel/`) were explicitly constrained to `D:\` (`95.7 GB` free).
- **Compute Constraint:** CPU-only host (`CUDA_AVAIL: False`, `~2.04 GB` free RAM). Training restricted cleanly to a compact dilated spatial-spectral fusion architecture (`GlobalSpectralFusionNet`, `48,778` params, `< 200 MB` RAM overhead) and frozen-backbone linear probes. Large 300M/600M transformer fine-tuning was intentionally deferred pending GPU approval.
- **Anti-Leakage Split Protocol:** Strict **Leave-One-Continent-Out (LOCO)** cross-validation. When evaluating continent $C \in \{\text{Africa, Asia, Australia, Europe, North America, South America}\}$, ALL tiles, class frequency weights, scalers, and optimization gradients come exclusively from the remaining `5` continents. Zero target-continent labels ever touch training, adaptation, or temperature tuning.

---

## 2. Training Configuration (`GeoShiftNet-Global-SpectralFusion-v1`)

- **Input Channels (`14`):** `B02, B03, B04, B08, B8A, B11, B12, NDVI, EVI, NDWI, MNDWI, NDBI, NBR, RelDEM (GLO-30 normalized)`.
- **Architecture:** Stem (`3×3`, GroupNorm(8), GELU) + parallel residual (`3×3`) and dilated (`dilation=2`) spatial branches -> `1×1` `10`-class classifier head.
- **Loss & Balancing:** Class-weighted Cross-Entropy computed strictly via inverse-square-root class frequencies on **training continents only**.
- **Optimizer:** `AdamW(lr=3e-3, weight_decay=1e-3)`, `28` epochs per LOCO fold across `2` deterministic seeds (`42, 43`), post-hoc inference temperature `T = 1.25`.
- **Execution Runtime:** Completed all `6` continent folds × `2` seeds + final reference checkpoint export on CPU inside `task-5717`.
