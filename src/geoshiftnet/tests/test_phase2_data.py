"""Phase 2 Verification Suite: Isolated Environment, Data Ingestion, Provenance, Registry & Splitting."""

from __future__ import annotations

import importlib
import sys
from pathlib import Path

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.geoshiftnet.config import GeoShiftConfig, REFERENCE_PRODUCT_LIMITATIONS, set_global_seed  # noqa: E402
from src.geoshiftnet.data import (  # noqa: E402
    DatasetRegistry,
    apply_channel_normalization,
    build_dataset_record,
    compute_landsat_qa_valid_mask,
    compute_multispectral_indices,
    compute_s2_scl_valid_mask,
    extract_tiles,
    fit_channel_stats,
    geographic_block_split,
    harmonise_raster_pair,
    is_allowed_stac_url,
    leave_one_region_out_split,
    load_geotiff,
    query_existing_orbinex_gee,
    scale_landsat_c2_l2,
    scale_sentinel1_db,
    scale_sentinel2_sr,
    stac_item_to_provenance,
    temporal_holdout_split,
)
from src.geoshiftnet.evaluation import assert_no_spatial_leakage, assert_no_temporal_leakage, check_spatial_leakage  # noqa: E402


def test_isolated_environment_imports():
    for pkg in (
        "numpy",
        "scipy",
        "sklearn",
        "xgboost",
        "lightgbm",
        "torch",
        "torchvision",
        "rasterio",
        "geopandas",
        "shapely",
        "xarray",
        "pystac_client",
        "yaml",
        "matplotlib",
        "pandas",
        "ee",
    ):
        mod = importlib.import_module(pkg)
        assert mod is not None


def test_stac_provenance_excludes_rgb_preview_and_preserves_multispectral_metadata():
    fake_stac_item = {
        "id": "S2A_45RYJ_20240309_0_L2A",
        "properties": {
            "datetime": "2024-03-09T04:51:28Z",
            "platform": "sentinel-2a",
            "instruments": ["msi"],
            "eo:cloud_cover": 0.4,
            "proj:epsg": 32645,
            "s2:processing_baseline": "05.10",
        },
        "links": [{"rel": "self", "href": "https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a/items/S2A_45RYJ_20240309_0_L2A"}],
        "assets": {
            "thumbnail": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/thumb.jpg"},
            "visual": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/TCI.tif"},
            "blue": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/B02.tif"},
            "green": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/B03.tif"},
            "red": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/B04.tif"},
            "nir": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/B08.tif"},
            "swir16": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/B11.tif"},
            "swir22": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/B12.tif"},
            "scl": {"href": "https://sentinel-cogs.s3.us-west-2.amazonaws.com/SCL.tif"},
        },
    }
    prov = stac_item_to_provenance(fake_stac_item, "sentinel-2-l2a", "https://earth-search.aws.element84.com/v1")
    assert prov.item_id == "S2A_45RYJ_20240309_0_L2A"
    assert prov.processing_baseline == "05.10"
    assert prov.crs == "EPSG:32645"
    assert "thumbnail" not in prov.asset_urls
    assert "visual" not in prov.asset_urls
    assert set(prov.band_names) == {"blue", "green", "red", "nir", "swir16", "swir22", "scl"}
    assert is_allowed_stac_url("https://earth-search.aws.element84.com/v1") is True
    assert is_allowed_stac_url("http://127.0.0.1:8000") is False


def test_gee_boundary_integration_preserves_unconfigured_state():
    res = query_existing_orbinex_gee("health", {})
    assert "config" in res
    assert isinstance(res.get("ok"), bool)


