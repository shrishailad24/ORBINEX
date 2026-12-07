"""End-to-end Apache Spark -> PyTorch GeoShiftNet Big Data Job Runner & Handover Pipeline."""

from __future__ import annotations

import json
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

import numpy as np
from pyproj import Geod
from shapely.geometry import box

from ..change.transition_matrix import compute_uncertainty_aware_change
from ..config import CANONICAL_CLASSES, IGNORE_INDEX, get_runtime_capabilities, set_global_seed
from ..drift.detector import detect_distribution_shift
from ..evaluation.metrics import compute_classification_report, geo_block_bootstrap_ci
from ..evaluation.validation_engine import run_validation_gates
from ..models.baselines import ClassicalTabularBaseline, train_and_eval_torch_baseline
from ..models.geoshiftnet import GeoShiftNet
from ..models.selective_prediction import compute_aurc, compute_risk_coverage_curve
from ..training.trainer import evaluate_geoshiftnet_with_gates, train_geoshiftnet
from .spark_config import ensure_lake_directories, get_spark_profile
from .spark_errors import sanitize_spark_error
from .spark_manifest import DEFAULT_PHASE18_CACHE, discover_and_ingest_to_parquet
from .spark_metrics import SparkMetricsCollector
from .spark_monitor import get_spark_status_snapshot
from .spark_pipeline import run_pyspark_geospatial_pipeline
from .spark_session import SparkSessionManager
from .spark_sql import query_spark_sql_analytics
from .spark_storage import atomic_write_json, read_parquet_spark, write_dataframe_parquet
from .spark_validation import load_geotiles_from_spark_manifest, validate_manifest_and_splits

WGS84_GEOD = Geod(ellps="WGS84")


def compute_geodesic_bbox_area_km2(bounds: tuple[float, float, float, float]) -> float:
    """Computes exact WGS-84 ellipsoidal geodesic area in km² via PyProj."""
    poly = box(*bounds)
    area_m2, _ = WGS84_GEOD.geometry_area_perimeter(poly)
    return round(abs(float(area_m2)) / 1_000_000.0, 4)


def run_non_distributed_tile_scan_baseline(cache_dir: str | Path = DEFAULT_PHASE18_CACHE, tile_size: int = 32) -> Dict[str, Any]:
    """Single-process sequential tile quality scan baseline for honest timing comparison against Spark."""
    from ..data.tiling import extract_tiles

    t0 = time.perf_counter()
    c_dir = Path(cache_dir)
    tile_count = 0
    scene_count = 0
    for npz_path in sorted(c_dir.glob("*.npz")):
        scene_count += 1
        d = np.load(npz_path)
        cube = d["cube"].astype(np.float32)
        mask = d["valid_mask"].astype(bool)
        lbl = d["labels"].astype(np.int64)
        bounds = tuple(float(v) for v in d["bounds"].tolist())
        tiles = extract_tiles(
            cube=cube,
            valid_mask=mask,
            bounds=(bounds[0], bounds[1], bounds[2], bounds[3]),
            crs="EPSG:4326",
            scene_id=npz_path.stem,
            region_id=npz_path.stem,
            acquisition_dates=("2021-01-01",),
            tile_size=tile_size,
            labels=lbl,
            min_valid_fraction=0.05,
        )
        for t in tiles:
            _ = float(np.mean(np.isfinite(t.features)))
            _ = float(np.mean(t.valid_mask))
            tile_count += 1
    return {
        "mode": "non_distributed_sequential_scan",
        "scenes_scanned": scene_count,
        "tiles_scanned": tile_count,
        "duration_seconds": round(time.perf_counter() - t0, 4),
    }


def list_spark_jobs(lake_root: Optional[str | Path] = None) -> List[Dict[str, Any]]:
    """Lists persisted Spark+GeoShiftNet job state JSON records newest-first."""
    dirs = ensure_lake_directories(lake_root or get_spark_profile().storage_root)
    records: List[Dict[str, Any]] = []
    for p in sorted(dirs["jobs"].glob("*.json"), key=lambda x: x.stat().st_mtime, reverse=True):
        try:
            records.append(json.loads(p.read_text(encoding="utf-8")))
        except Exception:
            continue
    return records[:50]


