"""Unit and integration tests for GeoShiftNetV2 physics features, bounded calibration, and sensor-isolated heads."""

from __future__ import annotations

import numpy as np
import torch

from geoshiftnet.v2.calibration_v2 import evaluate_calibrated_selective_v2, fit_bounded_temperature
from geoshiftnet.v2.continuation_v2 import GeoShiftNetV2_1, _apply_unsupervised_adabn, build_feature_representation
from geoshiftnet.v2.features import compute_s2_physics_12ch, compute_sqrt_class_weights, dihedral_augment_batch
from geoshiftnet.v2.models_v2 import GeoShiftNetV2


def test_s2_physics_12ch_and_class_weights():
    rng = np.random.RandomState(42)
    cube = rng.rand(2, 3, 6, 32, 32).astype(np.float32) * 0.4 + 0.05
    mask = np.ones((2, 3, 32, 32), dtype=bool)
    mask[0, 1, :4, :4] = False
    cube[0, 1, :, :4, :4] = np.nan
    enriched = compute_s2_physics_12ch(cube, mask)
    assert enriched.shape == (2, 3, 12, 32, 32)
    assert np.all(np.isfinite(enriched[:, :, 6:]))  # computed spectral indices clean everywhere

    y = torch.tensor([0, 0, 0, 0, 1, 2, -1])
    w = compute_sqrt_class_weights(y, num_classes=6, power=0.5, max_ratio=6.0)
    assert w.shape == (6,)
    assert float(w[1]) > float(w[0])


def test_bounded_temperature_never_sharpens_below_one():
    # Synthetic overconfident logits that would otherwise elicit T < 1 if unbounded
    logits = np.array([[[[4.0, 0.1, 0.1, 0.1, 0.1, 0.1]] * 4] * 4] * 2, dtype=np.float32)
    y = np.zeros((2, 4, 4), dtype=np.int64)
    t = fit_bounded_temperature(logits, y, min_temp=1.0, max_temp=4.0)
    assert t >= 1.0


def test_v2_sensor_stems_and_augmentation():
    net = GeoShiftNetV2(hidden_dim=32, dropout=0.1)
    x_s2 = torch.randn(2, 3, 12, 32, 32)
    m_s2 = torch.ones(2, 3, 32, 32, dtype=torch.bool)
    aux = torch.randn(2, 2, 32, 32)
    out_lc = net.forward_lulc(x_s2, m_s2, modality="s2_12ch", x_aux=aux)
    assert out_lc["logits"].shape == (2, 6, 32, 32)

    x_rgb = torch.randn(2, 3, 64, 64)
    out_bld = net.forward_single_spatial(x_rgb, modality="vhr_rgb", head_name="building")
    assert out_bld["logits"].shape == (2, 64, 64)

    x_sar = torch.randn(2, 2, 64, 64)
    out_sar = net.forward_single_spatial(torch.randn(2, 6, 64, 64), modality="s2_6ch", head_name="sar4", x_sar=x_sar)
    assert out_sar["logits"].shape == (2, 4, 64, 64)

    xa, ya, ma, sa = dihedral_augment_batch(x_rgb, torch.randint(0, 2, (2, 64, 64)), None, x_sar)
    assert xa.shape == x_rgb.shape and ya.shape == (2, 64, 64) and sa.shape == x_sar.shape

    # Non-spatial 2D multi-label targets (e.g. BigEarthNet-19) must not be rotated/flipped
    y_ben = torch.randint(0, 2, (2, 19)).float()
    xb_a, yb_a, _, _ = dihedral_augment_batch(x_rgb, y_ben)
    assert xb_a.shape == x_rgb.shape and yb_a.shape == (2, 19)
    assert torch.equal(yb_a, y_ben)
    out_ben = net.forward_single_spatial(xb_a, modality="vhr_rgb", head_name="ben19")
    assert out_ben["logits"].shape == (2, 19)


def test_evaluate_calibrated_selective_v2_shapes_and_aurc():
    rng = np.random.RandomState(7)
    val_logits = rng.randn(2, 8, 8, 6).astype(np.float32)
    y_val = rng.randint(0, 6, size=(2, 8, 8)).astype(np.int64)
    val_emb = rng.randn(2, 8, 8, 16).astype(np.float32)
    tr_emb = rng.randn(64, 16).astype(np.float32)
    te_logits = rng.randn(2, 8, 8, 6).astype(np.float32)
    y_test = rng.randint(0, 6, size=(2, 8, 8)).astype(np.int64)
    te_emb = rng.randn(2, 8, 8, 16).astype(np.float32)

    res = evaluate_calibrated_selective_v2(
        val_logits_nhwc=val_logits,
        y_val=y_val,
        val_emb_nhwd=val_emb,
        train_emb_flat=tr_emb,
        test_logits_nhwc=te_logits,
        y_test=y_test,
        test_emb_nhwd=te_emb,
    )
    assert res["calibrated_temp_T"] >= 1.0
    assert 0.0 <= res["aurc_dual_gate"] <= 1.0
    assert 0.0 <= res["selective_coverage"] <= 1.0


def test_v2_1_region_robust_features_model_and_adabn():
    rng = np.random.RandomState(11)
    x6 = (rng.rand(2, 3, 6, 32, 32) * 0.3 + 0.05).astype(np.float32)
    mask = np.ones((2, 3, 32, 32), dtype=bool)
    f_raw = build_feature_representation(x6, mask, "raw6")
    f_ang = build_feature_representation(x6, mask, "spectral_angle12")
    assert f_raw.shape == (2, 3, 6, 32, 32)
    assert f_ang.shape == (2, 3, 12, 32, 32)

    net = GeoShiftNetV2_1(in_channels=6, num_classes=6, base_dim=32, norm_kind="batch")
    xt = torch.from_numpy(f_raw)
    mt = torch.from_numpy(mask)
    out = net(xt, mt)
    assert out["logits"].shape == (2, 6, 32, 32)
    assert out["embeddings"].shape == (2, 32, 32, 32)
    adapted = _apply_unsupervised_adabn(net, xt, mt, steps=1, alpha=0.4)
    out2 = adapted(xt, mt)
    assert out2["logits"].shape == (2, 6, 32, 32)
