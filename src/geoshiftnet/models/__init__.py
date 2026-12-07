"""GeoShiftNet Models & Baselines."""

from .applicability import ApplicabilityOutputs, GeoApplicabilityEstimator
from .baselines import (
    BaselineRunSummary,
    ClassicalTabularBaseline,
    ConvLSTMBaseline,
    ResNetSegBaseline,
    SiameseUNetBaseline,
    TemporalTransformerBaseline,
    UNetBaseline,
    extract_pixel_features_from_tiles,
    get_prithvi_baseline_status,
    tiles_to_composite_tensors,
    train_and_eval_torch_baseline,
)
from .domain_adapter import ClassConditionalDomainAdapter, coral_loss, rbf_mmd_loss
from .geoshiftnet import GeoShiftNet
from .selective_prediction import (
    GATE_ACCEPTED,
    GATE_BOTH_FAILED,
    GATE_GEOGRAPHIC_SHIFT,
    GATE_INVALID_INPUT,
    GATE_LOW_CONFIDENCE,
    GATE_STATUS_LABELS,
    SelectivePredictionResult,
    apply_dual_gate_abstention,
    calibrate_dual_gate_thresholds,
    compute_aurc,
    compute_risk_coverage_curve,
)
from .spatial_encoder import MultiScaleSpatialEncoder
from .temporal_encoder import TemporalAttentionEncoder
from .uncertainty import UncertaintyOutputs, fit_temperature_scaling, predict_with_mc_dropout
