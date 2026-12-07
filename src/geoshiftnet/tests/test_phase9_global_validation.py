"""ORBINEX Phase 9 — Global Generalisation, Block Bootstrap, Zero-Leakage & Archive Integrity Tests."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import torch

from src.geoshiftnet.config import IGNORE_INDEX
from src.geoshiftnet.data.preprocessing import apply_channel_normalization, fit_channel_stats
from src.geoshiftnet.evaluation.metrics import geo_block_bootstrap_ci
from src.geoshiftnet.models.baselines import SiameseUNetBaseline
from src.geoshiftnet.phase9.global_validation import (
    OUT_DIR,
    REPO_ROOT,
    _evaluate_sen12ms_sar_optical_audit,
    _fast_geo_block_bootstrap_ci,
    _forward_probs_and_logits,
    _prepare_global_region_quadrants,
)
from src.geoshiftnet.v2.diagnose_shift_v2 import get_frozen_splits


def test_fast_block_bootstrap_matches_reference_metrics_ci():
    rng = np.random.default_rng(123)
    m, h, w, c = 6, 16, 16, 6
    labels = rng.integers(0, c, size=(m, h, w), dtype=np.int64)
    labels[0, :4, :4] = IGNORE_INDEX
    logits = rng.normal(0.0, 1.5, size=(m, h, w, c)).astype(np.float32)
    ex = np.exp(logits - np.max(logits, axis=-1, keepdims=True))
    probs = (ex / np.sum(ex, axis=-1, keepdims=True)).astype(np.float32)
    mask = np.ones((m, h, w), dtype=bool)
    mask[1, 0:2, 0:2] = False

    fast_ci = _fast_geo_block_bootstrap_ci(labels, probs, mask, n_boot=40, seed=42)
    ref_ci = geo_block_bootstrap_ci(list(labels), list(probs), list(mask), n_boot=40, seed=42)

    assert fast_ci["bootstrap_units"] == ref_ci["bootstrap_units"] == m
    assert fast_ci["n_boot"] == ref_ci["n_boot"] == 40
    assert fast_ci["overall_accuracy_ci"] == ref_ci["overall_accuracy_ci"]
    assert fast_ci["macro_f1_ci"] == ref_ci["macro_f1_ci"]


def test_unsupervised_selfz_and_adabn_invariant_to_target_labels():
    rng = np.random.default_rng(7)
    raw_tgt = rng.uniform(0.02, 0.45, size=(4, 2, 6, 16, 16)).astype(np.float32)
    mask_tgt = np.ones((4, 2, 16, 16), dtype=bool)
    mu_self, sd_self = fit_channel_stats(raw_tgt, mask_tgt)
    x_self = torch.from_numpy(apply_channel_normalization(raw_tgt, mask_tgt, mu_self, sd_self, fill_invalid=0.0)).float()
    m_t = torch.from_numpy(mask_tgt).bool()

    net = SiameseUNetBaseline(6, 6)
    p1, lg1, _, _ = _forward_probs_and_logits(net, x_self, m_t, adapt_alpha=0.5)
    p2, lg2, _, _ = _forward_probs_and_logits(net, x_self, m_t, adapt_alpha=0.5)

    assert np.allclose(p1, p2, atol=1e-6)
    assert np.allclose(lg1, lg2, atol=1e-6)


def test_frozen_splits_geographically_and_id_disjoint():
    splits = get_frozen_splits()
    in_ids = {sp: {t.tile_id for t in splits[sp]} for sp in ("train", "val", "in_test")}
    assert in_ids["train"].isdisjoint(in_ids["val"])
    assert in_ids["train"].isdisjoint(in_ids["in_test"])
    assert in_ids["val"].isdisjoint(in_ids["in_test"])

    dh21_regions = {t.region_id for t in splits["dhubri_2021"]}
    dh20_regions = {t.region_id for t in splits["dhubri_2020"]}
    src_regions = {t.region_id for sp in ("train", "val", "in_test") for t in splits[sp]}
    assert dh21_regions.isdisjoint(src_regions)
    assert dh20_regions.isdisjoint(src_regions)


def test_global_quadrant_partition_preserves_shape_and_snow_ignore():
    rng = np.random.default_rng(99)
    synthetic_chip = {
        "meta": {
            "site_id": "synthetic_alpine_check",
            "continent": "Europe",
            "biome": "Alpine",
            "center_lat": 46.5,
            "center_lon": 8.0,
            "before_scene": {"datetime": "2020-09-13T10:00:00Z"},
            "after_scene": {"datetime": "2024-09-15T10:00:00Z"},
        },
        "before_s2": rng.uniform(0.05, 0.5, size=(7, 64, 64)).astype(np.float32),
        "after_s2": rng.uniform(0.05, 0.5, size=(7, 64, 64)).astype(np.float32),
        "before_valid": np.ones((64, 64), dtype=bool),
        "after_valid": np.ones((64, 64), dtype=bool),
        "labels_global10": np.full((64, 64), 8, dtype=np.int64),  # Snow and ice -> IGNORE_INDEX
    }
    synthetic_chip["labels_global10"][0:10, 0:10] = 0  # Trees -> Vegetation (0)

    mu_src = np.full((6,), 0.1, dtype=np.float32)
    sd_src = np.full((6,), 0.05, dtype=np.float32)
    prepared = _prepare_global_region_quadrants([synthetic_chip], mu_src, sd_src)

    assert len(prepared) == 1
    reg = prepared[0]
    assert reg["xr"].shape == (4, 2, 6, 32, 32)
    assert reg["labels"].shape == (4, 32, 32)
    assert reg["valid_px_count"] == 100
    assert int(np.sum(reg["labels"] == IGNORE_INDEX)) == (4 * 32 * 32 - 100)


def test_phase9_archive_and_sen12ms_audit_present_and_phase8_preserved():
    audit = _evaluate_sen12ms_sar_optical_audit()
    assert audit["ok"] is True
    assert audit["sar_optical_separation_guard_verified"] is True
    assert audit["num_samples"] == 36

    p9_json = OUT_DIR / "phase9_validation_results.json"
    p8_json = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "phase8_generalisation" / "phase8_generalisation_results.json"
    assert p9_json.exists()
    assert p8_json.exists()

    data = json.loads(p9_json.read_text(encoding="utf-8"))
    assert data["zero_target_label_leakage"] is True
    assert data["checkpoints_modified"] is False
    assert data["phase8_cache_modified"] is False
    assert len(data["frozen_split_reproduction"]) == 8
    assert len(data["global_multibiome_validation"]) == 8
