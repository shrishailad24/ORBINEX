"""Phase 5 & Section 12 Tests: Limited Labels, Sensitivity, Evidence Conflict/Duplicate & Ethics."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.geoshiftnet.evidence import check_ethics_policy, evaluate_evidence_relations  # noqa: E402
from src.geoshiftnet.experiments.experiment_manager import (  # noqa: E402
    run_limited_label_experiment,
    run_sensitivity_sweep,
)
from src.geoshiftnet.reports import build_research_report_payload  # noqa: E402


def test_limited_label_and_sensitivity_experiments():
    ll = run_limited_label_experiment(fractions=(0.1, 0.5), seed=42, epochs=4)
    assert len(ll["limited_label_curve"]) == 2
    assert ll["source_type"] == "synthetic_test_fixture"

    sens = run_sensitivity_sweep(seed=42, epochs=4)
    assert len(sens["sensitivity_sweep"]) == 4
    assert all(0.0 <= row["coverage_rate"] <= 1.0 for row in sens["sensitivity_sweep"])


def test_evidence_duplicate_conflict_and_ethics_enforcement():
    bad_ok, reason = check_ethics_policy({"summary": "facial recognition scan", "lat": 26.02, "lng": 89.98})
    assert bad_ok is False and "ethics" in (reason or "").lower()

    existing = [
        {
            "evidence_id": "ev-001",
            "lat": 26.0200,
            "lng": 89.9800,
            "observed_at": "2024-03-09T06:00:00Z",
            "category": "vegetation_loss",
            "summary": "Canopy clearing observed along riverbank char segment",
        }
    ]

    dup = evaluate_evidence_relations(
        {
            "evidence_id": "ev-002",
            "lat": 26.0205,
            "lng": 89.9804,
            "observed_at": "2024-03-09T10:00:00Z",
            "category": "vegetation_loss",
            "summary": "Canopy clearing observed along riverbank char segment north",
        },
        existing,
    )
    assert dup["ok"] is True
    assert any(r["relation"] == "POTENTIAL_DUPLICATE" for r in dup["relations"])

    conflict = evaluate_evidence_relations(
        {
            "evidence_id": "ev-003",
            "lat": 26.0202,
            "lng": 89.9802,
            "observed_at": "2024-03-09T12:00:00Z",
            "category": "water_inundation",
            "summary": "Seasonal water submersion over char",
        },
        existing,
    )
    assert conflict["ok"] is True
    assert conflict["recommended_status"] == "CONFLICT_FLAGGED"
    assert any(r["relation"] == "CONFLICTING_OBSERVATION" for r in conflict["relations"])


def test_research_report_payload_honesty():
    payload = build_research_report_payload(
        title="GeoShiftNet Experiment Report",
        aoi_name="Dhubri Approximate Pilot",
        dataset_record={"dataset_id": "dhubri-s2", "version": "v1"},
        benchmark_results={"source_type": "synthetic_test_fixture", "validation_gate": {"status": "LIVE_DATA_NOT_VERIFIED"}, "models": []},
    )
    assert payload["validation_status"] == "LIVE_DATA_NOT_VERIFIED"
    assert len(payload["limitations"]) >= 3
