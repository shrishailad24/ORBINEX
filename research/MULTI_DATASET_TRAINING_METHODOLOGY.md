# GeoShiftNet — Multi-Dataset Training & Multi-Modal Fusion Methodology

**Implementation:** [`src/geoshiftnet/multimodal/architecture.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/multimodal/architecture.py), [`src/geoshiftnet/multimodal/trainer.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/multimodal/trainer.py)

---

## 1. Architectural Extensions (Reusing Preserved Baseline Encoder)

The preserved baseline [`GeoShiftNet`](file:///D:/orbinex-render-deploy/src/geoshiftnet/models/geoshiftnet.py) remains untouched and reproducible. The upgraded **`GeoShiftMultiTaskNet`** wraps the same `MultiScaleSpatialEncoder` (`hidden_dim=32`) and 4-head `TemporalAttentionEncoder` and adds two purpose-built modality adapters plus task-specific decoders:

1. **`SARModalityEncoder` (Optical–SAR Gated Fusion):** Encodes Sentinel-1 dual-pol (`VV`, `VH`) backscatter through `3×3` + dilated `3×3 (d=2)` GroupNorm–GELU convolutions and blends SAR structure with optical features via a learned sigmoid reliability gate `alpha = sigmoid(W_g * [F_opt; F_sar])`. When optical imagery is obscured or absent, SAR channels pass directly through `F_opt + alpha * (F_sar - F_opt)`.
2. **`TerrainAuxEncoder` (Hydrology & Elevation Injection):** Injects `Copernicus GLO-30` normalized elevation + `JRC Global Surface Water` occurrence via a bounded `tanh(gamma)` residual modulation (`gamma` initialized at `0.15`) without disrupting optical channel normalization.
3. **Separated Task Output Heads:** `head_landcover_6` (6-class LULC), `head_ben19` (global pooled 19-label logits), `head_change_bin` (`[z1, z2, |z2 - z1|]` binary change), `head_xview2_5` (`[z1, z2, z2 - z1]` 5-class ordinal damage), `head_building` / `head_road` (SpaceNet VHR binary heads), and `head_second_sem` (7-class SECOND semantic head).

---

## 2. Five Experimental Comparison Strategies (Controlled CPU Execution)

Because verified hardware is CPU-only (`12` logical cores, `cuda: False`, `16.4 GB` total RAM, `2.06 GB` free on `C:`), experiments run sequentially with `batch_size=4–16`, deterministic `seed=42`, AdamW + `CosineAnnealingLR`, and gradient clipping (`2.0`):

- **Strategy A — Existing Preserved Baseline (`spark-gs-real-v1`):** Bengaluru -> Dhubri 3-seed baseline (`Siamese U-Net`, `XGBoost`, `GeoShiftNet CORAL`, `Random Forest`, `LightGBM`, `U-Net`, `Spark MLlib RF`).
- **Strategy B — Dataset-Specific Baselines:** Dedicated models per benchmark evaluated strictly on unseen cities (`Vegas -> Paris` for SpaceNet buildings), unseen disaster events (`xView2`), unseen European countries (`BigEarthNet-19`), unseen cities (`OSCD`), and unseen `fall/winter` seasons (`SEN12MS-CR`).
- **Strategy C — Shared-Backbone Multi-Task Training:** Alternating mini-batches across all acquired benchmarks updating the shared backbone and task heads simultaneously while keeping labels strictly separated.
- **Strategy D — Multi-Dataset Pretraining + Task & LULC Fine-Tuning:** Initializing from the Strategy C multi-dataset backbone and fine-tuning on SpaceNet, xView2, OSCD, plus a 3-way Bengaluru->Dhubri OOD ablation (`Scratch S2-only` vs. `Multi-Dataset Pretrained S2-only` vs. `Pretrained + DEM/GSW Aux`).
- **Strategy E — Modality Ablation (`SEN12MS-CR` Unseen Seasons):** Measuring OOD generalization with full `Sentinel-1 SAR + Sentinel-2 Cloudy Optical` fusion vs. masking out Sentinel-1 (`zero_sar=True`) on unseen `fall/winter` cloudy scenes.
