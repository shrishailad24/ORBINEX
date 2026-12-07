"""Geospatial Evidence Intelligence: Provenance Registry, Explainable Duplicate/Conflict Detection & Ethics Guard."""

from __future__ import annotations

import math
import re
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

PROHIBITED_ETHICS_PATTERNS = re.compile(
    r"\b(facial|biometric|face_encoding|ethnicity|religion|caste|nationality|illegal_immigrant|immigration_status|individual_tracking|aadhaar|ssn)\b",
    re.IGNORECASE,
)

EVIDENCE_STATUSES = frozenset({"PENDING_REVIEW", "CONFIRMED", "REJECTED", "CONFLICT_FLAGGED"})


def check_ethics_policy(record: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
    """Enforces research ethics guard: prohibits biometrics, PII, and immigration/ethnic profiling."""
    serialized = str(record)
    m = PROHIBITED_ETHICS_PATTERNS.search(serialized)
    if m:
        return False, f"Rejected by ORBINEX ethics policy: prohibited field or inference term '{m.group(1)}'."
    return True, None


def _haversine_meters(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6_371_000.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.asin(min(1.0, math.sqrt(a)))


def _jaccard_tokens(a: str, b: str) -> float:
    ta = {w for w in re.findall(r"[a-z0-9]+", a.lower()) if len(w) >= 2}
    tb = {w for w in re.findall(r"[a-z0-9]+", b.lower()) if len(w) >= 2}
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / float(len(ta | tb))


@dataclass
class EvidenceRelation:
    target_id: str
    relation: str  # POTENTIAL_DUPLICATE | CONFLICTING_OBSERVATION | CORROBORATING
    spatial_distance_m: float
    temporal_diff_hours: Optional[float]
    text_similarity: float
    explanation: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def evaluate_evidence_relations(
    candidate: Dict[str, Any],
    existing_records: List[Dict[str, Any]],
    spatial_radius_m: float = 2000.0,
    temporal_window_hours: float = 72.0,
) -> Dict[str, Any]:
    """Computes explainable similarity, duplicate, and conflict links without merging conflicts."""
    ok, reason = check_ethics_policy(candidate)
    if not ok:
        return {"ok": False, "error": reason, "relations": []}

    c_lat = float(candidate.get("lat", 0.0))
    c_lng = float(candidate.get("lng", 0.0))
    c_summary = str(candidate.get("summary", ""))
    c_cat = str(candidate.get("category", "")).strip().lower()
    c_ts_raw = candidate.get("observed_at")

    def _parse_iso(val: Any) -> Optional[datetime]:
        if not isinstance(val, str) or not val.strip():
            return None
        try:
            return datetime.fromisoformat(val.replace("Z", "+00:00"))
        except Exception:
            return None

    c_dt = _parse_iso(c_ts_raw)
    relations: List[EvidenceRelation] = []

    for rec in existing_records:
        if rec.get("evidence_id") == candidate.get("evidence_id"):
            continue
        r_lat = float(rec.get("lat", 0.0))
        r_lng = float(rec.get("lng", 0.0))
        dist_m = round(_haversine_meters(c_lat, c_lng, r_lat, r_lng), 1)
        if dist_m > spatial_radius_m:
            continue

        r_dt = _parse_iso(rec.get("observed_at"))
        t_diff_h: Optional[float] = None
        if c_dt and r_dt:
            t_diff_h = round(abs((c_dt - r_dt).total_seconds()) / 3600.0, 2)
            if t_diff_h > temporal_window_hours:
                continue

        sim = round(_jaccard_tokens(c_summary, str(rec.get("summary", ""))), 3)
        r_cat = str(rec.get("category", "")).strip().lower()

        if c_cat and r_cat and c_cat != r_cat:
            relations.append(
                EvidenceRelation(
                    target_id=str(rec.get("evidence_id", "")),
                    relation="CONFLICTING_OBSERVATION",
                    spatial_distance_m=dist_m,
                    temporal_diff_hours=t_diff_h,
                    text_similarity=sim,
                    explanation=(
                        f"Co-located ({dist_m}m apart) with conflicting classification '{c_cat}' vs '{r_cat}'. "
                        "Preserved separately for human review (never auto-merged)."
                    ),
                )
            )
        elif sim >= 0.55 and dist_m <= 500.0:
            relations.append(
                EvidenceRelation(
                    target_id=str(rec.get("evidence_id", "")),
                    relation="POTENTIAL_DUPLICATE",
                    spatial_distance_m=dist_m,
                    temporal_diff_hours=t_diff_h,
                    text_similarity=sim,
                    explanation=f"High textual overlap (Jaccard {sim}) within {dist_m}m and {t_diff_h if t_diff_h is not None else 'N/A'}h.",
                )
            )
        else:
            relations.append(
                EvidenceRelation(
                    target_id=str(rec.get("evidence_id", "")),
                    relation="CORROBORATING",
                    spatial_distance_m=dist_m,
                    temporal_diff_hours=t_diff_h,
                    text_similarity=sim,
                    explanation=f"Spatially & temporally proximate observation ({dist_m}m) supporting context.",
                )
            )

    has_conflict = any(r.relation == "CONFLICTING_OBSERVATION" for r in relations)
    return {
        "ok": True,
        "recommended_status": "CONFLICT_FLAGGED" if has_conflict else "PENDING_REVIEW",
        "requires_human_review": True,
        "relations": [r.to_dict() for r in relations],
    }
