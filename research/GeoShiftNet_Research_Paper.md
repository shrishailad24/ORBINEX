# GeoShiftNet: Dual-Gate Selective Geodesic Change Intelligence and Cross-Biome Generalization on an Apache Spark–PyTorch Sentinel-2 Platform

**Authors:** `[Author Name Placeholder 1]`, `[Author Name Placeholder 2]`, `[Author Name Placeholder 3]`  
**Affiliations:** `[Department / Institution Placeholder]`, `[City, Country Placeholder]`  
**Contact:** `[corresponding.author@institution.placeholder]`  
**Platform / Software Version:** ORBINEX v2.0.0-verified · Apache PySpark 3.5.5 · PyTorch 2.10.0+cpu · Benchmark Run `spark-gs-real-v1`

---

## Abstract

Operational multi-temporal satellite land-cover mapping frequently fails silently when models trained in one biogeographic region are deployed across unseen biomes without calibrated rejection mechanisms. We present **GeoShiftNet** integrated into the **ORBINEX** geospatial intelligence platform, coupling a local **Apache PySpark 3.5.5** and **PyArrow 26.0.1** Parquet data lake with a **PyTorch** masked spatial–temporal neural architecture and a **Dual-Gate selective prediction engine**. Unlike standard end-to-end classifiers that emit forced predictions on out-of-distribution (OOD) terrain, GeoShiftNet gates every pixel through both Monte Carlo Dropout epistemic entropy scaled via validation temperature fitting (Gate 1) and latent feature-space Area of Applicability Dissimilarity Index (Gate 2) before computing geodesic WGS-84 bi-temporal 6-class transition matrices. Using multi-date **Sentinel-2 L2A** observations (6 bands) paired with **ESA WorldCover 10 m** experimental reference labels across an urban source domain (Bengaluru, India: `72` train, `40` validation, `16` in-domain test tiles) and a rural floodplain OOD domain (Dhubri, Brahmaputra basin: `64` tiles in 2021 plus `64` in 2020), we conduct a zero-leakage multi-seed benchmark (`[42, 43, 44]`). Experimental results establish two critical negative-result findings: (1) severe urban-to-floodplain covariate shift (`PSI_max = 3.6433`, `MMD = 0.1802`, `37.88%` out-of-AOA pixels) causes class-conditional CORAL pseudo-label alignment (`>= 0.70`) to suffer negative transfer, leaving `GeoShiftNet (CORAL)` at `0.1679 ± 0.0177` OOD Macro-F1 behind unadapted `Siamese U-Net` (`0.2220 ± 0.0448`, `ECE = 0.1509`) and `XGBoost` (`0.1840 ± 0.0042`); and (2) single-domain validation temperature scaling (`T = 0.9136 < 1`) sharpens wrong OOD logits so Gate 1+2 selective accuracy (`0.2029`) drops slightly below unconditional OOD accuracy (`0.2122`), while latent AOA ranking alone (`AURC = 0.767901`) outperforms entropy (`0.816100`). Crucially, the coupled validation gate automatically halts unsafe deployment (`GEOGRAPHIC_SHIFT_DETECTED`, `passed = false`) and isolates `56.17%` unreliable pixels during 2020–2021 Dhubri change accounting (`43.83%` accepted overlap, `4.4976 km²` apparent transition).

## Index Terms

Sentinel-2, Land-Cover Change Detection, Out-of-Distribution Generalization, Area of Applicability, Uncertainty Quantification, Selective Prediction, Apache Spark, Domain Adaptation, Negative Transfer, ORBINEX.

---

## I. Introduction

Continuous medium-resolution Earth observation missions such as Sentinel-2 [1] enable continental-scale land-cover monitoring, yet operational transfer of supervised classifiers across distant geographic regimes remains unreliable [18], [19]. Urban expansion studies and peri-urban infrastructure corridors exhibit radically different spectral-structural manifolds than braided alluvial floodplains, where seasonal inundation, exposed riverine sandbars, and smallholder cropping alter surface reflectance distributions.

Recent Foundation Models and deep spatio-temporal networks—including Prithvi-EO-2.0 [8], SatMAE [9], and UTAE [7]—have advanced representation learning over Sentinel-2 Satellite Image Time Series (SITS). However, two pervasive weaknesses threaten operational geospatial intelligence systems:
1. **Unflagged Extrapolation & False Transitions:** Most deep segmentation and change pipelines produce categorical labels even when input imagery lies outside the training manifold, silently turning domain misclassifications into inflated area change numbers [17], [20].
2. **Unreliable Engineering Workflows:** Exploratory research notebooks often decouple data quality checks from model training or inadvertently leak spatial autocorrelation and validation thresholds across splits [18], [19]. Conversely, web frontends sometimes generate summary PDF dossiers even when historical or comparison satellite imagery is missing or unverified.

To address these gaps rigorously inside an operational geospatial web system (**ORBINEX**), we implemented **GeoShiftNet** on top of a reproducible **Apache PySpark 3.5.5** and **PyArrow 26.0.1** Parquet Lake, paired with strict evidence-gated STAC discovery and commercial VHR catalog isolation. Rather than claiming synthetic accuracy dominance, this study presents a complete, reproducible negative-transfer and selective-calibration characterization under real Sentinel-2 Bengaluru-to-Dhubri cross-biome transfer (`spark-gs-real-v1`).

