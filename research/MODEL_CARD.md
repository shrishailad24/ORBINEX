# Model Card — GeoShiftNet v1 (Research Prototype)

**Model Name:** `GeoShiftNet` (Spatial-Temporal Mask-Aware Class-Conditional Domain Adaptation + Dual-Gate Selective Prediction)  
**Implementation:** `src/geoshiftnet/models/geoshiftnet.py`  
**Status:** Experimental Research Prototype (`LIVE_DATA_NOT_VERIFIED` — evaluated on synthetic multi-domain fixtures only; not operationally certified)

---

## 1. Intended Use & Scope
- Research and scientific prototyping for 6-class multispectral land-cover classification (`Vegetation`, `Water`, `Built-up`, `Bare soil / sediment`, `Cropland`, `Wetland`) across irregular/cloud-gapped `[B, T, C, H, W]` satellite time series under regional and temporal shift.
- Designed to abstain (`LOW_CONFIDENCE_REQUIRES_REVIEW`, `GEOGRAPHIC_SHIFT_DETECTED`, `INSUFFICIENT_EVIDENCE_BOTH_GATES_FAILED`, `INVALID_OR_MASKED_OBSERVATION`) rather than output unverified forced predictions.

## 2. Explicit Non-Uses & Ethics Constraints
- Prohibited (`evidence/evidence_engine.py`, `ethics` guard): facial recognition, biometrics, individual human tracking, ethnic/caste/religious/immigration profiling, or personal identity inference.
- Not approved for automated regulatory/legal enforcement, urban demolition orders, or unverified change-area claims without local validation.

## 3. Architecture & Calibration Components
1. `MultiScaleSpatialEncoder`: Parallel `3x3` local + `dilation=2` context residual stem filtering invalid pixels explicitly at input and output.
2. `TemporalAttentionEncoder`: Transformer self-attention with sinusoidal temporal encodings and `src_key_padding_mask`, explicitly zeroing all-cloud pixels across `T`.
3. `ClassConditionalDomainAdapter`: Confidence-thresholded Deep CORAL / RBF-MMD alignment per class prototype.
4. **Uncertainty & Applicability Gates:** `predict_with_mc_dropout` (epistemic MI & predictive entropy) + `fit_temperature_scaling` (LBFGS validation NLL calibration) + `GeoApplicabilityEstimator` (importance-weighted Dissimilarity Index / AOA).

## 4. Quantitative Summary & Limitations
- Multi-seed (`42, 43, 44`) CPU synthetic benchmark shows lowest OOD calibration error (`ECE = 0.1423 ± 0.1093`) and `+50.45 pp` selective-accuracy advantage on ranked risk-coverage (`0.5728` vs `0.0683` at `0.2012` coverage for seed 42) over entropy-only abstention.
- However, under minimal 3-tile 10-epoch CPU training, tabular GBDT baselines (`LightGBM = 0.4130`, `RF = 0.4018`) retain higher raw un-abstained OOD Macro-F1 (`GeoShiftNet = 0.2238`).
- Full real-world validation awaits live GEE credentials (`GEE_PROJECT_ID`) and independent 6-class reference labels.
