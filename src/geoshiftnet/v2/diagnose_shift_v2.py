"""Independent Bengaluru vs Dhubri Shift Diagnostics & Frozen-Split Baseline Reproduction.

Stores outputs strictly in `.cache/geoshiftnet/lake/experiments/v2_continuation/`
without modifying any preserved baselines or V1/V2 checkpoints.
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Sequence

import numpy as np
import torch

from ..config import CANONICAL_CLASSES, IGNORE_INDEX, set_global_seed
from ..data.splits import geographic_block_split
from ..evaluation.metrics import compute_classification_report
from ..experiments.phase18_real_runner import load_real_phase18_tiles
from ..models.baselines import ClassicalTabularBaseline, train_and_eval_torch_baseline
from .features import compute_s2_physics_12ch

CONT_EXP_DIR = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\v2_continuation")
CONT_CKPT_DIR = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\models\checkpoints\v2_continuation")

FEATURE_NAMES_12 = [
    "B02", "B03", "B04", "B08", "B11", "B12",
    "NDVI", "NDWI", "MNDWI", "NDBI", "NDMI", "VisNIR_Ratio",
]


def _psi_1d(ref: np.ndarray, cur: np.ndarray, bins: int = 10) -> float:
    ref_v = ref[np.isfinite(ref)]
    cur_v = cur[np.isfinite(cur)]
    if len(ref_v) < 10 or len(cur_v) < 10:
        return 0.0
    qs = np.linspace(0.0, 1.0, bins + 1)
    edges = np.quantile(ref_v, qs)
    edges[0] = -np.inf
    edges[-1] = np.inf
    edges = np.unique(edges)
    if len(edges) < 3:
        return 0.0
    r_cnt, _ = np.histogram(ref_v, bins=edges)
    c_cnt, _ = np.histogram(cur_v, bins=edges)
    r_p = np.clip(r_cnt / max(r_cnt.sum(), 1), 1e-4, None)
    c_p = np.clip(c_cnt / max(c_cnt.sum(), 1), 1e-4, None)
    return float(np.sum((c_p - r_p) * np.log(c_p / r_p)))


def get_frozen_splits() -> Dict[str, Any]:
    prev_cwd = Path.cwd()
    repo_root = Path(__file__).resolve().parents[3]
    try:
        if (repo_root / ".cache" / "geoshiftnet" / "phase18_real").exists():
            os.chdir(repo_root)
        loaded = load_real_phase18_tiles(tile_size=32)
    finally:
        os.chdir(prev_cwd)

    src_tiles = loaded["bengaluru_urban_mix_2021"] + loaded["bengaluru_periurban_2021"]
    dhubri_2021 = loaded["dhubri_brahmaputra_2021"]
    dhubri_2020 = loaded["dhubri_brahmaputra_2020"]
    sp = geographic_block_split(src_tiles, n_blocks_x=4, n_blocks_y=4, buffer_units=0.0, seed=42)
    return {
        "train": sp.train,
        "val": sp.val if sp.val else sp.test,
        "in_test": sp.test,
        "dhubri_2021": dhubri_2021,
        "dhubri_2020": dhubri_2020,
    }


def analyze_split_and_spectral_shift(splits: Dict[str, Any]) -> Dict[str, Any]:
    report: Dict[str, Any] = {"splits": {}, "feature_shift_train_vs_dhubri2021": {}, "per_class_spectral_means": {}}

    feat_arrays: Dict[str, np.ndarray] = {}
    valid_arrays: Dict[str, np.ndarray] = {}
    label_arrays: Dict[str, np.ndarray] = {}

    for sp_name in ("train", "val", "in_test", "dhubri_2021"):
        tiles = splits[sp_name]
        x6 = np.stack([t.features for t in tiles]).astype(np.float32)  # (N, T, 6, H, W)
        vm = np.stack([t.valid_mask for t in tiles]).astype(bool)     # (N, T, H, W)
        y = np.stack([t.labels for t in tiles]).astype(np.int64)      # (N, H, W)
        x12 = compute_s2_physics_12ch(x6, vm)                         # (N, T, 12, H, W)

        # Masked temporal mean over valid frames per pixel for interpretable spectral stats
        vm_exp = vm[:, :, None, :, :]
        valid_any = np.any(vm, axis=1)
        x12_clean = np.where(vm_exp & np.isfinite(x12), x12, 0.0)
        denom = np.clip(vm.sum(axis=1, keepdims=True), 1, None)
        x12_comp = (x12_clean.sum(axis=1) / denom).astype(np.float32)  # (N, 12, H, W)

        total_px = int(y.size)
        valid_frame_frac = float(np.mean(vm))
        valid_lbl_mask = (y != IGNORE_INDEX) & (y >= 0) & (y < len(CANONICAL_CLASSES)) & valid_any
        valid_lbl_cnt = int(np.sum(valid_lbl_mask))
        invalid_any_pct = round((1.0 - float(np.mean(valid_any))) * 100.0, 4)
        invalid_frame_pct = round((1.0 - valid_frame_frac) * 100.0, 4)

        cls_counts: Dict[str, Any] = {}
        for cid, cname in enumerate(CANONICAL_CLASSES):
            c_cnt = int(np.sum((y == cid) & valid_lbl_mask))
            cls_counts[cname] = {
                "count": c_cnt,
                "pct": round(100.0 * c_cnt / max(valid_lbl_cnt, 1), 3),
            }

        feat_stats: Dict[str, Dict[str, float]] = {}
        for fidx, fname in enumerate(FEATURE_NAMES_12):
            vals = x12_comp[:, fidx, :, :][valid_any]
            vals = vals[np.isfinite(vals)]
            feat_stats[fname] = {
                "mean": round(float(np.mean(vals)), 5),
                "std": round(float(np.std(vals)), 5),
                "p10": round(float(np.percentile(vals, 10)), 5),
                "p50": round(float(np.percentile(vals, 50)), 5),
                "p90": round(float(np.percentile(vals, 90)), 5),
            }

        report["splits"][sp_name] = {
            "num_tiles": len(tiles),
            "shape": list(x6.shape),
            "total_pixels": total_px,
            "valid_labeled_pixels": valid_lbl_cnt,
            "invalid_frame_pct": invalid_frame_pct,
            "all_frames_invalid_pixel_pct": invalid_any_pct,
            "class_distribution": cls_counts,
            "spectral_and_index_stats": feat_stats,
        }
        feat_arrays[sp_name] = x12_comp
        valid_arrays[sp_name] = valid_lbl_mask
        label_arrays[sp_name] = y

    # Global PSI & standardized mean difference (Bengaluru Train vs Dhubri 2021)
    tr_x = feat_arrays["train"]
    tr_v = valid_arrays["train"]
    oo_x = feat_arrays["dhubri_2021"]
    oo_v = valid_arrays["dhubri_2021"]
    for fidx, fname in enumerate(FEATURE_NAMES_12):
        rv = tr_x[:, fidx, :, :][tr_v]
        cv = oo_x[:, fidx, :, :][oo_v]
        smd = (float(np.mean(cv)) - float(np.mean(rv))) / max(float(np.std(rv)), 1e-6)
        report["feature_shift_train_vs_dhubri2021"][fname] = {
            "train_mean": round(float(np.mean(rv)), 5),
            "dhubri_mean": round(float(np.mean(cv)), 5),
            "train_std": round(float(np.std(rv)), 5),
            "dhubri_std": round(float(np.std(cv)), 5),
            "std_mean_diff": round(smd, 4),
            "psi_10bin": round(_psi_1d(rv, cv), 4),
        }

    # Per-class spectral comparison (key features) between Bengaluru Train and Dhubri 2021
    key_feats = ["B02", "B03", "B04", "B08", "B11", "NDVI", "NDWI", "MNDWI", "NDBI"]
    for cid, cname in enumerate(CANONICAL_CLASSES):
        c_dict: Dict[str, Any] = {}
        for sp_name in ("train", "dhubri_2021"):
            mask_c = valid_arrays[sp_name] & (label_arrays[sp_name] == cid)
            cnt = int(np.sum(mask_c))
            if cnt == 0:
                c_dict[sp_name] = {"count": 0}
                continue
            vals = {}
            for fn in key_feats:
                fi = FEATURE_NAMES_12.index(fn)
                arr = feat_arrays[sp_name][:, fi, :, :][mask_c]
                vals[fn] = round(float(np.mean(arr)), 4)
            c_dict[sp_name] = {"count": cnt, **vals}
        report["per_class_spectral_means"][cname] = c_dict

    return report


def evaluate_frozen_baselines(splits: Dict[str, Any], seeds: Sequence[int] = (42, 43, 44)) -> Dict[str, Any]:
    """Evaluates Siamese U-Net, U-Net, and XGBoost on the EXACT same frozen splits and valid masks."""
    tr_tiles = splits["train"]
    va_tiles = splits["val"]
    in_tiles = splits["in_test"]
    oo_tiles = splits["dhubri_2021"]

    y_va = np.stack([t.labels for t in va_tiles])
    y_in = np.stack([t.labels for t in in_tiles])
    y_oo = np.stack([t.labels for t in oo_tiles])

    m_va = np.stack([np.any(t.valid_mask, axis=0) for t in va_tiles])
    m_in = np.stack([np.any(t.valid_mask, axis=0) for t in in_tiles])
    m_oo = np.stack([np.any(t.valid_mask, axis=0) for t in oo_tiles])

    n_va = len(va_tiles)
    n_in = len(in_tiles)
    all_eval = list(va_tiles) + list(in_tiles) + list(oo_tiles)

    models_out: Dict[str, Any] = {}
    specs = [
        ("xgboost", "classical", {}),
        ("siamese_unet_ep12", "deep_learning", {"kind": "siamese_unet", "epochs": 12, "bs": 12}),
        ("siamese_unet_ep16", "deep_learning", {"kind": "siamese_unet", "epochs": 16, "bs": 12}),
        ("unet_ep12", "deep_learning", {"kind": "unet", "epochs": 12, "bs": 12}),
    ]

    for mname, fam, cfg in specs:
        per_seed = []
        for sd in seeds:
            set_global_seed(sd)
            if fam == "classical":
                clf = ClassicalTabularBaseline("xgboost", seed=sd)
                s_fit = clf.fit(tr_tiles, max_pixels=40_000)
                va_p, _ = clf.predict_proba(va_tiles)
                in_p, _ = clf.predict_proba(in_tiles)
                oo_p, _ = clf.predict_proba(oo_tiles)
                tr_s = s_fit.train_seconds
            else:
                ckpt = CONT_CKPT_DIR / f"{mname}_seed{sd}.pt"
                _, both_p, dl_sum = train_and_eval_torch_baseline(
                    cfg["kind"], tr_tiles, all_eval, epochs=cfg["epochs"], lr=2e-3, seed=sd, batch_size=cfg["bs"],
                    checkpoint_path=ckpt, normalize_inputs=True,
                )
                va_p = both_p[:n_va]
                in_p = both_p[n_va : n_va + n_in]
                oo_p = both_p[n_va + n_in :]
                tr_s = dl_sum.train_seconds

            rep_va = compute_classification_report(y_va, va_p, accepted_mask=m_va)
            rep_in = compute_classification_report(y_in, in_p, accepted_mask=m_in)
            rep_oo = compute_classification_report(y_oo, oo_p, accepted_mask=m_oo)

            pred_oo = np.argmax(oo_p, axis=-1)[m_oo & (y_oo >= 0)]
            pred_hist = {CANONICAL_CLASSES[c]: round(100.0 * float(np.mean(pred_oo == c)), 2) for c in range(len(CANONICAL_CLASSES))}

            per_seed.append({
                "seed": sd,
                "train_seconds": round(float(tr_s), 3),
                "val": {"oa": rep_va.overall_accuracy, "macro_f1": rep_va.macro_f1, "ece": rep_va.ece},
                "in_domain": {"oa": rep_in.overall_accuracy, "macro_f1": rep_in.macro_f1, "mean_iou": rep_in.mean_iou, "ece": rep_in.ece, "per_class": rep_in.per_class},
                "ood_dhubri": {
                    "oa": rep_oo.overall_accuracy,
                    "macro_f1": rep_oo.macro_f1,
                    "weighted_f1": rep_oo.weighted_f1,
                    "mean_iou": rep_oo.mean_iou,
                    "ece": rep_oo.ece,
                    "per_class": rep_oo.per_class,
                    "confusion_matrix": rep_oo.confusion_matrix,
                    "pred_distribution_pct": pred_hist,
                },
            })

        def _agg(sec: str, metric: str) -> Dict[str, float]:
            vals = [r[sec][metric] for r in per_seed]
            return {"mean": round(float(np.mean(vals)), 4), "std": round(float(np.std(vals)), 4)}

        models_out[mname] = {
            "in_oa": _agg("in_domain", "oa"),
            "in_macro_f1": _agg("in_domain", "macro_f1"),
            "ood_oa": _agg("ood_dhubri", "oa"),
            "ood_macro_f1": _agg("ood_dhubri", "macro_f1"),
            "ood_mean_iou": _agg("ood_dhubri", "mean_iou"),
            "ood_ece": _agg("ood_dhubri", "ece"),
            "per_seed": per_seed,
        }
        print(
            f"  [Frozen {mname}] IN oa={models_out[mname]['in_oa']['mean']:.4f} f1={models_out[mname]['in_macro_f1']['mean']:.4f} | "
            f"OOD oa={models_out[mname]['ood_oa']['mean']:.4f} f1={models_out[mname]['ood_macro_f1']['mean']:.4f}+-{models_out[mname]['ood_macro_f1']['std']:.4f} "
            f"ece={models_out[mname]['ood_ece']['mean']:.4f}",
            flush=True,
        )
    return models_out


def run_step1_and_2_diagnostics() -> Dict[str, Any]:
    CONT_EXP_DIR.mkdir(parents=True, exist_ok=True)
    CONT_CKPT_DIR.mkdir(parents=True, exist_ok=True)
    splits = get_frozen_splits()
    shift_diag = analyze_split_and_spectral_shift(splits)
    baseline_frozen = evaluate_frozen_baselines(splits, seeds=(42, 43, 44))
    out = {"ok": True, "shift_diagnostics": shift_diag, "frozen_baselines": baseline_frozen}
    (CONT_EXP_DIR / "shift_and_frozen_baselines.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
    return out


if __name__ == "__main__":
    run_step1_and_2_diagnostics()
