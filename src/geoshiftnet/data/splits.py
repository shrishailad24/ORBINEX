"""Reproducible spatial, buffered-block, leave-one-region-out, and temporal dataset splitters."""

from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Dict, List, Sequence, Tuple

import numpy as np

from ..evaluation.leakage_checks import (
    assert_no_spatial_leakage,
    assert_no_temporal_leakage,
    check_spatial_leakage,
)
from .tiling import GeoTile


@dataclass(frozen=True)
class DatasetSplit:
    strategy: str
    seed: int
    train: List[GeoTile]
    val: List[GeoTile]
    test: List[GeoTile]
    config: Dict[str, object]


def random_baseline_split(
    tiles: Sequence[GeoTile],
    train_frac: float = 0.7,
    val_frac: float = 0.15,
    seed: int = 42,
) -> DatasetSplit:
    """Standard random baseline split (retained strictly for spatial-leakage comparison)."""
    rng = np.random.default_rng(seed)
    idx = np.arange(len(tiles))
    rng.shuffle(idx)
    n_train = max(1, int(round(len(tiles) * train_frac)))
    n_val = max(1, int(round(len(tiles) * val_frac)))
    return DatasetSplit(
        strategy="random_baseline",
        seed=seed,
        train=[tiles[i] for i in idx[:n_train]],
        val=[tiles[i] for i in idx[n_train : n_train + n_val]],
        test=[tiles[i] for i in idx[n_train + n_val :]],
        config={"train_frac": train_frac, "val_frac": val_frac},
    )


def geographic_block_split(
    tiles: Sequence[GeoTile],
    n_blocks_x: int = 2,
    n_blocks_y: int = 2,
    buffer_units: float = 0.0,
    seed: int = 42,
) -> DatasetSplit:
    """Partitions tiles into spatially disjoint geographic blocks with optional exclusion buffer."""
    if len(tiles) < 3:
        raise ValueError("Need at least 3 tiles for geographic block splitting")

    centroids = np.array(
        [[(t.bounds[0] + t.bounds[2]) / 2.0, (t.bounds[1] + t.bounds[3]) / 2.0] for t in tiles],
        dtype=np.float64,
    )
    minx, miny = centroids.min(axis=0)
    maxx, maxy = centroids.max(axis=0)
    dx = max(1e-9, (maxx - minx) / n_blocks_x)
    dy = max(1e-9, (maxy - miny) / n_blocks_y)

    block_map: Dict[Tuple[int, int], List[GeoTile]] = {}
    for tile, (cx, cy) in zip(tiles, centroids):
        bx = min(n_blocks_x - 1, max(0, int(math.floor((cx - minx) / dx))))
        by = min(n_blocks_y - 1, max(0, int(math.floor((cy - miny) / dy))))
        block_map.setdefault((bx, by), []).append(tile)

    blocks = sorted(block_map.keys())
    rng = np.random.default_rng(seed)
    perm = list(rng.permutation(len(blocks)))
    shuffled = [blocks[i] for i in perm]

    n_blocks = len(shuffled)
    n_test_b = max(1, round(n_blocks * 0.25))
    n_val_b = max(1, round(n_blocks * 0.2)) if n_blocks >= 3 else 0

    test_blocks = set(shuffled[:n_test_b])
    val_blocks = set(shuffled[n_test_b : n_test_b + n_val_b])
    train_blocks = set(shuffled[n_test_b + n_val_b :])

    test_tiles = [t for b in test_blocks for t in block_map[b]]
    val_tiles = [t for b in val_blocks for t in block_map[b]]
    raw_train = [t for b in train_blocks for t in block_map[b]]

    # Remove training tiles inside the guard buffer zone adjacent to eval blocks
    train_tiles = []
    eval_tiles = test_tiles + val_tiles
    for tr in raw_train:
        if not check_spatial_leakage([tr], eval_tiles, buffer_units=buffer_units):
            train_tiles.append(tr)

    assert_no_spatial_leakage(train_tiles, eval_tiles, buffer_units=buffer_units)
    strategy_name = "buffered_geographic_block" if buffer_units > 0 else "geographic_block"
    return DatasetSplit(
        strategy=strategy_name,
        seed=seed,
        train=train_tiles,
        val=val_tiles,
        test=test_tiles,
        config={"n_blocks_x": n_blocks_x, "n_blocks_y": n_blocks_y, "buffer_units": buffer_units},
    )


def leave_one_region_out_split(
    tiles: Sequence[GeoTile],
    test_region: str,
    val_region: str | None = None,
    seed: int = 42,
) -> DatasetSplit:
    """Holds out all tiles from `test_region` for cross-region domain generalization evaluation."""
    test_tiles = [t for t in tiles if t.region_id == test_region]
    if val_region:
        val_tiles = [t for t in tiles if t.region_id == val_region]
        train_tiles = [t for t in tiles if t.region_id not in (test_region, val_region)]
    else:
        rem = [t for t in tiles if t.region_id != test_region]
        rng = np.random.default_rng(seed)
        idx = rng.permutation(len(rem))
        n_val = max(1, int(round(len(rem) * 0.2))) if len(rem) > 4 else 0
        val_tiles = [rem[i] for i in idx[:n_val]]
        train_tiles = [rem[i] for i in idx[n_val:]]

    assert_no_spatial_leakage(train_tiles, test_tiles)
    return DatasetSplit(
        strategy="leave_one_region_out",
        seed=seed,
        train=train_tiles,
        val=val_tiles,
        test=test_tiles,
        config={"test_region": test_region, "val_region": val_region},
    )


def temporal_holdout_split(
    tiles: Sequence[GeoTile],
    cutoff_date: str,
    seed: int = 42,
) -> DatasetSplit:
    """Splits strictly by acquisition timestamps so future acquisitions never enter training."""
    train_all = [t for t in tiles if max(t.acquisition_dates) < cutoff_date]
    test_tiles = [t for t in tiles if min(t.acquisition_dates) >= cutoff_date]

    rng = np.random.default_rng(seed)
    idx = rng.permutation(len(train_all))
    n_val = max(1, int(round(len(train_all) * 0.2))) if len(train_all) > 4 else 0
    val_tiles = [train_all[i] for i in idx[:n_val]]
    train_tiles = [train_all[i] for i in idx[n_val:]]

    if train_tiles and test_tiles:
        assert_no_temporal_leakage(train_tiles + val_tiles, test_tiles)
    return DatasetSplit(
        strategy="temporal_holdout",
        seed=seed,
        train=train_tiles,
        val=val_tiles,
        test=test_tiles,
        config={"cutoff_date": cutoff_date},
    )
