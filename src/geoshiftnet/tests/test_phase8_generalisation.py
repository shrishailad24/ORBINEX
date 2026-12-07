"""ORBINEX Phase 8 — Calibration, Selective Abstention & Zero-Leakage Helper Tests."""

from __future__ import annotations

import numpy as np

from src.geoshiftnet.phase8.generalisation_lab import (
    _apply_temperature,
    _compute_selective_metrics,
    _fit_temperature_val_only,
)


def test_temperature_scaling_bounded_above_one_and_preserves_argmax():
    rng = np.random.default_rng(11)
    logits = rng.normal(0.0, 2.5, size=(4, 16, 16, 6)).astype(np.float32)
    labels = rng.integers(0, 6, size=(4, 16, 16), dtype=np.int64)
    mask = np.ones((4, 16, 16), dtype=bool)

    t_opt = _fit_temperature_val_only(logits, labels, mask)
    assert t_opt >= 1.0

    ex = np.exp(logits - np.max(logits, axis=-1, keepdims=True))
    probs = ex / np.sum(ex, axis=-1, keepdims=True)
    cal = _apply_temperature(probs, t_opt)
    assert np.allclose(cal.sum(axis=-1), 1.0, atol=1e-4)
    assert np.array_equal(np.argmax(probs, axis=-1), np.argmax(cal, axis=-1))


def test_selective_metrics_rank_confident_correct_pixels_higher():
    # Construct synthetic calibrated predictions where errors have higher entropy than correct pixels
    probs = np.zeros((2, 8, 8, 6), dtype=np.float32)
    labels = np.zeros((2, 8, 8), dtype=np.int64)
    mask = np.ones((2, 8, 8), dtype=bool)

    # First half: confident correct class 0
    probs[0, :, :, 0] = 0.92
    probs[0, :, :, 1:] = 0.016
    labels[0, :, :] = 0

    # Second half: uncertain wrong prediction (uniform-ish, argmax 1 while label 0)
    probs[1, :, :, :] = 0.16
    probs[1, :, :, 1] = 0.20
    labels[1, :, :] = 0

    sel = _compute_selective_metrics(probs, labels, mask)
    assert sel["full_oa"] == 0.5
    assert sel["oa_at_70pct_cov"] > sel["full_oa"]
    assert sel["error_detection_auroc"] > 0.9
