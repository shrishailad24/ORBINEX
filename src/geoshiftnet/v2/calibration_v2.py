"""Phase 7 Reliable Uncertainty Calibration (`T >= 1.0` Bounded Temperature Scaling),
Latent AOA Estimation, and Risk-Coverage Abstention Verification.
"""

from __future__ import annotations

from typing import Any, Dict, Tuple

import numpy as np
import torch
import torch.nn.functional as F

from ..evaluation.metrics import compute_classification_report, compute_ece
from ..models.applicability import GeoApplicabilityEstimator
from ..models.selective_prediction import compute_aurc, compute_risk_coverage_curve


def fit_bounded_temperature(
    val_logits_nhwc: np.ndarray,
    y_val: np.ndarray,
    min_temp: float = 1.0,
    max_temp: float = 5.0,
) -> float:
    """Fits scalar temperature T >= min_temp on validation logits strictly (prevents T < 1 OOD over-sharpening)."""
    logits_flat = torch.from_numpy(val_logits_nhwc.reshape(-1, val_logits_nhwc.shape[-1])).float()
    y_flat = torch.from_numpy(y_val.reshape(-1)).long()
    keep = y_flat >= 0
    logits_v, y_v = logits_flat[keep], y_flat[keep]

    best_t = min_temp
    best_nll = float("inf")
    # Fine deterministic grid search over [min_temp, max_temp] guaranteed monotonic & non-sharpening
    for t in np.linspace(min_temp, max_temp, 41):
        nll = float(F.cross_entropy(logits_v / float(t), y_v).item())
        if nll < best_nll:
            best_nll = nll
            best_t = float(t)
    return round(best_t, 4)


def evaluate_calibrated_selective_v2(
    val_logits_nhwc: np.ndarray,
    y_val: np.ndarray,
    val_emb_nhwd: np.ndarray,
    train_emb_flat: np.ndarray,
    test_logits_nhwc: np.ndarray,
    y_test: np.ndarray,
    test_emb_nhwd: np.ndarray,
    target_val_coverage: float = 0.85,
) -> Dict[str, Any]:
    """Calibrates temperature (T >= 1.0), entropy gate, and latent AOA gate strictly on validation data."""
    t_cal = fit_bounded_temperature(val_logits_nhwc, y_val, min_temp=1.0, max_temp=4.0)

    def _entropy_norm(logits_nhwc: np.ndarray) -> Tuple[np.ndarray, np.ndarray]:
        scaled = logits_nhwc / t_cal
        e = np.exp(scaled - np.max(scaled, axis=-1, keepdims=True))
        probs = e / np.clip(np.sum(e, axis=-1, keepdims=True), 1e-12, None)
        c = probs.shape[-1]
        ent = -np.sum(probs * np.log(np.clip(probs, 1e-12, 1.0)), axis=-1) / np.log(float(c))
        return probs, ent

    val_probs, val_ent = _entropy_norm(val_logits_nhwc)
    test_probs, test_ent = _entropy_norm(test_logits_nhwc)

    # Fit AOA estimator using training embeddings + source validation spread (0 test leakage)
    d = val_emb_nhwd.shape[-1]
    tr_flat = train_emb_flat.reshape(-1, d)
    if len(tr_flat) > 6000:
        rng = np.random.default_rng(42)
        tr_flat = tr_flat[rng.choice(len(tr_flat), size=6000, replace=False)]
    va_flat = val_emb_nhwd.reshape(-1, d)
    if len(va_flat) > 4000:
        rng = np.random.default_rng(43)
        va_flat = va_flat[rng.choice(len(va_flat), size=4000, replace=False)]

    aoa = GeoApplicabilityEstimator(quantile=0.95, max_prototypes=512, seed=42)
    aoa.fit(
        tr_flat,
        np.ones(len(tr_flat), dtype=bool),
        val_embeddings=va_flat,
        val_valid_mask=np.ones(len(va_flat), dtype=bool),
    )
    te_res = aoa.score(np.transpose(test_emb_nhwd, (0, 3, 1, 2)))
    te_di = te_res.dissimilarity_index
    aoa_thresh = float(te_res.threshold)

    y_va_flat = y_val.reshape(-1)
    valid_va = y_va_flat >= 0
    u_thresh = float(np.quantile(val_ent.reshape(-1)[valid_va], target_val_coverage))

    gate1_ok = test_ent <= u_thresh
    gate2_ok = te_di <= aoa_thresh
    accepted = gate1_ok & gate2_ok

    rep_all = compute_classification_report(y_true=y_test, probs=test_probs)
    acc_cnt = int(np.sum(accepted & (y_test >= 0)))
    rep_sel = (
        compute_classification_report(y_true=y_test, probs=test_probs, accepted_mask=accepted)
        if acc_cnt >= 20
        else None
    )

    valid_test = y_test >= 0
    keep = valid_test.reshape(-1)

    curve_u = compute_risk_coverage_curve(y_test, test_probs, test_ent, te_di, valid_test, mode="uncertainty_only")
    curve_a = compute_risk_coverage_curve(y_test, test_probs, test_ent, te_di, valid_test, mode="applicability_only")
    curve_dual = compute_risk_coverage_curve(y_test, test_probs, test_ent, te_di, valid_test, mode="dual_gate")
    aurc_u = float(compute_aurc(curve_u))
    aurc_a = float(compute_aurc(curve_a))
    aurc_dual = float(compute_aurc(curve_dual))

    cov_rate = round(float(np.mean(accepted.reshape(-1)[keep])), 4)
    insufficient_pct = round((1.0 - cov_rate) * 100.0, 2)
    abstain_notice = (
        "Insufficient evidence — human verification required."
        if insufficient_pct > 25.0 or (rep_sel is not None and rep_sel.overall_accuracy < 0.70)
        else "Calibrated selective predictions within validation tolerances."
    )

    return {
        "calibrated_temp_T": t_cal,
        "entropy_threshold": round(u_thresh, 4),
        "aoa_threshold": round(aoa_thresh, 4),
        "all_oa": round(float(rep_all.overall_accuracy), 4),
        "all_macro_f1": round(float(rep_all.macro_f1), 4),
        "all_mean_iou": round(float(rep_all.mean_iou), 4),
        "all_ece": round(float(rep_all.ece), 4),
        "selective_coverage": cov_rate,
        "selective_oa": round(float(rep_sel.overall_accuracy), 4) if rep_sel else None,
        "selective_macro_f1": round(float(rep_sel.macro_f1), 4) if rep_sel else None,
        "selective_ece": round(float(rep_sel.ece), 4) if rep_sel else None,
        "selective_lift_oa": round(float(rep_sel.overall_accuracy - rep_all.overall_accuracy), 4) if rep_sel else None,
        "aurc_uncertainty": round(aurc_u, 6),
        "aurc_aoa": round(aurc_a, 6),
        "aurc_dual_gate": round(aurc_dual, 6),
        "abstention_message": abstain_notice,
    }
