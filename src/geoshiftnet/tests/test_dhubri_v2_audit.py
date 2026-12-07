"""Unit & artifact verification tests for the Dhubri V2 AOI, sensor separation, and raster audit."""

from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pytest

SRC_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = SRC_DIR.parent
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from geoshiftnet.v2.dhubri_raster_audit import (  # noqa: E402
    DHUBRI_CANONICAL_BBOX,
    DHUBRI_SHARED_STORE_10KM_BBOX,
    DHUBRI_TRUNCATED_2DP_BBOX,
    classify_sensor_modality,
    compute_geodesic_bbox_area_km2,
    compute_spectral_indices,
    scale_s2_dn_to_reflectance,
)


def test_dhubri_aoi_geodesic_reconciliation():
    canon = compute_geodesic_bbox_area_km2(DHUBRI_CANONICAL_BBOX)
    trunc = compute_geodesic_bbox_area_km2(DHUBRI_TRUNCATED_2DP_BBOX)
    shared = compute_geodesic_bbox_area_km2(DHUBRI_SHARED_STORE_10KM_BBOX)

    assert canon["area_km2"] == pytest.approx(99.5878, abs=0.05)
    assert trunc["area_km2"] == pytest.approx(88.72, abs=0.05)
    assert shared["area_km2"] == pytest.approx(398.34, abs=0.1)


def test_sensor_modality_separation_never_mixes_sar_and_optical():
    s1 = classify_sensor_modality("Sentinel-1", "Sentinel-1", nir_swir_available=False)
    assert s1["family"] == "SAR_SENTINEL1"
    assert not any("VGRR" in f or "VGBR" in f for f in s1["valid_formulas"])

    mixed = classify_sensor_modality("Sentinel-1", "Sentinel-2 L2A", nir_swir_available=True)
    assert mixed["family"] == "MIXED_CROSS_SENSOR"
    assert mixed["can_run_pixel_diff"] is False
    assert mixed["provenance_badge"] == "BLOCKED"

    s2 = classify_sensor_modality("Sentinel-2 L2A", "Sentinel-2 L2A", nir_swir_available=True)
    assert s2["family"] == "OPTICAL_SENTINEL2_L2A"
    assert s2["provenance_badge"] == "VERIFIED"

    rgb = classify_sensor_modality("Sentinel-2 Optical", "Sentinel-2 Optical", nir_swir_available=False)
    assert rgb["family"] == "OPTICAL_RGB_PROXY"
    assert rgb["provenance_badge"] == "EXPERIMENTAL"


def test_s2_boa_offset_prevents_double_subtraction():
    dn = np.array([[0, 613, 2802], [1613, 3802, 10000]], dtype=np.uint16)

    # Element84 COG (earthsearch:boa_offset_applied=True): must NOT subtract 1000 again
    refl_e84 = scale_s2_dn_to_reflectance(dn, processing_baseline="05.10", boa_offset_applied=True)
    assert np.isnan(refl_e84[0, 0])
    assert refl_e84[0, 1] == pytest.approx(0.0613, abs=1e-5)
    assert refl_e84[0, 2] == pytest.approx(0.2802, abs=1e-5)

    # Raw ESA Collection-1 SAFE (boa_offset_applied=False): MUST subtract 1000
    refl_raw = scale_s2_dn_to_reflectance(dn, processing_baseline="05.00", boa_offset_applied=False)
    assert np.isnan(refl_raw[0, 0])
    assert refl_raw[1, 0] == pytest.approx(0.0613, abs=1e-5)
    assert refl_raw[1, 1] == pytest.approx(0.2802, abs=1e-5)


def test_calibrated_spectral_indices_separate_water_veg_and_sandbar():
    # Pixel 0: Clear vegetation (low red, high NIR, moderate SWIR1)
    # Pixel 1: Open water (green > red > swir1, very low NIR & SWIR)
    # Pixel 2: Dry sandbar / built (high red, high SWIR1 > NIR)
    bands = {
        "blue": np.array([0.05, 0.06, 0.18], dtype=np.float32),
        "green": np.array([0.07, 0.08, 0.21], dtype=np.float32),
        "red": np.array([0.05, 0.06, 0.23], dtype=np.float32),
        "nir": np.array([0.32, 0.03, 0.25], dtype=np.float32),
        "swir16": np.array([0.16, 0.02, 0.36], dtype=np.float32),
        "swir22": np.array([0.09, 0.01, 0.31], dtype=np.float32),
    }
    idx = compute_spectral_indices(bands)
    assert idx["ndvi"][0] > 0.65
    assert idx["mndwi"][1] > 0.50
    assert idx["ndbi"][2] > 0.15


def test_dhubri_v2_manifest_and_report_artifacts_consistent():
    manifest_path = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "dhubri_v2_audit" / "dhubri_provenance_manifest_v2.json"
    pdf_path = REPO_ROOT / "reports" / "DHUBRI_INTELLIGENCE_REPORT_V2.pdf"
    assert manifest_path.exists()
    assert pdf_path.exists() and pdf_path.stat().st_size > 100_000

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    s2 = manifest["sentinel2_l2a_audit"]
    assert s2["alignment_check"]["crs_match"] is True
    assert s2["alignment_check"]["registration_offset_m"] == 0.0
    cs = s2["change_statistics"]
    disjoint_sum = (
        cs["water_gain"]["area_km2"]
        + cs["water_loss"]["area_km2"]
        + cs["vegetation_loss"]["area_km2"]
        + cs["vegetation_gain"]["area_km2"]
        + cs["bare_sandbar_built_expansion"]["area_km2"]
    )
    assert disjoint_sum == pytest.approx(cs["union_changed_footprint"]["area_km2"], abs=0.002)