---

## II. Background & Related Work

### A. Multispectral Satellite Benchmarks & Reference Products
Sentinel-2 MSI provides 10–20 m spectral bands suitable for regional vegetation, water, built-up, and agricultural monitoring [1]. Large benchmarks such as BigEarthNet [4], SEN12MS [5], PASTIS [7], and DynamicEarthNet [6] catalyzed supervised Earth observation, while global 10 m products—ESA WorldCover [2] and Dynamic World [3]—offer dense weak labels. However, as emphasized by Stehman and Foody [20], global map products carry systematic ~23–26% error rates (`~74–77%` global overall accuracy) and must be treated as experimental reference products rather than unquestionable field truth.

### B. Deep Architectures & Spatio-Temporal Adaptation
Fully convolutional U-Net [10] and Siamese U-Net change architectures [11], [12] remain strong spatial baselines for multispectral segmentation [13]. For irregular cloud-gapped SITS, Garnot and Landrieu introduced temporal self-attention (UTAE) [7], inspiring Transformer pretraining in SatMAE [9] and Prithvi-EO-2.0 [8]. When bridging geographically disjoint domains, Deep CORAL [15] aligns second-order feature covariances and Kernel MMD [16] aligns reproducing-kernel distributions [14]. Yet unsupervised pseudo-label alignment can degrade target accuracy when class priors diverge drastically between source and target landscapes [14].

### C. Spatial Validation, Uncertainty, AOA & Selective Prediction
Ecological and remote sensing literature establishes that non-spatial random splits inflate accuracy due to spatial autocorrelation [18], requiring spatially blocked splits and block bootstrap inference [19]. For deployment safety, Gal and Ghahramani [21] formalized Monte Carlo Dropout epistemic uncertainty, Kendall and Gal [22] separated epistemic from aleatoric terms in dense vision, and Guo et al. [23] introduced post-hoc temperature scaling (`T`). Independently, Meyer and Pebesma [17] proposed the Area of Applicability (`AOA`) Dissimilarity Index (`DI`) to flag covariate extrapolation in environmental mapping, while Geifman and El-Yaniv [24] studied selective risk-coverage trade-offs.

### D. Distributed Geospatial Data Engineering
Classical tree ensembles—Random Forests [25], XGBoost [26], and LightGBM [27]—remain competitive on spectral features. To manage multi-scene validation and analytics cleanly, Apache Spark [28], Spark MLlib [29], and spatial extensions [30], [31] provide SQL views, RDD integrity filtering, and Parquet columnar storage. On Windows single-host deployments lacking Hadoop HDFS/winutils binaries, pairing PyArrow atomic Parquet writers with native Spark SQL readers guarantees crash-safe local lake persistence without fragile cluster claims.

---

## III. Research Gaps & Falsifiable Hypotheses

Let `D_S` denote an urban source domain (Bengaluru) and `D_T` an unseen target floodplain domain (Dhubri). We test four falsifiable hypotheses under strict spatial holdout (`zero test leakage`):
- **H1 (Domain Alignment):** Does masked class-conditional CORAL adaptation (`lambda_dom = 0.1`) outperform unadapted spatial baselines (`U-Net`, `Siamese U-Net`) and gradient-boosted trees (`XGBoost`, `LightGBM`, `RF`) under severe urban-to-floodplain shift?
- **H2 (Masked Temporal Fusion):** Can a compact 4-head masked temporal attention encoder improve cross-region generalization over concatenated bi-temporal convolutions (`Siamese U-Net`) under `8`-epoch CPU training budgets?
- **H3 (Dual-Gate Selective Lift):** Does intersecting source-calibrated epistemic uncertainty (Gate 1) with latent AOA Dissimilarity Index (Gate 2) yield lower Area Under the Risk–Coverage Curve (`AURC`) than either signal alone under cross-biome transfer?
- **H4 (Automated Safety & Honest Change Accounting):** Can an automated PSI/MMD/AOA validation gate reliably block unsafe uncalibrated transfers (`GEOGRAPHIC_SHIFT_DETECTED`) and prevent shifted pixels from corrupting geodesic land-cover transition areas?

---

## IV. System Architecture & ORBINEX Integration

![Figure 1: Complete GeoShiftNet – ORBINEX Hybrid System Architecture](GeoShiftNet_Figures/fig1_system_architecture.png)

*Fig. 1. End-to-end GeoShiftNet–ORBINEX architecture spanning STAC acquisition, PySpark 3.5.5 local Parquet Lake processing, PyTorch modeling, Dual-Gate selective prediction, geodesic WGS-84 change computation, and Next.js 16 TypeScript API integration.*

