"""Phase 2 Physics-Informed Preprocessing, Sensor-Aware Spectral Indices, Class Balancing & Dihedral Augmentation."""

from __future__ import annotations

from typing import Tuple

import numpy as np
import torch


def compute_s2_physics_12ch(
    cube: np.ndarray,
    valid_mask: np.ndarray,
) -> np.ndarray:
    """Appends 6 scale-invariant physical indices cleanly from raw reflectance (6 -> 12 channels).

    Supports shapes `(N, T, 6, H, W)` or `(N, 6, H, W)`.
    Assumes canonical channel order `[B02, B03, B04, B08, B11, B12]`.
    """
    arr = np.asarray(cube, dtype=np.float32)
    mask = np.asarray(valid_mask, dtype=bool)
    is_5d = arr.ndim == 5
    if not is_5d:
        arr = arr[:, None, :, :, :]
        mask = mask[:, None, :, :]

    # Clean invalid locations prior to index arithmetic
    b2 = np.where(mask & np.isfinite(arr[:, :, 0]), arr[:, :, 0], 0.0)
    b3 = np.where(mask & np.isfinite(arr[:, :, 1]), arr[:, :, 1], 0.0)
    b4 = np.where(mask & np.isfinite(arr[:, :, 2]), arr[:, :, 2], 0.0)
    b8 = np.where(mask & np.isfinite(arr[:, :, 3]), arr[:, :, 3], 0.0)
    b11 = np.where(mask & np.isfinite(arr[:, :, 4]), arr[:, :, 4], 0.0)
    b12 = np.where(mask & np.isfinite(arr[:, :, 5]), arr[:, :, 5], 0.0)

    eps = 1e-6
    ndvi = np.clip((b8 - b4) / (np.abs(b8 + b4) + eps), -1.0, 1.0)
    ndwi = np.clip((b3 - b8) / (np.abs(b3 + b8) + eps), -1.0, 1.0)
    mndwi = np.clip((b3 - b11) / (np.abs(b3 + b11) + eps), -1.0, 1.0)
    ndbi = np.clip((b11 - b8) / (np.abs(b11 + b8) + eps), -1.0, 1.0)
    ndmi = np.clip((b8 - b12) / (np.abs(b8 + b12) + eps), -1.0, 1.0)
    # Surface albedo / brightness ratio invariant (NIR+SWIR vs visible)
    albedo = np.sqrt((b2**2 + b3**2 + b4**2 + b8**2 + b11**2 + b12**2) / 6.0)
    vis_nir_ratio = np.clip((b8 + b11) / (b2 + b3 + b4 + b8 + b11 + eps), 0.0, 1.0)
    _ = albedo

    idx_stack = np.stack([ndvi, ndwi, mndwi, ndbi, ndmi, vis_nir_ratio], axis=2).astype(np.float32)
    out = np.concatenate([np.where(mask[:, :, None, :, :] & np.isfinite(arr), arr, np.nan), idx_stack], axis=2)
    if not is_5d:
        out = out[:, 0]
    return out.astype(np.float32)


def compute_sqrt_class_weights(
    y: torch.Tensor,
    num_classes: int = 6,
    power: float = 0.5,
    max_ratio: float = 6.0,
) -> torch.Tensor:
    """Computes bounded square-root inverse frequency class weights cleanly ignoring negative indices."""
    flat = y.reshape(-1)
    valid = flat[flat >= 0]
    counts = torch.bincount(valid, minlength=num_classes).float()
    present = counts > 0
    weights = torch.ones(num_classes, dtype=torch.float32)
    if present.any():
        med = float(torch.median(counts[present]).item())
        for c in range(num_classes):
            if counts[c] > 0:
                w = (med / float(counts[c].item())) ** power
                weights[c] = min(max(w, 0.5), max_ratio)
            else:
                weights[c] = 1.0
        weights = weights / weights.mean().clamp_min(1e-6)
    return weights


def dihedral_augment_batch(
    x: torch.Tensor,
    y: torch.Tensor,
    mask: torch.Tensor | None = None,
    x_sar: torch.Tensor | None = None,
) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor | None, torch.Tensor | None]:
    """Applies uniform D4 geometric flip/90-deg rotation consistently across imagery, masks, and targets."""
    k = int(torch.randint(0, 4, (1,)).item())
    flip_h = bool(torch.randint(0, 2, (1,)).item())
    flip_w = bool(torch.randint(0, 2, (1,)).item())

    def _xf(t: torch.Tensor | None) -> torch.Tensor | None:
        if t is None or t.ndim < 3:
            return t
        if k > 0:
            t = torch.rot90(t, k=k, dims=(-2, -1))
        if flip_h:
            t = torch.flip(t, dims=[-2])
        if flip_w:
            t = torch.flip(t, dims=[-1])
        return t

    return _xf(x), _xf(y), _xf(mask), _xf(x_sar)
