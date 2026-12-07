"""ORBINEX Phase 6 — Pretrained EO Model Audit, Forward-Pass, Dhubri PSI & SAR Separation Tests."""

from __future__ import annotations

import os
from pathlib import Path

import numpy as np
from PIL import Image
import pytest
import torch

from src.geoshiftnet.phase6.pretrained_eval import (
    TORCH_CACHE_DIR,
    FrozenResNetDenseExtractor,
    analyze_dhubri_geographic_generalisation,
    audit_existing_checkpoints,
    evaluate_pretrained_ecosystem,
)
from src.lib.satellite.analyzer import analyze_changes


def test_phase6_checkpoint_audit_and_ecosystem_metadata():
    audit = audit_existing_checkpoints()
    assert audit["existing_orbinex_pt_count"] == 63
    assert audit["existing_onnx_count"] >= 1
    assert audit["missing_or_architecture_only"]["ChangeFormer_MiT_B1"] == "CHECKPOINT_MISSING"
    assert "Prithvi_EO_2_0_300M" in audit["missing_or_architecture_only"]

    candidates = evaluate_pretrained_ecosystem()
    names = {c["candidate"] for c in candidates}
    assert "TorchGeo ResNet50 (SENTINEL2_RGB_SECO)" in names
    assert "TorchGeo ResNet18 (SENTINEL2_ALL_MOCO)" in names
    assert "TorchGeo ResNet50 (SENTINEL1_ALL_MOCO)" in names
    assert "IBM-NASA Prithvi-EO-2.0-300M" in names
    assert "Clay Foundation Model v1.5" in names

    # Ensure Prithvi is never marked CPU-feasible or weight-ready falsely
    prithvi = next(c for c in candidates if c["candidate"] == "IBM-NASA Prithvi-EO-2.0-300M")
    assert prithvi["cpu_feasible"] is False
    assert "ARCHITECTURE_VERIFIED" in prithvi["integration_status"]


def test_torchgeo_pretrained_weights_load_and_finite_dense_features():
    import torchgeo.models as gm

    os.environ["TORCH_HOME"] = str(TORCH_CACHE_DIR)
    ckpt_dir = TORCH_CACHE_DIR / "hub" / "checkpoints"
    expected_rgb = ckpt_dir / "resnet50_sentinel2_rgb_seco-018bf397.pth"
    expected_s1 = ckpt_dir / "resnet50_sentinel1_all_moco-906e4356.pth"
    assert expected_rgb.exists(), f"Missing cached TorchGeo SeCo weights: {expected_rgb}"
    assert expected_s1.exists(), f"Missing cached TorchGeo S1 MoCo weights: {expected_s1}"

    s2_backbone = gm.resnet50(weights=gm.ResNet50_Weights.SENTINEL2_RGB_SECO)
    s2_ext = FrozenResNetDenseExtractor(s2_backbone)
    x_s2 = torch.randn(2, 3, 64, 64)
    feat_s2 = s2_ext.forward_spatial(x_s2, target_hw=(32, 32), batch_size=2)
    assert feat_s2.shape == (2, 768, 32, 32)
    assert torch.isfinite(feat_s2).all()

    s1_backbone = gm.resnet50(weights=gm.ResNet50_Weights.SENTINEL1_ALL_MOCO)
    s1_ext = FrozenResNetDenseExtractor(s1_backbone)
    x_s1 = torch.randn(2, 2, 64, 64)
    feat_s1 = s1_ext.forward_spatial(x_s1, target_hw=(32, 32), batch_size=2)
    assert feat_s1.shape == (2, 768, 32, 32)
    assert torch.isfinite(feat_s1).all()


def test_dhubri_geographic_generalisation_shift_diagnosis():
    report = analyze_dhubri_geographic_generalisation()
    assert "splits" in report
    assert report["splits"]["train"]["num_tiles"] == 72
    assert report["splits"]["dhubri_2021"]["num_tiles"] == 64
    assert "feature_shift_train_vs_dhubri2021" in report
    psi_vals = report["feature_shift_train_vs_dhubri2021"]
    assert sum(1 for v in psi_vals.values() if v["psi_10bin"] > 0.25) >= 10
    assert psi_vals["B08"]["psi_10bin"] > 1.0
    assert report["per_class_spectral_means"]["Water"]["dhubri_2021"]["NDBI"] > 0.0


def test_analyzer_sar_mode_disables_optical_vegetation_proxies():
    rng = np.random.default_rng(7)
    before_arr = rng.integers(40, 140, size=(64, 64, 3), dtype=np.uint8)
    after_arr = before_arr.copy()
    # Strong structural backscatter spike (+80 DN) + dark water specular patch (-60 DN)
    after_arr[8:24, 8:24, :] = 220
    after_arr[36:52, 36:52, :] = 10

    b_img = Image.fromarray(before_arr, mode="RGB")
    a_img = Image.fromarray(after_arr, mode="RGB")
    report, heatmap = analyze_changes(b_img, a_img, total_area_km2=4.0, sensor_family="SAR")

    assert report["metrics_available"] is True
    assert report["metrics"]["vegetation_loss_pct"] == 0.0
    assert report["metrics"]["vegetation_gain_pct"] == 0.0
    assert report["metrics"]["builtup_disturbance_pct"] > 0.0
    assert report["metrics"]["water_gain_pct"] > 0.0
    assert report["methodology"]["sensor_family"] == "SAR"
    assert "Optical Indices Disabled" in report["methodology"]["mode"]
    assert "No optical NDVI/NDWI was computed" in report["limitations"]
    assert heatmap.size == (64, 64)
