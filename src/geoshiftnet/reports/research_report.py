"""Reproducible Research Report generator for GeoShiftNet experiments & transitions."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Optional

from ..data.provenance import compute_canonical_sha256


def build_research_report_payload(
    *,
    title: str,
    aoi_name: str,
    dataset_record: Optional[Dict[str, Any]],
    benchmark_results: Dict[str, Any],
    change_analysis: Optional[Dict[str, Any]] = None,
    evidence_items: Optional[list] = None,
) -> Dict[str, Any]:
    """Builds an auditable research report JSON summary cleanly separating synthetic vs verified metrics."""
    val_status = (benchmark_results.get("validation_gate") or {}).get("status", "LIVE_DATA_NOT_VERIFIED")
    return {
        "title": title,
        "aoi_name": aoi_name,
        "validation_status": val_status,
        "source_type": benchmark_results.get("source_type", "synthetic_test_fixture"),
        "disclaimer": benchmark_results.get("disclaimer"),
        "dataset": dataset_record,
        "hardware": benchmark_results.get("hardware"),
        "models_comparison": benchmark_results.get("models", []),
        "validation_gate": benchmark_results.get("validation_gate"),
        "drift_analysis": benchmark_results.get("drift_analysis"),
        "risk_coverage_uncertainty_only": benchmark_results.get("risk_coverage_uncertainty_only", []),
        "risk_coverage_dual_gate": benchmark_results.get("risk_coverage_dual_gate", []),
        "change_analysis": change_analysis,
        "evidence_summary": {
            "count": len(evidence_items or []),
            "items": (evidence_items or [])[:25],
        },
        "limitations": [
            "Synthetic benchmark metrics verify algorithmic convergence, masking, alignment, and gate behavior only.",
            "Real-world Earth Observation validation requires live GEE/STAC multispectral scenes and independent reference samples.",
            "Model predictive entropy and AOA Dissimilarity Index do not guarantee correctness under unrepresented classes.",
        ],
        "sha256_digest": compute_canonical_sha256({"title": title, "aoi_name": aoi_name, "validation_status": val_status, "models": benchmark_results.get("models", [])}),
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