The production platform integrates three coupled planes (Fig. 1):
1. **STAC & Satellite Intelligence Plane (`src/lib/satellite/`, `src/app/api/satellite/`):** Concentric temporal window search (`stac-client.ts`), AOI validation up to `40,000 km²` with 16-tile subdivision (`aoi.ts`), strict catalog-only Commercial VHR adapters (`airbus`, `planet`, `maxar`, `vhr-safety.ts`), and evidence-gated PDF dossier generation (`report/route.ts`, `report_generator.py`).
2. **Apache PySpark 3.5.5 Local Lake & Analytics Plane (`src/geoshiftnet/bigdata/`):** PyArrow atomic Parquet scene registry with SHA-256 checksums, Spark RDD tile validation, Spark SQL regional spectral summaries and decile Population Stability Index (`PSI`), plus Spark MLlib Random Forest benchmarking.
3. **PyTorch GeoShiftNet & Web Inspection Plane:** Hydrates validated `GeoTile` batches from Parquet manifests, trains/evaluates multi-seed neural and tree baselines, exports prediction/entropy/DI rasters and change JSONs, and surfaces telemetry live via `/api/research/spark/health`, `/api/research/spark/metrics`, and `GeoShiftResearchModal`.

---

## V. Big Data Engineering Architecture (Apache Spark / PySpark 3.5.5)

![Figure 2: Apache PySpark 3.5.5 Local Execution & Parquet Lake Architecture](GeoShiftNet_Figures/fig2_pyspark_bigdata_architecture.png)

*Fig. 2. Local Apache PySpark 3.5.5 (`local[2]`, JVM OpenJDK 17.0.17) and PyArrow 26.0.1 atomic Parquet Lake architecture integrated inside Windows ORBINEX without Hadoop winutils or HDFS.*

Because Windows hosts frequently lack native `winutils.exe` and distributed HDFS daemons, ORBINEX executes Spark strictly in verified local mode (`master="local[2]"`, `driver_memory="2g"`, `executor_memory="2g"`, `shuffle_partitions=4`, `arrow_enabled=true`, `parquet_compression="snappy"`)—transparently reported via `/api/research/spark/health` (`hadoop_winutils_present=false`, `hdfs_configured=false`). Parquet writes execute atomically through `pyarrow 26.0.1` temporary staging directories (`pyarrow_atomic_for_spark_sql_read`) before Spark SQL reads schemas and registers temporary analytical views (`satellite_scene_registry.parquet`, `satellite_tile_manifest.parquet`, `spark_sql_region_summary.parquet`). Within Spark MLlib [29], valid pixels (`96,384` across `12` partitions) undergo `VectorAssembler` feature vectorization and distributed Random Forest training (`30` trees, `maxDepth=7`).

---

## VI. Satellite Data Acquisition, Preprocessing & Dataset Registry

![Figure 3: Multi-Date Sentinel-2 Acquisition & Tile Slicing Pipeline](GeoShiftNet_Figures/fig3_acquisition_preprocessing.png)

*Fig. 3. Sentinel-2 L2A & ESA WorldCover ingestion, concentric STAC fallback, 6-band stacking, SHA-256 verification, and 256×32×32px spatial tile generation.*

Each regional scene is hashed deterministically (`SHA-256`) and sliced into `64` non-overlapping `32×32`-pixel tiles (`256` total tiles across 4 scenes). Observed scene metadata from `spark-gs-real-v1` is summarized in Table I.

### Table I: Verified Sentinel-2 L2A + ESA WorldCover Scene Registry (`spark-gs-real-v1`)
| Scene ID | Role | Window | Cloud | Tiles | NDVI | SHA-256 |
|---|---|---|---:|---:|---:|---|
| `bengaluru_peri_21` | `source` | `2021-03..12` | `0.58%` | `64/64` | `0.600` | `6922e81e` |
| `bengaluru_urb_21` | `source` | `2021-03..12` | `0.58%` | `64/64` | `0.459` | `e065d867` |
| `dhubri_brahma_20` | `before` | `2020-03..12` | `0.13%` | `64/64` | `0.376` | `df970a2a` |
| `dhubri_brahma_21` | `ood_tgt` | `2021-03..12` | `4.20%` | `64/64` | `0.522` | `7ed31f20` |

Six Harmonized Classes (`C = 6`) are derived from ESA WorldCover 10 m v100/v200 (`experimental_reference`): `0: Vegetation`, `1: Water`, `2: Built-up`, `3: Bare soil / sediment`, `4: Cropland`, and `5: Wetland`. Input tensors follow `(B, T, C_in, H, W)` paired with binary observation masks `M in {0,1}^{B×T×H×W}` masking clouds/nodata before normalization using training-only channel statistics `fit_channel_stats`.

---

## VII. GeoShiftNet Deep Learning Architecture

![Figure 4: GeoShiftNet Masked Spatial-Temporal Encoder & Domain Alignment Architecture](GeoShiftNet_Figures/fig4_geoshiftnet_architecture.png)

*Fig. 4. Internal forward flow of GeoShiftNet: multi-scale residual convolutions, masked 4-head temporal attention, domain-invariant residual projection (`D=32`), segmentation logits, and pseudo-label gated CORAL/MMD alignment.*

