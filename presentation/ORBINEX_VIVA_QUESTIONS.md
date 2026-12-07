# ORBINEX + GeoShiftNet V2.1 — Faculty / Defense Viva Questions & Model Answers (15 Q&As)

### Q1. Why did the previous Dhubri PDF report show `~99.59 km²` area while the printed bounding box mathematically equals `88.72 km²`?
**Answer:** The interactive frontend computed a geodesic `5 km` square buffer (`[89.930018, 25.975084, 90.029982, 26.064916]`, whose exact WGS84 geodesic area is `99.5878 km²`). However, `report_generator.py` formatted that bounding box using `:.2f` (`[89.93, 25.98, 90.03, 26.06]`), rounding away `~1.09 km` of North–South span (`0.009832°` latitude), which shrinks the implied box to `88.72 km²`. We fixed `report_generator.py` to print `6` decimal places (`~0.11 m` precision) and explicitly distinguish the `104.35 km²` enclosing `EPSG:32645` UTM raster window and the `398.34 km²` (`10 km` radius) shared store preset.

### Q2. Why is applying `VGRR = (G-R)/(G+R)` or `VGBR = (G-B)/(G+B)` to Sentinel-1 imagery scientifically invalid?
**Answer:** Sentinel-1 C-band SAR (`5.405 GHz`) measures active microwave radar backscatter ($\sigma^0$ or $\gamma^0$ in decibels), governed by surface roughness, dielectric moisture, and double-bounce building geometry. It has no red, green, or blue optical reflectance bands. Preview PNGs of SAR scenes are colormapped single- or dual-polarization amplitudes, so taking `(G-R)/(G+R)` produces meaningless colormap artifacts. In V2, SAR imagery is routed strictly through $\gamma^0_{\text{dB}} = 10\log_{10}(\gamma^0)$ log-ratio processing (`VERIFIED_RTC_READY` on Planetary Computer) or blocked (`UNVERIFIED`) if uncalibrated previews are passed.

### Q3. What critical Sentinel-2 Collection-1 radiometric bug did you catch and fix during raster validation?
**Answer:** ESA Processing Baseline `04.00+` introduced a `+1000` DN BOA offset (`offset = -0.1`). We observed that Element84 Earth Search v1 sets `s2:processing_baseline = "05.00"/"05.10"` AND `raster:bands[0].offset = -0.1`, **yet also sets `earthsearch:boa_offset_applied = True`**, meaning Element84 already subtracted `1000` when building the COGs (verified directly via `SCL=6` water Red `DN = 699.5` and `SCL=4` vegetation Red `DN = 613`). Subtracting `1000` blindly caused double-subtraction, clamping water and dark forest to zero. Checking `pb >= 4.0 and not boa_offset_applied` eliminated the artifact completely.

### Q4. How do you know the observed Dhubri channel migration isn't an artifact of atmospheric haze or misalignment?
**Answer:** Three independent checks confirm physical reality:
1. Both optical scenes share identical `MGRS-45RYJ` `EPSG:32645` `10 m` affine transforms (`[10, 0, 793140, 0, -10, 2886400]`, **`0.0 m`** co-registration offset) and `99.911%` joint `SCL`-valid overlap.
2. Same-orbit ascending **Sentinel-1A C-band SAR RTC (`2020-02-20` vs `2024-02-23`)** — which penetrates cloud and winter haze completely — independently detects **`5.84 km²`** of specular water inundation darkening ($\Delta\text{VV} < -3\text{ dB}$) and **`22.83 km²`** of rough emergent bar increase ($\Delta\text{VV} > +3\text{ dB}$), matching the **`5.03 km²`** optical `MNDWI` channel migration and **`16.11 km²`** bar emergence.

### Q5. Why is the Sentinel-2 UTM raster window `104.35 km²` (`1,043,456` pixels) when the WGS84 AOI is `99.59 km²`?
**Answer:** At `90°E` inside UTM Zone `45N` (`central meridian 87°E`), grid north converges by `~1.3°` relative to true geographic north. Projecting a lat/lon rectangle into an axis-aligned `EPSG:32645` raster window requires an enclosing axis-aligned bounding box (`1024 × 1019` `10 m` pixels = `104.3456 km²`), adding `~4.8%` corner margin around the rotated WGS84 square.

### Q6. Explain why Xu's `MNDWI` outperforms McFeeters `NDWI` and visible `VGBR` on the Brahmaputra River.
**Answer:** The Brahmaputra carries high suspended glacial silt and runs adjacent to bright micaceous sandbars (*chars*) and peri-urban settlement. `VGBR` (Green−Blue) fails completely when water turbidity shifts blue/green scattering, and even `NDWI` (`Green - NIR`) can confuse shaded wet soil or urban shadows. Substituting `SWIR1` (`B11`, `1610 nm`) in **`MNDWI = (B03 - B11)/(B03 + B11)`** strongly absorbs water (`~6%` in water vs `~36%` in dry sand), cleanly separating open water (`+0.14` to `+0.25`) from dry sandbars (`-0.2` to `-0.4`).

