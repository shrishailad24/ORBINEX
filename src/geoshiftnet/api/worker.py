"""Isolated CLI Worker Boundary for ORBINEX Next.js `/api/research/*` Endpoints."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any, Dict

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.geoshiftnet.config import CANONICAL_CLASSES, get_runtime_capabilities  # noqa: E402


def handle_health() -> Dict[str, Any]:
    runtime = get_runtime_capabilities()
    ckpt = Path(".cache/models/prithvi-eo-2.0-300m/Prithvi_EO_V2_300M.pt")
    cuda_ok = bool(runtime.get("cuda_available"))
    prithvi_status = {
        "model": "Prithvi-EO-2.0-300M",
        "license": "Apache-2.0 (HuggingFace IBM-NASA)",
        "checkpoint_present": ckpt.exists(),
        "cuda_available": cuda_ok,
        "status": "READY" if (ckpt.exists() and cuda_ok) else "BLOCKED_MISSING_CHECKPOINT_AND_GPU",
        "note": "Excluded from local CPU benchmark when checkpoint/GPU absent; architecture wrapper verified in src/lib/satellite/prithvi_cloud/prithvi_model.py.",
    }
    return {
        "ok": True,
        "engine": "GeoShiftNet",
        "version": "0.1.0-research",
        "isolated_venv": True,
        "runtime": runtime,
        "classes": list(CANONICAL_CLASSES),
        "prithvi_status": prithvi_status,
    }


def handle_benchmark(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.experiments.experiment_manager import (
        run_benchmark_and_ablations,
        run_limited_label_experiment,
        run_sensitivity_sweep,
    )

    seed = int(payload.get("seed", 42))
    epochs = max(2, min(20, int(payload.get("epochs", 6))))
    out = run_benchmark_and_ablations(seed=seed, epochs=epochs)
    if payload.get("include_limited_labels"):
        out["limited_label_experiment"] = run_limited_label_experiment(
            fractions=(0.1, 0.25, 0.5, 1.0), seed=seed, epochs=epochs
        )
    if payload.get("include_sensitivity"):
        out["sensitivity_analysis"] = run_sensitivity_sweep(seed=seed, epochs=epochs)
    return {"ok": True, **out}


def handle_stac_search(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.data import search_stac_multispectral

    bbox = payload.get("bbox")
    if not isinstance(bbox, list) or len(bbox) != 4:
        return {"ok": False, "error": "4-element bbox [minLng,minLat,maxLng,maxLat] required."}
    start_date = str(payload.get("startDate", "2024-01-01"))
    end_date = str(payload.get("endDate", "2024-04-01"))
    collection = str(payload.get("collection", "sentinel-2-l2a"))
    max_cloud = float(payload.get("maxCloudCover", 30.0))
    limit = max(1, min(25, int(payload.get("limit", 5))))
    provider = str(payload.get("provider", "earth-search"))
    try:
        items = search_stac_multispectral(
            bbox=(float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])),
            start_date=start_date,
            end_date=end_date,
            collection=collection,
            max_cloud_cover=max_cloud,
            limit=limit,
            provider=provider,
        )
        return {"ok": True, "count": len(items), "items": [it.to_dict() for it in items]}
    except Exception as exc:
        return {"ok": False, "code": "STAC_QUERY_FAILED", "error": f"{type(exc).__name__}: {exc}"}


def handle_drift(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.drift import detect_distribution_shift
    from src.geoshiftnet.experiments.experiment_manager import generate_synthetic_multidomain_benchmark

    seed = int(payload.get("seed", 42))
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=seed, tile_size=16)
    ref = np.stack([t.features[0] for t in src_tiles]).transpose(0, 2, 3, 1).reshape(-1, 6)
    inc = np.stack([t.features[0] for t in tgt_tiles]).transpose(0, 2, 3, 1).reshape(-1, 6)
    aoa_in = np.all(inc < 0.7, axis=1)
    rep = detect_distribution_shift(
        ref_features=ref,
        inc_features=inc,
        feature_names=["B02", "B03", "B04", "B08", "B11", "B12"],
        aoa_in_mask=aoa_in,
    )
    return {"ok": True, "source_type": "synthetic_test_fixture", "drift": rep.to_dict()}


def handle_change(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.change import compute_uncertainty_aware_change
    from src.geoshiftnet.experiments.experiment_manager import generate_synthetic_multidomain_benchmark

    aoi_area_km2 = max(0.01, float(payload.get("areaKm2", 398.34)))
    seed = int(payload.get("seed", 42))
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=seed, tile_size=16)
    # Deterministic proxy labels comparing Period T1 vs shifted Period T2 with masked clouds/OOD
    b_pred = np.stack([t.labels for t in src_tiles])
    a_pred = b_pred.copy()
    a_pred[:, 0:4, 0:4] = 2  # Simulated transition patch
    b_gate = np.zeros_like(b_pred, dtype=np.uint8)
    a_gate = np.zeros_like(a_pred, dtype=np.uint8)
    a_gate[:, -4:, -4:] = 2  # Geographic shift abstention zone
    b_valid = np.stack([t.valid_mask.any(axis=0) for t in src_tiles])
    a_valid = np.stack([t.valid_mask[1] for t in tgt_tiles])  # Includes simulated cloud mask

    res = compute_uncertainty_aware_change(
        before_pred=b_pred,
        before_gate_status=b_gate,
        before_valid=b_valid,
        after_pred=a_pred,
        after_gate_status=a_gate,
        after_valid=a_valid,
        aoi_area_km2=aoi_area_km2,
    )
    return {
        "ok": True,
        "source_type": "synthetic_test_fixture",
        "disclaimer": "Synthetic transition demonstration with explicit cloud & AOA shift abstention.",
        "change": res.to_dict(),
    }


def handle_evidence(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.evidence import evaluate_evidence_relations

    candidate = payload.get("candidate") or {}
    existing = payload.get("existing") or []
    return evaluate_evidence_relations(candidate=candidate, existing_records=existing)


def handle_spark_health() -> Dict[str, Any]:
    from src.geoshiftnet.bigdata import list_spark_jobs, probe_spark_environment

    env = probe_spark_environment()
    jobs = list_spark_jobs()
    return {
        "ok": bool(env.get("available")),
        "spark": env,
        "recent_jobs_count": len(jobs),
        "latest_job": jobs[0] if jobs else None,
    }


def handle_spark_status(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.bigdata import (
        ensure_lake_directories,
        get_spark_job,
        get_spark_profile,
        list_spark_jobs,
        probe_spark_environment,
    )

    profile = get_spark_profile()
    dirs = ensure_lake_directories(profile.storage_root)
    job_id = payload.get("job_id")
    if isinstance(job_id, str) and job_id.strip():
        job = get_spark_job(job_id.strip())
        if not job:
            return {"ok": False, "code": "SPARK_JOB_NOT_FOUND", "error": f"Spark job '{job_id}' not found."}
        return {"ok": True, "job": job}

    latest_path = dirs["experiments_metrics"] / "latest_spark_geoshift_result.json"
    latest_res = None
    if latest_path.exists():
        try:
            latest_res = json.loads(latest_path.read_text(encoding="utf-8"))
        except Exception:
            latest_res = None

    return {
        "ok": True,
        "spark": probe_spark_environment(),
        "profile": profile.to_dict(),
        "jobs": list_spark_jobs(),
        "latest_result": latest_res,
        "lake_paths": {
            "scene_registry_exists": (dirs["metadata_scenes"] / "satellite_scene_registry.parquet").exists(),
            "tile_manifest_exists": (dirs["manifests_tiles"] / "satellite_tile_manifest.parquet").exists(),
            "experiments_parquet_exists": (dirs["experiments_metrics"] / "spark_geoshift_experiments.parquet").exists(),
        },
    }


def handle_spark_ingest(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.bigdata import (
        discover_and_ingest_to_parquet,
        get_spark_status_snapshot,
        managed_spark_session,
        query_spark_sql_analytics,
    )

    with managed_spark_session() as spark:
        ingest = discover_and_ingest_to_parquet(spark)
        sql = query_spark_sql_analytics(
            spark,
            region_filter=payload.get("region"),
            mission_filter=payload.get("mission"),
            status_filter=payload.get("status"),
        )
        snap = get_spark_status_snapshot(spark)
    return {"ok": True, "ingest": ingest, "sql_analytics": sql, "spark_snapshot": snap}


def handle_spark_sql(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.bigdata import managed_spark_session, query_spark_sql_analytics

    with managed_spark_session() as spark:
        sql = query_spark_sql_analytics(
            spark,
            region_filter=payload.get("region"),
            mission_filter=payload.get("mission"),
            status_filter=payload.get("status"),
        )
    return {"ok": True, **sql}


def handle_spark_execute_geoshift(payload: Dict[str, Any]) -> Dict[str, Any]:
    from src.geoshiftnet.bigdata import run_spark_geoshift_end_to_end

    raw_seeds = payload.get("seeds")
    seeds = [int(s) for s in raw_seeds] if isinstance(raw_seeds, list) and raw_seeds else [int(payload.get("seed", 42))]
    epochs = max(2, min(16, int(payload.get("epochs", 8))))
    job_id = str(payload["job_id"]) if payload.get("job_id") else None
    include_mllib = bool(payload.get("include_mllib_baseline", True))
    reuse_ckpt = bool(payload.get("reuse_checkpoints", True))
    return run_spark_geoshift_end_to_end(
        job_id=job_id,
        seeds=seeds[:3],
        epochs=epochs,
        include_mllib_baseline=include_mllib,
        reuse_checkpoints=reuse_ckpt,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="GeoShiftNet Isolated Research Worker")
    parser.add_argument(
        "--action",
        required=True,
        choices=[
            "health",
            "benchmark",
            "datasets_search_stac",
            "drift_analyze",
            "change_analyze",
            "evidence_evaluate",
            "spark_health",
            "spark_status",
            "spark_ingest",
            "spark_sql",
            "spark_execute_geoshift",
        ],
    )
    parser.add_argument("--input-json", required=False)
    args = parser.parse_args()

    payload: Dict[str, Any] = {}
    if args.input_json:
        with open(args.input_json, "r", encoding="utf-8") as f:
            payload = json.load(f)

    dispatch = {
        "health": lambda: handle_health(),
        "benchmark": lambda: handle_benchmark(payload),
        "datasets_search_stac": lambda: handle_stac_search(payload),
        "drift_analyze": lambda: handle_drift(payload),
        "change_analyze": lambda: handle_change(payload),
        "evidence_evaluate": lambda: handle_evidence(payload),
        "spark_health": lambda: handle_spark_health(),
        "spark_status": lambda: handle_spark_status(payload),
        "spark_ingest": lambda: handle_spark_ingest(payload),
        "spark_sql": lambda: handle_spark_sql(payload),
        "spark_execute_geoshift": lambda: handle_spark_execute_geoshift(payload),
    }
    print(json.dumps(dispatch[args.action]()))


if __name__ == "__main__":
    main()