Implemented in `src/geoshiftnet/models/geoshiftnet.py` (`hidden_dim = 32` in `spark-gs-real-v1`), **GeoShiftNet** processes multi-temporal stacks `(B, T, C, H, W)` through four sequential modules:
1. **`MultiScaleSpatialEncoder` (`spatial_encoder.py`):** Per-timestep `3×3` stem (`GroupNorm` + `GELU`), `1×1` + dilated (`d=2`) multi-scale fusion branch with Dropout2d (`p = 0.2`), and squeeze-style channel excitation (`Conv 1×1 -> ReLU -> Conv 1×1 -> Sigmoid`) producing per-step maps `F_t in R^{D×H×W}`.
2. **`TemporalAttentionEncoder` (`temporal_encoder.py`):** Prepends learnable sinusoidal/Fourier temporal embeddings plus optional temporal gap encoding `dt`, applies Masked 4-Head Self-Attention (`MultiheadAttention`) across valid unmasked timestamps, adds a residual temporal MLP, and performs masked mean pooling into a `D`-dimensional spatial representation `Z_spatial`.
3. **Domain-Invariant Bottleneck & Classifier Head (`geoshiftnet.py`):** A `3×3` residual projection produces latent embeddings `Z in R^{B×D×H×W}` (used simultaneously for domain alignment and Gate 2 AOA distance), followed by `1×1 -> Dropout2d -> 1×1` classification logits `L in R^{B×6×H×W}`.
4. **Composite Training Objective (`losses.py`, `domain_adapter.py`):**
$$
\mathcal{L} = \mathcal{L}_{\text{CE}} + 0.35\,\mathcal{L}_{\text{Dice}} + \lambda_{\text{dom}}\,\mathcal{L}_{\text{DA}}(Z_S, Y_S, Z_T, \hat{Y}_T)
$$
where `lambda_dom = 0.1` (`spark-gs-real-v1`), `L_Dice` averages smooth per-class overlap (`smooth = 1e-5`), and `ClassConditionalDomainAdapter` matches class covariance matrices (`coral_loss`) across shared classes whenever target pseudo-label max softmax confidence meets `tau_pl = 0.70` (`>= 10` source and target samples per class), falling back to global covariance/MMD alignment otherwise.

---

## VIII. Dual-Gate Epistemic Uncertainty & Geographic Applicability Engine

![Figure 5: Dual-Gate Epistemic Uncertainty and Latent Area of Applicability Abstention](GeoShiftNet_Figures/fig5_dual_gate_mechanism.png)

*Fig. 5. Dual-Gate decision pipeline: Gate 1 scales MC Dropout predictive entropy via validation-fit temperature `T`; Gate 2 computes standardized Euclidean Dissimilarity Index (`DI`) over learned latent embeddings against training clusters.*

Every pixel prediction `(i, j)` passes two orthogonal reliability checks (`uncertainty.py`, `applicability.py`, `selective_prediction.py`):

### A. Gate 1: Calibrated Epistemic Entropy
Using `K` stochastic forward passes (`predict_with_mc_dropout`) with validation-fit temperature scaling `T` [23] (`fit_temperature_scaling` on `val_tiles` only):
$$
\bar{p}_c(x) = \frac{1}{K}\sum_{k=1}^{K} \operatorname{softmax}\!\left(\frac{\mathbf{z}^{(k)}(x)}{T}\right)_c, \qquad H_{\text{norm}}(x) = -\frac{\sum_{c=1}^{C} \bar{p}_c(x)\log \bar{p}_c(x)}{\log C} \in [0, 1]
$$
Gate 1 passes iff `H_norm(x) <= u_th` (calibrated on Bengaluru validation: `T = 0.9136`, `u_th = 0.4934`).

### B. Gate 2: Latent Area of Applicability (`AOA`)
Following Meyer and Pebesma [17], `GeoApplicabilityEstimator` standardizes training embeddings `Z_tr` and computes importance-weighted minimum Euclidean distance (`KDTree`) to nearest training prototypes normalized by mean pairwise training spread (`d_bar`), yielding the Dissimilarity Index `DI(x)` (`aoa_th = 0.5`).

### C. Coupled Decision Statuses
Intersecting both gates assigns five explicit operational states: `ACCEPTED`, `LOW_CONFIDENCE_REQUIRES_REVIEW` (fails Gate 1 only), `GEOGRAPHIC_SHIFT_DETECTED` (fails Gate 2 only), `INSUFFICIENT_EVIDENCE_BOTH_GATES_FAILED` (fails both), and `INVALID_OR_MASKED_OBSERVATION` (cloud/nodata).

---

## IX. Uncertainty-Aware Geodesic Land-Cover Change Engine

![Figure 6: Temporal Transition & Uncertainty-Aware Geodesic Change Workflow](GeoShiftNet_Figures/fig6_temporal_transition_workflow.png)

*Fig. 6. Bi-temporal transition logic (`dhubri_2020 -> dhubri_2021`): non-masked pixels passing Gate 1 and Gate 2 in BOTH epochs populate the WGS-84 geodesic 6×6 matrix; abstained pixels are quarantined explicitly.*

Let `g_t0(x)` and `g_t1(x)` denote Dual-Gate pass indicators at epochs `2020` and `2021` (`transition_matrix.py`). A pixel contributes to the 6×6 transition matrix **only if**:
$$
\text{valid}_{t_0}(x) \land \text{valid}_{t_1}(x) \land \big(g_{t_0}(x) = \text{ACCEPTED}\big) \land \big(g_{t_1}(x) = \text{ACCEPTED}\big)
$$
Pixel area is integrated strictly on the **WGS-84** ellipsoid via `pyproj.Geod` rather than constant degree approximations, yielding `54.3523 km²` across the `256×256`-pixel (`65,536` px) Dhubri AOI (`0.000829 km²/px`).

