# ORBINEX — GeoShiftNet Research Novelty Matrix & Falsifiable Criteria

| Capability | Prithvi-EO-2.0 / SatMAE | UTAE (Garnot & Landrieu 2021) | Class-Aware MMD / Deep CORAL SITS | Meyer & Pebesma (2021) AOA | **GeoShiftNet (Proposed)** |
|---|---|---|---|---|---|
| **Irregular Cloud-Masked SITS** | Fixed-slot / interpolation typical | Temporal attention mask support | Depends on encoder | Post-hoc (predictor agnostic) | Mask-aware spatial-temporal fusion (`(B,T,C,H,W)` + binary observation mask) |
| **Class-Conditional Cross-Region Alignment** | Via fine-tuning on target labels | None (supervised source) | Class prototypes + covariance/MMD | Diagnostic only (no alignment) | Masked class-conditional CORAL/MMD weighted by reliable target pseudo-labels |
| **OOD Geographic Covariate Check** | No explicit AOA threshold | No | Feature discrepancy loss only | **Yes** (`DI` weighted by predictor importance) | **Joint Gate 2:** Standardized DI + importance weighting computed over temporal latent embeddings |
| **Epistemic Predictive Uncertainty** | Via ensemble / MC Dropout wrapper | Softmax probability | Confidence pseudo-label weighting | Cross-validation error model | **Joint Gate 1:** MC Dropout / predictive entropy + temperature/ECE calibration |
| **Dual-Gate Selective Abstention** | No native AOA + entropy dual gate | No | Partial confidence masking during training | Inference masking (unpaired from DA) | Coupled **Gate 1 (Entropy/Variance) $\land$ Gate 2 (AOA DI)** abstention feeding 6×6 transitions |
| **Compute Envelope** | High (300M–600M ViT, multi-GPU) | Moderate (CNN + T-Attention) | Moderate | Lightweight post-hoc | **Dual profile:** Lightweight CPU-testable hybrid + pluggable GFM/baseline benchmark |

## What Result Would Falsify GeoShiftNet's Hypothesis?
1. If unadapted `Random Forest` / `XGBoost` / `UTAE` achieves equal or higher Macro F1 under geographic block holdout than GeoShiftNet with class-conditional alignment ($\lambda_{dom} > 0$) $\rightarrow$ **H1 / H3 falsified** (negative transfer or non-beneficial adaptation).
2. If Dual-Gate (`Uncertainty + AOA DI`) abstention produces **worse** risk-coverage AUC or higher ECE on out-of-region pixels than single-signal entropy-only abstention $\rightarrow$ **H3 / H4 falsified**.
3. If masked temporal attention does not improve seasonal/cloud-shifted validation over median single-composite baselines $\rightarrow$ **H2 falsified**.
