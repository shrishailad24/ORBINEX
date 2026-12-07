"""Phase 3-7 Verification Suite: Baselines, GeoShiftNet, Ablations, Gates, Drift & Change Transitions."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import torch

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.geoshiftnet.change import compute_uncertainty_aware_change  # noqa: E402
from src.geoshiftnet.config import GeoShiftConfig, set_global_seed  # noqa: E402
from src.geoshiftnet.drift import detect_distribution_shift  # noqa: E402
from src.geoshiftnet.evaluation.metrics import compute_classification_report  # noqa: E402
from src.geoshiftnet.evaluation.validation_engine import ValidationGateCriteria, run_validation_gates  # noqa: E402
from src.geoshiftnet.experiments import (  # noqa: E402
    ExperimentManager,
    ExperimentRecord,
    generate_synthetic_multidomain_benchmark,
    run_benchmark_and_ablations,
)
from src.geoshiftnet.models import (  # noqa: E402
    ClassicalTabularBaseline,
    GeoApplicabilityEstimator,
    GeoShiftNet,
    apply_dual_gate_abstention,
    get_prithvi_baseline_status,
    predict_with_mc_dropout,
    tiles_to_composite_tensors,
    train_and_eval_torch_baseline,
)
from src.geoshiftnet.training import evaluate_geoshiftnet_with_gates, train_geoshiftnet  # noqa: E402


def test_classical_and_deep_baselines_train_and_checkpoint(tmp_path: Path):
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=11, tile_size=16)
    y_tgt = np.stack([t.labels for t in tgt_tiles])

    rf = ClassicalTabularBaseline("random_forest", seed=11)
    rf_sum = rf.fit(src_tiles)
    assert rf_sum.extra["train_pixels"] > 0
    rf_ckpt = tmp_path / "rf.pkl"
    rf.save(rf_ckpt)
    rf_loaded = ClassicalTabularBaseline.load(rf_ckpt)
    probs_rf, _ = rf_loaded.predict_proba(tgt_tiles)
    assert probs_rf.shape == (len(tgt_tiles), 16, 16, 6)

    for dl_kind in ("unet", "resnet", "temporal_transformer", "convlstm"):
        ckpt = tmp_path / f"{dl_kind}.pt"
        _, probs_dl, sum_dl = train_and_eval_torch_baseline(dl_kind, src_tiles, tgt_tiles, epochs=4, seed=11, checkpoint_path=ckpt)
        assert probs_dl.shape == (len(tgt_tiles), 16, 16, 6)
        assert ckpt.exists() and sum_dl.param_count > 0

    prithvi = get_prithvi_baseline_status()
    assert prithvi["model"] == "Prithvi-EO-2.0-300M"


def test_geoshiftnet_reproducibility_resume_and_dual_gate_abstention(tmp_path: Path):
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=42, tile_size=16)
    ckpt = tmp_path / "geoshift.pt"

    set_global_seed(42)
    m1 = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, domain_mode="class_coral")
    h1 = train_geoshiftnet(m1, src_tiles[:3], src_tiles[3:], target_unlabeled_tiles=tgt_tiles, epochs=5, seed=42, checkpoint_path=ckpt)
    assert h1.epochs_run == 5 and ckpt.exists()

    # Resume checkpoint seamlessly
    m2 = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, domain_mode="class_coral")
    h2 = train_geoshiftnet(m2, src_tiles[:3], src_tiles[3:], target_unlabeled_tiles=tgt_tiles, epochs=2, seed=42, resume_from=ckpt)
    assert h2.epochs_run == 2

    bundle = evaluate_geoshiftnet_with_gates(m1, src_tiles[:3], src_tiles[3:], tgt_tiles, mc_samples=4, uncertainty_threshold=0.75, aoa_quantile=0.90)
    assert bundle.probs.shape == (len(tgt_tiles), 16, 16, 6)
    # Synthetic target has injected 0.85 OOD patch -> dual gate must abstain on non-zero fraction
    assert bundle.selective.abstention_rate > 0.0


def test_benchmark_ablations_validation_gates_drift_and_transitions(tmp_path: Path):
    report = run_benchmark_and_ablations(seed=42, epochs=6, checkpoint_dir=tmp_path / "ckpts")
    assert report["source_type"] == "synthetic_test_fixture"
    assert len(report["models"]) == 8  # 3 classical + 2 deep + 3 GeoShiftNet ablations
    # Synthetic fixtures MUST NEVER pass as live-validated
    assert report["validation_gate"]["status"] == "LIVE_DATA_NOT_VERIFIED"
    assert report["validation_gate"]["passed"] is False

    # Check Validation Gates distinguish BELOW_TARGET, DATA_QUALITY_FAILURE, and VALIDATED accurately
    y_blk = [np.zeros((20, 20), dtype=np.int64) for _ in range(2)]
    # 100% accurate confident predictions for real_stac -> VALIDATED
    p_good = []
    for _ in range(2):
        pr = np.full((20, 20, 6), 0.01, dtype=np.float32)
        pr[:, :, 0] = 0.95
        p_good.append(pr)
    v_ok = run_validation_gates(
        y_true_blocks=y_blk, probs_blocks=p_good, valid_overlap_pct=92.0,
        data_source_type="real_stac", split_strategy="geographic_block",
    )
    assert v_ok.status == "VALIDATED" and v_ok.passed is True

    # Leaked split -> DATA_QUALITY_FAILURE
    v_leak = run_validation_gates(
        y_true_blocks=y_blk, probs_blocks=p_good, valid_overlap_pct=92.0,
        data_source_type="real_stac", split_strategy="random_baseline",
    )
    assert v_leak.status == "DATA_QUALITY_FAILURE"

    # Low overlap -> DATA_QUALITY_FAILURE
    v_cov = run_validation_gates(
        y_true_blocks=y_blk, probs_blocks=p_good, valid_overlap_pct=20.0,
        data_source_type="real_stac", split_strategy="geographic_block",
    )
    assert v_cov.status == "DATA_QUALITY_FAILURE"

    # Low accuracy -> BELOW_TARGET
    p_bad = []
    for _ in range(2):
        pr = np.full((20, 20, 6), 0.01, dtype=np.float32)
        pr[:, :, 2] = 0.95  # predict wrong class
        p_bad.append(pr)
    v_bad = run_validation_gates(
        y_true_blocks=y_blk, probs_blocks=p_bad, valid_overlap_pct=92.0,
        data_source_type="real_stac", split_strategy="geographic_block",
    )
    assert v_bad.status == "BELOW_TARGET"

    # Transition matrix with masked cloud & shifted regions
    b_pred = np.zeros((4, 4), dtype=np.int64)
    a_pred = np.zeros((4, 4), dtype=np.int64)
    a_pred[0, :2] = 2  # Vegetation -> Built-up (2 px)
    b_gate = np.zeros((4, 4), dtype=np.uint8)
    a_gate = np.zeros((4, 4), dtype=np.uint8)
    a_gate[3, :] = 2  # Geographic shift row (4 px)
    b_val = np.ones((4, 4), dtype=bool)
    a_val = np.ones((4, 4), dtype=bool)
    a_val[2, :2] = False  # Cloud mask (2 px)

    chg = compute_uncertainty_aware_change(
        before_pred=b_pred, before_gate_status=b_gate, before_valid=b_val,
        after_pred=a_pred, after_gate_status=a_gate, after_valid=a_val,
        aoi_area_km2=16.0,
    )
    assert chg.valid_overlap_pct == 87.5  # 14/16
    assert chg.accepted_overlap_pct == 62.5  # 10/16 accepted by both gates & valid
    assert chg.transition_matrix_pixels[0][2] == 2
    assert chg.changed_accepted_km2 == 2.0