---

## X. Satellite Intelligence Workflow & Commercial VHR Guardrails

To solve pre-existing ORBINEX failure modes where users could initiate PDF dossier generation without verified imagery, the web pipeline enforces hard backend and frontend invariants:
- **`/api/satellite/compare`:** Validates numeric coordinates and dates before invoking concentric STAC discovery (`INVALID_AOI` returns HTTP `400` with verified preset coordinates).
- **`/api/satellite/vhr/order` & `vhr-safety.ts`:** Commercial adapters (Airbus, Planet, Maxar) return catalog/preview/quote metadata exclusively and block live ordering unless explicit authenticated operator authorization is supplied (`audit-logged`).
- **`/api/satellite/report`:** Confirmed free of duplicate object keys (`before_observation.image_path_or_url` and `after_observation.image_path_or_url` each occur once); refuses fabrication when observation pairs lack verified imagery.

---

## XI. Experimental Setup & Zero-Leakage Validation Protocol

![Figure 7: Geographic Holdout & Zero-Leakage Split Design](GeoShiftNet_Figures/fig7_geographic_evaluation_design.png)

*Fig. 7. Geographic partitioning (`CRS EPSG:4326`): Bengaluru source scenes split into 72 train / 40 validation / 16 in-domain test tiles; disjoint Dhubri Brahmaputra floodplain provides 64 OOD target tiles (2021) and 64 temporal baseline tiles (2020).*

All deep models (`U-Net`, `Siamese U-Net`, `GeoShiftNet CORAL`) and classical models (`XGBoost`, `LightGBM`, `sklearn Random Forest`) were trained and evaluated over **`3` deterministic seeds `[42, 43, 44]`** using `epochs=8`, `batch_size=16`, `hidden_dim=32`, `lambda_domain=0.1`, `use_class_weights=False` on a `12`-CPU Windows workstation (`torch 2.10.0+cpu`, `cuda_available=false`), alongside single-seed Spark MLlib RF (`seed=42`, `30` trees, `maxDepth=7`, `20,000` sampled train px from `96,384` total valid px).

**Zero-Leakage Proof (`split_validation`):**
- `spatial_leakage_violations: []`, `temporal_leakage_violations: []`.
- Channel normalization fit on `72` Bengaluru train tiles only.
- Dual-Gate thresholds (`T`, `u_th`, `aoa_th`) calibrated exclusively on `40` Bengaluru validation tiles.
- OOD confidence intervals computed over **`64` spatial `32×32` tile units** (`geo_block_bootstrap_ci`, `n_boot = 100`) to avoid spatial-autocorrelation optimism [18], [19].

---

## XII. Experimental Results & Comparative Benchmark Analysis

### A. Cross-Domain & In-Domain Quantitative Comparison (`spark-gs-real-v1`)

![Figure 8: Multi-Model Performance Under Bengaluru -> Dhubri Transfer](GeoShiftNet_Figures/fig8_model_performance_comparison.png)

*Fig. 8. Comparison of In-Domain Overall Accuracy (Bengaluru test), Out-of-Domain Overall Accuracy (Dhubri 2021), and mean ± SD OOD Macro-F1 across 3 seeds `[42, 43, 44]` (`spark-gs-real-v1`).*

### Table II: Model Benchmark Comparison Across 3 Seeds (`spark-gs-real-v1`, Bengaluru -> Dhubri 2021)
| Model | In-OA | In-F1 | OOD-OA | OOD Macro-F1 | ECE |
|---|---:|---:|---:|---:|---:|
| **XGBoost** | **`0.801 ± .001`** | **`0.683 ± .010`** | `0.261 ± .013` | `0.1840 ± .0042` | `0.450` |
| **RF (sklearn)** | `0.767 ± .004` | `0.667 ± .005` | `0.224 ± .047` | `0.1630 ± .0216` | `0.381` |
| **LightGBM** | `0.760 ± .026` | `—` | `0.218 ± .008` | `0.1611 ± .0099` | `0.667` |
| **Spark MLlib RF** | `0.770` | `0.651` | `0.200` | `0.1353` | `0.445` |
| **U-Net** | `0.756 ± .025` | `—` | `0.208 ± .019` | `0.1400 ± .0130` | `0.397` |
| **Siamese U-Net** | `0.715 ± .050` | `0.541 ± .039` | **`0.360 ± .113`** | **`0.2220 ± .0448`** | **`0.151`** |
| **GeoShiftNet CORAL** | `0.739 ± .005` | `0.574 ± .008` | `0.234 ± .019` | `0.1679 ± .0177` | `0.507` |

All seven models show catastrophic in-domain to OOD drop (e.g., GeoShiftNet drops from `0.5665` in-domain Macro-F1 on seed 42 to `0.1475` OOD Macro-F1, `ΔF1 = -0.4190`, 95% tile-bootstrap CI `[0.1009, 0.1517]`). Contrary to **H1/H2**, **Siamese U-Net** attains the highest OOD Macro-F1 (`0.2220 ± 0.0448`) and best calibration (`ECE = 0.1509`), while **XGBoost** dominates in-domain (`0.8009 ± 0.0013` OA).

