"""Phase 3 Classical & Deep-Learning Baseline Models under Unified GeoTile Splits."""

from __future__ import annotations

import os
import pickle
import time
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from lightgbm import LGBMClassifier
from sklearn.ensemble import RandomForestClassifier
from xgboost import XGBClassifier

from ..config import CANONICAL_CLASSES, IGNORE_INDEX, set_global_seed
from ..data.preprocessing import apply_channel_normalization, compute_multispectral_indices, fit_channel_stats
from ..data.tiling import GeoTile


@dataclass
class BaselineRunSummary:
    model_name: str
    family: str  # classical | deep_learning
    seed: int
    train_seconds: float
    infer_seconds: float
    param_count: int
    device: str
    extra: Dict[str, Any]

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def extract_pixel_features_from_tiles(tiles: Sequence[GeoTile]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Extracts 19 masked spectral-temporal + index features per pixel for classical baselines.

    Returns:
        features: (N_pixels, 19) float32
        labels: (N_pixels,) int64
        valid_pixels: (N_pixels,) bool (True where at least one timestamp is valid & label != IGNORE_INDEX)
    """
    feat_chunks: List[np.ndarray] = []
    lbl_chunks: List[np.ndarray] = []
    valid_chunks: List[np.ndarray] = []

    for tile in tiles:
        # features: (T, C, H, W), valid_mask: (T, H, W)
        cube = tile.features.astype(np.float32)
        mask = tile.valid_mask.astype(bool)
        t, c, h, w = cube.shape
        if c < 6:
            pad = np.zeros((t, 6 - c, h, w), dtype=np.float32)
            cube_6 = np.concatenate([cube, pad], axis=1)
        else:
            cube_6 = cube[:, :6]

        masked = np.where(mask[:, None, :, :], cube_6, np.nan)
        with np.errstate(all="ignore"):
            mean_bands = np.nanmean(masked, axis=0)  # (6, H, W)
            std_bands = np.nanstd(masked, axis=0)    # (6, H, W)
        any_valid = np.any(mask, axis=0)             # (H, W)
        valid_frac = np.mean(mask.astype(np.float32), axis=0, keepdims=True)  # (1, H, W)

        mean_bands = np.where(np.isfinite(mean_bands), mean_bands, 0.0)
        std_bands = np.where(np.isfinite(std_bands), std_bands, 0.0)

        idx_dict = compute_multispectral_indices(mean_bands[None, ...], valid_mask=any_valid[None, ...])
        idx_stack = np.stack(
            [
                np.where(np.isfinite(idx_dict[k][0]), idx_dict[k][0], 0.0)
                for k in ("NDVI", "NDWI", "MNDWI", "NDBI", "NDMI", "EVI")
            ],
            axis=0,
        )  # (6, H, W)

        stacked = np.concatenate([mean_bands, std_bands, idx_stack, valid_frac], axis=0)  # (19, H, W)
        feat_hw = np.transpose(stacked, (1, 2, 0)).reshape(-1, 19)
        feat_chunks.append(feat_hw.astype(np.float32))

        if tile.labels is not None:
            lbl = tile.labels.reshape(-1).astype(np.int64)
            vld = any_valid.reshape(-1) & (lbl != IGNORE_INDEX)
        else:
            lbl = np.full(h * w, IGNORE_INDEX, dtype=np.int64)
            vld = any_valid.reshape(-1)

        lbl_chunks.append(lbl)
        valid_chunks.append(vld)

    return (
        np.concatenate(feat_chunks, axis=0),
        np.concatenate(lbl_chunks, axis=0),
        np.concatenate(valid_chunks, axis=0),
    )


def tiles_to_composite_tensors(
    tiles: Sequence[GeoTile],
    in_channels: int = 6,
) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor, torch.Tensor]:
    """Converts tiles into (B, T, C, H, W), (B, T, H, W) valid_mask, (B, C, H, W) composite, and (B, H, W) labels."""
    xs, ms, comps, ys = [], [], [], []
    for tile in tiles:
        f = tile.features.astype(np.float32)
        if f.shape[1] < in_channels:
            pad = np.zeros((f.shape[0], in_channels - f.shape[1], f.shape[2], f.shape[3]), dtype=np.float32)
            f = np.concatenate([f, pad], axis=1)
        else:
            f = f[:, :in_channels]
        m = tile.valid_mask.astype(bool)
        masked = np.where(m[:, None, :, :] & np.isfinite(f), f, np.nan)
        with np.errstate(all="ignore"):
            comp = np.nanmedian(masked, axis=0)
        comp = np.where(np.isfinite(comp), comp, 0.0).astype(np.float32)
        f_clean = np.where(m[:, None, :, :] & np.isfinite(f), f, 0.0).astype(np.float32)

        xs.append(torch.from_numpy(f_clean))
        ms.append(torch.from_numpy(m))
        comps.append(torch.from_numpy(comp))
        if tile.labels is not None:
            ys.append(torch.from_numpy(tile.labels.astype(np.int64)))
        else:
            ys.append(torch.full((f.shape[2], f.shape[3]), IGNORE_INDEX, dtype=torch.int64))

    return torch.stack(xs), torch.stack(ms), torch.stack(comps), torch.stack(ys)


class ClassicalTabularBaseline:
    """Wrapper for RandomForest, XGBoost, and LightGBM on masked GeoTile pixel features."""

    def __init__(self, kind: str = "random_forest", seed: int = 42, num_classes: int = 6) -> None:
        self.kind = kind.lower()
        self.seed = seed
        self.num_classes = num_classes
        self.classes_present_: np.ndarray = np.arange(num_classes)
        if self.kind == "random_forest":
            self.model: Any = RandomForestClassifier(
                n_estimators=80,
                max_depth=14,
                class_weight="balanced_subsample",
                random_state=seed,
                n_jobs=1,
            )
        elif self.kind == "xgboost":
            self.model = XGBClassifier(
                n_estimators=80,
                max_depth=6,
                learning_rate=0.1,
                subsample=0.85,
                colsample_bytree=0.85,
                objective="multi:softprob",
                num_class=num_classes,
                eval_metric="mlogloss",
                random_state=seed,
                n_jobs=1,
            )
        elif self.kind == "lightgbm":
            self.model = LGBMClassifier(
                n_estimators=80,
                max_depth=8,
                learning_rate=0.08,
                class_weight="balanced",
                random_state=seed,
                n_jobs=1,
                verbose=-1,
            )
        else:
            raise ValueError(f"Unsupported classical baseline '{kind}'")

    def fit(self, train_tiles: Sequence[GeoTile], max_pixels: int = 40_000) -> BaselineRunSummary:
        t0 = time.perf_counter()
        x_all, y_all, valid = extract_pixel_features_from_tiles(train_tiles)
        x_tr = x_all[valid]
        y_tr = y_all[valid]
        if x_tr.shape[0] > max_pixels:
            rng = np.random.default_rng(self.seed)
            idx = rng.choice(x_tr.shape[0], size=max_pixels, replace=False)
            x_tr, y_tr = x_tr[idx], y_tr[idx]

        self.classes_present_ = np.unique(y_tr)
        if self.kind == "xgboost" and len(self.classes_present_) < self.num_classes:
            # Map contiguous classes for XGBoost if a smoke subset misses a class
            self._xgb_label_map = {int(c): i for i, c in enumerate(self.classes_present_)}
            y_mapped = np.array([self._xgb_label_map[int(v)] for v in y_tr], dtype=np.int64)
            self.model.set_params(num_class=len(self.classes_present_))
            self.model.fit(x_tr, y_mapped)
        else:
            self._xgb_label_map = None
            self.model.fit(x_tr, y_tr)

        elapsed = time.perf_counter() - t0
        return BaselineRunSummary(
            model_name=self.kind,
            family="classical",
            seed=self.seed,
            train_seconds=round(elapsed, 4),
            infer_seconds=0.0,
            param_count=0,
            device="cpu",
            extra={"train_pixels": int(x_tr.shape[0]), "classes_seen": self.classes_present_.tolist()},
        )

    def predict_proba(self, tiles: Sequence[GeoTile]) -> Tuple[np.ndarray, float]:
        t0 = time.perf_counter()
        x_all, _, _ = extract_pixel_features_from_tiles(tiles)
        raw_probs = self.model.predict_proba(x_all)
        out = np.zeros((x_all.shape[0], self.num_classes), dtype=np.float32)

        if getattr(self, "_xgb_label_map", None):
            for orig_cls, mapped_idx in self._xgb_label_map.items():
                out[:, orig_cls] = raw_probs[:, mapped_idx]
        else:
            model_classes = getattr(self.model, "classes_", self.classes_present_)
            for col_idx, cls_id in enumerate(model_classes):
                if 0 <= int(cls_id) < self.num_classes:
                    out[:, int(cls_id)] = raw_probs[:, col_idx]

        # Reshape back to (N_tiles, H, W, C_cls)
        h, w = tiles[0].features.shape[2], tiles[0].features.shape[3]
        probs_grid = out.reshape(len(tiles), h, w, self.num_classes)
        return probs_grid, round(time.perf_counter() - t0, 4)

    def save(self, path: str | Path) -> None:
        p = Path(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "wb") as f:
            pickle.dump(self, f)

    @classmethod
    def load(cls, path: str | Path) -> "ClassicalTabularBaseline":
        with open(path, "rb") as f:
            return pickle.load(f)


class _ConvBlock(nn.Module):
    def __init__(self, in_c: int, out_c: int) -> None:
        super().__init__()
        self.net = nn.Sequential(
            nn.Conv2d(in_c, out_c, kernel_size=3, padding=1, bias=False),
            nn.BatchNorm2d(out_c),
            nn.GELU(),
            nn.Conv2d(out_c, out_c, kernel_size=3, padding=1, bias=False),
            nn.BatchNorm2d(out_c),
            nn.GELU(),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        return self.net(x)


class UNetBaseline(nn.Module):
    """Compact 2D U-Net segmentation baseline over temporal composite."""

    def __init__(self, in_channels: int = 6, num_classes: int = 6, base_dim: int = 32) -> None:
        super().__init__()
        self.enc1 = _ConvBlock(in_channels, base_dim)
        self.enc2 = _ConvBlock(base_dim, base_dim * 2)
        self.bottleneck = _ConvBlock(base_dim * 2, base_dim * 4)
        self.up2 = nn.ConvTranspose2d(base_dim * 4, base_dim * 2, kernel_size=2, stride=2)
        self.dec2 = _ConvBlock(base_dim * 4, base_dim * 2)
        self.up1 = nn.ConvTranspose2d(base_dim * 2, base_dim, kernel_size=2, stride=2)
        self.dec1 = _ConvBlock(base_dim * 2, base_dim)
        self.head = nn.Conv2d(base_dim, num_classes, kernel_size=1)

    def forward(self, x: torch.Tensor, mask: Optional[torch.Tensor] = None) -> torch.Tensor:
        # Accepts (B, C, H, W) or (B, T, C, H, W)
        if x.ndim == 5:
            if mask is not None:
                m = mask.unsqueeze(2).float()
                denom = m.sum(dim=1).clamp(min=1.0)
                x = (x * m).sum(dim=1) / denom
            else:
                x = x.mean(dim=1)
        e1 = self.enc1(x)
        e2 = self.enc2(F.max_pool2d(e1, 2))
        b = self.bottleneck(F.max_pool2d(e2, 2))
        d2 = self.dec2(torch.cat([self.up2(b), e2], dim=1))
        d1 = self.dec1(torch.cat([self.up1(d2), e1], dim=1))
        return self.head(d1)


class ResNetSegBaseline(nn.Module):
    """Residual dilated 2D segmentation baseline preserving spatial boundaries."""

    def __init__(self, in_channels: int = 6, num_classes: int = 6, dim: int = 48) -> None:
        super().__init__()
        self.stem = _ConvBlock(in_channels, dim)
        self.res1 = nn.Conv2d(dim, dim, kernel_size=3, padding=1)
        self.res2 = nn.Conv2d(dim, dim, kernel_size=3, padding=2, dilation=2)
        self.head = nn.Conv2d(dim, num_classes, kernel_size=1)

    def forward(self, x: torch.Tensor, mask: Optional[torch.Tensor] = None) -> torch.Tensor:
        if x.ndim == 5:
            if mask is not None:
                m = mask.unsqueeze(2).float()
                x = (x * m).sum(dim=1) / m.sum(dim=1).clamp(min=1.0)
            else:
                x = x.mean(dim=1)
        h = self.stem(x)
        h = h + F.gelu(self.res1(h))
        h = h + F.gelu(self.res2(h))
        return self.head(h)


class TemporalTransformerBaseline(nn.Module):
    """Lightweight spatial conv + masked Temporal Transformer attention over (B, T, C, H, W)."""

    def __init__(self, in_channels: int = 6, num_classes: int = 6, dim: int = 48) -> None:
        super().__init__()
        self.spatial = nn.Sequential(
            nn.Conv2d(in_channels, dim, kernel_size=3, padding=1, bias=False),
            nn.BatchNorm2d(dim),
            nn.GELU(),
        )
        enc_layer = nn.TransformerEncoderLayer(
            d_model=dim, nhead=4, dim_feedforward=dim * 2, dropout=0.1, activation="gelu", batch_first=True
        )
        self.temporal = nn.TransformerEncoder(enc_layer, num_layers=1)
        self.head = nn.Conv2d(dim, num_classes, kernel_size=1)

    def forward(self, x: torch.Tensor, mask: Optional[torch.Tensor] = None) -> torch.Tensor:
        if x.ndim == 4:
            x = x.unsqueeze(1)
        b, t, c, h, w = x.shape
        feat = self.spatial(x.reshape(b * t, c, h, w)).reshape(b, t, -1, h, w)
        # Flatten pixel tokens: (B*H*W, T, D)
        tokens = feat.permute(0, 3, 4, 1, 2).reshape(b * h * w, t, -1)
        pad_mask = None
        if mask is not None:
            m = mask.permute(0, 2, 3, 1).reshape(b * h * w, t)
            # Ensure at least one step unmasked to avoid NaN attention weights
            all_masked = ~m.any(dim=1)
            if all_masked.any():
                m = m.clone()
                m[all_masked, 0] = True
            pad_mask = ~m
        out_t = self.temporal(tokens, src_key_padding_mask=pad_mask)
        if mask is not None:
            w_m = (~pad_mask).unsqueeze(-1).float()
            pooled = (out_t * w_m).sum(dim=1) / w_m.sum(dim=1).clamp(min=1.0)
        else:
            pooled = out_t.mean(dim=1)
        spatial_out = pooled.reshape(b, h, w, -1).permute(0, 3, 1, 2)
        return self.head(spatial_out)


class SiameseUNetBaseline(nn.Module):
    """Shared-encoder Siamese U-Net comparing early vs late temporal frames (`T>=2`)."""

    def __init__(self, in_channels: int = 6, num_classes: int = 6, base_dim: int = 32) -> None:
        super().__init__()
        self.enc1 = _ConvBlock(in_channels, base_dim)
        self.enc2 = _ConvBlock(base_dim, base_dim * 2)
        self.bottleneck = _ConvBlock(base_dim * 4, base_dim * 4)
        self.up2 = nn.ConvTranspose2d(base_dim * 4, base_dim * 2, kernel_size=2, stride=2)
        self.dec2 = _ConvBlock(base_dim * 4, base_dim * 2)
        self.up1 = nn.ConvTranspose2d(base_dim * 2, base_dim, kernel_size=2, stride=2)
        self.dec1 = _ConvBlock(base_dim * 2, base_dim)
        self.head = nn.Conv2d(base_dim, num_classes, kernel_size=1)

    def forward(self, x: torch.Tensor, mask: Optional[torch.Tensor] = None) -> torch.Tensor:
        if x.ndim == 4:
            x = x.unsqueeze(1)
        t = x.shape[1]
        x_t1 = x[:, 0]
        x_t2 = x[:, -1] if t > 1 else x[:, 0]
        if mask is not None:
            m1 = mask[:, 0].unsqueeze(1).float()
            m2 = (mask[:, -1] if t > 1 else mask[:, 0]).unsqueeze(1).float()
            x_t1 = x_t1 * m1
            x_t2 = x_t2 * m2

        e1_a = self.enc1(x_t1)
        e2_a = self.enc2(F.max_pool2d(e1_a, 2))
        e1_b = self.enc1(x_t2)
        e2_b = self.enc2(F.max_pool2d(e1_b, 2))

        e1 = 0.5 * (e1_a + e1_b)
        e2 = 0.5 * (e2_a + e2_b)
        pair_feat = torch.cat([F.max_pool2d(e2_a, 2), F.max_pool2d(e2_b, 2) - F.max_pool2d(e2_a, 2)], dim=1)
        b = self.bottleneck(pair_feat)
        d2 = self.dec2(torch.cat([self.up2(b), e2], dim=1))
        d1 = self.dec1(torch.cat([self.up1(d2), e1], dim=1))
        return self.head(d1)


class ConvLSTMBaseline(nn.Module):
    """Mask-gated Convolutional LSTM baseline over temporal satellite frames."""

    def __init__(self, in_channels: int = 6, num_classes: int = 6, hidden_dim: int = 40) -> None:
        super().__init__()
        self.hidden_dim = hidden_dim
        self.gates = nn.Conv2d(in_channels + hidden_dim, 4 * hidden_dim, kernel_size=3, padding=1)
        self.head = nn.Conv2d(hidden_dim, num_classes, kernel_size=1)

    def forward(self, x: torch.Tensor, mask: Optional[torch.Tensor] = None) -> torch.Tensor:
        if x.ndim == 4:
            x = x.unsqueeze(1)
        b, t, _, h, w = x.shape
        h_state = torch.zeros(b, self.hidden_dim, h, w, device=x.device, dtype=x.dtype)
        c_state = torch.zeros_like(h_state)

        for step in range(t):
            xt = x[:, step]
            combined = torch.cat([xt, h_state], dim=1)
            i, f, o, g = torch.chunk(self.gates(combined), 4, dim=1)
            c_next = torch.sigmoid(f) * c_state + torch.sigmoid(i) * torch.tanh(g)
            h_next = torch.sigmoid(o) * torch.tanh(c_next)
            if mask is not None:
                mt = mask[:, step].unsqueeze(1).float()
                c_state = mt * c_next + (1.0 - mt) * c_state
                h_state = mt * h_next + (1.0 - mt) * h_state
            else:
                c_state, h_state = c_next, h_next

        return self.head(h_state)


def train_and_eval_torch_baseline(
    model_kind: str,
    train_tiles: Sequence[GeoTile],
    eval_tiles: Sequence[GeoTile],
    epochs: int = 6,
    lr: float = 2e-3,
    seed: int = 42,
    checkpoint_path: Optional[str | Path] = None,
    batch_size: int = 8,
    normalize_inputs: bool = True,
) -> Tuple[nn.Module, np.ndarray, BaselineRunSummary]:
    """Trains a PyTorch segmentation baseline deterministically with train-only standardization."""
    set_global_seed(seed)
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    factories = {
        "unet": lambda: UNetBaseline(),
        "siamese_unet": lambda: SiameseUNetBaseline(),
        "resnet": lambda: ResNetSegBaseline(),
        "temporal_transformer": lambda: TemporalTransformerBaseline(),
        "convlstm": lambda: ConvLSTMBaseline(),
    }
    if model_kind not in factories:
        raise ValueError(f"Unknown PyTorch baseline '{model_kind}'")

    model = factories[model_kind]().to(device)
    x_tr, m_tr, _, y_tr = tiles_to_composite_tensors(train_tiles)
    x_ev, m_ev, _, _ = tiles_to_composite_tensors(eval_tiles)

    if normalize_inputs:
        mean, std = fit_channel_stats(x_tr.numpy(), m_tr.numpy())
        x_tr = torch.from_numpy(apply_channel_normalization(x_tr.numpy(), m_tr.numpy(), mean, std, fill_invalid=0.0))
        x_ev = torch.from_numpy(apply_channel_normalization(x_ev.numpy(), m_ev.numpy(), mean, std, fill_invalid=0.0))

    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs))
    criterion = nn.CrossEntropyLoss(ignore_index=IGNORE_INDEX)

    t0 = time.perf_counter()
    model.train()
    n_tr = x_tr.shape[0]
    rng = np.random.default_rng(seed)
    for _ in range(epochs):
        perm = rng.permutation(n_tr)
        for i0 in range(0, n_tr, max(1, batch_size)):
            idx = perm[i0 : i0 + max(1, batch_size)]
            xb = x_tr[idx].to(device)
            mb = m_tr[idx].to(device)
            yb = y_tr[idx].to(device)
            optimizer.zero_grad()
            logits = model(xb, mb)
            loss = criterion(logits, yb)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
            optimizer.step()
        scheduler.step()
    train_sec = time.perf_counter() - t0

    if checkpoint_path:
        cp = Path(checkpoint_path)
        cp.parent.mkdir(parents=True, exist_ok=True)
        torch.save({"model_kind": model_kind, "seed": seed, "state_dict": model.state_dict()}, cp)

    t1 = time.perf_counter()
    model.eval()
    probs_chunks = []
    with torch.no_grad():
        for i0 in range(0, x_ev.shape[0], max(1, batch_size)):
            xe = x_ev[i0 : i0 + max(1, batch_size)].to(device)
            me = m_ev[i0 : i0 + max(1, batch_size)].to(device)
            ev_logits = model(xe, me)
            probs_chunks.append(F.softmax(ev_logits, dim=1).permute(0, 2, 3, 1).cpu().numpy())
    probs = np.concatenate(probs_chunks, axis=0)
    infer_sec = time.perf_counter() - t1

    param_count = sum(p.numel() for p in model.parameters())
    summary = BaselineRunSummary(
        model_name=model_kind,
        family="deep_learning",
        seed=seed,
        train_seconds=round(train_sec, 4),
        infer_seconds=round(infer_sec, 4),
        param_count=param_count,
        device=str(device),
        extra={"epochs": epochs, "classes": list(CANONICAL_CLASSES)},
    )
    return model, probs, summary


def get_prithvi_baseline_status() -> Dict[str, Any]:
    """Checks Prithvi-EO-2.0 compatibility honestly without forcing missing weights."""
    ckpt = Path(".cache/models/prithvi-eo-2.0-300m/Prithvi_EO_V2_300M.pt")
    return {
        "model": "Prithvi-EO-2.0-300M",
        "license": "Apache-2.0 (HuggingFace IBM-NASA)",
        "checkpoint_present": ckpt.exists(),
        "cuda_available": torch.cuda.is_available(),
        "status": "READY" if (ckpt.exists() and torch.cuda.is_available()) else "BLOCKED_MISSING_CHECKPOINT_AND_GPU",
        "note": "Excluded from local CPU benchmark when checkpoint/GPU absent; architecture wrapper verified in src/lib/satellite/prithvi_cloud/prithvi_model.py.",
    }
