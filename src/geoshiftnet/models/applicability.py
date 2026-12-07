"""Geographic Area of Applicability (AOA) & importance-weighted Dissimilarity Index (Meyer & Pebesma 2021)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Optional, Tuple

import numpy as np


@dataclass
class ApplicabilityOutputs:
    dissimilarity_index: np.ndarray  # (B, H, W) non-negative
    in_aoa: np.ndarray               # (B, H, W) bool
    threshold: float


class GeoApplicabilityEstimator:
    """Computes predictor-importance-weighted Dissimilarity Index (DI) and calibrated AOA mask."""

    def __init__(self, quantile: float = 0.95, max_prototypes: int = 512, seed: int = 42) -> None:
        self.quantile = float(quantile)
        self.max_prototypes = int(max_prototypes)
        self.seed = seed
        self.mean_: Optional[np.ndarray] = None
        self.std_: Optional[np.ndarray] = None
        self.weights_: Optional[np.ndarray] = None
        self.prototypes_: Optional[np.ndarray] = None
        self.mean_train_dist_: float = 1.0
        self.threshold_: float = 1.0

    def fit(
        self,
        train_embeddings: np.ndarray,
        train_valid_mask: np.ndarray,
        feature_importance: Optional[np.ndarray] = None,
        val_embeddings: Optional[np.ndarray] = None,
        val_valid_mask: Optional[np.ndarray] = None,
    ) -> "GeoApplicabilityEstimator":
        """Fits standardization, importance weights, training prototypes, and AOA quantile threshold.

        Expects `train_embeddings` `(B, D, H, W)` or `(N, D)`.
        """
        emb = self._flatten_emb(train_embeddings)
        mask = train_valid_mask.reshape(-1).astype(bool)
        pts = emb[mask]
        if pts.shape[0] < 4:
            d = emb.shape[1]
            self.mean_ = np.zeros(d, dtype=np.float32)
            self.std_ = np.ones(d, dtype=np.float32)
            self.weights_ = np.ones(d, dtype=np.float32)
            self.prototypes_ = pts if pts.shape[0] > 0 else np.zeros((1, d), dtype=np.float32)
            self.mean_train_dist_ = 1.0
            self.threshold_ = 1.0
            return self

        self.mean_ = np.mean(pts, axis=0).astype(np.float32)
        s = np.std(pts, axis=0).astype(np.float32)
        self.std_ = np.where(s > 1e-6, s, 1.0)

        d = pts.shape[1]
        if feature_importance is not None and len(feature_importance) == d:
            imp = np.maximum(0.0, np.asarray(feature_importance, dtype=np.float32))
            imp_sum = float(np.sum(imp))
            # Scale normalized importance so sum(weights^2) aligns with d
            self.weights_ = np.sqrt((imp / imp_sum) * d) if imp_sum > 1e-12 else np.ones(d, dtype=np.float32)
        else:
            self.weights_ = np.ones(d, dtype=np.float32)

        rng = np.random.default_rng(self.seed)
        if pts.shape[0] > self.max_prototypes:
            sel = rng.choice(pts.shape[0], size=self.max_prototypes, replace=False)
            proto_raw = pts[sel]
        else:
            proto_raw = pts

        self.prototypes_ = self._transform(proto_raw)

        # Estimate mean pairwise training distance (matching DI denominator)
        sub_n = min(128, self.prototypes_.shape[0])
        sub = self.prototypes_[:sub_n]
        dists = np.linalg.norm(sub[:, None, :] - sub[None, :, :], axis=-1)
        off_diag = dists[~np.eye(sub_n, dtype=bool)]
        self.mean_train_dist_ = float(np.mean(off_diag)) if off_diag.size > 0 and np.mean(off_diag) > 1e-9 else 1.0

        # Calibrate DI threshold on validation embeddings (or out-of-sample leave-one-out on prototypes)
        if val_embeddings is not None and val_valid_mask is not None:
            v_flat = self._flatten_emb(val_embeddings)[val_valid_mask.reshape(-1).astype(bool)]
            if v_flat.shape[0] >= 4:
                v_di = self._compute_di_flat(v_flat)
                self.threshold_ = float(np.quantile(v_di, self.quantile))
                return self

        # Leave-one-out distance among prototypes when val_embeddings absent
        if sub_n >= 4:
            np.fill_diagonal(dists, np.inf)
            nn_dists = np.min(dists, axis=1) / self.mean_train_dist_
            self.threshold_ = float(np.quantile(nn_dists, self.quantile))
        else:
            self.threshold_ = 1.5
        return self

    def _flatten_emb(self, arr: np.ndarray) -> np.ndarray:
        a = np.asarray(arr, dtype=np.float32)
        if a.ndim == 4:
            # (B, D, H, W) -> (B*H*W, D)
            return np.transpose(a, (0, 2, 3, 1)).reshape(-1, a.shape[1])
        if a.ndim == 2:
            return a
        raise ValueError(f"Expected (B, D, H, W) or (N, D) embeddings, got {a.shape}")

    def _transform(self, raw_pts: np.ndarray) -> np.ndarray:
        assert self.mean_ is not None and self.std_ is not None and self.weights_ is not None
        return ((raw_pts - self.mean_) / self.std_) * self.weights_

    def _compute_di_flat(self, raw_pts: np.ndarray) -> np.ndarray:
        assert self.prototypes_ is not None
        z = self._transform(raw_pts)
        # Process in chunks to limit memory usage
        out = np.empty(z.shape[0], dtype=np.float32)
        chunk = 2048
        for i in range(0, z.shape[0], chunk):
            sub = z[i : i + chunk]
            dmat = np.linalg.norm(sub[:, None, :] - self.prototypes_[None, :, :], axis=-1)
            out[i : i + chunk] = np.min(dmat, axis=1) / max(1e-9, self.mean_train_dist_)
        return out

    def score(self, embeddings: np.ndarray, valid_mask: Optional[np.ndarray] = None) -> ApplicabilityOutputs:
        """Scores `(B, D, H, W)` embeddings into DI map and boolean AOA acceptance mask."""
        if self.prototypes_ is None:
            raise RuntimeError("GeoApplicabilityEstimator must be fitted before calling score().")
        b, _, h, w = embeddings.shape
        flat = self._flatten_emb(embeddings)
        di_flat = self._compute_di_flat(flat)
        di = di_flat.reshape(b, h, w)
        in_aoa = di <= self.threshold_
        if valid_mask is not None:
            in_aoa &= valid_mask.astype(bool)
        return ApplicabilityOutputs(
            dissimilarity_index=di,
            in_aoa=in_aoa,
            threshold=round(float(self.threshold_), 6),
        )