def get_spark_job(job_id: str, lake_root: Optional[str | Path] = None) -> Optional[Dict[str, Any]]:
    dirs = ensure_lake_directories(lake_root or get_spark_profile().storage_root)
    p = dirs["jobs"] / f"{job_id}.json"
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def run_spark_geoshift_end_to_end(
    *,
    job_id: Optional[str] = None,
    seeds: Sequence[int] = (42,),
    epochs: int = 8,
    cache_dir: str | Path = DEFAULT_PHASE18_CACHE,
    lake_root: Optional[str | Path] = None,
    profile_name: Optional[str] = None,
    include_mllib_baseline: bool = True,
    reuse_checkpoints: bool = True,
) -> Dict[str, Any]:
    """Executes complete Spark ingestion -> Parquet SQL -> file-backed PyTorch GeoShiftNet -> Transition pipeline."""
    jid = job_id or f"spark-gs-{uuid.uuid4().hex[:8]}"
    profile = get_spark_profile(profile=profile_name)
    dirs = ensure_lake_directories(lake_root or profile.storage_root)
    job_file = dirs["jobs"] / f"{jid}.json"
    collector = SparkMetricsCollector(jid)

    job_state: Dict[str, Any] = {
        "job_id": jid,
        "status": "running",
        "profile": profile.to_dict(),
        "seeds": list(seeds),
        "epochs": epochs,
        "current_step": "initializing_spark",
        "started_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    atomic_write_json(job_file, job_state)

    mgr = SparkSessionManager(config=profile)
    try:
        spark = mgr.get_or_create()
        spark_snapshot_start = get_spark_status_snapshot(spark)

        # Stage 1: Non-distributed sequential scan measurement for honest benchmark contrast
        seq_baseline = run_non_distributed_tile_scan_baseline(cache_dir=cache_dir, tile_size=32)

        # Stage 2: Distributed Spark scene ingestion & tile Parquet validation
        job_state["current_step"] = "spark_ingest_and_parquet_manifest"
        job_state["updated_at"] = datetime.now(timezone.utc).isoformat()
        atomic_write_json(job_file, job_state)

        ingest_res = discover_and_ingest_to_parquet(
            spark,
            cache_dir=cache_dir,
            lake_root=dirs["root"],
            tile_size=32,
            reuse_cached_tiles=True,
            metrics=collector,
        )

        # Stage 3: Spark SQL analytics over Parquet manifests
        job_state["current_step"] = "spark_sql_analytics_and_validation"
        job_state["updated_at"] = datetime.now(timezone.utc).isoformat()
        atomic_write_json(job_file, job_state)

        sql_res = query_spark_sql_analytics(spark, lake_root=dirs["root"], metrics=collector)

        # Hydrate file-backed GeoTiles directly from validated Parquet manifest
        t_load = time.perf_counter()
        source_tiles = load_geotiles_from_spark_manifest(
            spark, lake_root=dirs["root"], region_ids=["bengaluru_urban_2021", "bengaluru_peri_2021"]
        )
        dhubri_2021 = load_geotiles_from_spark_manifest(spark, lake_root=dirs["root"], region_ids=["dhubri_2021"])
        dhubri_2020 = load_geotiles_from_spark_manifest(spark, lake_root=dirs["root"], region_ids=["dhubri_2020"])

        split, split_report = validate_manifest_and_splits(source_tiles, dhubri_2021, dhubri_2020, seed=int(seeds[0]))
        collector.record_stage(
            "hydrate_geotiles_from_parquet_manifest",
            t_load,
            input_records=ingest_res["tiles_count"],
            output_records=len(source_tiles) + len(dhubri_2021) + len(dhubri_2020),
        )

        spark_snapshot_mid = get_spark_status_snapshot(spark)
        # Close primary ingestion SparkSession before optionally invoking Spark MLlib RF pipeline
        mgr.stop()

        mllib_summary: Optional[Dict[str, Any]] = None
        if include_mllib_baseline:
            t_ml = time.perf_counter()
            mllib_summary = run_pyspark_geospatial_pipeline(
                train_tiles=split.train,
                in_test_tiles=split.test,
                out_test_tiles=dhubri_2021,
                seed=int(seeds[0]),
                num_trees=30,
                max_depth=7,
                max_train_pixels=20_000,
                spark_master=profile.master,
            ).to_dict()
            collector.record_stage("spark_mllib_rf_baseline", t_ml, input_records=len(split.train), output_records=len(dhubri_2021))

        # Stage 4: PyTorch GeoShiftNet + Baselines consuming Spark-manifest GeoTiles
        job_state["current_step"] = "pytorch_geoshiftnet_training_and_dual_gate"
        job_state["updated_at"] = datetime.now(timezone.utc).isoformat()
        atomic_write_json(job_file, job_state)

        y_in = np.stack([t.labels for t in split.test])
        y_out = np.stack([t.labels for t in dhubri_2021])
        y_2020 = np.stack([t.labels for t in dhubri_2020])
        seed_runs: List[Dict[str, Any]] = []
        primary_outputs: Dict[str, Any] = {}

        for seed in seeds:
            set_global_seed(seed)
            t_ai = time.perf_counter()
            rows: List[Dict[str, Any]] = []

            for kind in ("random_forest", "xgboost", "lightgbm"):
                clf = ClassicalTabularBaseline(kind, seed=seed)
                if kind == "lightgbm":
                    clf.model.set_params(max_depth=10, learning_rate=0.1, n_estimators=100, class_weight=None)
                s_fit = clf.fit(split.train, max_pixels=30_000)
                in_p, _ = clf.predict_proba(split.test)
                out_p, _ = clf.predict_proba(dhubri_2021)
                in_r = compute_classification_report(y_in, in_p)
                out_r = compute_classification_report(y_out, out_p)
                rows.append({
                    "model": kind,
                    "family": "classical",
                    "in_oa": in_r.overall_accuracy,
                    "in_macro_f1": in_r.macro_f1,
                    "out_oa": out_r.overall_accuracy,
                    "out_macro_f1": out_r.macro_f1,
                    "out_ece": out_r.ece,
                    "train_seconds": s_fit.train_seconds,
                })

            for dl_kind in ("unet", "siamese_unet"):
                _, both_p, dl_sum = train_and_eval_torch_baseline(
                    dl_kind, split.train, list(split.test) + list(dhubri_2021), epochs=epochs, lr=2e-3, seed=seed, batch_size=16
                )
                in_r = compute_classification_report(y_in, both_p[: len(split.test)])
                out_r = compute_classification_report(y_out, both_p[len(split.test) :])
                rows.append({
                    "model": dl_kind,
                    "family": "deep_learning",
                    "in_oa": in_r.overall_accuracy,
                    "in_macro_f1": in_r.macro_f1,
                    "out_oa": out_r.overall_accuracy,
                    "out_macro_f1": out_r.macro_f1,
                    "out_ece": out_r.ece,
                    "train_seconds": dl_sum.train_seconds,
                })

            # GeoShiftNet trained from Spark-manifest tiles with checkpoint save/reuse
            ckpt_path = dirs["models_checkpoints"] / f"geoshiftnet_coral_seed{seed}.pt"
            net = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, dropout_rate=0.15, use_temporal=True, domain_mode="class_coral")
            if reuse_checkpoints and ckpt_path.exists():
                import torch

                ck = torch.load(ckpt_path, map_location="cpu", weights_only=True)
                # Ensure normalization buffers match if checkpoint carries same architecture
                if "model_state_dict" in ck and set(ck["model_state_dict"].keys()) == set(net.state_dict().keys()):
                    net.load_state_dict(ck["model_state_dict"])
                    hist_sec = 0.0
                    hist_ep = int(ck.get("epoch", 0)) + 1
                else:
                    hist = train_geoshiftnet(net, split.train, split.val, target_unlabeled_tiles=dhubri_2021, epochs=epochs, lr=3.5e-3, batch_size=16, seed=seed, lambda_domain=0.1, checkpoint_path=ckpt_path, use_class_weights=False)
                    hist_sec, hist_ep = hist.train_seconds, hist.epochs_run
            else:
                hist = train_geoshiftnet(net, split.train, split.val, target_unlabeled_tiles=dhubri_2021, epochs=epochs, lr=3.5e-3, batch_size=16, seed=seed, lambda_domain=0.1, checkpoint_path=ckpt_path, use_class_weights=False)
                hist_sec, hist_ep = hist.train_seconds, hist.epochs_run

            b_in = evaluate_geoshiftnet_with_gates(net, split.train, split.val, split.test, mc_samples=5, batch_size=16, seed=seed)
            b_out = evaluate_geoshiftnet_with_gates(net, split.train, split.val, dhubri_2021, mc_samples=5, batch_size=16, seed=seed)
            in_r = compute_classification_report(y_in, b_in.probs)
            out_r = compute_classification_report(y_out, b_out.probs)
            out_sel = compute_classification_report(y_out, b_out.probs, accepted_mask=b_out.selective.accepted_mask)

            rows.append({
                "model": "geoshiftnet_full_coral",
                "family": "geoshiftnet",
                "in_oa": in_r.overall_accuracy,
                "in_macro_f1": in_r.macro_f1,
                "in_coverage": b_in.selective.coverage_rate,
                "out_oa": out_r.overall_accuracy,
                "out_macro_f1": out_r.macro_f1,
                "out_selective_oa": out_sel.overall_accuracy,
                "out_selective_macro_f1": out_sel.macro_f1,
                "out_coverage": b_out.selective.coverage_rate,
                "out_ece": out_r.ece,
                "train_seconds": hist_sec,
                "epochs_run": hist_ep,
                "checkpoint_path": str(ckpt_path.as_posix()),
            })
            collector.record_stage(f"pytorch_models_seed_{seed}", t_ai, input_records=len(split.train), output_records=len(dhubri_2021))
            seed_runs.append({"seed": seed, "models": rows})

            if seed == seeds[0]:
                # Persist spatial outputs & compute geodesic transition analysis
                b_2020 = evaluate_geoshiftnet_with_gates(net, split.train, split.val, dhubri_2020, mc_samples=5, batch_size=16, seed=seed)
                dhubri_geodesic_km2 = compute_geodesic_bbox_area_km2((89.90, 25.96, 89.97, 26.03))
                v20 = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2020])
                v21 = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2021])

                chg = compute_uncertainty_aware_change(
                    before_pred=np.argmax(b_2020.probs, axis=-1),
                    before_gate_status=b_2020.selective.gate_status,
                    before_valid=v20,
                    after_pred=np.argmax(b_out.probs, axis=-1),
                    after_gate_status=b_out.selective.gate_status,
                    after_valid=v21,
                    aoi_area_km2=dhubri_geodesic_km2,
                ).to_dict()

                np.save(dirs["outputs_landcover"] / f"{jid}_dhubri2021_pred.npy", b_out.selective.predicted_class)
                np.save(dirs["outputs_uncertainty"] / f"{jid}_dhubri2021_entropy.npy", b_out.entropy)
                np.save(dirs["outputs_applicability"] / f"{jid}_dhubri2021_di.npy", b_out.dissimilarity_index)
                atomic_write_json(dirs["outputs_transitions"] / f"{jid}_dhubri_change.json", chg)

                m_out = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2021])
                rc_u = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, m_out, mode="uncertainty_only", steps=7)
                rc_a = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, m_out, mode="applicability_only", steps=7)
                rc_d = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, m_out, mode="dual_gate", steps=7)

                drift = detect_distribution_shift(
                    ref_features=np.transpose(b_in.embeddings, (0, 2, 3, 1)).reshape(-1, 32),
                    inc_features=np.transpose(b_out.embeddings, (0, 2, 3, 1)).reshape(-1, 32),
                    aoa_in_mask=b_out.selective.accepted_mask,
                ).to_dict()

                val_gate = run_validation_gates(
                    y_true_blocks=[t.labels for t in dhubri_2021],
                    probs_blocks=list(b_out.probs),
                    accepted_blocks=list(b_out.selective.accepted_mask),
                    valid_overlap_pct=round(float(np.mean(m_out) * 100.0), 2),
                    shift_detected=bool(drift["shift_detected"]),
                    data_source_type="real_stac",
                    split_strategy="leave_one_region_out",
                    in_domain_macro_f1=in_r.macro_f1,
                ).to_dict()

                primary_outputs = {
                    "geodesic_dhubri_area_km2": dhubri_geodesic_km2,
                    "calibrated_thresholds": {
                        "temperature": b_out.temperature,
                        "uncertainty_threshold": b_out.uncertainty_threshold,
                        "aoa_threshold": b_out.aoa_threshold,
                    },
                    "in_selective_summary": b_in.selective.summary_dict(),
                    "out_selective_summary": b_out.selective.summary_dict(),
                    "aurc": {
                        "uncertainty_only": compute_aurc(rc_u),
                        "applicability_only": compute_aurc(rc_a),
                        "dual_gate": compute_aurc(rc_d),
                    },
                    "risk_coverage_dual_gate": rc_d,
                    "bootstrap_ci_out": geo_block_bootstrap_ci([t.labels for t in dhubri_2021], list(b_out.probs), list(b_out.selective.accepted_mask), n_boot=100, seed=seed),
                    "drift_analysis": drift,
                    "validation_gate": val_gate,
                    "change_analysis_2020_to_2021": chg,
                    "output_artifacts": {
                        "landcover_npy": str((dirs["outputs_landcover"] / f"{jid}_dhubri2021_pred.npy").as_posix()),
                        "uncertainty_npy": str((dirs["outputs_uncertainty"] / f"{jid}_dhubri2021_entropy.npy").as_posix()),
                        "applicability_npy": str((dirs["outputs_applicability"] / f"{jid}_dhubri2021_di.npy").as_posix()),
                        "transition_json": str((dirs["outputs_transitions"] / f"{jid}_dhubri_change.json").as_posix()),
                    },
                }

        # Persist structured experiment comparison back to Parquet cleanly via SparkSession
        spark2 = SparkSessionManager(config=profile).get_or_create()
        try:
            flat_exp_rows = [{"job_id": jid, "seed": sr["seed"], **m} for sr in seed_runs for m in sr["models"]]
            exp_df = spark2.createDataFrame(flat_exp_rows)
            exp_pq = str(write_dataframe_parquet(exp_df, dirs["experiments_metrics"] / "spark_geoshift_experiments.parquet").as_posix())
        finally:
            spark2.stop()

        final_result = {
            "ok": True,
            "job_id": jid,
            "status": "completed",
            "hardware": get_runtime_capabilities(),
            "profile": profile.to_dict(),
            "spark_status_snapshots": {"start": spark_snapshot_start, "mid_ingestion": spark_snapshot_mid},
            "non_distributed_scan_baseline": seq_baseline,
            "ingest_summary": {k: v for k, v in ingest_res.items() if k != "scenes"},
            "sql_analytics": sql_res,
            "split_validation": split_report,
            "mllib_baseline": mllib_summary,
            "experiments_parquet_path": exp_pq,
            "seed_runs": seed_runs,
            "primary_outputs": primary_outputs,
            "telemetry": collector.summary(),
            "completed_at": datetime.now(timezone.utc).isoformat(),
        }
        atomic_write_json(job_file, final_result)
        atomic_write_json(dirs["experiments_metrics"] / "latest_spark_geoshift_result.json", final_result)
        return final_result

    except Exception as exc:
        mgr.stop()
        err_state = {
            "ok": False,
            "job_id": jid,
            "status": "failed",
            "error": sanitize_spark_error(exc),
            "telemetry": collector.summary(),
            "updated_at": datetime.now(timezone.utc).isoformat(),
        }
        atomic_write_json(job_file, err_state)
        raise