### Q7. Why did GeoShiftNet V2.1 (`0.2358` F1) initially lag behind Siamese U-Net in V2 (`0.1929` F1), and how was it fixed?
**Answer:** Diagnostic experiments (`diagnose_shift_v2.py` & `continuation_v2.py`) proved that V2's engineered physics features + domain regularization suffered from radiometric distribution shift across cities and over-constrained bottleneck representations. Switching to raw 6-band input with radiometric jitter augmentation (`C8_SiameseV2_Raw6_RadJitter`) boosted OSCD out-of-distribution F1 from `0.1929` to **`0.2358 ± 0.0055`** (beating frozen `Siamese U-Net` `0.2220` F1 on identical splits, with OOD OA improving to `0.3909`).

### Q8. Your GeoShiftNet F1 score is ~24%, not 90%+. Does that mean ORBINEX failed?
**Answer:** No — confusing supervised OOD segmentation F1 (`~24%` on unseen cities in OSCD) with 90%+ in-domain classification accuracy is a common pitfall we explicitly avoid. Zero-shot urban change detection across international cities has sparse positive class balance (~5% changed pixels) and extreme sensor/architectural domain shift. ORBINEX pairs learned models with **Dual-Gate abstention** (refusing low-AOA / high-entropy predictions) and deterministic calibrated physics indices (`NDVI`, `MNDWI`, $\gamma^0_{\text{dB}}$) with uncertainty brackets rather than faking 95% claims.

### Q9. What role does Apache Spark / PySpark 3.5.5 play in ORBINEX instead of plain NumPy?
**Answer:** PySpark serves as the distributed ETL and experiment-governance backbone (`src/geoshiftnet/spark/` and `v2/spark_v2.py`): Spark RDDs validate tile integrity across thousands of patches (`256×256`), Spark SQL computes regional band statistics and cloud-mask QC summaries, Spark MLlib runs interpretable tabular baselines (Random Forest), and all structured experiment/feature records stage cleanly via PyArrow into columnar Parquet tables consumed by PyTorch DataLoaders.

### Q10. Why do you include Dual-Gate (Uncertainty + Area of Applicability) instead of softmax thresholding alone?
**Answer:** Neural networks frequently emit high-confidence softmax probabilities on out-of-distribution inputs (for instance, applying a model trained on European concrete roofs to Brahmaputra alluvial sandbars). Computing **epistemic entropy/margin** alongside covariate distance (**Area of Applicability — AOA** in feature space) allows GeoShiftNet to abstain (`INSUFFICIENT EVIDENCE` / `ABSTAIN`) whenever a test patch lies outside the training manifold.

### Q11. How are anniversary dates chosen in Dhubri (`2020-02-14` vs `2024-02-10`), and why does a `4`-day seasonal offset still require hydrology disclaimers?
**Answer:** Dry-season mid-February acquisitions (`4`-day Day-of-Year offset, `0.13` months) minimize monsoon cloud cover (`<0.4%`) and avoid peak July–September Brahmaputra flood inundation. Even with matched calendar dates, multi-year El Niño / snowmelt variability shifts low-flow river stage, so a `-12.08 km²` net MNDWI water change reflects both permanent alluvial bar accretion and minor inter-annual discharge variance.

### Q12. How does the PDF cryptographic SHA-256 verification digest prevent post-export tampering?
**Answer:** Before invoking ReportLab, `/api/satellite/report` serializes the canonical JSON payload (`aoi`, `before_observation`, `after_observation`, `change_analysis` excluding transient local file paths, plus `provenance`) and computes a `64`-character hexadecimal `SHA-256` digest printed on Page 6 (`fc051c39...` in V2). Any altered metric, scene ID, or AOI boundary invalidates the hash immediately.

### Q13. How does ORBINEX prevent generating hallucinated change dossiers when satellite imagery is unavailable?
**Answer:** `report_generator.py` and `route.ts` implement three strict report modes: `FULL_INTELLIGENCE_DOSSIER` (both epochs validated), `SINGLE_OBSERVATION_REPORT` (1 epoch validated — exits before change matrix), and `AVAILABILITY_REPORT` (0 epochs validated — exits after diagnostics table with zero fabricated statistics or heatmaps), matched by explicit UI availability blockers.

### Q14. Why do threshold sensitivity brackets (`±0.03`) matter in Earth Observation reporting?
**Answer:** Reporting a single deterministic pixel count (`17.8551 km²`) obscures decision-boundary sensitivity — especially under mild 2020 boundary-layer haze. Perturbing `ΔNDVI`, `ΔMNDWI`, and `ΔNDBI` thresholds by `±0.03` produces honest uncertainty intervals (e.g., `11.59–26.96 km²` for sandbar/brightening vs tight `4.99–5.05 km²` for water gain) alongside `0.0926 km²` of `SCL` cloud/shadow mask epistemic uncertainty.

### Q15. If you had 4 more weeks after tomorrow's presentation, what are your top 3 engineering priorities?
**Answer:** (1) Wire live Planetary Computer `sentinel-1-rtc` SAR $\gamma^0$ COG windowing directly into `/api/satellite/analyze` for all interactive browser workflows; (2) Train the multi-head GeoShiftNet V2.1 backbone on paired `SEN12MS` (SAR+Optical) and `SECOND` land-cover transitions; and (3) Validate Brahmaputra riverbank erosion zones near Dhubri against multi-season hydrological gauge records and Survey of India vector boundaries.
