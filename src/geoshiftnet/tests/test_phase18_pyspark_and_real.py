"""Phase 18 Verification Tests: PySpark Big Data Pipeline, Siamese U-Net, Calibration & Real Benchmark Guards."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pytest

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.geoshiftnet.bigdata import check_pyspark_runtime, run_pyspark_geospatial_pipeline  # noqa: E402
from src.geoshiftnet.experiments.experiment_manager import generate_synthetic_multidomain_benchmark  # noqa: E402
from src.geoshiftnet.models import SiameseUNetBaseline, calibrate_dual_gate_thresholds, compute_aurc, train_and_eval_torch_baseline  # noqa: E402


def test_siamese_unet_and_calibrated_dual_gate_helpers():
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=42, tile_size=16)
    model, probs, summary = train_and_eval_torch_baseline("siamese_unet", src_tiles, tgt_tiles, epochs=3, seed=42)
    assert isinstance(model, SiameseUNetBaseline)
    assert probs.shape == (len(tgt_tiles), 16, 16, 6)
    assert summary.param_count > 0

    ent = np.array([[[0.2, 0.4], [0.6, 0.9]]], dtype=np.float32)
    di = np.array([[[0.4, 0.7], [0.9, 1.8]]], dtype=np.float32)
    val = np.array([[[True, True], [True, True]]])
    cal = calibrate_dual_gate_thresholds(ent, di, val, target_in_domain_coverage=0.80)
    assert 0.25 <= cal["uncertainty_threshold"] <= 0.92
    assert cal["aoa_threshold"] >= 0.5

    aurc = compute_aurc([{"coverage": 0.2, "risk": 0.1}, {"coverage": 0.6, "risk": 0.3}, {"coverage": 1.0, "risk": 0.5}])
    assert abs(aurc - 0.3) < 1e-4


def test_pyspark_geospatial_pipeline_end_to_end():
    rt = check_pyspark_runtime()
    assert rt["available"] is True

    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=42, tile_size=16)
    try:
        summary = run_pyspark_geospatial_pipeline(
            train_tiles=src_tiles[:3],
            in_test_tiles=src_tiles[3:],
            out_test_tiles=tgt_tiles[:2],
            seed=42,
            num_trees=5,
            max_depth=4,
            max_train_pixels=300,
            spark_master="local[1]",
        )
    except Exception as exc:
        if "WinError 10013" in str(exc) or "PermissionError" in str(exc):
            pytest.skip("Loopback sockets for local PySpark JVM gateway blocked inside sandbox.")
        raise

    assert summary.total_valid_pixels > 0
    assert summary.partition_count >= 1
    assert len(summary.sql_class_stats) > 0
    assert "NDVI" in summary.spark_psi_by_feature
    assert 0.0 <= summary.mllib_rf_out_domain["macro_f1"] <= 1.0
