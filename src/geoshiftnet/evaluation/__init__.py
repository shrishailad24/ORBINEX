"""GeoShiftNet Scientific Evaluation, Leakage Detection & Statistical Validation."""

from .leakage_checks import (
    assert_no_spatial_leakage,
    assert_no_temporal_leakage,
    check_spatial_leakage,
    check_temporal_leakage,
)