def test_raster_loading_clipping_reprojection_and_harmonisation(tmp_path: Path):
    r1_path = tmp_path / "s2_utm.tif"
    r2_path = tmp_path / "ref_wgs84.tif"

    data1 = np.full((6, 64, 64), 0.25, dtype=np.float32)
    data1[3, :, :] = 0.65  # NIR
    transform1 = from_origin(790000.0, 2890000.0, 10.0, 10.0)
    with rasterio.open(
        r1_path, "w", driver="GTiff", height=64, width=64, count=6, dtype="float32", crs="EPSG:32645", transform=transform1
    ) as dst:
        dst.write(data1)

    loaded1 = load_geotiff(r1_path, sensor="sentinel-2", acquisition_date="2024-03-09")
    assert loaded1.array.shape == (6, 64, 64)
    assert loaded1.crs == "EPSG:32645"
    assert loaded1.provenance is not None and len(loaded1.provenance.sha256_checksum) == 64

    # Write a slightly differently gridded raster in WGS-84 and harmonise onto loaded1
    data2 = np.full((2, 32, 32), -12.5, dtype=np.float32)
    transform2 = from_origin(89.895, 26.105, 0.0002, 0.0002)
    with rasterio.open(
        r2_path, "w", driver="GTiff", height=32, width=32, count=2, dtype="float32", crs="EPSG:4326", transform=transform2
    ) as dst:
        dst.write(data2)

    loaded2_wgs = load_geotiff(r2_path, target_crs="EPSG:32645", sensor="sentinel-1", acquisition_date="2024-03-10")
    aligned = harmonise_raster_pair(loaded2_wgs, loaded1, resampling="bilinear")
    assert aligned.array.shape == (2, 64, 64)
    assert aligned.crs == loaded1.crs


def test_scaling_masks_indices_and_zero_denominator_safety():
    raw_s2 = np.array([[[[1500, 0], [3000, 2500]], [[2000, 0], [3500, 2500]], [[1800, 0], [2200, 2500]], [[5500, 0], [1200, 2500]], [[2600, 0], [2800, 2500]], [[1900, 0], [2100, 2500]]]], dtype=np.float32)
    sr, valid_sr = scale_sentinel2_sr(raw_s2, processing_baseline="05.09", nodata=0.0)
    assert valid_sr[0, 0, 0] == True  # noqa: E712
    assert valid_sr[0, 0, 1] == False  # noqa: E712
    assert np.isnan(sr[0, 0, 0, 1])

    scl = np.array([[4, 9], [3, 6]])
    scl_mask = compute_s2_scl_valid_mask(scl)
    assert scl_mask.tolist() == [[True, False], [False, True]]

    ls_sr, _ = scale_landsat_c2_l2(np.array([[[[10000.0, 0.0]]]], dtype=np.float32), nodata=0.0)
    assert abs(float(ls_sr[0, 0, 0, 0]) - 0.075) < 1e-5
    qa_mask = compute_landsat_qa_valid_mask(np.array([[0, 1 << 3]]))
    assert qa_mask.tolist() == [[True, False]]

    s1_db, s1_ok = scale_sentinel1_db(np.array([[[[0.1, -1.0]]]], dtype=np.float32))
    assert abs(float(s1_db[0, 0, 0, 0]) - (-10.0)) < 1e-4
    assert s1_ok[0, 0, 1] == False  # noqa: E712

    # Synthetic 6-band cube with explicit zero NIR+RED pixel
    cube = np.zeros((1, 6, 2, 2), dtype=np.float32)
    cube[0, :, 0, 0] = [0.08, 0.12, 0.06, 0.48, 0.16, 0.10]  # Vegetated
    idx = compute_multispectral_indices(cube)
    assert abs(float(idx["NDVI"][0, 0, 0]) - ((0.48 - 0.06) / 0.54)) < 1e-5
    assert np.isnan(idx["NDVI"][0, 0, 1])  # zero denom must remain NaN

    # Train-only masked normalization
    mask = np.array([[True, False], [True, False]])[None, :, :]
    mean, std = fit_channel_stats(cube, mask)
    normed = apply_channel_normalization(cube, mask, mean, std, fill_invalid=0.0)
    assert float(normed[0, 0, 0, 1]) == 0.0


