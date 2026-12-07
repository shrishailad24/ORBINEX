"""GeoShiftNet Data Engineering, Provenance, Ingestion & Splitting Pipeline."""

from .dataset_registry import DatasetRegistry, DatasetVersionRecord, build_dataset_record
from .masks import (
    compute_landsat_qa_valid_mask,
    compute_reflectance_valid_mask,
    compute_s2_scl_valid_mask,
    merge_valid_masks,
)
from .preprocessing import (
    apply_channel_normalization,
    compute_multispectral_indices,
    fit_channel_stats,
    scale_landsat_c2_l2,
    scale_sentinel1_db,
    scale_sentinel2_sr,
)
from .provenance import ImageProvenance, compute_array_sha256, compute_canonical_sha256, compute_file_sha256
from .raster_loader import LoadedRaster, harmonise_raster_pair, load_geotiff
from .splits import (
    DatasetSplit,
    geographic_block_split,
    leave_one_region_out_split,
    random_baseline_split,
    temporal_holdout_split,
)
from .stac_client import is_allowed_stac_url, query_existing_orbinex_gee, search_stac_multispectral, stac_item_to_provenance
from .tiling import GeoTile, extract_tiles
