# ORBINEX — GeoShiftNet Phase 1: Literature Review & Research Gap Analysis

**Purpose:** Evaluate prior art across spatiotemporal Earth Observation (EO) models, geographic domain adaptation, uncertainty quantification, and spatial validation before finalizing GeoShiftNet's novelty claims and implementation.  
*(Scope note: Verified via targeted technical literature search; no fabricated DOIs, citations, or benchmark scores are included.)*

---

## 1. Prior Art Landscape (2020–2025)

### 1.1 Geospatial Foundation Models & Temporal SITS Architectures
- **Prithvi-EO-2.0 (NASA / IBM, 2024–2025):** Pre-trained on ~4.2M multi-temporal Harmonized Landsat–Sentinel-2 (HLS, 30 m) samples using 3D spatiotemporal patch embeddings alongside explicit temporal (day-of-year) and geographic (lat/lon) location embeddings, fine-tuned via TerraTorch. Strong cross-regional initialization, but requires substantial GPU compute/weights (blocked locally without checkpoints & CUDA).
- **SatMAE (Cong et al. / Stanford):** Masked Autoencoder over multi-spectral and multi-temporal imagery with independent temporal/spectral positional encodings; effective pre-training backbone for reducing transfer gaps.
- **UTAE / PSAE+TAE / SITS-Former:** Lightweight attention-based U-Net and pixel-set encoders designed specifically for **irregularly sampled** Satellite Image Time Series (SITS), handling cloud masks and variable sequence lengths where 3D-ViT foundation models assume denser/fixed-frame inputs.

### 1.2 Geographic & Temporal Domain Adaptation
- **DANN / MMD / Deep CORAL:** Classical distribution-alignment objectives matching source vs. target latent spaces (adversarial domain discriminator vs. Maximum Mean Discrepancy vs. second-order covariance CORAL).
- **Class-Aware MMD on SITS (2024–2025):** Global feature alignment triggers *negative transfer* when source and target regions have shifting class proportions (e.g., dense forest vs. braided riverine char/cropland). Aligning conditionally within predicted/confident class prototypes preserves class boundaries.
- **M3SPADA & Uncertainty-Weighted SFDA:** Joint adversarial/statistical alignment + uncertainty-filtered pseudo-labeling across multi-sensor and cross-year SITS acquisitions.

### 1.3 Spatial Validation & Out-of-Distribution Abstention
- **Spatial Autocorrelation Leakage (Ploton et al. 2020 / Spatial CV):** Random pixel or adjacent-patch splits dramatically overestimate accuracy in land-cover mapping due to spatial autocorrelation; **geographic block holdout** and **leave-one-region-out** are mandatory.
- **Area of Applicability (AOA) & Dissimilarity Index (Meyer & Pebesma, 2021):** Traditional uncertainty estimates (predictive entropy, ensemble variance) only capture *in-distribution ambiguity* and can remain silently overconfident far outside the training feature manifold. Meyer & Pebesma's **DI / AOA** weights standardized feature-space distance to nearest training samples by predictor importance, flagging extrapolation zones outside the validated AOA.
- **Selective Prediction & Calibration:** Expected Calibration Error (ECE), Brier score, and **risk-coverage curves** allow a model to abstain rather than output unreliable land-cover transitions under covariate or cloud shift.

---

## 2. Research Gap & Defensible Novelty for GeoShiftNet

**Honest Prior-Art Check:** *"GeoShiftNet"* does not correspond to a published benchmark name, and combining a CNN/U-Net + temporal attention + MMD/CORAL + MC-Dropout is **not novel if evaluated merely as a checklist of known blocks**.

### Identified Gap in Existing SITS Transfer Systems
1. **Disconnect between Domain Adaptation & Spatial OOD Abstention:** Adapted models (DANN/MMD/CORAL or fine-tuned GFMs) still force a hard 6-class prediction on every pixel even where environmental covariate shift exceeds what adaptation corrected (e.g., transferring from peri-urban Bengaluru to dynamic Brahmaputra riverine sandbars/wetlands in Dhubri).
2. **Error Propagation into Change Matrices:** Pixel-level `Before -> After` transitions multiply single-date errors unless cloud/invalid masks (`valid_overlap_pct`), temporal inconsistency, and abstention states (`Requires review / Insufficient evidence`) propagate directly into transition accounting.

### GeoShiftNet's Defensible Research Hypothesis
> **Joint Mask-Aware Class-Conditional Adaptation + Dual-Signal Selective Prediction:** Coupling lightweight **mask-aware temporal attention** and **class-aware CORAL/MMD alignment** with an explicit **Dual-Gate Selective Prediction** rule combining *epistemic uncertainty* (MC Dropout / entropy) AND *importance-weighted feature-space covariate distance* (Meyer–Pebesma DI / AOA).

This produces **6 falsifiable hypotheses (H1–H6)** testable cleanly on both CPU smoke configurations and real multi-region HLS/Sentinel-2 datasets (when GEE/STAC data & reference labels are supplied):
- **H1 (Cross-Region Generalisation):** Does GeoShiftNet outperform RF, XGBoost, U-Net, and unadapted Temporal Attention under geographic block / leave-one-region-out holdout?
- **H2 (Temporal Robustness):** Does masked temporal attention beat single-date composites under simulated/observed seasonal and cloud-mask shifts?
- **H3 (Adaptation Efficacy & Negative Transfer Check):** Does class-aware CORAL/MMD outperform global MMD and unadapted baselines without degrading source macro-F1?
- **H4–H5 (Calibration & Selective Prediction):** Does dual Uncertainty + AOA gating yield lower ECE and steeper selective risk-coverage improvement than entropy alone?
- **H6 (Limited Labels):** How do 5% / 10% / 25% labelled-fraction learning curves behave under spatial holdout?

---

## 3. Recommended Pre-Phase-2 Decisions

1. **Isolated Research Python Environment:** Keep the Render web runtime lean (`earthengine-api` + lightweight workers) while establishing an isolated `.venv-geoshift` fixing the global `numpy 2.2.6` vs `scikit-learn 1.3.2` / `xgboost` ABI conflict and adding `rasterio` + `geopandas`.
2. **Evidence & Ethics Alignment:** Feed validated land-cover / uncertain-transition outputs directly into ORBINEX's audit/evidence workflow (clearly separating synthetic smoke tests from real GEE/reference validations via strict gates: `INSUFFICIENT_VALIDATION_DATA`, `LIVE_DATA_NOT_VERIFIED`, `BELOW_TARGET`, `VALIDATED`).