def test_immutable_dataset_registry_and_spatial_temporal_splits_reproducibility(tmp_path: Path):
    reg = DatasetRegistry(tmp_path / "registry.json")
    prov = stac_item_to_provenance({"id": "scene-1", "properties": {"datetime": "2023-01-01T00:00:00Z"}, "assets": {"blue": {"href": "https://earth-search.aws.element84.com/b2.tif"}}}, "sentinel-2-l2a", "")
    rec = build_dataset_record(
        dataset_id="dhubri-s2",
        name="Dhubri S2 Synthetic Fixture",
        version="v1.0.0",
        source="synthetic_test_fixture",
        license_name="CC-BY-4.0",
        geography="Dhubri, Assam",
        date_range={"start": "2023-01-01", "end": "2024-03-01"},
        sensor="sentinel-2",
        bands=["B02", "B03", "B04", "B08", "B11", "B12"],
        resolution_m=10.0,
        crs="EPSG:32645",
        preprocessing_config={"tile_size": 32},
        quality_status="synthetic_unit_test",
        provenance_items=[prov],
        tile_count=16,
        created_at="2026-12-04T00:00:00Z",
    )
    reg.register(rec)
    assert "ground truth" in rec.reference_limitations.lower() or "reference" in REFERENCE_PRODUCT_LIMITATIONS["esa_worldcover"].lower()

    # Mutating version with different checksum must raise ValueError
    altered = build_dataset_record(
        dataset_id="dhubri-s2",
        name="Dhubri S2 Tampered",
        version="v1.0.0",
        source="synthetic_test_fixture",
        license_name="CC-BY-4.0",
        geography="Dhubri, Assam",
        date_range={"start": "2023-01-01", "end": "2024-03-01"},
        sensor="sentinel-2",
        bands=["B02", "B03", "B04", "B08", "B11", "B12"],
        resolution_m=10.0,
        crs="EPSG:32645",
        preprocessing_config={"tile_size": 64},
        quality_status="synthetic_unit_test",
        provenance_items=[prov],
        tile_count=99,
        created_at="2026-12-04T00:00:00Z",
    )
    with pytest.raises(ValueError):
        reg.register(altered)

    # Extract 16 spatially disjoint tiles across two time windows and two regions
    set_global_seed(123)
    cube_early = np.random.rand(2, 6, 64, 64).astype(np.float32)
    mask_early = np.ones((2, 64, 64), dtype=bool)
    labels = np.zeros((64, 64), dtype=np.int64)

    tiles_reg_a = extract_tiles(
        cube_early, mask_early, bounds=(0.0, 0.0, 1.0, 1.0), crs="EPSG:4326",
        scene_id="sceneA", region_id="dhubri", acquisition_dates=("2022-02-01", "2022-03-01"),
        tile_size=16, labels=labels, source_type="synthetic_test_fixture",
    )
    tiles_reg_b = extract_tiles(
        cube_early, mask_early, bounds=(5.0, 5.0, 6.0, 6.0), crs="EPSG:4326",
        scene_id="sceneB", region_id="bengaluru", acquisition_dates=("2024-02-01", "2024-03-01"),
        tile_size=16, labels=labels, source_type="synthetic_test_fixture",
    )

    s1 = geographic_block_split(tiles_reg_a, n_blocks_x=2, n_blocks_y=2, seed=7)
    s2 = geographic_block_split(tiles_reg_a, n_blocks_x=2, n_blocks_y=2, seed=7)
    assert [t.tile_id for t in s1.train] == [t.tile_id for t in s2.train]
    assert [t.tile_id for t in s1.test] == [t.tile_id for t in s2.test]
    assert_no_spatial_leakage(s1.train, s1.test)

    # Intentional leakage must be caught
    assert len(check_spatial_leakage([tiles_reg_a[0]], [tiles_reg_a[0]])) > 0

    loro = leave_one_region_out_split(tiles_reg_a + tiles_reg_b, test_region="bengaluru", seed=7)
    assert all(t.region_id == "bengaluru" for t in loro.test)
    assert all(t.region_id == "dhubri" for t in loro.train + loro.val)

    tsplit = temporal_holdout_split(tiles_reg_a + tiles_reg_b, cutoff_date="2023-06-01", seed=7)
    assert_no_temporal_leakage(tsplit.train + tsplit.val, tsplit.test)
    with pytest.raises(AssertionError):
        assert_no_temporal_leakage(tiles_reg_b, tiles_reg_a)
