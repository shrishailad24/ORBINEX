# GeoShiftNet — Honest Categorization of Research Novelty

To preserve strict scientific defensibility under IEEE peer review, every component of GeoShiftNet–ORBINEX is categorized explicitly below:

## 1. Established Upstream Methods (Cited, Not Claimed Novel)
- **Multi-Scale Convolution & U-Net / Siamese Backbones:** Ronneberger et al. (2015); Daudt et al. (2018).
- **Masked Temporal Self-Attention:** Inspired by Garnot & Landrieu (2021) UTAE.
- **Deep CORAL & RBF MMD:** Sun et al. (2016); Gretton et al. (2012).
- **MC Dropout & Temperature Scaling:** Gal & Ghahramani (2016); Kendall & Gal (2017); Guo et al. (2017).
- **Area of Applicability (AOA) Dissimilarity Index:** Meyer & Pebesma (2021).
- **Apache Spark RDD / Spark SQL / MLlib & Tree Ensembles:** Zaharia et al. (2016); Meng et al. (2016); Breiman (2001); Chen & Guestrin (2016); Ke et al. (2017).

## 2. System & Big Data Engineering Integration
- Coupling **PySpark 3.5.5** (`local[2]`, RDD tile QC, SQL decile Population Stability Index, MLlib Random Forest) with **PyArrow 26.0.1** atomic Parquet Lake staging into a file-backed `GeoTile` PyTorch training pipeline on Windows without HDFS/winutils.exe.
- Integrating inference outputs, calibration gates, SHA-256 scene checksums, and Commercial VHR catalog guardrails into the live Next.js 16 **ORBINEX** geospatial platform (`/api/research/spark/*`, `/api/satellite/*`).

## 3. Genuine Proposed Research Contributions
1. **Coupled Dual-Gate Selective Geodesic Change Accounting:** Conditioning a WGS-84 geodesic 6×6 pixel transition matrix strictly on `(Gate 1 Uncertainty Pass) AND (Gate 2 Latent AOA DI Pass)` so shifted/ambiguous pixels (`56.17%` of Dhubri 2020->2021 overlap) abstain explicitly instead of corrupting inferred land-cover area change.
2. **Empirical Boundary-Condition Characterization Under Extreme Cross-Biome Shift:** Multi-seed proof on real Sentinel-2 imagery (`Bengaluru urban -> Dhubri rural Brahmaputra floodplain`, `PSI_max = 3.643251`) demonstrating two concrete failure mechanisms: (i) class-conditional pseudo-label negative transfer (`>= 0.70`) when source/target class priors diverge steeply (`Built-up` vs `Cropland`/`Water`), and (ii) OOD probability sharpening from source-fit temperature scaling (`T = 0.9136 < 1`).
3. **Reproducible End-to-End Leakage-Free Validation Protocol:** Spatial tile bootstrap CIs (`64` blocks), strict train-only normalization and val-only threshold calibration, plus automated validation gates that fail loudly (`GEOGRAPHIC_SHIFT_DETECTED`) rather than hiding OOD breakdown.

## 4. Explicitly Unverified / Future Work Hypotheses
- **Target-Domain Temperature Calibration / Conformal Prediction:** Expected to fix Gate 1 overconfidence (`T < 1`), not yet experimentally implemented.
- **Distributed Multi-Node YARN/K8s Cluster Scaling:** Not yet benchmarked beyond `local[2]`/`local[4]`; horizontal cluster speedup is an architectural projection, not an observed measurement.
- **Field-Verified Ground Truth Accuracy Assessment:** Current labels use ESA WorldCover 10m v100/v200 (`experimental_reference`), not field plots.