### B. Root-Cause Analysis of Negative Transfer (Domain & Shift Breakdown)
Spark SQL decile analytics and GeoShiftNet latent drift diagnostics explain this reversal quantitatively:
- **Spectral Covariate Shift:** Near-infrared reflectance `B08_mean` shifts by `PSI = 1.5965`, `NDBI = 0.7672`, `NDWI = 0.7471`, `MNDWI = 0.6460`, and `NDVI = 0.4531`. In 32-D latent space, `PSI_max = 3.6433` (`PSI_mean = 0.8976`), `MMD = 0.1802`, and `37.88%` of Dhubri pixels exceed `aoa_th = 0.5`.
- **Extreme Prior Mismatch & Pseudo-Label Error Reinforcement:** Dhubri 2021 consists predominantly of `Cropland` (`34,034` valid px) and `Water` (`15,257` px) with minimal `Built-up` (`907` px). On seed 42, GeoShiftNet misclassifies `26,506` Cropland pixels as `Vegetation` and `10,546` Water pixels as `Built-up`. When `ClassConditionalDomainAdapter` reinforces high-confidence (`>= 0.70`) wrong target predictions via CORAL covariance alignment, class representations corrupt rather than align (`0.1679` OOD F1 vs `0.2220` unadapted Siamese U-Net).

### C. Calibration, Risk–Coverage & Geodesic Change Analysis

![Figure 9: Risk–Coverage Curve and Dual-Gate Abstention Behavior Under OOD Transfer](GeoShiftNet_Figures/fig9_risk_coverage_analysis.png)

*Fig. 9. Empirical Dual-Gate risk–coverage curve (`AURC = 0.810784` vs `0.767901` applicability-only and `0.816100` uncertainty-only) and Dhubri 2021 gate breakdown (`seed=42`).*

### Table III: Dual-Gate Calibration & Change Summary (`spark-gs-real-v1`, `seed=42`)
| Metric / Status | In-Domain (Bengaluru) | Out-of-Domain (Dhubri 2021) |
|---|---:|---:|
| Calibrated Parameters | `T = 0.9136`, `u_th = 0.4934`, `aoa_th = 0.5` | Applied zero-leakage from val |
| Accepted Coverage Rate (%) | `83.51%` | `62.12%` (`37.88%` abstained) |
| `LOW_CONFIDENCE_REQUIRES_REVIEW` | `16.05%` | `26.96%` |
| `GEOGRAPHIC_SHIFT_DETECTED` | `0.12%` | `2.31%` |
| `INSUFFICIENT_EVIDENCE_BOTH_GATES` | `0.32%` | `8.61%` |
| Selective vs. Unconditional OOD OA | `—` | `0.2029` (Selective) vs `0.2122` (All) |
| Validation Safety Gate Output | `GEOGRAPHIC_SHIFT_DETECTED` | **`passed: false`** |

Evaluating **H3**, validation temperature scaling yielded `T = 0.9136 < 1`, sharpening logits on shifted classes so accepted OOD pixels actually had slightly lower accuracy (`0.2029`, ECE `0.6523`) than all pixels (`0.2122`). By contrast, `GeoApplicabilityEstimator` (`AURC = 0.767901`) strictly outperformed entropy (`0.816100`), confirming that feature-space distance remains informative when softmax calibration breaks down.

Evaluating **H4**, only **`43.83%`** of Dhubri 2020–2021 pixels passed both temporal gates (`53.35%` low confidence, `2.82%` shift abstained). Within accepted pixels (`18.88%` changed, `4.4976 km²` geodesic area), apparent transitions such as `Built-up -> Vegetation` (`3,945` px, `3.2718 km²`) and `Built-up -> Water` (`1,187` px, `0.9844 km²`) expose residual domain misclassification of wet alluvial bars as Built-up in 2020 rather than physical building demolition—further justifying the hard Validation Gate halt (`passed: false`).

### D. Cross-Artifact Reconciliation With Pilot & Phase 18 Runs
As reconciled in `GEOSHIFTNET_EXPERIMENT_RECONCILIATION.md`, early synthetic `16×16` pilot tests (`experiment_results.json`) showed tree baselines (`LightGBM 0.4130`) above uncalibrated GeoShiftNet (`0.2238`, pre-fix `0.0` coverage). Prior Phase 18 real validation (`phase18_real_validation.json`, `local[4]`, `40` MLlib trees, `10` models) independently matched the primary `spark-gs-real-v1` finding: **Siamese U-Net ranked #1** (`0.2249` OOD F1, `ECE = 0.1697`), ahead of `GeoShiftNet Class-MMD` (`0.1889`), `XGBoost` (`0.1876`), and `GeoShiftNet CORAL` (`0.1854`).

---

## XIII. PySpark Big Data Performance & Scalability Profile

![Figure 10: Stage Execution Breakdown for Apache Spark 3.5.5 + PyTorch Pipeline](GeoShiftNet_Figures/fig10_spark_performance_analysis.png)

*Fig. 10. Observed 9-stage runtime distribution (`817.7535s` total) across Spark ETL, MLlib Random Forest, and 3-seed PyTorch execution on CPU (`local[2]`).*

