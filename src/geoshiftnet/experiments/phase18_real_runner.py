"""Phase 18 Real-World Scientific Validation Runner (PySpark + Sentinel-2 L2A + ESA WorldCover)."""

from __future__ import annotations

import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..bigdata.spark_pipeline import run_pyspark_geospatial_pipeline
from ..config import CANONICAL_CLASSES, IGNORE_INDEX, get_runtime_capabilities, set_global_seed
from ..change.transition_matrix import compute_uncertainty_aware_change
from ..data.splits import geographic_block_split
from ..data.tiling import GeoTile, extract_tiles
from ..drift.detector import detect_distribution_shift
from ..evaluation.leakage_checks import check_spatial_leakage
from ..evaluation.metrics import compute_classification_report, geo_block_bootstrap_ci
from ..evaluation.validation_engine import ValidationGateCriteria, run_validation_gates
from ..models.baselines import ClassicalTabularBaseline, train_and_eval_torch_baseline
from ..models.geoshiftnet import GeoShiftNet
from ..models.selective_prediction import compute_aurc, compute_risk_coverage_curve
from ..training.trainer import evaluate_geoshiftnet_with_gates, train_geoshiftnet

REAL_CACHE_DIR = Path(".cache/geoshiftnet/phase18_real")


def _approx_bbox_area_km2(bounds: Tuple[float, float, float, float]) -> float:
    minx, miny, maxx, maxy = bounds
    mid_lat = 0.5 * (miny + maxy)
    km_per_deg_lat = 111.132
    km_per_deg_lon = 111.320 * math.cos(math.radians(mid_lat))
    return round(abs(maxx - minx) * km_per_deg_lon * abs(maxy - miny) * km_per_deg_lat, 4)


def load_real_phase18_tiles(tile_size: int = 32) -> Dict[str, List[GeoTile]]:
    """Loads cached real Sentinel-2 L2A + ESA WorldCover datasets as spatially indexed GeoTiles."""
    files = {
        "bengaluru_urban_mix_2021": ("bengaluru_urban_2021", ("2021-03-14", "2021-05-18", "2021-12-24")),
        "bengaluru_periurban_2021": ("bengaluru_peri_2021", ("2021-03-14", "2021-05-18", "2021-12-24")),
        "dhubri_brahmaputra_2021": ("dhubri_2021", ("2021-03-22", "2021-04-29", "2021-12-27")),
        "dhubri_brahmaputra_2020": ("dhubri_2020", ("2020-03-17", "2020-04-16", "2020-12-30")),
    }
    loaded: Dict[str, List[GeoTile]] = {}
    for fname, (reg_id, dates) in files.items():
        path = REAL_CACHE_DIR / f"{fname}.npz"
        if not path.exists():
            raise FileNotFoundError(f"Missing real Phase 18 cached archive: {path}")
        d = np.load(path)
        bounds = tuple(float(v) for v in d["bounds"].tolist())
        tiles = extract_tiles(
            cube=d["cube"].astype(np.float32),
            valid_mask=d["valid_mask"].astype(bool),
            bounds=(bounds[0], bounds[1], bounds[2], bounds[3]),
            crs="EPSG:4326",
            scene_id=fname,
            region_id=reg_id,
            acquisition_dates=dates,
            tile_size=tile_size,
            labels=d["labels"].astype(np.int64),
            min_valid_fraction=0.1,
            source_type="real_stac",
        )
        loaded[fname] = tiles
    return loaded


