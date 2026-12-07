# ORBINEX + GeoShiftNet — Data Quality & Leakage Audit (Unified Alias Report)

For full programmatic verification outputs, PySpark `3.5.5` Parquet audit results, SHA-256 checksums, and per-dataset isolation tables, see [DATA_LEAKAGE_AUDIT.md](file:///D:/orbinex-render-deploy/research/DATA_LEAKAGE_AUDIT.md) and `.cache/geoshiftnet/lake/experiments/metrics/spark_multimodal_inventory.json`.

- All **`6`** locally acquired multi-modal AI benchmarks (`spacenet-buildings-roads`, `xview2-disaster-damage`, `bigearthnet-multimodal`, `sen12ms-multimodal-dataset`, `oscd-sentinel2-benchmark`, `levir-cd-benchmark`) plus existing **`Bengaluru -> Dhubri`** Sentinel-2 WorldCover scenes pass strict **`group_overlap == []`** isolation across city, disaster event, country, and meteorological season boundaries.
- Normalization statistics (`fit_channel_stats` for Sentinel-2) and loss masks (`IGNORE_INDEX = -1` for missing/nodata pixels) prevent test leakage and label corruption.
