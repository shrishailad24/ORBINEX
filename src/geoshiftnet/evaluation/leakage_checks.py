"""Spatial, tile-overlap, scene-ID, and temporal leakage detectors."""

from __future__ import annotations

from typing import Iterable, List, Tuple

from shapely.geometry import box


def _bounds_overlap_with_buffer(
    a: Tuple[float, float, float, float],
    b: Tuple[float, float, float, float],
    buffer_units: float = 0.0,
) -> bool:
    ga = box(*a).buffer(buffer_units) if buffer_units > 0 else box(*a)
    gb = box(*b)
    # Use area > 0 for zero-buffer abutting tiles so exact edge-sharing non-overlapping tiles pass.
    if buffer_units == 0.0:
        return ga.intersection(gb).area > 1e-12
    return ga.intersects(gb)


def check_spatial_leakage(
    train_tiles: Iterable,
    eval_tiles: Iterable,
    buffer_units: float = 0.0,
    enforce_disjoint_scenes: bool = False,
) -> List[str]:
    """Returns violation descriptions if any train/eval tiles overlap spatially (or share scenes)."""
    train_list = list(train_tiles)
    eval_list = list(eval_tiles)
    violations: List[str] = []

    if enforce_disjoint_scenes:
        train_scenes = {t.scene_id for t in train_list}
        eval_scenes = {t.scene_id for t in eval_list}
        shared = sorted(train_scenes & eval_scenes)
        if shared:
            violations.append(f"Shared source scene IDs across split: {', '.join(shared[:5])}")

    for tr in train_list:
        for ev in eval_list:
            if _bounds_overlap_with_buffer(tr.bounds, ev.bounds, buffer_units=buffer_units):
                violations.append(
                    f"Spatial overlap/buffer violation: train tile {tr.tile_id} {tr.bounds} vs eval tile {ev.tile_id} {ev.bounds}"
                )
                if len(violations) >= 20:
                    return violations
    return violations


def assert_no_spatial_leakage(
    train_tiles: Iterable,
    eval_tiles: Iterable,
    buffer_units: float = 0.0,
    enforce_disjoint_scenes: bool = False,
) -> None:
    violations = check_spatial_leakage(
        train_tiles,
        eval_tiles,
        buffer_units=buffer_units,
        enforce_disjoint_scenes=enforce_disjoint_scenes,
    )
    if violations:
        raise AssertionError(f"Spatial leakage detected ({len(violations)} violations): {violations[0]}")


def check_temporal_leakage(train_tiles: Iterable, eval_tiles: Iterable) -> List[str]:
    """Detects future observations in training relative to temporal evaluation tiles."""
    train_dates = [d for t in train_tiles for d in t.acquisition_dates]
    eval_dates = [d for t in eval_tiles for d in t.acquisition_dates]
    if not train_dates or not eval_dates:
        return ["Missing acquisition_dates metadata for temporal leakage verification"]

    max_train = max(train_dates)
    min_eval = min(eval_dates)
    if max_train >= min_eval:
        return [f"Temporal leakage: max train date ({max_train}) >= min eval date ({min_eval})"]
    return []


def assert_no_temporal_leakage(train_tiles: Iterable, eval_tiles: Iterable) -> None:
    violations = check_temporal_leakage(train_tiles, eval_tiles)
    if violations:
        raise AssertionError("; ".join(violations))
