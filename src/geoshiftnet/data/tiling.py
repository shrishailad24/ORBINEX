"""Deterministic spatiotemporal tile generation with spatial bounds and scene metadata."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple

import numpy as np


@dataclass(frozen=True)
class GeoTile:
    """One spatiotemporal raster chip anchored in geographic space & time."""

    tile_id: str
    scene_id: str
    region_id: str
    acquisition_dates: Tuple[str, ...]
    bounds: Tuple[float, float, float, float]  # (minx, miny, maxx, maxy)
    crs: str
    features: np.ndarray  # (T, C, H, W) float32
    valid_mask: np.ndarray  # (T, H, W) bool
    labels: Optional[np.ndarray] = None  # (H, W) int64 (canonical 0..5 or IGNORE_INDEX=-1)
    source_type: str = "real_stac"

    @property
    def valid_fraction(self) -> float:
        return float(np.mean(self.valid_mask)) if self.valid_mask.size > 0 else 0.0

    def metadata_dict(self) -> Dict[str, Any]:
        return {
            "tile_id": self.tile_id,
            "scene_id": self.scene_id,
            "region_id": self.region_id,
            "acquisition_dates": list(self.acquisition_dates),
            "bounds": list(self.bounds),
            "crs": self.crs,
            "shape": list(self.features.shape),
            "valid_fraction": round(self.valid_fraction, 4),
            "source_type": self.source_type,
        }


def extract_tiles(
    cube: np.ndarray,
    valid_mask: np.ndarray,
    bounds: Tuple[float, float, float, float],
    crs: str,
    scene_id: str,
    region_id: str,
    acquisition_dates: Tuple[str, ...],
    tile_size: int = 64,
    stride: Optional[int] = None,
    labels: Optional[np.ndarray] = None,
    min_valid_fraction: float = 0.0,
    source_type: str = "real_stac",
) -> List[GeoTile]:
    """Slices a (T, C, H, W) tensor into spatially geo-referenced tiles."""
    if cube.ndim != 4:
        raise ValueError(f"Expected (T, C, H, W) cube, got {cube.shape}")
    t, _c, h, w = cube.shape
    if valid_mask.shape != (t, h, w):
        raise ValueError(f"valid_mask shape {valid_mask.shape} != {(t, h, w)}")
    if labels is not None and labels.shape != (h, w):
        raise ValueError(f"labels shape {labels.shape} != {(h, w)}")

    step = stride or tile_size
    minx, miny, maxx, maxy = bounds
    dx = (maxx - minx) / float(w)
    dy = (maxy - miny) / float(h)

    tiles: List[GeoTile] = []
    for y0 in range(0, max(1, h - tile_size + 1), step):
        if y0 + tile_size > h:
            continue
        for x0 in range(0, max(1, w - tile_size + 1), step):
            if x0 + tile_size > w:
                continue
            sub_mask = valid_mask[:, y0 : y0 + tile_size, x0 : x0 + tile_size]
            if float(np.mean(sub_mask)) < min_valid_fraction:
                continue
            sub_feat = cube[:, :, y0 : y0 + tile_size, x0 : x0 + tile_size].astype(np.float32)
            sub_lbl = labels[y0 : y0 + tile_size, x0 : x0 + tile_size].astype(np.int64) if labels is not None else None
            t_minx = minx + x0 * dx
            t_maxx = minx + (x0 + tile_size) * dx
            t_maxy = maxy - y0 * dy
            t_miny = maxy - (y0 + tile_size) * dy
            tiles.append(
                GeoTile(
                    tile_id=f"{scene_id}_r{y0}_c{x0}",
                    scene_id=scene_id,
                    region_id=region_id,
                    acquisition_dates=tuple(acquisition_dates),
                    bounds=(t_minx, t_miny, t_maxx, t_maxy),
                    crs=crs,
                    features=sub_feat,
                    valid_mask=sub_mask.astype(bool),
                    labels=sub_lbl,
                    source_type=source_type,
                )
            )
    return tiles
