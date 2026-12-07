"""Explicit cloud, shadow, nodata, and sensor-validity mask utilities."""

from __future__ import annotations

import numpy as np

# ESA Sentinel-2 Scene Classification Layer (SCL) invalid/cloud/shadow classes:
# 0=no_data, 1=saturated/defective, 2=dark/shadow, 3=cloud_shadows,
# 8=cloud_medium_prob, 9=cloud_high_prob, 10=thin_cirrus
S2_SCL_INVALID_CLASSES = frozenset({0, 1, 3, 8, 9, 10})


def compute_s2_scl_valid_mask(scl: np.ndarray) -> np.ndarray:
    """Returns boolean mask (True = clear valid pixel) from Sentinel-2 SCL band."""
    arr = np.asarray(scl)
    valid = np.ones(arr.shape, dtype=bool)
    for cls_id in S2_SCL_INVALID_CLASSES:
        valid &= arr != cls_id
    return valid


def compute_landsat_qa_valid_mask(qa_pixel: np.ndarray) -> np.ndarray:
    """Returns boolean mask (True = clear) from Landsat Collection 2 QA_PIXEL bitmask.

    Masks Fill (bit 0), Dilated Cloud (bit 1), Cirrus (bit 2), Cloud (bit 3), Cloud Shadow (bit 4).
    """
    qa = np.asarray(qa_pixel, dtype=np.int64)
    reject_bits = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4)
    return (qa & reject_bits) == 0


def compute_reflectance_valid_mask(
    cube: np.ndarray,
    nodata_value: float | None = None,
    min_val: float = 0.0,
    max_val: float = 1.0,
) -> np.ndarray:
    """Computes (..., H, W) validity mask across channel axis -3 (supports C,H,W or T,C,H,W)."""
    arr = np.asarray(cube, dtype=np.float32)
    finite = np.isfinite(arr)
    if nodata_value is not None and not np.isnan(nodata_value):
        finite &= ~np.isclose(arr, float(nodata_value))
    in_range = (arr >= min_val) & (arr <= max_val)
    return np.all(finite & in_range, axis=-3)


def merge_valid_masks(*masks: np.ndarray) -> np.ndarray:
    """Intersects arbitrarily many boolean validity masks of matching shapes."""
    if not masks:
        raise ValueError("At least one mask must be supplied")
    out = np.asarray(masks[0], dtype=bool).copy()
    for m in masks[1:]:
        m_bool = np.asarray(m, dtype=bool)
        if m_bool.shape != out.shape:
            raise ValueError(f"Mask shape mismatch: {out.shape} vs {m_bool.shape}")
        out &= m_bool
    return out
