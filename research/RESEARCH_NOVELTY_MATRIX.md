# ORBINEX — GeoShiftNet Research Novelty Matrix & Falsifiable Boundary Conditions

| Capability / Component | Prithvi-EO-2.0 / SatMAE | UTAE (Garnot & Landrieu 2021) | Deep CORAL / MMD DA | Meyer & Pebesma (2021) AOA | **GeoShiftNet + PySpark-ORBINEX (Current System)** |
|---|---|---|---|---|---|
| **Engineering Data Lake & Provenance** | Pre-staged HDF5/Zarr | Pre-staged NumPy/NPY | Task-specific tensors | R raster dataframes | **Apache Spark 3.5.5 RDD QC + Spark SQL analytics + PyArrow atomic Parquet Lake + SHA-256 checksums** |
| **Irregular Cloud-Masked SITS** | 3D patches + fixed interpolation | Temporal attention mask support | Depends on encoder | Post-hoc (predictor agnostic) | Mask-aware spatial-temporal fusion (`(B,T,C,H,W)` + binary observation mask) |
| **Cross-Region Feature Alignment** | Fine-tuning on target labels | Supervised source only | Unsupervised covariance / kernel alignment | Diagnostic only | `ClassConditionalDomainAdapter` (masked CORAL/MMD at `>= 0.70` pseudo-label threshold) |
| **OOD Geographic Covariate Check** | No explicit AOA gate | No | Alignment loss only | **Yes** (weighted DI over raw features) | **Gate 2:** Standardized latent Dissimilarity Index (`DI`) over learned 32-D GeoShiftNet embeddings |
| **Uncertainty Quantification & Calibration** | Ensemble / wrapper | Softmax probability | Confidence pseudo-label gating | CV error modeling | **Gate 1:** MC Dropout predictive entropy + source validation temperature scaling |
| **Dual-Gate Transition Matrix** | None | None | None | Inference mask only | Strict `(Gate 1 AND Gate 2)` acceptance prior to WGS-84 geodesic 6×6 change accounting |
| **Empirical Finding Under Extreme Shift** | Large ViT pretraining | High regional accuracy | Prone to negative transfer | Accurately detects extrapolations | **Accurately triggers `GEOGRAPHIC_SHIFT_DETECTED` (`passed=false`); reveals CORAL negative transfer & `T<1` OOD miscalibration** |

## Strictly Evaluated Falsifiable Criteria (Bengaluru -> Dhubri, `spark-gs-real-v1`)

1. **Adaptation Hypothesis (`H_DA`):** Falsified on Bengaluru -> Dhubri extreme shift (`PSI_max = 3.643251`). `GeoShiftNet CORAL` (`0.1679 ± 0.0177` OOD Macro-F1) trailed `Siamese U-Net` (`0.2220 ± 0.0448`) and `XGBoost` (`0.1840 ± 0.0042`).
2. **Dual-Gate Selective Lift Hypothesis (`H_SG`):** Partially falsified on Bengaluru -> Dhubri seed 42: Gate 2 AOA (`AURC = 0.767901`) beat uncertainty-only (`AURC = 0.816100`), whereas Gate 1+2 combined (`AURC = 0.810784`, Selective OA `0.2029`) failed to improve over unconditional OOD OA (`0.2122`) because source-fit `T = 0.9136 < 1` induced overconfident OOD errors.
3. **Reliability Safety Gate Hypothesis (`H_SAFE`):** **Confirmed.** Automated Validation Gate cleanly halted unverified OOD deployment (`status: "GEOGRAPHIC_SHIFT_DETECTED"`, `passed: false`).