Stage timings quantify real overhead on a `12`-CPU host (`cuda_available=false`): a sequential Python scan of `256` tiles completes in **`0.4286s`**, whereas Spark RDD + atomic Parquet QC requires **`49.7092s`**, scene registry write **`13.8057s`**, SQL analytics **`13.2750s`**, hydration **`14.3504s`**, MLlib RF (`96,384` px) **`119.1485s`**, and 3 PyTorch seeds **`194.30s` / `177.05s` / `174.83s`** (`peak_driver_rss_mb` logged as unmeasured `0.0`). On single-node 256-tile workloads, Spark does not accelerate runtime; its value lies in strict schema validation, PSI drift computation, MLlib benchmarking, and atomic Lake lineage. Multi-node horizontal speedup remains unverified on cluster hardware.

---

## XIV. Scientific Limitations, Threats to Validity & Future Work

1. **ESA WorldCover Label Noise:** Global reference accuracy (`~74–77%`) conflates model transfer error with reference label disagreements between Bengaluru trees/buildings and Brahmaputra croplands/wetlands.
2. **Temperature Overconfidence (`T < 1`):** Single-domain validation scaling worsened OOD selective accuracy (`0.2029` vs `0.2122`). Future work should test target-aware entropy regularization, energy-based OOD scoring, or split conformal prediction sets.
3. **Negative Transfer Under Class Prior Shift:** Replacing unweighted pseudo-label (`>= 0.70`) covariance alignment with prior-balanced optimal transport or frozen Siamese backbones (`Siamese U-Net` `0.2220` F1 / `0.1509` ECE) is strongly warranted.
4. **CPU & Local Spark Scope:** Multi-node YARN/Kubernetes cluster scaling, GPU training, and field-surveyed plot ground truthing remain future deployment milestones.

---

## XV. Conclusion

Integrating **GeoShiftNet**, **Dual-Gate selective prediction**, and **Apache PySpark 3.5.5** inside **ORBINEX** delivers an honest, leak-free geospatial intelligence system that fails safely when confronted with extreme cross-biome shift (`PSI_max = 3.6433`). Our 3-seed Sentinel-2 study (`spark-gs-real-v1`) demonstrates that blindly applying class-conditional CORAL (`0.1679 ± 0.0177` OOD Macro-F1) and source temperature scaling (`T = 0.9136`) across urban-to-floodplain transitions harms generalization relative to simpler `Siamese U-Net` (`0.2220 ± 0.0448`, `ECE = 0.1509`) and `XGBoost` (`0.1840 ± 0.0042`) baselines, whereas latent `AOA` dissimilarity ranking (`AURC = 0.767901`) and automated safety gates (`GEOGRAPHIC_SHIFT_DETECTED`, `passed = false`) successfully prevent silent map corruption.

---

## References

