"""Documented Multi-Dataset Task Taxonomy, Class Ontology & Task-Specific Loss Specifications.

Never collapses incompatible taxonomies (e.g., xView2 ordinal disaster damage vs. BigEarthNet
multi-label CORINE habitats vs. SpaceNet building/road vectors) into a single flat head.
Missing labels remain explicit IGNORE_INDEX (-1), never background (0).
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, List

IGNORE_INDEX = -1


@dataclass(frozen=True)
class TaskSpec:
    task_id: str
    pipeline: str
    loss_type: str
    num_classes: int
    class_names: List[str]
    ignore_index: int
    description: str


BENCHMARK_TASKS: Dict[str, TaskSpec] = {
    "landcover_worldcover_6": TaskSpec(
        task_id="landcover_worldcover_6",
        pipeline="A: Land Cover Intelligence",
        loss_type="cross_entropy_plus_dice",
        num_classes=6,
        class_names=[
            "Vegetation",
            "Water",
            "Built-up",
            "Bare soil / sediment",
            "Cropland",
            "Wetland",
        ],
        ignore_index=IGNORE_INDEX,
        description="Canonical Sentinel-2 + ESA WorldCover 10m harmonized 6-class LULC taxonomy.",
    ),
    "bigearthnet_multilabel_19": TaskSpec(
        task_id="bigearthnet_multilabel_19",
        pipeline="A: Land Cover Intelligence",
        loss_type="bce_with_logits_multilabel",
        num_classes=19,
        class_names=[
            "Urban fabric",
            "Industrial or commercial units",
            "Arable land",
            "Permanent crops",
            "Pastures",
            "Complex cultivation patterns",
            "Agriculture with natural vegetation",
            "Agro-forestry areas",
            "Broad-leaved forest",
            "Coniferous forest",
            "Mixed forest",
            "Natural grassland and sparsely vegetated areas",
            "Moors, heathland and sclerophyllous vegetation",
            "Transitional woodland, shrub",
            "Beaches, dunes, sands",
            "Inland wetlands",
            "Coastal wetlands",
            "Inland waters",
            "Marine waters",
        ],
        ignore_index=IGNORE_INDEX,
        description="BigEarthNet-v2 19-class multi-label scene ontology (not collapsed into per-pixel WorldCover).",
    ),
    "binary_change_detection": TaskSpec(
        task_id="binary_change_detection",
        pipeline="B: Temporal & Semantic Change",
        loss_type="bce_plus_dice_change",
        num_classes=1,
        class_names=["No Change (0)", "Changed (1)"],
        ignore_index=IGNORE_INDEX,
        description="OSCD 10m Sentinel-2 & LEVIR-CD 0.5m VHR bitemporal change probability head.",
    ),
    "second_semantic_change_6": TaskSpec(
        task_id="second_semantic_change_6",
        pipeline="B: Temporal & Semantic Change",
        loss_type="dual_semantic_ce_plus_binary_change",
        num_classes=7,
        class_names=[
            "Unchanged",
            "Non-vegetated ground surface",
            "Tree",
            "Low vegetation",
            "Water",
            "Building",
            "Playground",
        ],
        ignore_index=IGNORE_INDEX,
        description="Wuhan University SECOND bi-temporal 6-class semantic transition taxonomy.",
    ),
    "xview2_building_damage_5": TaskSpec(
        task_id="xview2_building_damage_5",
        pipeline="D: Disaster & Hazard Intelligence",
        loss_type="weighted_ce_plus_focal_damage",
        num_classes=5,
        class_names=[
            "No building / background",
            "No damage",
            "Minor damage",
            "Major damage",
            "Destroyed",
        ],
        ignore_index=IGNORE_INDEX,
        description="xView2 post-disaster ordinal building damage scale preserving disaster severity semantics.",
    ),
    "spacenet_building_extraction": TaskSpec(
        task_id="spacenet_building_extraction",
        pipeline="C: Infrastructure Intelligence",
        loss_type="bce_plus_dice_seg",
        num_classes=1,
        class_names=["Non-building (0)", "Building footprint (1)"],
        ignore_index=IGNORE_INDEX,
        description="SpaceNet SN2 0.3m-0.5m Maxar VHR building polygon segmentation.",
    ),
    "spacenet_road_extraction": TaskSpec(
        task_id="spacenet_road_extraction",
        pipeline="C: Infrastructure Intelligence",
        loss_type="bce_plus_dice_seg",
        num_classes=1,
        class_names=["Non-road (0)", "Road centerline mask (1)"],
        ignore_index=IGNORE_INDEX,
        description="SpaceNet SN3 0.3m-0.5m Maxar VHR buffered road graph mask segmentation.",
    ),
    "multisensor_sar_optical_lc": TaskSpec(
        task_id="multisensor_sar_optical_lc",
        pipeline="G: Historical & Multi-Sensor Learning",
        loss_type="cross_entropy_plus_dice_plus_coral",
        num_classes=6,
        class_names=[
            "Vegetation",
            "Water",
            "Built-up",
            "Bare soil / sediment",
            "Cropland",
            "Wetland",
        ],
        ignore_index=IGNORE_INDEX,
        description="SEN12MS-CR + S1/S2+DEM multi-sensor fusion into cloud-robust land-cover & representation.",
    ),
}


UNIFIED_CLASS_ONTOLOGY: Dict[str, Dict[str, str]] = {
    "Vegetation": {
        "WorldCover_v200": "10 (Tree cover), 20 (Shrubland), 30 (Grassland), 100 (Moss/lichen)",
        "SECOND": "2 (Tree), 3 (Low vegetation)",
        "BigEarthNet_19": "8 (Broad-leaved), 9 (Coniferous), 10 (Mixed), 11 (Grassland), 12 (Moors/heathland), 13 (Shrub)",
        "xView2": "NOT_EQUIVALENT (do not map; xView2 only labels building damage)",
    },
    "Water": {
        "WorldCover_v200": "80 (Permanent water bodies)",
        "SECOND": "4 (Water)",
        "BigEarthNet_19": "17 (Inland waters), 18 (Marine waters)",
        "JRC_GSW": "water_occurrence >= 50%",
    },
    "Built-up": {
        "WorldCover_v200": "50 (Built-up)",
        "SECOND": "5 (Building) + part of 1 (Impervious/ground)",
        "SpaceNet_SN2_SN3": "Building polygons / Road linestrings (kept separate as binary extraction heads)",
        "BigEarthNet_19": "0 (Urban fabric), 1 (Industrial/commercial)",
        "xView2": "Union(1..4 Damage levels) -> building presence only, NEVER equated to generic land cover",
    },
    "Bare soil / sediment": {
        "WorldCover_v200": "60 (Bare / sparse vegetation)",
        "SECOND": "Part of 1 (Non-vegetated ground surface)",
        "BigEarthNet_19": "14 (Beaches, dunes, sands)",
    },
    "Cropland": {
        "WorldCover_v200": "40 (Cropland)",
        "BigEarthNet_19": "2..7 (Arable, Permanent crops, Pastures, Complex cultivation, Agro-forestry)",
    },
    "Wetland": {
        "WorldCover_v200": "90 (Herbaceous wetland), 95 (Mangroves)",
        "BigEarthNet_19": "15 (Inland wetlands), 16 (Coastal wetlands)",
    },
}


def get_task_spec(task_id: str) -> TaskSpec:
    if task_id not in BENCHMARK_TASKS:
        raise KeyError(f"Unknown task_id: {task_id}")
    return BENCHMARK_TASKS[task_id]
