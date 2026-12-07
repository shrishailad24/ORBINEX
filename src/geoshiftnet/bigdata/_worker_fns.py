"""Lightweight Spark worker functions with minimal imports (NumPy/Pathlib only).

Keeping these partition tasks isolated from ``src.geoshiftnet.bigdata.__init__``
prevents Spark Python workers from importing PyTorch, LightGBM, XGBoost,
scikit-learn, and PyProj on every deserialized task.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, Iterable, Iterator

import numpy as np


def inspect_tile_partition_worker(rows_iter: Iterable[Dict[str, Any]]) -> Iterator[Dict[str, Any]]:
    """Spark partition task: validates raster NPZ tile files on distributed workers."""
    for row in rows_iter:
        t_path = Path(row["raster_path"])
        try:
            with np.load(t_path) as d:
                feat = d["features"]
                mask = d["valid_mask"].astype(bool)
                lbl = d["labels"] if "labels" in d else None

            t_steps, c_bands, h, w = feat.shape
            finite_frac = float(np.mean(np.isfinite(feat)))
            valid_frac = float(np.mean(mask))
            any_valid_frac = float(np.mean(mask.any(axis=0)))
            cloud_masked_frac = round(1.0 - valid_frac, 4)

            if c_bands < 6 or h < 8 or w < 8:
                status = "INVALID_DIMENSIONS"
            elif finite_frac < 0.99:
                status = "NON_FINITE_VALUES"
            elif any_valid_frac < 0.05:
                status = "EMPTY_OR_CLOUDED"
            else:
                status = "VALIDATED_READY"

            present_classes = (
                int(np.sum(np.bincount(lbl[(lbl >= 0) & (lbl < 6)], minlength=6) > 0))
                if lbl is not None
                else 0
            )
            mean_ndvi = 0.0
            valid_px = mask.any(axis=0)
            if np.any(valid_px):
                nir = np.nanmean(np.where(mask, feat[:, 3], np.nan), axis=0)
                red = np.nanmean(np.where(mask, feat[:, 2], np.nan), axis=0)
                denom = nir + red
                ok = np.isfinite(denom) & (np.abs(denom) > 1e-6) & valid_px
                if np.any(ok):
                    mean_ndvi = float(np.mean((nir[ok] - red[ok]) / denom[ok]))

            yield {
                **row,
                "temporal_steps": int(t_steps),
                "band_count": int(c_bands),
                "height": int(h),
                "width": int(w),
                "valid_fraction": round(valid_frac, 4),
                "any_valid_fraction": round(any_valid_frac, 4),
                "cloud_or_nodata_fraction": round(cloud_masked_frac, 4),
                "present_classes": int(present_classes),
                "mean_ndvi": round(mean_ndvi, 4),
                "processing_status": status,
            }
        except Exception:
            yield {
                **row,
                "temporal_steps": 0,
                "band_count": 0,
                "height": 0,
                "width": 0,
                "valid_fraction": 0.0,
                "any_valid_fraction": 0.0,
                "cloud_or_nodata_fraction": 1.0,
                "present_classes": 0,
                "mean_ndvi": 0.0,
                "processing_status": "READ_ERROR",
            }
