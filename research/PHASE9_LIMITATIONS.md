# ORBINEX Phase 9 — Scientific Limitations, Risks & Production Gaps

> **Purpose:** Honest register of all unresolved limitations discovered during Phase 9 so LandWatch reports and academic presentations never overclaim global readiness.

---

## 1. AI Model & Taxonomy Limitations

1. **Zero Wetland & Bare-Soil Skill in Phase 8 Models:**
   - Across ALL `8` Phase 8/9 evaluation configurations (`Methods A–E3`), **`Everglades Wetlands` (`4,096` pixels) achieves `0.0000 OA` and `0.0000 F1`** because `Wetland` barely existed in Bengaluru training (`0.05%` support on `dhubri_2021`). `Bare soil / sediment` also scores `0.0000 F1` on `dhubri_2021` for `GeoShiftNet V2.1` (`0.0235` on `Siamese B`).
2. **Closed 6-Class Ontology Excludes Snow, Ice & Arid Biomes:**
   - Bengaluru's Phase 18 ontology cannot represent **Snow & Ice** (`95.9%` of `europe_alps_snow` mapped to `IGNORE_INDEX`) and conflates shrubland/grassland/savanna under a single `Vegetation` label (`GLOBAL10_TO_PHASE18_6`).
3. **Cross-Year Degradation (`dhubri_2020` vs `dhubri_2021`):**
   - Even with the best unsupervised intervention (`Self-ZScore`), Dhubri accuracy drops from **`0.562–0.573 OA` (`2021`)** to **`0.348–0.367 OA` (`2020`)** (`Macro-F1 ≈ 0.203–0.208`). One OOD year does not guarantee temporal stability across wet/dry years.
4. **Full AdaBN (`α = 1.0`) Fragility on Class-Imbalanced AOIs:**
   - Resetting `BatchNorm2d` running statistics (`α = 1.0`) assumes target batches share source class proportions. On homogeneous or small AOIs (`1–4` tiles), AdaBN collapses dark-water boundaries and destroys uncertainty ranking (`Error-AUROC` drops to `0.396–0.467`).

---

## 2. Dataset & Ground-Truth Limitations

1. **Global Pilot Chips Skew Heavily Urban (`60.4%` Built-up):**
   - Coordinates for `africa_nile_arid` (Cairo CBD), `australia_perth_coastal` (Perth CBD), `europe_munich_temperate` (Munich center), and `south_america_manaus_forest` (Manaus center) sit inside dense cities, causing majority-class-collapsed baselines (`Methods A/D`) to appear deceptively accurate on `OA` while failing non-urban classes.
2. **ESA WorldCover Reference Maps ≠ Survey Ground Truth:**
   - Global multi-continent scoring compares against **ESA WorldCover 10m v200** (`~74–77%` reported global map OA), not field-verified parcel labels. Reference map noise limits precision at small parcel scales (`10 m` GSD cannot confirm sub-`2.5 m` rooftop modifications).
3. **`SEN12MS-CR` Optical Scaling Quirk:**
   - Stored `s2_target` reflectance values (`mean = 1.09e-4`) are mis-scaled relative to `[0, 1]` Sentinel-2 L2A, blocking direct inference with Bengaluru S2 checkpoints until physical reflectance normalization is verified.
4. **No Trained SAR-Fusion Segmentation Checkpoint Yet:**
   - While Sentinel-1 SAR physics (`VV/VH` dB, linear conversion, optical-index blocking) are strictly isolated and verified on `SEN12MS-CR`, no multi-year SAR+Optical fused change detector checkpoint has been trained and globally validated across cloudy floodplains.

---

## 3. Infrastructure & Environment Blockers

1. **MongoDB Atlas Blocked (`HTTP 503`):** Atlas TLS/network connectivity remains unresolved in this environment; LandWatch operates on its isolated local store fallback cleanly, not live Atlas cloud persistence.
2. **PySpark JVM Sandbox & Pagefile Limits on This Host:**
   - Running the full `62`-test `pytest` suite inside a single sandboxed Windows process (`~16 GB` RAM with `C:` at `0.16 GB` free) hits Windows virtual-memory commit errors (`errno=1455`) and sandbox socket blocks (`WinError 10013`) in JVM Spark tests (`test_spark_*`), requiring split non-JVM pytest runs inside the sandbox.
3. **Next.js Dev Background Server OOM (`task-5962`):** Previously running Turbopack dev server (`task-5962`) exited under competing heavy Python RAM allocation; restart `next dev` standalone outside heavy Python runs when demonstrating the live UI.

---

## 4. Safe Claims Matrix for Presentation & LandWatch UI

| Claim | Status | Accurate Wording to Use |
|---|---|---|
| "ORBINEX reproduces Phase 8 Self-ZScore vs AdaBN causally across frozen & multi-year splits" | **SAFE (Verified)** | Unlabeled **Self-ZScore** drives the `~56–57% OA` gain on Dhubri 2021 (`+16.6` to `+22.1 pp`), whereas Full AdaBN (`α=1.0`) harms `GeoShiftNet V2.1`. |
| "LandWatch works globally with validated AI accuracy" | **DO NOT CLAIM** | Supervised validation covers **Bengaluru only (`~75% OA`)**; **Dhubri is experimental (`~56–57%` in 2021, `~35–37%` in 2020)**; unseen global biomes average `~0.27 Macro-F1` and `0% Wetland F1`. |
| "LandWatch displays honest verdicts & outside-coverage limits" | **SAFE (Implemented)** | Emits `CONFIRMED` / `PRELIMINARY` / `INCONCLUSIVE`, forces quality-blocked runs to `INCONCLUSIVE`, and flags outside-coverage AOIs explicitly. |
