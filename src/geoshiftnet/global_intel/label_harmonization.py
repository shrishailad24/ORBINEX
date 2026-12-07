"""Documented 10-Class Global Land Cover Taxonomy & Schema Harmonization."""

from __future__ import annotations

from typing import Dict, Tuple
import numpy as np

GLOBAL_LULC_CLASSES: Tuple[str, ...] = (
    "Trees",          # 0
    "Grassland",      # 1
    "Cropland",       # 2
    "Shrubland",      # 3
    "Built-up",       # 4
    "Bare land",      # 5
    "Water",          # 6
    "Wetlands",       # 7
    "Snow and ice",   # 8
    "Other/unknown",  # 9
)
GLOBAL_NUM_CLASSES: int = len(GLOBAL_LULC_CLASSES)
GLOBAL_IGNORE_INDEX: int = -1

# Explicit schema mapping tables (no silent merging without provenance!)
SCHEMA_MAPPINGS: Dict[str, Dict[int, int]] = {
    # ESA WorldCover v100 (2020) and v200 (2021)
    "esa_worldcover": {
        10: 0,    # Tree cover -> Trees
        20: 3,    # Shrubland -> Shrubland
        30: 1,    # Grassland -> Grassland
        40: 2,    # Cropland -> Cropland
        50: 4,    # Built-up -> Built-up
        60: 5,    # Bare / sparse vegetation -> Bare land
        70: 8,    # Snow and ice -> Snow and ice
        80: 6,    # Permanent water bodies -> Water
        90: 7,    # Herbaceous wetland -> Wetlands
        95: 7,    # Mangroves -> Wetlands
        100: 1,   # Moss and lichen -> Grassland (closest tundra herbaceous stratum)
        0: GLOBAL_IGNORE_INDEX,
    },
    # Google Dynamic World V1 (model-generated pseudo-labels!)
    "dynamic_world": {
        0: 6,   # Water
        1: 0,   # Trees
        2: 1,   # Grass -> Grassland
        3: 7,   # Flooded vegetation -> Wetlands
        4: 2,   # Crops -> Cropland
        5: 3,   # Shrub & scrub -> Shrubland
        6: 4,   # Built -> Built-up
        7: 5,   # Bare -> Bare land
        8: 8,   # Snow & ice -> Snow and ice
    },
    # OpenEarthMap (0.25-0.5m VHR, 8 semantic classes: 1..8)
    "openearthmap": {
        1: 5,   # Bareland -> Bare land
        2: 1,   # Rangeland -> Grassland
        3: 4,   # Developed space -> Built-up
        4: 4,   # Road -> Built-up (transport/impervious infrastructure)
        5: 0,   # Tree -> Trees
        6: 6,   # Water -> Water
        7: 2,   # Agriculture land -> Cropland
        8: 4,   # Building -> Built-up
        0: GLOBAL_IGNORE_INDEX,
    },
    # DynamicEarthNet (7 monthly semantic classes)
    "dynamicearthnet": {
        0: 4,   # Impervious surface -> Built-up
        1: 2,   # Agriculture -> Cropland
        2: 0,   # Forest & other vegetation -> Trees
        3: 7,   # Wetlands -> Wetlands
        4: 5,   # Soil -> Bare land
        5: 6,   # Water -> Water
        6: 8,   # Snow & ice -> Snow and ice
    },
    # Preserved ORBINEX Phase 18 6-class taxonomy (0:Veg, 1:Water, 2:Built-up, 3:Bare, 4:Cropland, 5:Wetland)
    "orbinex_phase18_6ch": {
        0: 0,   # Vegetation -> Trees/Veg primary stratum (collapsed Shrub/Grass/Tree)
        1: 6,   # Water -> Water
        2: 4,   # Built-up -> Built-up
        3: 5,   # Bare soil -> Bare land
        4: 2,   # Cropland -> Cropland
        5: 7,   # Wetland -> Wetlands
    },
}

SCHEMA_PROVENANCE_NOTES: Dict[str, str] = {
    "esa_worldcover": "10m global reference map (~74-77% OA); v100 (2020) and v200 (2021) differ methodologically. Moss/lichen (100) grouped to Grassland.",
    "dynamic_world": "10m Sentinel-2 FCNN pseudo-labels; never treat as independent ground truth.",
    "openearthmap": "0.25-0.5m VHR supervised labels; Built-up combines Buildings, Roads, and Developed space when harmonizing to 10-class global ontology.",
    "dynamicearthnet": "3m monthly semantic change GT; Forest/veg mapped to Trees (coarse vegetated grouping).",
    "orbinex_phase18_6ch": "Preserved 6-class Indian taxonomy; Phase18 class 0 merges Trees, Grass, and Shrubland, so 10-class metrics collapse Shrub/Grass against Phase18 labels.",
}


def list_supported_schemas() -> Tuple[str, ...]:
    return tuple(sorted(SCHEMA_MAPPINGS.keys()))


def harmonize_labels(labels: np.ndarray, source_schema: str) -> np.ndarray:
    """Maps source taxonomy integer codes to GLOBAL_LULC_CLASSES safely without modifying source data."""
    if source_schema not in SCHEMA_MAPPINGS:
        raise ValueError(
            f"Unsupported or undocumented label schema '{source_schema}'. "
            f"Supported schemas: {list_supported_schemas()}"
        )
    mapping = SCHEMA_MAPPINGS[source_schema]
    arr = np.asarray(labels, dtype=np.int64)
    out = np.full(arr.shape, GLOBAL_IGNORE_INDEX, dtype=np.int64)
    for src_code, dst_code in mapping.items():
        out[arr == src_code] = int(dst_code)
    return out


# Inverse projection from Model A 10-class probabilities -> ORBINEX Phase 18 6-class probabilities
# Allows fair cross-evaluation against preserved Bengaluru/Dhubri 6-class held-out ground truth
def project_10class_probs_to_phase18_6class(probs_10: np.ndarray) -> np.ndarray:
    """Aggregates 10 global class probabilities into preserved Phase 18 6 classes [Veg,Water,Built,Bare,Crop,Wetland]."""
    p = np.asarray(probs_10, dtype=np.float32)
    if p.shape[-1] != GLOBAL_NUM_CLASSES:
        raise ValueError(f"Expected {GLOBAL_NUM_CLASSES} channels in probs_10, got {p.shape[-1]}")
    out = np.zeros(p.shape[:-1] + (6,), dtype=np.float32)
    out[..., 0] = p[..., 0] + p[..., 1] + p[..., 3]  # Trees + Grassland + Shrubland -> Vegetation
    out[..., 1] = p[..., 6]                          # Water -> Water
    out[..., 2] = p[..., 4]                          # Built-up -> Built-up
    out[..., 3] = p[..., 5]                          # Bare land -> Bare soil / sediment
    out[..., 4] = p[..., 2]                          # Cropland -> Cropland
    out[..., 5] = p[..., 7]                          # Wetlands -> Wetland
    row_sum = np.clip(out.sum(axis=-1, keepdims=True), 1e-7, None)
    return out / row_sum
