"""Automated tests for ORBINEX Global Intelligence Suite (Datasets, Labels, Equal-Area, Router, Persistence, Uncertainty)."""

from __future__ import annotations

import numpy as np
import pytest

from geoshiftnet.global_intel.dataset_catalog import get_dataset_spec
from geoshiftnet.global_intel.equal_area import (
    compute_geodesic_bbox_area_km2,
    compute_raster_pixel_area_m2,
    recommend_equal_area_or_utm_crs,
)
from geoshiftnet.global_intel.evidence_engine import (
    analyze_temporal_persistence,
    evaluate_global_evidence_bundle,
)
from geoshiftnet.global_intel.label_harmonization import GLOBAL_IGNORE_INDEX, harmonize_labels
from geoshiftnet.global_intel.multitask_router import select_compatible_models


def test_dataset_license_and_pseudo_label_boundaries() -> None:
    dw = get_dataset_spec("dynamic-world-v1")
    wc = get_dataset_spec("esa-worldcover-2020-2021")
    xbd = get_dataset_spec("xbd-xview2")
    assert dw is not None and dw.label_provenance == "model_pseudo_label"
    assert wc is not None and wc.label_provenance == "reference_map"
    assert xbd is not None and xbd.commercial_allowed is False


def test_label_harmonization_blocks_undocumented_schema() -> None:
    raw = np.array([[10, 40, 50, 80, 0]], dtype=np.int32)
    mapped = harmonize_labels(raw, "esa_worldcover")
    assert mapped.tolist() == [[0, 2, 4, 6, GLOBAL_IGNORE_INDEX]]

    with pytest.raises(ValueError, match="Unsupported or undocumented label schema"):
        harmonize_labels(raw, "unverified_custom_labels")


def test_global_equal_area_transforms_across_latitudes() -> None:
    # 0.01 deg x 0.01 deg at Equator (~1.11km x 1.11km = ~1.23 km²) vs 60°N (~0.555km x 1.11km = ~0.618 km²)
    eq_area = compute_geodesic_bbox_area_km2(0.0, 0.0, 0.01, 0.01)
    hi_area = compute_geodesic_bbox_area_km2(10.0, 60.0, 10.01, 60.01)
    assert 1.20 < eq_area < 1.26
    assert 0.59 < hi_area < 0.65
    assert recommend_equal_area_or_utm_crs(11.58, 48.14) == "EPSG:32632"
    assert recommend_equal_area_or_utm_crs(115.86, -31.95) == "EPSG:32750"
    assert recommend_equal_area_or_utm_crs(0.0, 86.0) == "EPSG:3413"

    px_area = compute_raster_pixel_area_m2("EPSG:32632", [10.0, 0.0, 690000.0, 0.0, -10.0, 5335000.0], 64, 64)
    assert 98.0 <= px_area <= 102.0


def test_model_router_blocks_incompatible_sensors_and_resolution() -> None:
    # SAR input must block optical NDVI & 10-class optical LULC
    sar_route = select_compatible_models(
        objective="general",
        sensor="Sentinel-1 GRD",
        available_bands=["VV", "VH"],
        gsd_m=10.0,
        valid_overlap_pct=95.0,
    )
    assert sar_route.compatible is True
    assert "optical_vegetation_ndvi_evi" in sar_route.blocked_capabilities
    assert "building_footprint_extraction" in sar_route.blocked_capabilities
    assert "Model_C_SAR_Water_Backscatter" in sar_route.selected_models

    # Optical S2 missing B8A blocks Prithvi native; overlap < 25% rejects all models
    low_cov = select_compatible_models(
        objective="general",
        sensor="Sentinel-2 L2A",
        available_bands=["B02", "B03", "B04", "B08", "B11", "B12"],
        gsd_m=10.0,
        valid_overlap_pct=18.0,
    )
    assert low_cov.compatible is False


def test_temporal_persistence_separates_seasonal_vs_permanent() -> None:
    h, w = 8, 8
    ndvi_t0 = np.full((h, w), 0.7, dtype=np.float32)
    ndvi_t1 = np.full((h, w), 0.7, dtype=np.float32)
    ndvi_t2 = np.full((h, w), 0.7, dtype=np.float32)
    # Persistent loss in rows 0:2 across t1 and t2
    ndvi_t1[0:2, :] = 0.25
    ndvi_t2[0:2, :] = 0.22
    # Temporary dry dip in rows 4:6 at t1 that recovers by t2
    ndvi_t1[4:6, :] = 0.30

    masks = [np.ones((h, w), dtype=bool)] * 3
    res = analyze_temporal_persistence(
        timestamps=["2021-01-10", "2022-01-10", "2023-01-10"],
        ndvi_series=[ndvi_t0, ndvi_t1, ndvi_t2],
        valid_masks=masks,
        pixel_area_km2=0.0001,
    )
    assert res["status"] == "CONFIRMED_PERSISTENT"
    assert res["interpolated_observations"] == 0
    assert res["persistent_change_pct"] == 25.0
    assert res["temporary_or_seasonal_pct"] == 25.0


def test_evidence_engine_abstains_on_sensor_disagreement_and_ood() -> None:
    h, w = 16, 16
    before_bands = {
        "B02": np.full((h, w), 0.06, dtype=np.float32),
        "B03": np.full((h, w), 0.08, dtype=np.float32),
        "B04": np.full((h, w), 0.05, dtype=np.float32),
        "B08": np.full((h, w), 0.35, dtype=np.float32),
        "B8A": np.full((h, w), 0.34, dtype=np.float32),
        "B11": np.full((h, w), 0.16, dtype=np.float32),
        "B12": np.full((h, w), 0.10, dtype=np.float32),
    }
    after_bands = {k: v.copy() for k, v in before_bands.items()}
    # Strong optical water expansion on half the tile
    after_bands["B03"][:8, :] = 0.28
    after_bands["B08"][:8, :] = 0.04
    after_bands["B11"][:8, :] = 0.02

    # SAR strongly disagrees (shows high backscatter dry surface instead of water)
    sar_b = {"VV": np.full((h, w), -10.0, dtype=np.float32)}
    sar_a = {"VV": np.full((h, w), -9.5, dtype=np.float32)}

    rep = evaluate_global_evidence_bundle(
        location_name="Global Test Wetland",
        country="Brazil",
        continent="South America",
        biome="Tropical Floodplain",
        center_lon=-60.02,
        center_lat=-3.12,
        before_date="2020-08-01",
        after_date="2024-08-01",
        sensor="Sentinel-2 L2A",
        gsd_m=10.0,
        crs_str="EPSG:32720",
        transform_tuple=[10.0, 0.0, 830000.0, 0.0, -10.0, 9655000.0],
        before_bands=before_bands,
        after_bands=after_bands,
        valid_mask=np.ones((h, w), dtype=bool),
        sar_before=sar_b,
        sar_after=sar_a,
    )
    assert rep["validation_state"] == "INCONCLUSIVE"
    assert rep["evidence_scorecard"]["multisensor_verification"] == "DISAGREED"
    assert set(["OBSERVED", "PREDICTED", "REFERENCE", "ESTIMATED", "UNCERTAIN"]).issubset(rep.keys())
