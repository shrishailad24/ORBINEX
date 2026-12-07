# ORBINEX + GeoShiftNet — Multi-Task Training Summary

See full strategy tables, curves, and Bengaluru->Dhubri ablation numbers in [MULTI_DATASET_EXPERIMENT_RESULTS.md](file:///D:/orbinex-render-deploy/research/MULTI_DATASET_EXPERIMENT_RESULTS.md) and root-cause analysis in [ACCURACY_AND_GENERALISATION_REPORT.md](file:///D:/orbinex-render-deploy/research/ACCURACY_AND_GENERALISATION_REPORT.md).

- **Best Strategy for Cross-City Infrastructure (`SpaceNet SN2`):** Strategy D (`F1 = 0.4747`, `+17.56 pts`).
- **Best Strategy for Sentinel-2 Multi-City Change (`OSCD`):** Strategy D (`F1 = 0.2468`, `+14.12 pts`).
- **Best Strategy for Roads (`SpaceNet SN3`):** Strategy C (`F1 = 0.6230`, `+8.39 pts`).
- **Best Strategy for Multi-Label Country Transfer (`BigEarthNet-19`):** Strategy B dataset-specific (`mAP = 0.4079`).
- **Best Preserved LULC Baseline (`Bengaluru -> Dhubri`):** Preserved `spark-gs-real-v1` `Siamese U-Net` (`OOD Macro-F1 = 0.2220`, `ECE = 0.1509`); scratch 6-band `GeoShiftMultiTaskNet` achieved `0.1793` OOD Macro-F1 vs `0.0847` when pretrained on zero-padded VHR RGB benchmarks.
