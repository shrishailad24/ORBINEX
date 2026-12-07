"""Distribution-shift detection using Population Stability Index (PSI) and RBF MMD."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Dict, List, Optional

import numpy as np


@dataclass
class DriftAnalysisReport:
    shift_detected: bool
    severity: str  # NONE | MODERATE | SEVERE
    psi_max: float
    psi_mean: float
    mmd_score: float
    aoa_out_of_domain_pct: float
    affected_features: List[str]
    suggested_action: str
    calibrated_thresholds: Dict[str, float]

    def to_dict(self) -> Dict[str, object]:
        return asdict(self)


def compute_psi(reference: np.ndarray, incoming: np.ndarray, n_bins: int = 10) -> float:
    """Computes Population Stability Index between two 1D feature distributions."""
    ref = reference[np.isfinite(reference)]
    inc = incoming[np.isfinite(incoming)]
    if ref.size < 10 or inc.size < 10:
        return 0.0

    quantiles = np.linspace(0.0, 100.0, n_bins + 1)
    edges = np.percentile(ref, quantiles)
    edges[0] = -np.inf
    edges[-1] = np.inf
    # Handle constant features cleanly
    if len(np.unique(edges[1:-1])) < 2:
        return 0.0

    ref_hist, _ = np.histogram(ref, bins=edges)
    inc_hist, _ = np.histogram(inc, bins=edges)

    eps = 1e-6
    ref_pct = np.clip(ref_hist / float(ref.size), eps, 1.0)
    inc_pct = np.clip(inc_hist / float(inc.size), eps, 1.0)
    psi = float(np.sum((inc_pct - ref_pct) * np.log(inc_pct / ref_pct)))
    return round(max(0.0, psi), 6)


def compute_rbf_mmd_numpy(ref_feats: np.ndarray, inc_feats: np.ndarray, sigma: float = 1.0) -> float:
    """Computes RBF Maximum Mean Discrepancy over standardized `(N, D)` features."""
    if ref_feats.shape[0] < 4 or inc_feats.shape[0] < 4:
        return 0.0
    r = ref_feats[:256]
    c = inc_feats[:256]

    def _rbf(a: np.ndarray, b: np.ndarray) -> float:
        d2 = np.sum((a[:, None, :] - b[None, :, :]) ** 2, axis=-1)
        return float(np.mean(np.exp(-d2 / (2.0 * sigma * sigma))))

    mmd2 = _rbf(r, r) + _rbf(c, c) - 2.0 * _rbf(r, c)
    return round(float(max(0.0, mmd2)), 6)


def detect_distribution_shift(
    ref_features: np.ndarray,
    inc_features: np.ndarray,
    feature_names: Optional[List[str]] = None,
    aoa_in_mask: Optional[np.ndarray] = None,
    psi_threshold: float = 0.25,
    mmd_threshold: float = 0.15,
    aoa_ood_threshold_pct: float = 20.0,
) -> DriftAnalysisReport:
    """Multi-signal distribution-shift detector combining PSI, MMD, and AOA OOD fraction."""
    d = ref_features.shape[1]
    names = feature_names or [f"feature_{i}" for i in range(d)]

    psis = [compute_psi(ref_features[:, i], inc_features[:, i]) for i in range(d)]
    affected = [names[i] for i, p in enumerate(psis) if p >= psi_threshold]
    psi_max = round(float(max(psis)) if psis else 0.0, 6)
    psi_mean = round(float(np.mean(psis)) if psis else 0.0, 6)

    mean = np.mean(ref_features, axis=0)
    std = np.where(np.std(ref_features, axis=0) > 1e-6, np.std(ref_features, axis=0), 1.0)
    mmd = compute_rbf_mmd_numpy((ref_features - mean) / std, (inc_features - mean) / std)

    ood_pct = round(float((1.0 - np.mean(aoa_in_mask.astype(bool))) * 100.0), 2) if aoa_in_mask is not None and aoa_in_mask.size > 0 else 0.0

    signals_triggered = int(psi_max >= psi_threshold) + int(mmd >= mmd_threshold) + int(ood_pct >= aoa_ood_threshold_pct)
    if signals_triggered >= 2 or psi_max >= psi_threshold * 2.0:
        severity = "SEVERE"
        detected = True
        action = "Geographic or temporal covariate shift detected; abstain on out-of-AOA pixels and collect local reference samples."
    elif signals_triggered == 1:
        severity = "MODERATE"
        detected = True
        action = "Moderate distribution drift flagged; human review recommended prior to reporting transition areas."
    else:
        severity = "NONE"
        detected = False
        action = "Incoming observations remain consistent with calibrated reference distribution."

    return DriftAnalysisReport(
        shift_detected=detected,
        severity=severity,
        psi_max=psi_max,
        psi_mean=psi_mean,
        mmd_score=mmd,
        aoa_out_of_domain_pct=ood_pct,
        affected_features=affected,
        suggested_action=action,
        calibrated_thresholds={
            "psi_threshold": psi_threshold,
            "mmd_threshold": mmd_threshold,
            "aoa_ood_threshold_pct": aoa_ood_threshold_pct,
        },
    )
