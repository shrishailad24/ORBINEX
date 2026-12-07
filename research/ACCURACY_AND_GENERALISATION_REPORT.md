# GeoShiftNet + ORBINEX — Accuracy, Generalisation & Root-Cause Scientific Report

**Scope:** Evaluates strictly when multi-dataset training improves out-of-distribution (OOD) performance across geography, sensors, and disasters—and when it degrades performance.

---

## 1. Where Multi-Dataset Pretraining & Shared Learning Delivered Genuine Gains
1. **Same-Sensor VHR Infrastructure Cross-City Transfer (`SpaceNet SN2 Vegas -> Paris`):**
   - Training a dataset-specific model on `18` Vegas tiles overfit to desert rooftops (`OA = 0.3451`, `FPR = 0.7569`, `F1 = 0.2991`).
   - Joint multi-dataset pretraining suppressed Vegas background hallucination (`FPR = 0.1408`), jumping Paris OOD building extraction to **`F1 = 0.4747` / `IoU = 0.3112` (`+17.56 pts F1`)**. Sharing high-res edge geometry from `xView2`, `LEVIR-CD`, and `SpaceNet SN3 Roads` regularized the shared convolutional encoder cleanly.
2. **Spatial Infrastructure Extraction (`SpaceNet SN3 Roads`):**
   - Multi-task trunk representations improved buffered road centerline Dice F1 from `0.5391` to **`0.6230` (`+8.39 pts`)** while cutting false-positive road pixels from `16.49%` down to `5.87%`.
3. **Sentinel-2 Multi-City Urban Change (`OSCD` `14 -> 9` Unseen Cities):**
   - Pretraining across bi-temporal change (`LEVIR-CD`, `xView2`) before `3`-epoch OSCD fine-tuning raised unseen-city change F1 from `0.1056` to **`0.2468` (`+14.12 pts`, Precision `0.0738 -> 0.3479`, False Change Rate dropped from `13.61%` to `2.10%`)**.

---

## 2. Scientific Diagnosis of Negative Transfer & Remaining Failure Modes
1. **Sensor / Resolution Mismatch (`0.3m VHR RGB -> 10m Sentinel-2 NIR/SWIR`):**
   - Initializing `GeoShiftMultiTaskNet` from Strategy C weights caused Bengaluru->Dhubri OOD Macro-F1 to drop from **`0.1793`** (scratch `S2-only`, already slightly above `spark-gs-real-v1` CORAL `0.1679`) down to **`0.0847`** (`-9.46 pts`).
   - **Root Cause:** Four of the seven pretraining tasks (`SpaceNet Buildings`, `SpaceNet Roads`, `xView2`, `LEVIR-CD`) feed `0.3m–0.5m` 3-band RGB zero-padded into bands `4..6` (`[R, G, B, 0, 0, 0]`). This suppresses early filter weights on Sentinel-2 NIR (`B08`) and SWIR (`B11`, `B12`), which are critical for distinguishing Bengaluru trees vs Dhubri flooded croplands. **Actionable Recommendation:** Separate `VHR-RGB (0.5m)` stems cleanly from `MSI-6band (10m)` spectral stems via sensor-specific projection heads in future work rather than sharing channel weights directly.
2. **Regional Terrain Context Shift Without Target Labels (`Copernicus DEM + JRC GSW`):**
   - Injecting elevation (`~900 m` Bengaluru vs `~30 m` Dhubri Brahmaputra basin) without local adaptation slightly lowered OOD Macro-F1 (`0.0847 -> 0.0820`), confirming that non-stationary topographic covariates cannot generalize blindly across altitudes without local calibration.
3. **Global Multi-Label Pooling Interference (`BigEarthNet-19`):**
   - Shared trunk weights optimized for dense spatial localization (`SpaceNet`, `xView2`) degraded unseen-country (`Portugal`) BigEarthNet mAP (`0.4079 -> 0.3462`). Dense localization invariance differs from holistic scene multi-label pooling.
4. **xView2 Extreme Disaster Severity Imbalance (`Minor/Major/Destroyed`):**
   - Even with focal loss (`gamma=1.5`) and class weights `[0.25, 1, 2.5, 3, 3]`, `775k+` background pixels dominate `2.8k–14.8k` severe damage pixels on unseen tsunami/wildfire events (`Minor F1 = 0.0123`, `Major/Destroyed F1 = 0.0`), requiring building-instance cropping (`t1_mask` ROI crop) prior to damage classification in a two-stage pipeline.
5. **SEN12MS-CR 3-Epoch Unweighted Imbalance:**
   - Winter optical targets contain `92.81%` vegetation proxy pixels vs `<1.2%` water/built-up, causing short unweighted CE training (`3` epochs) to predict majority class (`0.9281` OA, `0.2407` Macro-F1) identically with SAR on or off (`zero_sar=True`), leaving the `SARModalityEncoder` gate untested under severe cloud-blackout masks.