def tune_on_validation_only(
    train_tiles: Sequence[GeoTile],
    val_tiles: Sequence[GeoTile],
    target_unlabeled_tiles: Sequence[GeoTile],
    seed: int = 42,
) -> Dict[str, Any]:
    """Tunes LightGBM, Random Forest, and GeoShiftNet hyperparameters strictly on train/val only."""
    y_val = np.stack([t.labels for t in val_tiles])

    # 1. Tune LightGBM
    best_lgb = {"max_depth": 8, "learning_rate": 0.08, "val_macro_f1": -1.0}
    lgb_trials = []
    for depth in (6, 10):
        for lr in (0.05, 0.1):
            clf = ClassicalTabularBaseline("lightgbm", seed=seed)
            clf.model.set_params(max_depth=depth, learning_rate=lr, n_estimators=100)
            clf.fit(train_tiles)
            p_val, _ = clf.predict_proba(val_tiles)
            rep = compute_classification_report(y_val, p_val)
            lgb_trials.append({"max_depth": depth, "learning_rate": lr, "val_macro_f1": rep.macro_f1, "val_oa": rep.overall_accuracy})
            if rep.macro_f1 > best_lgb["val_macro_f1"]:
                best_lgb = {"max_depth": depth, "learning_rate": lr, "val_macro_f1": rep.macro_f1}

    # 2. Tune Random Forest
    best_rf = {"max_depth": 14, "n_estimators": 100, "val_macro_f1": -1.0}
    rf_trials = []
    for depth in (10, 16):
        clf = ClassicalTabularBaseline("random_forest", seed=seed)
        clf.model.set_params(max_depth=depth, n_estimators=100)
        clf.fit(train_tiles)
        p_val, _ = clf.predict_proba(val_tiles)
        rep = compute_classification_report(y_val, p_val)
        rf_trials.append({"max_depth": depth, "n_estimators": 100, "val_macro_f1": rep.macro_f1, "val_oa": rep.overall_accuracy})
        if rep.macro_f1 > best_rf["val_macro_f1"]:
            best_rf = {"max_depth": depth, "n_estimators": 100, "val_macro_f1": rep.macro_f1}

    # 3. Tune GeoShiftNet (learning rate & class-conditional CORAL weight on val_macro_f1)
    best_gs = {"lr": 2e-3, "lambda_domain": 0.10, "val_macro_f1": -1.0}
    gs_trials = []
    for lr in (2e-3, 3.5e-3):
        for lam_d in (0.0, 0.10):
            net = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, dropout_rate=0.15, use_temporal=True, domain_mode="class_coral" if lam_d > 0 else "none")
            hist = train_geoshiftnet(
                net,
                train_tiles,
                val_tiles,
                target_unlabeled_tiles=target_unlabeled_tiles if lam_d > 0 else None,
                epochs=6,
                lr=lr,
                batch_size=16,
                patience=3,
                seed=seed,
                lambda_domain=lam_d,
                use_class_weights=False,
            )
            gs_trials.append({"lr": lr, "lambda_domain": lam_d, "val_macro_f1": hist.best_val_macro_f1})
            print(f"[Phase18] tune geoshift lr={lr} lam_d={lam_d} val_f1={hist.best_val_macro_f1}", flush=True)
            if hist.best_val_macro_f1 > best_gs["val_macro_f1"]:
                best_gs = {"lr": lr, "lambda_domain": lam_d, "val_macro_f1": hist.best_val_macro_f1}

    return {
        "best_lightgbm": best_lgb,
        "best_random_forest": best_rf,
        "best_geoshiftnet": best_gs,
        "trials": {"lightgbm": lgb_trials, "random_forest": rf_trials, "geoshiftnet": gs_trials},
    }


