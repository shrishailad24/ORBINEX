# ORBINEX Phase 1 — Scientific AI Accuracy & Generalisation Improvement Plan

**Scope:** Geographic generalisation (`Bengaluru -> Dhubri`), multispectral consistency, uncertainty calibration, and selective abstention across preserved checkpoints on our `12`-thread CPU environment (`CUDA: False`).  
**Baseline Anchor:** [ACCURACY_AND_UX_BASELINE_AUDIT.md](./ACCURACY_AND_UX_BASELINE_AUDIT.md)

---

## 1. Scientific Diagnosis of the Geographic Generalisation Gap

1. **Multispectral Feature Shift (`11/12` features `PSI > 0.25`):**
   - `B08` exhibits `PSI = 1.6076` between Bengaluru (`mean = 0.1893`) and Dhubri (`mean = 0.1364`).
   - Turbid Brahmaputra water reflects higher Red/SWIR (`NDBI = +0.1856` vs Bengaluru `-0.16`), causing models trained purely on clear Bengaluru water to misclassify river water as `Built-up`.
2. **Severe Target Class-Prior Mismatch:**
   - `Water`: `2.165% -> 23.280%` (`10.8x`)
   - `Built-up`: `35.463% -> 1.384%` (`25.6x` drop)
   - `Bare soil / sediment`: `~1% -> ~7.5%`
3. **Label Noise Boundary in Dhubri Ground Truth:**
   - Canopy-occluded rural settlements in Dhubri carry ESA WorldCover `Built-up` labels beneath high-NDVI tree crowns (`mean NDVI = 0.8370`), setting an inherent Bayes ceiling on optical 10m classification.

---

## 2. Candidate Hypotheses & Safe CPU-Feasible Experiments (`phase8_generalisation`)

We test **5 non-destructive, zero-leakage hypotheses** (`src/geoshiftnet/phase8/generalisation_lab.py`):

| Track | Scientific Mechanism | Target Leakage Rule | Architecture / Weights |
|---|---|---|---|
| **E1 — Multi-Seed Baselines** | Establish reproducible `mean ± std` over `3` random seeds (`42, 43, 44`) for `MultiSeed_Ind_C8`, `MultiSeed_AdaBN_C8`, and `Siamese U-Net (ep12)` on identical frozen splits. | Zero target data touched | Preserved `v2_continuation` checkpoints |
| **E2 — Unsupervised AdaBN & Soft-AdaBN** | Re-estimate `BatchNorm2d` running mean/variance strictly on unlabeled target-region input tensors (`alpha = 0.5` and `1.0`, `with torch.no_grad():`), preserving convolutional filters untouched. | Zero target labels used | `MultiSeed_AdaBN_C8`, `MultiSeed_SoftAdaBN_C8`, `C5_SpectralAngle12_AdaBN` |
| **E3 — Unsupervised Target Band Z-Score Harmonization** | Standardize target reflectance bands by target unlabeled mean/std before feeding frozen weights to mitigate cross-biome atmospheric/radiometric shifts (`B08 PSI 1.61`). | Zero target labels used | `MultiSeed_AdaBN_C8`, `Siamese U-Net` |
| **E4 — L2-Normalized Physics + TorchGeo Linear Probe (`S2_ALL_MOCO`)** | Combine illumination-invariant L2 unit-norm direction of frozen `ResNet18 (S2_ALL_MOCO)` spatial features with 6 calibrated optical indices (`NDVI, NDWI, MNDWI, NDBI, NDMI, VisNIR`) + unsupervised target feature whitening (`3` seeds on Bengaluru `train` ONLY). | Supervised head fits ONLY Bengaluru `train` | `TorchGeo ResNet18 S2_ALL_MOCO` |
| **E5 — Multi-Seed Ensemble + Val-Only Temperature Scaling + Selective Abstention** | Average `3`-seed `MultiSeed_AdaBN_C8` probabilities, optimize `T >= 1.0` strictly on Bengaluru `val` NLL, and rank uncertainty via `0.7 * Entropy + 0.3 * MultiSeed Disagreement` to abstain cleanly under domain shift (`80%` / `70%` coverage). | Thresholds & `T` fit ONLY on Bengaluru `val` | `MultiSeed_AdaBN_C8` (`seed 42, 43, 44`) |

---

## 3. Guardrails & Reproducibility Commitments

- **No expensive GPU retraining:** Preserves all `63` `.pt` + `1` `.onnx` checkpoints; avoids unapproved compute on `Prithvi-EO-2.0-300M` or `Clay v1.5` on CPU.
- **No synthetic inflation:** Negative regressions (such as AdaBN overfitting dominant `Water`/`Vegetation` priors or hurting rare classes) will be recorded transparently in `AI_MODEL_COMPARISON.md` and `AI_GENERALISATION_REPORT.md`.
