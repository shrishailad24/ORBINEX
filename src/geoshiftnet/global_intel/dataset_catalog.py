"""Global Earth Observation Dataset Catalog, License Governance & Label Provenance."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional


@dataclass(frozen=True)
class GlobalDatasetSpec:
    dataset_id: str
    name: str
    category: str  # land_cover | change_detection | multispectral_ssl | infrastructure | disaster | auxiliary
    official_source: str
    license: str
    commercial_allowed: bool
    geographic_coverage: str
    acquisition_dates: str
    satellite_sensor: str
    spatial_resolution_m: str
    sample_count_note: str
    label_provenance: str  # supervised_gt | reference_map | model_pseudo_label | unlabeled_ssl | vector_osm
    quality_limitations: str
    intended_task: str
    local_status: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


GLOBAL_DATASET_CATALOG: Dict[str, GlobalDatasetSpec] = {
    "openearthmap": GlobalDatasetSpec(
        dataset_id="openearthmap",
        name="OpenEarthMap",
        category="land_cover",
        official_source="https://open-earth-map.org/",
        license="Mixed Regional Open Licenses (verify per-region subset terms)",
        commercial_allowed=False,
        geographic_coverage="44 countries, 97 regions across 6 continents",
        acquisition_dates="Multi-year airborne & satellite snapshots",
        satellite_sensor="VHR RGB Aerial / Pléiades / Maxar / UAV",
        spatial_resolution_m="0.25 - 0.50",
        sample_count_note="5,000 images (1024x1024 px), 8 classes",
        label_provenance="supervised_gt",
        quality_limitations="VHR RGB only (no SWIR/NIR); 0.25-0.5m texture differs sharply from 10m Sentinel-2; verify regional sub-licenses.",
        intended_task="Supervised high-resolution multi-region land-cover segmentation (Model A / D)",
        local_status="METADATA_INDEXED_NOT_BULK_DOWNLOADED",
    ),
    "esa-worldcover-2020-2021": GlobalDatasetSpec(
        dataset_id="esa-worldcover-2020-2021",
        name="ESA WorldCover v100 (2020) & v200 (2021)",
        category="land_cover",
        official_source="https://esa-worldcover.org / Planetary Computer STAC",
        license="CC-BY-4.0",
        commercial_allowed=True,
        geographic_coverage="Global land surface (all continents, 10 m)",
        acquisition_dates="2020-01-01..2020-12-31 (v100), 2021-01-01..2021-12-31 (v200)",
        satellite_sensor="Sentinel-2 + Sentinel-1 composite classification",
        spatial_resolution_m="10.0",
        sample_count_note="Global 3x3 deg COG tiles (11 classes)",
        label_provenance="reference_map",
        quality_limitations="~74-77% global OA; v100 (2020) and v200 (2021) use updated algorithms so naive differencing reflects version shift rather than physical change. Not independent ground truth.",
        intended_task="Global 10 m reference comparison, cross-biome stratification & reference sanity check",
        local_status="LIVE_COG_STREAM_READY",
    ),
    "dynamic-world-v1": GlobalDatasetSpec(
        dataset_id="dynamic-world-v1",
        name="Google Dynamic World V1",
        category="land_cover",
        official_source="https://dynamicworld.app/",
        license="CC-BY-4.0",
        commercial_allowed=True,
        geographic_coverage="Global land surface (2015-present)",
        acquisition_dates="2015-06-27 to present (near-real-time)",
        satellite_sensor="Sentinel-2 L1C/TOA model predictions",
        spatial_resolution_m="10.0",
        sample_count_note="Per-scene continuous 9-class probabilities",
        label_provenance="model_pseudo_label",
        quality_limitations="Model-generated FCNN pseudo-labels; misclassifies turbid river sediment, flooded cropland, and dark building shadows. Must be filtered by top-probability margin & never treated as independent GT.",
        intended_task="Temporal probability prior & pseudo-label candidate filtering only",
        local_status="METADATA_INDEXED_API_GATED_WITHOUT_GEE",
    ),
    "dynamicearthnet": GlobalDatasetSpec(
        dataset_id="dynamicearthnet",
        name="DynamicEarthNet",
        category="change_detection",
        official_source="https://mediatum.ub.tum.de/1650201",
        license="CC-BY-4.0 (Planet academic/data terms apply)",
        commercial_allowed=False,
        geographic_coverage="75 global areas of interest across all continents",
        acquisition_dates="2018-01-01 to 2019-12-31 (monthly labels, daily imagery)",
        satellite_sensor="PlanetFusion (3 m) + Sentinel-2 + Sentinel-1",
        spatial_resolution_m="3.0 (Planet) / 10.0 (S1/S2)",
        sample_count_note="75 AOIs x 24 monthly semantic segmentation maps",
        label_provenance="supervised_gt",
        quality_limitations="Bulk multi-terabyte archive impractical on local CPU/disk (~95 GB free D:); must acquire compact regional pilot extracts only with explicit approval.",
        intended_task="Multi-temporal semantic change & region-aware splits (Model E)",
        local_status="METADATA_INDEXED_BULK_EXCLUDED_BY_STORAGE",
    ),
    "oscd": GlobalDatasetSpec(
        dataset_id="oscd",
        name="Onera Satellite Change Detection (OSCD)",
        category="change_detection",
        official_source="https://huggingface.co/datasets/blanchon/OSCD",
        license="CC-BY-NC-SA-4.0 (Non-Commercial ShareAlike)",
        commercial_allowed=False,
        geographic_coverage="24 cities (Europe, US, Brazil, Asia, Middle East)",
        acquisition_dates="2015 - 2018 bitemporal pairs",
        satellite_sensor="Sentinel-2 Multispectral (13 bands)",
        spatial_resolution_m="10.0 / 20.0",
        sample_count_note="14 train cities + 10 official test cities cached locally (475.85 MB)",
        label_provenance="supervised_gt",
        quality_limitations="Focuses on urban construction changes; non-commercial CC-BY-NC-SA-4.0 restricts commercial production model redistribution.",
        intended_task="Urban Sentinel-2 bitemporal change benchmark (official train/test split preserved)",
        local_status="LOCAL_CACHE_VERIFIED",
    ),
    "levir-cd": GlobalDatasetSpec(
        dataset_id="levir-cd",
        name="LEVIR-CD",
        category="change_detection",
        official_source="https://justchenhao.github.io/LEVIR/",
        license="Academic & Research Only",
        commercial_allowed=False,
        geographic_coverage="20 regions across Texas, United States",
        acquisition_dates="2002 - 2018 (5 to 14 yr gap)",
        satellite_sensor="Google Earth VHR RGB imagery",
        spatial_resolution_m="0.50",
        sample_count_note="637 image patch pairs (1024x1024); 27.39 MB local benchmark subset",
        label_provenance="supervised_gt",
        quality_limitations="Requires <= 1 m VHR imagery; strictly invalid to extrapolate LEVIR-CD building weights onto 10 m Sentinel-2 scenes. Academic-only license.",
        intended_task="High-resolution building-change detection benchmark (Model D/E)",
        local_status="LOCAL_SUBSET_CACHED",
    ),
    "bigearthnet-mm": GlobalDatasetSpec(
        dataset_id="bigearthnet-mm",
        name="BigEarthNet-MM (v2)",
        category="multispectral_ssl",
        official_source="https://bigearth.net/",
        license="CDLA-Permissive-1.0",
        commercial_allowed=True,
        geographic_coverage="10 European countries (CORINE-derived)",
        acquisition_dates="2017 - 2018",
        satellite_sensor="Sentinel-2 (12 bands) + Sentinel-1 (2 VV/VH)",
        spatial_resolution_m="10.0 / 20.0 / 60.0",
        sample_count_note="590,326 pairs upstream; 5.98 MB balanced sample subset local",
        label_provenance="reference_map",
        quality_limitations="Patch-level multi-label CORINE ontology (not pixel masks); geographic coverage limited to Europe.",
        intended_task="Multispectral representation & European multi-label land-cover evaluation",
        local_status="LOCAL_SUBSET_CACHED",
    ),
    "sen12ms-cr": GlobalDatasetSpec(
        dataset_id="sen12ms-cr",
        name="SEN12MS / SEN12MS-CR",
        category="multispectral_ssl",
        official_source="https://mediatum.ub.tum.de/1554803",
        license="CC-BY-4.0",
        commercial_allowed=True,
        geographic_coverage="Global sampled ROIs across all continents & seasons",
        acquisition_dates="2016 - 2018 (seasonal)",
        satellite_sensor="Sentinel-1 GRD (VV/VH) + Sentinel-2 L1C + MODIS LULC",
        spatial_resolution_m="10.0 (S1/S2 imagery), 500 m upsampled MODIS labels",
        sample_count_note="18.94 MB local SAR+Optical subset",
        label_provenance="reference_map",
        quality_limitations="MODIS-derived pixel labels are coarse (500 m native); must preserve SAR vs Optical modality separation.",
        intended_task="Cross-season & SAR+Optical modality representation benchmarking (Model C/E)",
        local_status="LOCAL_SUBSET_CACHED",
    ),
    "spacenet": GlobalDatasetSpec(
        dataset_id="spacenet",
        name="SpaceNet (Buildings & Roads)",
        category="infrastructure",
        official_source="https://spacenet.ai/",
        license="CC-BY-SA-4.0",
        commercial_allowed=True,
        geographic_coverage="Multi-city (Las Vegas, Paris, Shanghai, Khartoum, Rio, Moscow, Mumbai)",
        acquisition_dates="2016 - 2020",
        satellite_sensor="Maxar WorldView-2/3 VHR",
        spatial_resolution_m="0.30 - 0.50",
        sample_count_note="12.49 MB local Vegas->Paris benchmark subset",
        label_provenance="supervised_gt",
        quality_limitations="Requires sub-meter VHR resolution & ShareAlike attribution (CC-BY-SA-4.0); incompatible with 10 m Sentinel-2 single-building claims.",
        intended_task="Cross-city building footprint & road graph extraction benchmark (Model D)",
        local_status="LOCAL_SUBSET_CACHED",
    ),
    "open-cities-ai": GlobalDatasetSpec(
        dataset_id="open-cities-ai",
        name="Open Cities AI Disaster Challenge",
        category="infrastructure",
        official_source="https://www.drivendata.org/competitions/60/building-damage-disaster/",
        license="CC-BY-4.0",
        commercial_allowed=True,
        geographic_coverage="10 African cities (Accra, Dar es Salaam, Kampala, Kinshasa, etc.)",
        acquisition_dates="2017 - 2019",
        satellite_sensor="Drone / VHR RGB orthophotos",
        spatial_resolution_m="0.05 - 0.30",
        sample_count_note="Sub-decimeter African urban building polygons",
        label_provenance="supervised_gt",
        quality_limitations="Ultra-high drone resolution creates severe scale mismatch against 10 m satellite imagery.",
        intended_task="African urban informal/formal building domain generalization (Model D)",
        local_status="METADATA_INDEXED",
    ),
    "xbd-xview2": GlobalDatasetSpec(
        dataset_id="xbd-xview2",
        name="xBD / xView2 Building Damage",
        category="disaster",
        official_source="https://xview2.org/",
        license="CC-BY-NC-4.0 (Non-Commercial)",
        commercial_allowed=False,
        geographic_coverage="15+ global disasters (wildfires, floods, earthquakes, hurricanes)",
        acquisition_dates="2017 - 2019 pre/post disaster events",
        satellite_sensor="Maxar WorldView-2/3 VHR RGB",
        spatial_resolution_m="0.50",
        sample_count_note="22,068 tiles upstream; 13.56 MB local subset",
        label_provenance="supervised_gt",
        quality_limitations="Strictly disaster structural damage; must never be mixed into routine LULC change. Severe rare-class imbalance; CC-BY-NC-4.0 non-commercial.",
        intended_task="Disaster building damage assessment on VHR imagery only (Model F)",
        local_status="LOCAL_SUBSET_CACHED",
    ),
    "satlas-pretrain": GlobalDatasetSpec(
        dataset_id="satlas-pretrain",
        name="SatlasPretrain (AI2)",
        category="land_cover",
        official_source="https://github.com/allenai/satlas",
        license="ODC-BY-1.0 (Open Data Commons Attribution)",
        commercial_allowed=True,
        geographic_coverage="Global Sentinel-2 + NAIP NA high-res coverage",
        acquisition_dates="2016 - 2023",
        satellite_sensor="Sentinel-2 L1C/L2A + NAIP (0.6-1 m)",
        spatial_resolution_m="10.0 (S2) / 0.6-1.0 (NAIP)",
        sample_count_note="302M labels derived from OSM & multi-sensor imagery",
        label_provenance="vector_osm",
        quality_limitations="Labels inherit OpenStreetMap completeness bias (sparse in rural Global South).",
        intended_task="Global multi-task pretraining reference & infrastructure detection",
        local_status="METADATA_INDEXED",
    ),
    "orbinex-global-6continent-pilot": GlobalDatasetSpec(
        dataset_id="orbinex-global-6continent-pilot",
        name="ORBINEX 6-Continent Real STAC + ESA WorldCover Pilot",
        category="land_cover",
        official_source="Element84 EarthSearch STAC + Planetary Computer ESA WorldCover v100/v200 + Copernicus GLO-30",
        license="Copernicus Open Access / CC-BY-4.0",
        commercial_allowed=True,
        geographic_coverage="8 regions across Asia, Europe, Africa, South America, North America, Australia (9 biomes)",
        acquisition_dates="2020 - 2024 bitemporal cloud-filtered S2 L2A + S1 GRD where available",
        satellite_sensor="Sentinel-2 L2A (B02,B03,B04,B08,B8A,B11,B12,SCL) + Sentinel-1 + GLO-30 DEM",
        spatial_resolution_m="10.0",
        sample_count_note="Compact 64x64 windowed COG chips across 6 continents (< 50 MB total on D:)",
        label_provenance="reference_map",
        quality_limitations="Windowed 10m chips labeled by ESA WorldCover (reference product ~74-77% global OA); intended for Leave-One-Continent-Out & Leave-One-Biome-Out OOD stress testing, never claimed as field survey GT.",
        intended_task="Global geographic & biome shift benchmark across all 6 inhabited continents",
        local_status="PILOT_ACQUISITION_TARGET",
    ),
}


def get_dataset_spec(dataset_id: str) -> Optional[GlobalDatasetSpec]:
    return GLOBAL_DATASET_CATALOG.get(dataset_id)


def export_dataset_catalog_markdown() -> str:
    lines = [
        "| Dataset ID | Category | License | Commercial | Resolution | Geography | Provenance | Local Status |",
        "| :--- | :--- | :--- | :---: | :--- | :--- | :--- | :--- |",
    ]
    for spec in GLOBAL_DATASET_CATALOG.values():
        comm = "Yes" if spec.commercial_allowed else "No / Restricted"
        lines.append(
            f"| `{spec.dataset_id}` | {spec.category} | {spec.license} | {comm} | {spec.spatial_resolution_m} m | "
            f"{spec.geographic_coverage} | `{spec.label_provenance}` | `{spec.local_status}` |"
        )
    return "\n".join(lines)