def run_phase18_real_validation(
    seeds: Sequence[int] = (42, 43, 44),
    epochs: int = 16,
    output_path: str | Path = "research/artifacts/phase18_real_validation.json",
) -> Dict[str, Any]:
    """Executes full Phase 18 PySpark + multi-seed real-world S2/WorldCover evaluation & change audit."""
    tile_groups = load_real_phase18_tiles(tile_size=32)
    source_tiles = tile_groups["bengaluru_urban_mix_2021"] + tile_groups["bengaluru_periurban_2021"]
    dhubri_2021_tiles = tile_groups["dhubri_brahmaputra_2021"]
    dhubri_2020_tiles = tile_groups["dhubri_brahmaputra_2020"]

    split = geographic_block_split(source_tiles, n_blocks_x=4, n_blocks_y=4, buffer_units=0.0, seed=42)
    train_tiles = split.train
    val_tiles = split.val if split.val else split.test
    in_test_tiles = split.test

    src_leak = check_spatial_leakage(train_tiles, in_test_tiles + dhubri_2021_tiles)
    if src_leak:
        raise RuntimeError(f"Leakage check failed unexpectedly: {src_leak}")

    # 1. PySpark Distributed Geospatial Pipeline (ETL + SQL + PSI + MLlib RF)
    print("[Phase18] Running PySpark ETL + Spark SQL + MLlib RandomForest...", flush=True)
    spark_summary = run_pyspark_geospatial_pipeline(
        train_tiles=train_tiles,
        in_test_tiles=in_test_tiles,
        out_test_tiles=dhubri_2021_tiles,
        seed=42,
        num_trees=40,
        max_depth=8,
        max_train_pixels=25_000,
    ).to_dict()
    print(f"[Phase18] PySpark finished: out_macro_f1={spark_summary['mllib_rf_out_domain']['macro_f1']}", flush=True)

    # 2. Validation-only Hyperparameter Selection
    tuning = tune_on_validation_only(train_tiles, val_tiles, dhubri_2021_tiles, seed=42)
    print(f"[Phase18] Validation tuning done: {tuning['best_lightgbm']}, {tuning['best_geoshiftnet']}", flush=True)
    lgb_cfg = tuning["best_lightgbm"]
    rf_cfg = tuning["best_random_forest"]
    gs_cfg = tuning["best_geoshiftnet"]

    y_in = np.stack([t.labels for t in in_test_tiles])
    y_out = np.stack([t.labels for t in dhubri_2021_tiles])
    y_out_2020 = np.stack([t.labels for t in dhubri_2020_tiles])

    per_seed_runs: List[Dict[str, Any]] = []
    seed42_diagnostics: Dict[str, Any] = {}

    for seed in seeds:
        set_global_seed(seed)
        seed_rows: List[Dict[str, Any]] = []

        # Classical baselines (RF, XGBoost, LightGBM)
        for kind in ("random_forest", "xgboost", "lightgbm"):
            clf = ClassicalTabularBaseline(kind, seed=seed)
            if kind == "lightgbm":
                clf.model.set_params(max_depth=lgb_cfg["max_depth"], learning_rate=lgb_cfg["learning_rate"], n_estimators=100, class_weight=None)
            elif kind == "random_forest":
                clf.model.set_params(max_depth=rf_cfg["max_depth"], n_estimators=100)
            s_fit = clf.fit(train_tiles, max_pixels=40_000)
            in_p, t_in = clf.predict_proba(in_test_tiles)
            out_p, t_out = clf.predict_proba(dhubri_2021_tiles)
            in_r = compute_classification_report(y_in, in_p)
            out_r = compute_classification_report(y_out, out_p)
            seed_rows.append({
                "model": kind,
                "family": "classical",
                "in_oa": in_r.overall_accuracy,
                "in_macro_f1": in_r.macro_f1,
                "out_oa": out_r.overall_accuracy,
                "out_macro_f1": out_r.macro_f1,
                "out_ece": out_r.ece,
                "out_brier": out_r.brier_score,
                "out_nll": out_r.nll,
                "train_seconds": s_fit.train_seconds,
                "infer_seconds": round(t_in + t_out, 4),
            })
            if seed == seeds[0] and kind == "lightgbm":
                seed42_diagnostics["lightgbm_out_probs"] = out_p
                seed42_diagnostics["lightgbm_2020_probs"] = clf.predict_proba(dhubri_2020_tiles)[0]

        # Deep Baselines (U-Net, Siamese U-Net, Temporal Transformer) - single fit per model evaluating both in/out domains
        n_in = len(in_test_tiles)
        for dl_kind in ("unet", "siamese_unet", "temporal_transformer"):
            _, both_p, dl_sum = train_and_eval_torch_baseline(
                dl_kind, train_tiles, list(in_test_tiles) + list(dhubri_2021_tiles), epochs=epochs, lr=2e-3, seed=seed, batch_size=12, normalize_inputs=True
            )
            in_p = both_p[:n_in]
            out_p = both_p[n_in:]
            in_r = compute_classification_report(y_in, in_p)
            out_r = compute_classification_report(y_out, out_p)
            seed_rows.append({
                "model": dl_kind,
                "family": "deep_learning",
                "in_oa": in_r.overall_accuracy,
                "in_macro_f1": in_r.macro_f1,
                "out_oa": out_r.overall_accuracy,
                "out_macro_f1": out_r.macro_f1,
                "out_ece": out_r.ece,
                "out_brier": out_r.brier_score,
                "out_nll": out_r.nll,
                "train_seconds": dl_sum.train_seconds,
                "infer_seconds": dl_sum.infer_seconds,
            })

        # GeoShiftNet & Component Ablations
        ablations = [
            ("geoshiftnet_no_da", True, "none", 0.0),
            ("geoshiftnet_no_temporal", False, "class_coral", max(0.05, float(gs_cfg["lambda_domain"]))),
            ("geoshiftnet_class_mmd", True, "class_mmd", max(0.05, float(gs_cfg["lambda_domain"]))),
            ("geoshiftnet_full_coral", True, "class_coral", max(0.05, float(gs_cfg["lambda_domain"]))),
        ]
        for mname, use_t, dom_m, lam_d in ablations:
            net = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, dropout_rate=0.15, use_temporal=use_t, domain_mode=dom_m)
            hist = train_geoshiftnet(
                net,
                train_tiles,
                val_tiles,
                target_unlabeled_tiles=dhubri_2021_tiles if lam_d > 0 else None,
                epochs=epochs,
                lr=float(gs_cfg["lr"]),
                batch_size=16,
                patience=5,
                seed=seed,
                lambda_domain=lam_d,
                use_class_weights=False,
            )
            b_in = evaluate_geoshiftnet_with_gates(net, train_tiles, val_tiles, in_test_tiles, mc_samples=5, target_in_domain_coverage=0.85, batch_size=16, seed=seed)
            b_out = evaluate_geoshiftnet_with_gates(net, train_tiles, val_tiles, dhubri_2021_tiles, mc_samples=5, target_in_domain_coverage=0.85, batch_size=16, seed=seed)

            in_r = compute_classification_report(y_in, b_in.probs)
            out_r = compute_classification_report(y_out, b_out.probs)
            out_sel = compute_classification_report(y_out, b_out.probs, accepted_mask=b_out.selective.accepted_mask)

            seed_rows.append({
                "model": mname,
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
                "out_brier": out_r.brier_score,
                "out_nll": out_r.nll,
                "calibrated_temperature": b_out.temperature,
                "calibrated_u_thresh": b_out.uncertainty_threshold,
                "calibrated_aoa_thresh": b_out.aoa_threshold,
                "train_seconds": hist.train_seconds,
            })

            if seed == seeds[0] and mname == "geoshiftnet_full_coral":
                y_out_masks = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2021_tiles])
                rc_u = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, y_out_masks, mode="uncertainty_only", steps=9)
                rc_a = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, y_out_masks, mode="applicability_only", steps=9)
                rc_d = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, y_out_masks, mode="dual_gate", steps=9)

                ci_out = geo_block_bootstrap_ci([t.labels for t in dhubri_2021_tiles], list(b_out.probs), list(b_out.selective.accepted_mask), n_boot=150, seed=seed)
                drift = detect_distribution_shift(
                    ref_features=np.transpose(b_in.embeddings, (0, 2, 3, 1)).reshape(-1, 32),
                    inc_features=np.transpose(b_out.embeddings, (0, 2, 3, 1)).reshape(-1, 32),
                    aoa_in_mask=b_out.selective.accepted_mask,
                ).to_dict()
                val_gate = run_validation_gates(
                    y_true_blocks=[t.labels for t in dhubri_2021_tiles],
                    probs_blocks=list(b_out.probs),
                    accepted_blocks=list(b_out.selective.accepted_mask),
                    valid_overlap_pct=round(float(np.mean(y_out_masks) * 100.0), 2),
                    shift_detected=bool(drift["shift_detected"]),
                    data_source_type="real_stac",
                    split_strategy="leave_one_region_out",
                    in_domain_macro_f1=in_r.macro_f1,
                ).to_dict()

                # Real 2020 -> 2021 Dhubri Temporal Change Evaluation
                b_2020 = evaluate_geoshiftnet_with_gates(net, train_tiles, val_tiles, dhubri_2020_tiles, mc_samples=5, target_in_domain_coverage=0.85, batch_size=16, seed=seed)
                dhubri_area_km2 = _approx_bbox_area_km2((89.90, 25.96, 89.97, 26.03))
                v20 = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2020_tiles])
                v21 = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2021_tiles])

                pred_chg = compute_uncertainty_aware_change(
                    before_pred=np.argmax(b_2020.probs, axis=-1),
                    before_gate_status=b_2020.selective.gate_status,
                    before_valid=v20,
                    after_pred=np.argmax(b_out.probs, axis=-1),
                    after_gate_status=b_out.selective.gate_status,
                    after_valid=v21,
                    aoi_area_km2=dhubri_area_km2,
                ).to_dict()

                ref_chg = compute_uncertainty_aware_change(
                    before_pred=y_out_2020,
                    before_gate_status=np.zeros_like(y_out_2020, dtype=np.uint8),
                    before_valid=(y_out_2020 != IGNORE_INDEX) & v20,
                    after_pred=y_out,
                    after_gate_status=np.zeros_like(y_out, dtype=np.uint8),
                    after_valid=(y_out != IGNORE_INDEX) & v21,
                    aoi_area_km2=dhubri_area_km2,
                ).to_dict()

                # Binary Change / Stability Agreement over dual-accepted overlap
                both_acc = b_2020.selective.accepted_mask & b_out.selective.accepted_mask & v20 & v21 & (y_out_2020 != IGNORE_INDEX) & (y_out != IGNORE_INDEX)
                pred_bin_chg = (np.argmax(b_2020.probs, axis=-1) != np.argmax(b_out.probs, axis=-1))
                ref_bin_chg = (y_out_2020 != y_out)
                if np.sum(both_acc) > 0:
                    p_b = pred_bin_chg[both_acc]
                    r_b = ref_bin_chg[both_acc]
                    tp = int(np.sum(p_b & r_b))
                    fp = int(np.sum(p_b & (~r_b)))
                    fn = int(np.sum((~p_b) & r_b))
                    tn = int(np.sum((~p_b) & (~r_b)))
                else:
                    tp = fp = fn = tn = 0

                seed42_diagnostics.update({
                    "out_report_all": out_r.to_dict(),
                    "out_report_selective": out_sel.to_dict(),
                    "in_selective_summary": b_in.selective.summary_dict(),
                    "out_selective_summary": b_out.selective.summary_dict(),
                    "di_quantiles_in_domain": [round(float(np.quantile(b_in.dissimilarity_index, q)), 4) for q in (0.1, 0.5, 0.9, 0.99)],
                    "di_quantiles_out_domain": [round(float(np.quantile(b_out.dissimilarity_index, q)), 4) for q in (0.1, 0.5, 0.9, 0.99)],
                    "risk_coverage_uncertainty_only": rc_u,
                    "risk_coverage_applicability_only": rc_a,
                    "risk_coverage_dual_gate": rc_d,
                    "aurc": {
                        "uncertainty_only": compute_aurc(rc_u),
                        "applicability_only": compute_aurc(rc_a),
                        "dual_gate": compute_aurc(rc_d),
                    },
                    "bootstrap_ci_out": ci_out,
                    "drift_analysis": drift,
                    "validation_gate": val_gate,
                    "change_eval_2020_to_2021": {
                        "aoi_area_km2": dhubri_area_km2,
                        "predicted_dual_gate": pred_chg,
                        "reference_worldcover_v100_to_v200": ref_chg,
                        "accepted_binary_change_confusion": {
                            "accepted_pixels": int(np.sum(both_acc)),
                            "true_changed_detected": tp,
                            "false_change_detected": fp,
                            "missed_change": fn,
                            "true_stable": tn,
                        },
                        "reference_caveat": "ESA WorldCover v100 (2020) and v200 (2021) differ in algorithm version as well as real surface change; disagreements measure consistency vs WorldCover products rather than field-surveyed ground truth.",
                    },
                })

        per_seed_runs.append({"seed": seed, "models": seed_rows})
        print(f"[Phase18] Completed seed={seed} ({len(seed_rows)} models)", flush=True)

    # Aggregate Multi-Seed Table cleanly
    model_names = [r["model"] for r in per_seed_runs[0]["models"]]
    agg_summary = []
    for mname in model_names:
        rows_m = [r for run in per_seed_runs for r in run["models"] if r["model"] == mname]
        rec_agg = {
            "model": mname,
            "family": rows_m[0]["family"],
            "in_oa_mean": round(float(np.mean([r["in_oa"] for r in rows_m])), 4),
            "in_macro_f1_mean": round(float(np.mean([r["in_macro_f1"] for r in rows_m])), 4),
            "out_oa_mean": round(float(np.mean([r["out_oa"] for r in rows_m])), 4),
            "out_oa_std": round(float(np.std([r["out_oa"] for r in rows_m], ddof=1)) if len(rows_m) > 1 else 0.0, 4),
            "out_macro_f1_mean": round(float(np.mean([r["out_macro_f1"] for r in rows_m])), 4),
            "out_macro_f1_std": round(float(np.std([r["out_macro_f1"] for r in rows_m], ddof=1)) if len(rows_m) > 1 else 0.0, 4),
            "out_ece_mean": round(float(np.mean([r["out_ece"] for r in rows_m])), 4),
            "out_brier_mean": round(float(np.mean([r["out_brier"] for r in rows_m])), 4),
            "out_nll_mean": round(float(np.mean([r["out_nll"] for r in rows_m])), 4),
            "train_seconds_mean": round(float(np.mean([r["train_seconds"] for r in rows_m])), 2),
        }
        if "out_coverage" in rows_m[0]:
            rec_agg["out_coverage_mean"] = round(float(np.mean([r["out_coverage"] for r in rows_m])), 4)
            rec_agg["out_selective_oa_mean"] = round(float(np.mean([r["out_selective_oa"] for r in rows_m])), 4)
            rec_agg["out_selective_macro_f1_mean"] = round(float(np.mean([r["out_selective_macro_f1"] for r in rows_m])), 4)
        agg_summary.append(rec_agg)

    # LightGBM out-domain calibration & 2020->2021 change comparison cleanly
    lgb_out_p = seed42_diagnostics.pop("lightgbm_out_probs")
    lgb_out_r = compute_classification_report(y_out, lgb_out_p)
    lgb_2020_p = seed42_diagnostics.pop("lightgbm_2020_probs")
    v20_all = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2020_tiles])
    v21_all = np.stack([t.valid_mask.any(axis=0) for t in dhubri_2021_tiles])
    lgb_chg = compute_uncertainty_aware_change(
        before_pred=np.argmax(lgb_2020_p, axis=-1),
        before_gate_status=np.zeros_like(y_out_2020, dtype=np.uint8),
        before_valid=v20_all,
        after_pred=np.argmax(lgb_out_p, axis=-1),
        after_gate_status=np.zeros_like(y_out, dtype=np.uint8),
        after_valid=v21_all,
        aoi_area_km2=_approx_bbox_area_km2((89.90, 25.96, 89.97, 26.03)),
    ).to_dict()
    valid_both_lbl = v20_all & v21_all & (y_out_2020 != IGNORE_INDEX) & (y_out != IGNORE_INDEX)
    lp_b = (np.argmax(lgb_2020_p, axis=-1) != np.argmax(lgb_out_p, axis=-1))[valid_both_lbl]
    lr_b = (y_out_2020 != y_out)[valid_both_lbl]
    seed42_diagnostics["lightgbm_out_report"] = {
        "oa": lgb_out_r.overall_accuracy,
        "macro_f1": lgb_out_r.macro_f1,
        "ece": lgb_out_r.ece,
        "brier": lgb_out_r.brier_score,
        "nll": lgb_out_r.nll,
        "per_class": lgb_out_r.per_class,
        "change_2020_to_2021": lgb_chg,
        "binary_change_confusion": {
            "valid_pixels": int(np.sum(valid_both_lbl)),
            "true_changed_detected": int(np.sum(lp_b & lr_b)),
            "false_change_detected": int(np.sum(lp_b & (~lr_b))),
            "missed_change": int(np.sum((~lp_b) & lr_b)),
            "true_stable": int(np.sum((~lp_b) & (~lr_b))),
        },
    }

    payload = {
        "experiment_version": "phase18-real-world-v1",
        "source_type": "real_stac",
        "reference_label_quality": "experimental_reference (ESA WorldCover 10m v100/v200, CC BY 4.0; ~74-77% global accuracy, not independent field survey)",
        "hardware": get_runtime_capabilities(),
        "split_summary": {
            "source_tiles_total": len(source_tiles),
            "train_tiles": len(train_tiles),
            "val_tiles": len(val_tiles),
            "in_test_tiles": len(in_test_tiles),
            "out_test_dhubri_2021_tiles": len(dhubri_2021_tiles),
            "temporal_dhubri_2020_tiles": len(dhubri_2020_tiles),
            "spatial_leakage_violations": src_leak,
        },
        "pyspark_pipeline": spark_summary,
        "validation_only_tuning": tuning,
        "multiseed_summary": agg_summary,
        "per_seed_runs": per_seed_runs,
        "seed42_diagnostics": seed42_diagnostics,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }

    out_f = Path(output_path)
    out_f.parent.mkdir(parents=True, exist_ok=True)
    out_f.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload
