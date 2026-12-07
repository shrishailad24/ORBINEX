"""Configuration, canonical 6-class taxonomy, sensor band specifications, and reproducibility helpers."""

from __future__ import annotations

import os
import random
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Tuple

import numpy as np

CANONICAL_CLASSES: Tuple[str, ...] = (
    "Vegetation",
    "Water",
    "Built-up",
    "Bare soil / sediment",
    "Cropland",
    "Wetland",
)

CLASS_TO_INDEX: Dict[str, int] = {name: idx for idx, name in enumerate(CANONICAL_CLASSES)}
IGNORE_INDEX: int = -1

# Documented reference product class mappings -> canonical 6 classes.
# Reference products (ESA WorldCover, Dynamic World) are noisy reference layers with
# documented class ambiguities (e.g. seasonal alluvial sediment vs bare land, cropland vs fallow).
WORLDCOVER_TO_CANONICAL: Dict[int, int] = {
    10: 0,   # Tree cover -> Vegetation
    20: 0,   # Shrubland -> Vegetation
    30: 0,   # Grassland -> Vegetation (ambiguous with fallow/pasture)
    40: 4,   # Cropland -> Cropland
    50: 2,   # Built-up -> Built-up
    60: 3,   # Bare / sparse vegetation -> Bare soil / sediment
    80: 1,   # Permanent water bodies -> Water
    90: 5,   # Herbaceous wetland -> Wetland
    95: 5,   # Mangroves -> Wetland
}

DYNAMIC_WORLD_TO_CANONICAL: Dict[int, int] = {
    0: 1,  # Water -> Water
    1: 0,  # Trees -> Vegetation
    2: 0,  # Grass -> Vegetation
    3: 5,  # Flooded vegetation -> Wetland
    4: 4,  # Crops -> Cropland
    5: 0,  # Shrub & scrub -> Vegetation
    6: 2,  # Built -> Built-up
    7: 3,  # Bare -> Bare soil / sediment
}

REFERENCE_PRODUCT_LIMITATIONS: Dict[str, str] = {
    "esa_worldcover": (
        "ESA WorldCover v100/v200 is a global 10m annual product (~74-77% reported global OA) "
        "that exhibits seasonal confusion on dynamic riverine sandbars, sparse alluvium, and smallholder mosaics; "
        "treat as noisy reference evidence, not authoritative ground truth."
    ),
    "dynamic_world": (
        "Google Dynamic World V1 (10m Sentinel-2 near-real-time probabilities) can confuse turbid river sediment, "
        "flooded cropland, and shadowed built-up surfaces; not a substitute for independent reference sampling."
    ),
    "synthetic_test_fixture": (
        "Synthetic unit-test fixture strictly for algorithmic verification; never report as real satellite evidence."
    ),
}

SENSOR_BAND_SPECS: Dict[str, Dict[str, Any]] = {
    "sentinel-2": {
        "collection": "sentinel-2-l2a",
        "bands": ("B02", "B03", "B04", "B08", "B11", "B12"),
        "stac_asset_keys": ("blue", "green", "red", "nir", "swir16", "swir22"),
        "native_resolution_m": 10.0,
        "valid_range": (0.0, 1.0),
    },
    "sentinel-1": {
        "collection": "sentinel-1-grd",
        "bands": ("VV", "VH"),
        "stac_asset_keys": ("vv", "vh"),
        "native_resolution_m": 10.0,
        "valid_range": (-50.0, 20.0),
    },
    "landsat": {
        "collection": "landsat-c2-l2",
        "bands": ("SR_B2", "SR_B3", "SR_B4", "SR_B5", "SR_B6", "SR_B7"),
        "stac_asset_keys": ("blue", "green", "red", "nir08", "swir16", "swir22"),
        "native_resolution_m": 30.0,
        "valid_range": (0.0, 1.0),
    },
}

DEFAULT_RESEARCH_CACHE = Path(os.environ.get("GEOSHIFTNET_CACHE_DIR", ".cache/geoshiftnet"))


@dataclass(frozen=True)
class GeoShiftConfig:
    seed: int = 42
    tile_size: int = 64
    num_classes: int = 6
    in_channels: int = 6
    hidden_dim: int = 64
    dropout_rate: float = 0.2
    mc_samples: int = 10
    uncertainty_threshold: float = 0.55
    aoa_quantile: float = 0.95
    min_valid_fraction: float = 0.5
    lambda_temporal: float = 0.2
    lambda_domain: float = 0.3
    lambda_uncertainty: float = 0.1
    lambda_consistency: float = 0.1
    use_amp: bool = False
    target_accuracy: float = 0.95


def set_global_seed(seed: int = 42) -> None:
    """Sets deterministic Python, NumPy, and PyTorch seeds."""
    random.seed(seed)
    np.random.seed(seed)
    try:
        import torch

        torch.manual_seed(seed)
        if torch.cuda.is_available():
            torch.cuda.manual_seed_all(seed)
        if hasattr(torch.backends, "cudnn"):
            torch.backends.cudnn.deterministic = True
            torch.backends.cudnn.benchmark = False
    except ImportError:
        pass


def get_runtime_capabilities() -> Dict[str, Any]:
    """Reports isolated Python runtime hardware & library capabilities honestly."""
    caps: Dict[str, Any] = {
        "cpu_count": os.cpu_count() or 1,
        "cuda_available": False,
        "device": "cpu",
        "torch_version": None,
    }
    try:
        import torch

        caps["torch_version"] = torch.__version__
        caps["cuda_available"] = bool(torch.cuda.is_available())
        caps["device"] = "cuda" if caps["cuda_available"] else "cpu"
        if caps["cuda_available"]:
            caps["gpu_name"] = torch.cuda.get_device_name(0)
    except Exception:
        pass
    return caps
