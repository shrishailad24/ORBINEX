"""ORBINEX Phase 5 — Scientific Satellite Ingestion, Co-Registration, SAR/Optical Separation & Model Contract Tests."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from src.geoshiftnet.phase5.coregistration import verify_and_coregister_arrays
from src.geoshiftnet.phase5.landwatch_pipeline import execute_landwatch_scientific_observation
from src.geoshiftnet.phase5.model_benchmark import CKPT_ROOT, verify_model_input_contract
from src.geoshiftnet.phase5.quality_assessment import build_scientific_quality_report
from src.geoshiftnet.phase5.sentinel1_ingestion import (
    assert_sar_optical_separation,
    calibrate_sar_backscatter,
    compute_sar_backscatter_change,
    validate_s1_sar_metadata,
)
from src.geoshiftnet.phase5.sentinel2_ingestion import (
    CANONICAL_S2_BAND_ORDER,
    SCL_CLOUD_HIGH_PROB,
    SCL_CLOUD_SHADOW,
    SCL_NO_DATA,
    SCL_SNOW_ICE,
    SCL_VEGETATION,
    assemble_s2_l2a_multispectral_cube,
    compute_s2_scientific_indices,
    parse_stac_s2_l2a_metadata,
)


def _make_s2_band_dict(h: int = 64, w: int = 64, seed: int = 0) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    # B02, B03, B04, B08 at 10m (h, w); B8A, B11, B12 at native 20m (h//2, w//2)
    return {
        "B02": (rng.uniform(0.04, 0.12, (h, w))).astype(np.float32),
        "B03": (rng.uniform(0.06, 0.16, (h, w))).astype(np.float32),
        "B04": (rng.uniform(0.05, 0.18, (h, w))).astype(np.float32),
        "B08": (rng.uniform(0.20, 0.48, (h, w))).astype(np.float32),
        "B8A": (rng.uniform(0.18, 0.46, (h // 2, w // 2))).astype(np.float32),
        "B11": (rng.uniform(0.10, 0.30, (h // 2, w // 2))).astype(np.float32),
        "B12": (rng.uniform(0.08, 0.25, (h // 2, w // 2))).astype(np.float32),
    }


def test_sentinel2_band_ordering_resampling_and_scl_cloud_shadow_masking():
    bands = _make_s2_band_dict(64, 64, seed=42)
    # 20m native SCL grid (32x32) containing clear veg, clouds, shadows, snow, and nodata
    scl = np.full((32, 32), SCL_VEGETATION, dtype=np.int32)
    scl[0:4, :] = SCL_CLOUD_HIGH_PROB      # clouds
    scl[4:8, :] = SCL_CLOUD_SHADOW         # cloud shadow
    scl[8:10, :] = SCL_SNOW_ICE            # snow
    scl[10:12, :] = SCL_NO_DATA            # invalid nodata

    cube_out = assemble_s2_l2a_multispectral_cube(
        bands,
        requested_order=CANONICAL_S2_BAND_ORDER,
        target_gsd_m=10.0,
        raw_dn_input=False,
        scl_array=scl,
    )
    assert cube_out["band_order"] == list(CANONICAL_S2_BAND_ORDER)
    assert cube_out["cube"].shape == (7, 64, 64)
    assert cube_out["mask_summary"]["scl_applied"] is True
    assert cube_out["mask_summary"]["cloud_pct"] > 10.0
    assert cube_out["mask_summary"]["shadow_pct"] > 10.0
    assert cube_out["mask_summary"]["snow_pct"] > 5.0

    # Verify masked pixels propagate cleanly as NaN across all bands and NDVI/MNDWI
    assert np.all(np.isnan(cube_out["cube"][:, 0:24, :]))
    res_map = {r["band"]: r for r in cube_out["resampling_history"]}
    assert res_map["B02"]["native_gsd_m"] == 10.0 and res_map["B02"]["was_resampled"] is False
    assert res_map["B11"]["native_gsd_m"] == 20.0 and res_map["B11"]["was_resampled"] is True

    indices = compute_s2_scientific_indices(cube_out["cube"], cube_out["band_order"], valid_mask=cube_out["valid_mask"])
    assert np.all(np.isnan(indices["NDVI"][0:24, :]))
    assert np.all(np.isfinite(indices["NDVI"][24:, :]))

    stac_meta = parse_stac_s2_l2a_metadata({
        "id": "S2B_45RYJ_20240210_0_L2A",
        "properties": {"datetime": "2024-02-10T04:45:00Z", "s2:mgrs_tile": "45RYJ", "s2:processing_baseline": "05.10", "earthsearch:boa_offset_applied": True, "eo:cloud_cover": 2.4},
        "assets": {"blue": {}, "green": {}, "red": {}, "nir": {}, "swir16": {}, "swir22": {}, "scl": {}},
    })
    assert stac_meta["mgrs_tile"] == "45RYJ"
    assert stac_meta["native_band_gsd_m"]["B11"] == 20.0


def test_sentinel1_calibration_speckle_nodata_and_sar_optical_separation():
    with pytest.raises(ValueError, match="SENSOR_SEPARATION_VIOLATION"):
        assert_sar_optical_separation("Sentinel-1 SAR", "NDVI")
    with pytest.raises(ValueError, match="SENSOR_SEPARATION_VIOLATION"):
        assert_sar_optical_separation("Sentinel-1 SAR", "VGRR")

    meta = validate_s1_sar_metadata({
        "id": "S1A_IW_GRDH_TEST",
        "polarizations": ["VV", "VH"],
        "orbit_state": "descending",
        "relative_orbit": 150,
        "incidence_angle_deg": 38.5,
        "radiometric_calibration": "sigma0",
        "representation": "linear",
    })
    rng = np.random.default_rng(7)
    raw_vv = rng.uniform(0.05, 0.25, (64, 64)).astype(np.float32)
    raw_vv[:8, :8] = 0.0  # NoData border
    cal = calibrate_sar_backscatter(raw_vv, meta=meta, target_representation="db", speckle_window=5, speckle_looks=4.4)
    assert cal["representation"] == "db"
    assert cal["gamma0_incidence_normalized"] is True
    assert np.all(np.isnan(cal["data"][:8, :8]))
    assert cal["median_value"] < 0.0  # backscatter sigma0/gamma0 in dB is negative over natural terrain

    after_vv = raw_vv.copy()
    after_vv[20:40, 20:40] *= 0.2  # strong specular drop (water inundation simulation)
    sar_diff = compute_sar_backscatter_change(raw_vv, after_vv, before_meta=meta, after_meta=meta, db_threshold=3.0)
    assert sar_diff["can_compute_change"] is True
    assert sar_diff["specular_drop_pct"] > 5.0


def test_coregistration_crs_mismatch_failure_and_nodata_propagation():
    img1 = np.random.default_rng(1).uniform(0.1, 0.5, (6, 64, 64)).astype(np.float32)
    img2 = img1.copy()

    # 1. CRS Mismatch must be rejected cleanly
    crs_fail = verify_and_coregister_arrays(img1, img2, before_crs="EPSG:32645", after_crs="EPSG:4326")
    assert crs_fail["ok"] is False
    assert crs_fail["alignment_status"] == "REJECTED_CRS_MISMATCH"
    assert crs_fail["can_compute_change_mask"] is False

    # 2. Insufficient valid overlap (<25%) -> REJECTED_MISALIGNED
    sparse_mask = np.zeros((64, 64), dtype=bool)
    sparse_mask[:8, :8] = True
    overlap_fail = verify_and_coregister_arrays(
        img1, img2, before_crs="EPSG:32645", after_crs="EPSG:32645",
        before_valid_mask=sparse_mask, after_valid_mask=sparse_mask,
    )
    assert overlap_fail["ok"] is False
    assert overlap_fail["alignment_status"] == "REJECTED_MISALIGNED"
    assert overlap_fail["can_compute_change_mask"] is False

    # 3. Clean alignment propagates NoData cleanly across dates
    m1 = np.ones((64, 64), dtype=bool)
    m1[:6, :] = False
    aligned = verify_and_coregister_arrays(img1, img2, before_crs="EPSG:32645", after_crs="EPSG:32645", before_valid_mask=m1)
    assert aligned["ok"] is True
    assert np.all(np.isnan(aligned["after_aligned"][:, :6, :]))


def test_model_checkpoint_channel_multimodal_mismatch_and_quality_label():
    # Reject 3-band RGB fed to 6-band GeoShiftNet
    mm_ch = verify_model_input_contract(
        model_id="GeoShiftNet V2.1",
        expected_channels=6,
        expected_band_order=["B02", "B03", "B04", "B08", "B11", "B12"],
        expected_sensor="Sentinel-2 L2A",
        supplied_channels=3,
        supplied_band_order=["R", "G", "B"],
        supplied_sensor="Commercial RGB",
        checkpoint_path=CKPT_ROOT / "v2_continuation" / "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed42.pt",
    )
    assert mm_ch["compatible"] is False
    assert mm_ch["code"] in ("MODEL_SENSOR_MISMATCH", "MODEL_CHANNEL_MISMATCH")

    # Reject missing checkpoint cleanly
    missing_ckpt = verify_model_input_contract(
        model_id="ChangeFormer MiT-B1",
        expected_channels=6,
        expected_band_order=["B02", "B03", "B04", "B08", "B11", "B12"],
        expected_sensor="Sentinel-2 L2A",
        supplied_channels=6,
        supplied_band_order=["B02", "B03", "B04", "B08", "B11", "B12"],
        supplied_sensor="Sentinel-2 L2A",
        checkpoint_path=Path("nonexistent/changeformer.pt"),
    )
    assert missing_ckpt["compatible"] is False
    assert missing_ckpt["code"] == "CHECKPOINT_MISSING"

    # Reject multimodal SAR channel mismatch (only 1 SAR pol instead of 2 [VV, VH])
    sar_mm = verify_model_input_contract(
        model_id="GeoShiftMultiTaskNet SEN12MS",
        expected_channels=6,
        expected_band_order=["B02", "B03", "B04", "B08", "B11", "B12"],
        expected_sensor="Sentinel-2 L2A",
        supplied_channels=6,
        supplied_band_order=["B02", "B03", "B04", "B08", "B11", "B12"],
        supplied_sensor="Sentinel-2 L2A",
        sar_channels_expected=2,
        sar_channels_supplied=1,
    )
    assert sar_mm["compatible"] is False
    assert sar_mm["code"] == "MULTIMODAL_CHANNEL_MISMATCH"

    # Quality label enforcement
    q = build_scientific_quality_report(
        sensor="Sentinel-2 L2A",
        before_acquisition_date="2024-01-10T05:00:00Z",
        after_acquisition_date="2024-02-10T05:00:00Z",
        native_gsd_m=10.0,
        target_gsd_m=10.0,
        cloud_cover_pct=5.0,
        cloud_shadow_mask_pct=1.0,
        valid_pixel_pct=94.0,
        spatial_overlap_pct=96.0,
        coregistration_rmse_px=0.25,
        resampling_history=[{"band": "B11", "was_resampled": True}],
        can_run_analysis=True,
    )
    assert q["heuristic_assessment"]["score_label"] == "Heuristic Input Quality Score"
    assert q["heuristic_assessment"]["is_calibrated_probability"] is False
    assert q["heuristic_assessment"]["is_ground_truth_accuracy"] is False


def test_landwatch_scientific_pipeline_resolution_gate_alignment_and_reproducibility():
    b1 = _make_s2_band_dict(64, 64, seed=11)
    b2 = _make_s2_band_dict(64, 64, seed=11)
    b2["B08"][20:40, 20:40] *= 0.35

    # 1. 100 sq ft parcel blocked BEFORE inference
    micro_out = execute_landwatch_scientific_observation(
        property_area_m2=9.2903,
        before_scene_id="S2_B",
        after_scene_id="S2_A",
        before_acquisition_date="2024-01-10T05:00:00Z",
        after_acquisition_date="2024-02-10T05:00:00Z",
        sensor="Sentinel-2 L2A",
        gsd_meters=10.0,
        before_crs="EPSG:32643",
        after_crs="EPSG:32643",
        before_bands=b1,
        after_bands=b2,
    )
    assert micro_out["lifecycle_status"] == "IMAGE_UNSUITABLE"
    assert micro_out["inference_executed"] is False
    assert micro_out["alert_eligible"] is False

    # 2. CRS mismatch marks INCONCLUSIVE and runs no alert
    inconclusive = execute_landwatch_scientific_observation(
        property_area_m2=25_000.0,
        before_scene_id="S2_B",
        after_scene_id="S2_A",
        before_acquisition_date="2024-01-10T05:00:00Z",
        after_acquisition_date="2024-02-10T05:00:00Z",
        sensor="Sentinel-2 L2A",
        gsd_meters=10.0,
        before_crs="EPSG:32643",
        after_crs="EPSG:4326",
        before_bands=b1,
        after_bands=b2,
    )
    assert inconclusive["lifecycle_status"] == "INCONCLUSIVE"
    assert inconclusive["inference_executed"] is False

    # 3. Reproducible identical outputs across repeated calls on valid parcel
    r1 = execute_landwatch_scientific_observation(
        property_area_m2=25_000.0,
        before_scene_id="S2_B",
        after_scene_id="S2_A",
        before_acquisition_date="2024-01-10T05:00:00Z",
        after_acquisition_date="2024-02-10T05:00:00Z",
        sensor="Sentinel-2 L2A",
        gsd_meters=10.0,
        before_crs="EPSG:32643",
        after_crs="EPSG:32643",
        before_bands=b1,
        after_bands=b2,
    )
    r2 = execute_landwatch_scientific_observation(
        property_area_m2=25_000.0,
        before_scene_id="S2_B",
        after_scene_id="S2_A",
        before_acquisition_date="2024-01-10T05:00:00Z",
        after_acquisition_date="2024-02-10T05:00:00Z",
        sensor="Sentinel-2 L2A",
        gsd_meters=10.0,
        before_crs="EPSG:32643",
        after_crs="EPSG:32643",
        before_bands=b1,
        after_bands=b2,
    )
    assert r1["predictions"] == r2["predictions"]
    assert r1["quality_assessment"]["heuristic_assessment"]["score_label"] == "Heuristic Input Quality Score"
