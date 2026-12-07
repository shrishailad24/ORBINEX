# ORBINEX — Global System Limitations & Honest Risk Register

---

## 1. Scientific & Model Limitations

1. **Unmet 0.75 / 0.60 Global Macro-F1 Targets:** Current pilot LOCO evaluation over `10` `64×64` sites achieves `49.84%` best global OA (`0.1364` 10-class Macro-F1) because rare biomes (`Everglades Wetlands`, `Alpine Snow`, `Manaus Rainforest`) appear in only 1–2 sites, starving Leave-One-Continent-Out folds of training support. Larger multi-region supervised training (e.g., curated OpenEarthMap + DynamicEarthNet regions on GPU) is required before production LULC claims.
2. **ESA WorldCover Reference Product Uncertainty:** Global labels in this pilot come from ESA WorldCover v200 (`~74–77%` reported OA), NOT independent field surveys. Model agreement with WorldCover cannot establish field-verified physical accuracy.
3. **10 m Spatial Resolution Limits:** Sentinel-2 (`10 m`) cannot resolve individual small houses or narrow roads reliably. Model D & LandWatch explicitly block single-building claims when `gsd_m > 2.5 m`.
4. **Live Web Optical Preview Proxy Limitation:** Interactive web `/api/satellite/report` still evaluates RGB proxy composites unless fed native multi-band COGs via the Phase 5/Global pipeline — mitigated now by clear methodology separation and `PRELIMINARY` / `INCONCLUSIVE` evidence states in LandWatch UI.

---

## 2. Infrastructure & External Service Limitations

1. **CPU-Only / Tight Free RAM (`2.04 GB` Free):** Pretrained `Prithvi-EO-2.0-300M/600M` and `TerraMind` cannot be fine-tuned locally on this host. Only `Prithvi-EO-2.0-tiny-TL` (`129.26 MB`), `TorchGeo ResNet18`, and `GeoShiftNet-Global-SpectralFusion` (`48,778` params) run comfortably in CPU memory.
2. **Disk Space on `C:` (`0.89 GB` Free):** All dataset/model caches must remain explicitly pinned to `D:\`.
3. **MongoDB Atlas Blocked (`SSL alert number 80`):** Live database writes currently fall back transparently to `ISOLATED_LOCAL_STORE`.
4. **Apache Spark Local Mode Only (`local[2]`):** Verified for batch Parquet catalog indexing (`global_scene_manifest.parquet`), not multi-node cluster execution.
5. **Firebase Auth Unconfigured Locally:** Live Google/Email login in LandWatch remains blocked pending Firebase keys in `.env.local`.