[1] M. Drusch et al., "Sentinel-2: ESA's Optical High-Resolution Mission for GMES Operational Services," *Remote Sens. Environ.*, vol. 120, pp. 25–36, 2012, doi: 10.1016/j.rse.2011.11.026.  
[2] D. Zanaga et al., "ESA WorldCover 10 m 2021 v200," Zenodo, 2022, doi: 10.5281/zenodo.7254221.  
[3] C. F. Brown et al., "Dynamic World, Near real-time global 10 m land use land cover mapping," *Sci. Data*, vol. 9, p. 251, 2022, doi: 10.1038/s41597-022-01307-4.  
[4] G. Sumbul, M. Charfuelan, B. Demir, and V. Markl, "BigEarthNet: A Large-Scale Benchmark Archive for Remote Sensing Image Understanding," in *Proc. IEEE IGARSS*, 2019, pp. 5901–5904, doi: 10.1109/IGARSS.2019.8900532.  
[5] M. Schmitt, L. H. Hughes, C. Qiu, and X. X. Zhu, "SEN12MS – A Curated Dataset of Georeferenced Multi-Spectral Sentinel-1/2 Imagery for Deep Learning and Data Fusion," *ISPRS Ann. Photogramm. Remote Sens. Spatial Inf. Sci.*, vol. IV-2/W7, pp. 153–160, 2019, doi: 10.5194/isprs-annals-IV-2-W7-153-2019.  
[6] A. Toker et al., "DynamicEarthNet: Daily Multi-Spectral Satellite Dataset for Semantic Change Segmentation," in *Proc. IEEE/CVF CVPR*, 2022, pp. 21158–21167, doi: 10.1109/CVPR52688.2022.02048.  
[7] V. S. F. Garnot and L. Landrieu, "Panoptic Segmentation of Satellite Image Time Series with Convolutional Temporal Attention Networks," in *Proc. IEEE/CVF ICCV*, 2021, pp. 4872–4881, doi: 10.1109/ICCV48922.2021.00483.  
[8] D. Szwarcman et al., "Prithvi-EO-2.0: A Versatile Multi-Temporal Foundation Model for Earth Observation Applications," *IEEE Trans. Geosci. Remote Sens.*, 2025, doi: 10.1109/TGRS.2025.3642610.  
[9] Y. Cong et al., "SatMAE: Pre-training Transformers for Temporal and Multi-Spectral Satellite Imagery," in *Adv. Neural Inf. Process. Syst. (NeurIPS)*, vol. 35, pp. 197–211, 2022.  
[10] O. Ronneberger, P. Fischer, and T. Brox, "U-Net: Convolutional Networks for Biomedical Image Segmentation," in *MICCAI*, LNCS vol. 9351, pp. 234–241, 2015, doi: 10.1007/978-3-319-24574-4_28.  
[11] R. C. Daudt, B. Le Saux, and A. Boulch, "Fully Convolutional Siamese Networks for Change Detection," in *Proc. IEEE ICIP*, 2018, pp. 4063–4067, doi: 10.1109/ICIP.2018.8451652.  
[12] R. C. Daudt, B. Le Saux, A. Boulch, and Y. Gousseau, "Urban Change Detection for Multispectral Earth Observation Using Convolutional Neural Networks," in *Proc. IEEE IGARSS*, 2018, pp. 2115–2118, doi: 10.1109/IGARSS.2018.8518015.  
[13] X. X. Zhu et al., "Deep Learning in Remote Sensing: A Comprehensive Review and List of Resources," *IEEE Geosci. Remote Sens. Mag.*, vol. 5, no. 4, pp. 8–36, 2017, doi: 10.1109/MGRS.2017.2762307.  
[14] D. Tuia, C. Persello, and L. Bruzzone, "Domain Adaptation for the Classification of Remote Sensing Data: An Historical Overview," *IEEE Geosci. Remote Sens. Mag.*, vol. 4, no. 2, pp. 41–57, 2016, doi: 10.1109/MGRS.2016.2548504.  
[15] B. Sun, J. Feng, and K. Saenko, "Return of Frustratingly Easy Domain Adaptation," in *Proc. AAAI Conf. Artif. Intell.*, vol. 30, no. 1, pp. 2058–2065, 2016, doi: 10.1609/aaai.v30i1.10306.  
[16] A. Gretton, K. M. Borgwardt, M. J. Rasch, B. Schölkopf, and A. Smola, "A Kernel Two-Sample Test," *J. Mach. Learn. Res.*, vol. 13, no. 25, pp. 723–773, 2012.  
[17] H. Meyer and E. Pebesma, "Predicting into unknown space? Estimating the area of applicability of spatial prediction models," *Methods Ecol. Evol.*, vol. 12, no. 9, pp. 1620–1633, 2021, doi: 10.1111/2041-210X.13650.  
[18] P. Ploton et al., "Spatial validation reveals poor predictive performance of large-scale ecological mapping models," *Nature Commun.*, vol. 11, p. 4540, 2020, doi: 10.1038/s41467-020-18321-y.  
[19] D. R. Roberts et al., "Cross-validation strategies for data with temporal, spatial, hierarchical, or phylogenetic structure," *Ecography*, vol. 40, no. 8, pp. 913–929, 2017, doi: 10.1111/ecog.02881.  
[20] S. V. Stehman and G. M. Foody, "Key issues in rigorous accuracy assessment of land cover products," *Remote Sens. Environ.*, vol. 231, p. 111199, 2019, doi: 10.1016/j.rse.2019.05.018.  
[21] Y. Gal and Z. Ghahramani, "Dropout as a Bayesian Approximation: Representing Model Uncertainty in Deep Learning," in *Proc. ICML*, PMLR vol. 48, pp. 1050–1059, 2016.  
[22] A. Kendall and Y. Gal, "What Uncertainties Do We Need in Bayesian Deep Learning for Computer Vision?," in *Adv. Neural Inf. Process. Syst. (NIPS)*, vol. 30, pp. 5574–5584, 2017.  
[23] C. Guo, G. Pleiss, Y. Sun, and K. Q. Weinberger, "On Calibration of Modern Neural Networks," in *Proc. ICML*, PMLR vol. 70, pp. 1321–1330, 2017.  
[24] Y. Geifman and R. El-Yaniv, "SelectiveNet: A Deep Neural Network with an Integrated Reject Option," in *Proc. ICML*, PMLR vol. 97, pp. 2151–2159, 2019.  
[25] L. Breiman, "Random Forests," *Mach. Learn.*, vol. 45, no. 1, pp. 5–32, 2001, doi: 10.1023/A:1010933404324.  
[26] T. Chen and C. Guestrin, "XGBoost: A Scalable Tree Boosting System," in *Proc. ACM SIGKDD*, 2016, pp. 785–794, doi: 10.1145/2939672.2939785.  
[27] G. Ke et al., "LightGBM: A Highly Efficient Gradient Boosting Decision Tree," in *Adv. Neural Inf. Process. Syst. (NIPS)*, vol. 30, pp. 3146–3154, 2017.  
[28] M. Zaharia et al., "Apache Spark: A Unified Engine for Big Data Processing," *Commun. ACM*, vol. 59, no. 11, pp. 56–65, 2016, doi: 10.1145/2934664.  
[29] X. Meng et al., "MLlib: Machine Learning in Apache Spark," *J. Mach. Learn. Res.*, vol. 17, no. 34, pp. 1–7, 2016.  
[30] J. Yu, J. Wu, and M. Sarwat, "GeoSpark: A Cluster Computing Framework for Processing Large-Scale Spatial Data," in *Proc. ACM SIGSPATIAL*, 2015, Art. no. 70, doi: 10.1145/2820783.2820860.  
[31] Y. Ma et al., "Remote sensing big data computing: Challenges and opportunities," *Future Gener. Comput. Syst.*, vol. 51, pp. 47–60, 2015, doi: 10.1016/j.future.2014.10.029.  
