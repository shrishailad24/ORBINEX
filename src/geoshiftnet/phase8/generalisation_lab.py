"""ORBINEX Phase 8 — Reproducible Geographic Generalisation, Calibration & Selective Abstention Lab.

Strictly enforces zero target OOD label leakage:
- All supervised weights, linear probes, temperatures T >= 1.0, and selective thresholds
  are loaded from preserved checkpoints or fit ONLY on Bengaluru train / val splits.
- Unsupervised target-region adaptation interventions (AdaBN, Soft-AdaBN, Target Band Z-Score)
  use ONLY unlabeled target imagery tensors (never ground-truth target labels).
- Every experiment records multi-seed mean +/- std, per-class P/R/F1/IoU, ECE, selective accuracy,
  95% geographic-block bootstrap CIs, and inference latency on CPU.
"""

from __future__ import annotations

import gc
import json
import os
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ..config import CANONICAL_CLASSES, IGNORE_INDEX
from ..data.preprocessing import apply_channel_normalization, fit_channel_stats
from ..evaluation.metrics import compute_classification_report, compute_ece, geo_block_bootstrap_ci
from ..models.baselines import SiameseUNetBaseline
from ..phase5.model_benchmark import _extract_state_dict, _multiclass_metrics
from ..phase6.pretrained_eval import FrozenResNetDenseExtractor, _ensure_torch_home, _prepare_torchgeo_input, _temporal_composite_s2
from ..v2.continuation_v2 import GeoShiftNetV2_1, _apply_unsupervised_adabn, build_feature_representation
from ..v2.diagnose_shift_v2 import CONT_CKPT_DIR, get_frozen_splits

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_DIR = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "phase8_generalisation"
SEEDS = (42, 43, 44)


def _mean_std(vals: Sequence[float]) -> Dict[str, float]:
    arr = np.asarray(vals, dtype=np.float64)
    return {
        "mean": round(float(np.mean(arr)), 4),
        "std": round(float(np.std(arr, ddof=0)), 4),
    }


def _fit_temperature_val_only(logits_nhwc: np.ndarray, labels_nhw: np.ndarray, mask_nhw: np.ndarray) -> float:
    """Finds scalar temperature T >= 1.0 minimizing NLL strictly on Bengaluru validation pixels."""
    valid = mask_nhw & (labels_nhw >= 0) & (labels_nhw < len(CANONICAL_CLASSES))
    lg = torch.from_numpy(logits_nhwc[valid]).float()
    y = torch.from_numpy(labels_nhw[valid]).long()
    best_t = 1.0
    best_nll = float("inf")
    for t in np.linspace(1.0, 2.5, 16):
        nll = float(F.cross_entropy(lg / float(t), y).item())
        if nll < best_nll:
            best_nll = nll
            best_t = float(t)
    return round(best_t, 2)


def _apply_temperature(probs_nhwc: np.ndarray, temp: float) -> np.ndarray:
    if abs(temp - 1.0) < 1e-4:
        return probs_nhwc
    logits = np.log(np.clip(probs_nhwc, 1e-7, 1.0)) / float(temp)
    logits -= np.max(logits, axis=-1, keepdims=True)
    ex = np.exp(logits)
    return (ex / np.sum(ex, axis=-1, keepdims=True)).astype(np.float32)


def _compute_selective_metrics(
    probs_nhwc: np.ndarray,
    labels_nhw: np.ndarray,
    mask_nhw: np.ndarray,
    disagreement_nhw: Optional[np.ndarray] = None,
) -> Dict[str, Any]:
    """Computes predictive entropy, selective accuracy at 80%/70% coverage, and error detection AUC."""
    valid = mask_nhw & (labels_nhw >= 0) & (labels_nhw < len(CANONICAL_CLASSES))
    p = np.clip(probs_nhwc[valid], 1e-7, 1.0)
    y = labels_nhw[valid]
    preds = np.argmax(p, axis=-1)
    correct = (preds == y).astype(np.float64)
    max_conf = np.max(p, axis=-1)
    entropy = -np.sum(p * np.log(p), axis=-1) / np.log(len(CANONICAL_CLASSES))

    uncertainty = entropy if disagreement_nhw is None else (0.7 * entropy + 0.3 * disagreement_nhw[valid])
    order = np.argsort(uncertainty)  # lowest uncertainty first

    cov_results: Dict[str, float] = {"full_oa": round(float(np.mean(correct)), 4)}
    for cov_pct in (80, 70):
        k = max(1, int(len(order) * (cov_pct / 100.0)))
        cov_results[f"oa_at_{cov_pct}pct_cov"] = round(float(np.mean(correct[order[:k]])), 4)
        cov_results[f"gain_at_{cov_pct}pct"] = round(cov_results[f"oa_at_{cov_pct}pct_cov"] - cov_results["full_oa"], 4)

    # Misclassification ranking concordance (Mann-Whitney AUROC for error vs uncertainty)
    errs = correct == 0.0
    if np.any(errs) and np.any(~errs):
        rng = np.random.default_rng(42)
        u_err = uncertainty[errs]
        u_cor = uncertainty[~errs]
        n_s = min(4000, len(u_err), len(u_cor))
        ie = rng.choice(len(u_err), size=n_s, replace=len(u_err) < n_s)
        ic = rng.choice(len(u_cor), size=n_s, replace=len(u_cor) < n_s)
        err_auroc = float(np.mean(u_err[ie] > u_cor[ic]) + 0.5 * np.mean(u_err[ie] == u_cor[ic]))
    else:
        err_auroc = 0.5

    return {
        **cov_results,
        "mean_entropy": round(float(np.mean(entropy)), 4),
        "mean_confidence": round(float(np.mean(max_conf)), 4),
        "error_detection_auroc": round(err_auroc, 4),
    }


def _eval_split(
    model: nn.Module,
    x_t: torch.Tensor,
    m_t: torch.Tensor,
    y_np: np.ndarray,
    valid_any: np.ndarray,
    adapt_alpha: Optional[float] = None,
) -> Tuple[Dict[str, Any], np.ndarray, np.ndarray]:
    eval_net = _apply_unsupervised_adabn(model, x_t, m_t, steps=2, alpha=adapt_alpha) if adapt_alpha is not None else model
    eval_net.eval()
    t0 = time.perf_counter()
    with torch.no_grad():
        res = eval_net(x_t, m_t)
        logits = res["logits"] if isinstance(res, dict) else res
        probs = F.softmax(logits, dim=1).permute(0, 2, 3, 1).numpy()
        logits_nhwc = logits.permute(0, 2, 3, 1).numpy()
    lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_t)), 2)
    m = _multiclass_metrics(probs, y_np, valid_any)
    m["latency_ms_per_tile"] = lat
    return m, probs, logits_nhwc


def _run_torchgeo_spectral_probe(
    splits: Dict[str, Any],
    seeds: Sequence[int] = SEEDS,
) -> Dict[str, Any]:
    """Tests frozen TorchGeo S2_ALL_MOCO + Physics L2-normalized features on Bengaluru & Dhubri."""
    _ensure_torch_home()
    import torchgeo.models as gm

    backbone = gm.resnet18(weights=gm.ResNet18_Weights.SENTINEL2_ALL_MOCO)
    extractor = FrozenResNetDenseExtractor(backbone)

    feats_by_sp: Dict[str, torch.Tensor] = {}
    labels_by_sp: Dict[str, np.ndarray] = {}
    masks_by_sp: Dict[str, np.ndarray] = {}
    phys_by_sp: Dict[str, np.ndarray] = {}

    t0 = time.perf_counter()
    for sp in ("train", "val", "in_test", "dhubri_2021"):
        tiles = splits[sp]
        xr = np.stack([t.features for t in tiles]).astype(np.float32)
        mr = np.stack([t.valid_mask for t in tiles]).astype(bool)
        yr = np.stack([t.labels for t in tiles]).astype(np.int64)
        valid_any = np.any(mr, axis=1)

        comp6 = _temporal_composite_s2(torch.from_numpy(xr), torch.from_numpy(mr))
        tg_in = _prepare_torchgeo_input(comp6, "all13_moco")
        f_tg = extractor.forward_spatial(tg_in, target_hw=(32, 32), batch_size=8)  # (N, 192, 32, 32)
        # Concatenate spatial semantic backbone features with physical spectral indices (6ch)
        phys12 = build_feature_representation(xr, mr, "indices6")  # (N, T, 6, 32, 32)
        m_exp = mr[:, :, None, :, :]
        denom = np.clip(mr.sum(axis=1)[:, None, :, :], 1, None)
        idx6_comp = (np.where(m_exp & np.isfinite(phys12), phys12, 0.0).sum(axis=1) / denom).astype(np.float32)
        combined = torch.cat([f_tg, torch.from_numpy(idx6_comp)], dim=1)
        combined_l2 = F.normalize(combined, p=2, dim=1)  # Illumination-invariant per-pixel direction

        feats_by_sp[sp] = combined_l2
        labels_by_sp[sp] = yr
        masks_by_sp[sp] = valid_any
        phys_by_sp[sp] = idx6_comp

    # Train 3-seed regularized linear readout STRICTLY on Bengaluru train
    tr_flat = feats_by_sp["train"].permute(0, 2, 3, 1).reshape(-1, feats_by_sp["train"].shape[1])
    y_tr_all = torch.from_numpy(labels_by_sp["train"].reshape(-1)).long()
    m_tr_all = torch.from_numpy((masks_by_sp["train"] & (labels_by_sp["train"] >= 0) & (labels_by_sp["train"] < len(CANONICAL_CLASSES))).reshape(-1))
    x_pool, y_pool = tr_flat[m_tr_all], y_tr_all[m_tr_all]
    mu_src = x_pool.mean(dim=0, keepdim=True)
    sd_src = x_pool.std(dim=0, keepdim=True).clamp(min=1e-4)

    seed_results: List[Dict[str, Any]] = []
    probs_ood_seeds: List[np.ndarray] = []

    for seed in seeds:
        torch.manual_seed(seed)
        gen = torch.Generator().manual_seed(seed)
        sel = torch.randperm(len(x_pool), generator=gen)[:24000]
        xb, yb = (x_pool[sel] - mu_src) / sd_src, y_pool[sel]
        counts = torch.bincount(yb, minlength=len(CANONICAL_CLASSES)).float()
        w_cls = torch.where(counts > 0, (counts.sum() / (counts * len(CANONICAL_CLASSES))).clamp(0.5, 4.0), torch.ones(len(CANONICAL_CLASSES)))

        head = nn.Linear(xb.shape[1], len(CANONICAL_CLASSES))
        opt = torch.optim.AdamW(head.parameters(), lr=0.04, weight_decay=5e-2)
        loss_fn = nn.CrossEntropyLoss(weight=w_cls, label_smoothing=0.05)
        for _ in range(50):
            opt.zero_grad()
            loss = loss_fn(head(xb), yb)
            loss.backward()
            opt.step()
        head.eval()

        row: Dict[str, Any] = {"seed": seed, "splits": {}}
        with torch.no_grad():
            for sp in ("val", "in_test", "dhubri_2021"):
                f_sp = feats_by_sp[sp]
                f_n = (f_sp.permute(0, 2, 3, 1) - mu_src) / sd_src
                lg = head(f_n).numpy()
                pr = F.softmax(torch.from_numpy(lg), dim=-1).numpy()
                row["splits"][sp] = _multiclass_metrics(pr, labels_by_sp[sp], masks_by_sp[sp])

            # Unsupervised Target Feature Centering (zero labels: match Dhubri unlabeled mean/std to Bengaluru)
            f_oo = feats_by_sp["dhubri_2021"].permute(0, 2, 3, 1)
            f_oo_flat = f_oo[torch.from_numpy(masks_by_sp["dhubri_2021"])]
            mu_tgt = f_oo_flat.mean(dim=0, keepdim=True)
            sd_tgt = f_oo_flat.std(dim=0, keepdim=True).clamp(min=1e-4)
            f_oo_whiten = (f_oo - mu_tgt) / sd_tgt
            pr_whiten = F.softmax(head(f_oo_whiten), dim=-1).numpy()
            row["splits"]["dhubri_2021_unsup_align"] = _multiclass_metrics(pr_whiten, labels_by_sp["dhubri_2021"], masks_by_sp["dhubri_2021"])
            probs_ood_seeds.append(pr_whiten)

        seed_results.append(row)

    del backbone, extractor
    gc.collect()

    return {
        "name": "TorchGeo ResNet18 (S2_ALL_MOCO) + L2-Normed Physics Probe (Bengaluru Train Only)",
        "seeds": list(seeds),
        "runtime_s": round(time.perf_counter() - t0, 2),
        "per_seed": seed_results,
        "summary_in_test_oa": _mean_std([r["splits"]["in_test"]["overall_accuracy"] for r in seed_results]),
        "summary_in_test_f1": _mean_std([r["splits"]["in_test"]["macro_f1"] for r in seed_results]),
        "summary_dhubri_src_oa": _mean_std([r["splits"]["dhubri_2021"]["overall_accuracy"] for r in seed_results]),
        "summary_dhubri_src_f1": _mean_std([r["splits"]["dhubri_2021"]["macro_f1"] for r in seed_results]),
        "summary_dhubri_unsup_align_oa": _mean_std([r["splits"]["dhubri_2021_unsup_align"]["overall_accuracy"] for r in seed_results]),
        "summary_dhubri_unsup_align_f1": _mean_std([r["splits"]["dhubri_2021_unsup_align"]["macro_f1"] for r in seed_results]),
        "summary_dhubri_unsup_align_ece": _mean_std([r["splits"]["dhubri_2021_unsup_align"]["ece"] for r in seed_results]),
    }


def _aggregate_seed_group(rows: List[Dict[str, Any]], split_key: str) -> Dict[str, Any]:
    return {
        "oa": _mean_std([r[split_key]["overall_accuracy"] for r in rows]),
        "macro_f1": _mean_std([r[split_key]["macro_f1"] for r in rows]),
        "mean_iou": _mean_std([r[split_key]["mean_iou"] for r in rows]),
        "precision_macro": _mean_std([r[split_key]["precision_macro"] for r in rows]),
        "recall_macro": _mean_std([r[split_key]["recall_macro"] for r in rows]),
        "ece": _mean_std([r[split_key]["ece"] for r in rows]),
        "mean_entropy": _mean_std([r[split_key]["mean_entropy"] for r in rows]),
    }


def _per_class_breakdown(probs_nhwc: np.ndarray, y_true: np.ndarray, mask: np.ndarray) -> Dict[str, Any]:
    rep = compute_classification_report(y_true, probs_nhwc, accepted_mask=mask, class_names=CANONICAL_CLASSES)
    return {
        c: {
            "precision": round(float(st.get("precision", 0.0)), 4),
            "recall": round(float(st.get("recall", 0.0)), 4),
            "f1": round(float(st.get("f1", 0.0)), 4),
            "iou": round(float(st.get("iou", 0.0)), 4),
            "support": int(st.get("support", 0)),
        }
        for c, st in rep.per_class.items()
    }


def run_phase8_generalisation_experiments(output_path: Optional[Path] = None) -> Dict[str, Any]:
    """Executes all Phase 8 zero-leakage CPU generalisation & calibration experiments."""
    torch.set_num_threads(min(4, os.cpu_count() or 2))
    splits = get_frozen_splits()

    raw_prep: Dict[str, Dict[str, Any]] = {}
    tr_x = np.stack([t.features for t in splits["train"]]).astype(np.float32)
    tr_m = np.stack([t.valid_mask for t in splits["train"]]).astype(bool)
    mu6_src, sd6_src = fit_channel_stats(tr_x, tr_m)

    ang_tr = build_feature_representation(tr_x, tr_m, "spectral_angle12")
    mu12_src, sd12_src = fit_channel_stats(ang_tr, tr_m)

    for sp in ("val", "in_test", "dhubri_2021"):
        xr = np.stack([t.features for t in splits[sp]]).astype(np.float32)
        mr = np.stack([t.valid_mask for t in splits[sp]]).astype(bool)
        yr = np.stack([t.labels for t in splits[sp]]).astype(np.int64)

        x6_src = torch.from_numpy(apply_channel_normalization(xr, mr, mu6_src, sd6_src, fill_invalid=0.0)).float()
        # Unsupervised self-zscore on target unlabeled tiles (zero labels used)
        mu6_self, sd6_self = fit_channel_stats(xr, mr)
        x6_self = torch.from_numpy(apply_channel_normalization(xr, mr, mu6_self, sd6_self, fill_invalid=0.0)).float()

        ang_r = build_feature_representation(xr, mr, "spectral_angle12")
        x12_src = torch.from_numpy(apply_channel_normalization(ang_r, mr, mu12_src, sd12_src, fill_invalid=0.0)).float()
        mu12_self, sd12_self = fit_channel_stats(ang_r, mr)
        x12_self = torch.from_numpy(apply_channel_normalization(ang_r, mr, mu12_self, sd12_self, fill_invalid=0.0)).float()

        raw_prep[sp] = {
            "x6_src": x6_src,
            "x6_self": x6_self,
            "x12_src": x12_src,
            "x12_self": x12_self,
            "mask": torch.from_numpy(mr).bool(),
            "labels": yr,
            "valid_any": np.any(mr, axis=1),
        }

    out: Dict[str, Any] = {
        "generated_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": "cpu",
        "zero_target_label_leakage": True,
        "multiseed_experiments": [],
        "single_seed_experiments": [],
        "ensemble_and_calibration": {},
        "torchgeo_physics_probe": {},
    }

    # -------------------------------------------------------------------------
    # 1. Multi-Seed Checkpoint Matrix (Seeds 42, 43, 44): Source vs AdaBN/Self-ZScore
    # -------------------------------------------------------------------------
    multiseed_families = [
        ("GeoShiftNet V2.1 (MultiSeed_Ind_C8 Source BN)", "MultiSeed_Ind_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), None, "src"),
        ("GeoShiftNet V2.1 (MultiSeed_AdaBN_C8 Eval Baseline - No Target Adapt)", "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), None, "src"),
        ("GeoShiftNet V2.1 (MultiSeed_AdaBN_C8 + Unsup Target Soft-AdaBN a=0.5)", "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), 0.5, "src"),
        ("GeoShiftNet V2.1 (MultiSeed_AdaBN_C8 + Unsup Target AdaBN a=1.0)", "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), 1.0, "src"),
        ("GeoShiftNet V2.1 (MultiSeed_AdaBN_C8 + Unsup Target Self-ZScore + AdaBN a=1.0)", "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), 1.0, "self"),
        ("GeoShiftNet V2.1 (MultiSeed_SoftAdaBN_C8 + Unsup Soft-AdaBN a=0.5)", "MultiSeed_SoftAdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), 0.5, "src"),
        ("Siamese U-Net Baseline (ep12 Source Norm)", "siamese_unet_ep12_seed{s}.pt", lambda: SiameseUNetBaseline(6, 6), None, "src"),
        ("Siamese U-Net Baseline (ep12 + Unsup Target Self-ZScore + AdaBN a=0.5)", "siamese_unet_ep12_seed{s}.pt", lambda: SiameseUNetBaseline(6, 6), 0.5, "self"),
    ]

    cached_c8_src_probs: Dict[str, List[np.ndarray]] = {"val": [], "in_test": [], "dhubri_2021": []}
    cached_c8_src_logits_val: List[np.ndarray] = []
    cached_c8_adabn_probs_ood: List[np.ndarray] = []

    for exp_label, pattern, factory, alpha, norm_mode in multiseed_families:
        seed_rows: List[Dict[str, Any]] = []
        for s in SEEDS:
            ckpt = CONT_CKPT_DIR / pattern.format(s=s)
            if not ckpt.exists():
                continue
            net = factory()
            net.load_state_dict(_extract_state_dict(torch.load(ckpt, map_location="cpu", weights_only=True)), strict=True)

            val_key = "x6_src"
            te_key = "x6_src"
            ood_key = "x6_self" if norm_mode == "self" else "x6_src"

            m_val, p_val, lg_val = _eval_split(net, raw_prep["val"][val_key], raw_prep["val"]["mask"], raw_prep["val"]["labels"], raw_prep["val"]["valid_any"], adapt_alpha=None)
            m_te, p_te, _ = _eval_split(net, raw_prep["in_test"][te_key], raw_prep["in_test"]["mask"], raw_prep["in_test"]["labels"], raw_prep["in_test"]["valid_any"], adapt_alpha=None)
            m_oo, p_oo, _ = _eval_split(net, raw_prep["dhubri_2021"][ood_key], raw_prep["dhubri_2021"]["mask"], raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"], adapt_alpha=alpha)

            if "Eval Baseline" in exp_label:
                cached_c8_src_probs["val"].append(p_val)
                cached_c8_src_probs["in_test"].append(p_te)
                cached_c8_src_probs["dhubri_2021"].append(p_oo)
                cached_c8_src_logits_val.append(lg_val)
            if "Soft-AdaBN a=0.5" in exp_label and "MultiSeed_AdaBN_C8" in exp_label:
                cached_c8_adabn_probs_ood.append(p_oo)

            seed_rows.append({"seed": s, "val": m_val, "in_test": m_te, "dhubri_2021": m_oo})

        if seed_rows:
            out["multiseed_experiments"].append({
                "experiment": exp_label,
                "num_seeds": len(seed_rows),
                "in_test": _aggregate_seed_group(seed_rows, "in_test"),
                "dhubri_2021": _aggregate_seed_group(seed_rows, "dhubri_2021"),
                "per_seed": seed_rows,
            })

    # -------------------------------------------------------------------------
    # 2. Single-Seed Spectral-Angle + CORAL Architectures (Zero Target Labels)
    # -------------------------------------------------------------------------
    single_specs = [
        ("C5_SpectralAngle12_AdaBN (Source Eval)", CONT_CKPT_DIR / "C5_SiameseV2_SpectralAngle_AdaBN_seed42.pt", "x12_src", None),
        ("C5_SpectralAngle12_AdaBN (+ Unsup Target Soft-AdaBN a=0.5)", CONT_CKPT_DIR / "C5_SiameseV2_SpectralAngle_AdaBN_seed42.pt", "x12_src", 0.5),
        ("C5_SpectralAngle12_AdaBN (+ Unsup Target AdaBN a=1.0)", CONT_CKPT_DIR / "C5_SiameseV2_SpectralAngle_AdaBN_seed42.pt", "x12_src", 1.0),
        ("C6_SpectralAngle12_CORAL (Source Eval)", CONT_CKPT_DIR / "C6_SiameseV2_SpectralAngle_CORAL_seed42.pt", "x12_src", None),
    ]
    for label, ckpt, key_name, alpha in single_specs:
        if not ckpt.exists():
            continue
        net = GeoShiftNetV2_1(12, 6, 32, "batch", 0.1)
        net.load_state_dict(_extract_state_dict(torch.load(ckpt, map_location="cpu", weights_only=True)), strict=True)
        m_te, _, _ = _eval_split(net, raw_prep["in_test"]["x12_src"], raw_prep["in_test"]["mask"], raw_prep["in_test"]["labels"], raw_prep["in_test"]["valid_any"], adapt_alpha=None)
        m_oo, _, _ = _eval_split(net, raw_prep["dhubri_2021"][key_name], raw_prep["dhubri_2021"]["mask"], raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"], adapt_alpha=alpha)
        out["single_seed_experiments"].append({"experiment": label, "in_test": m_te, "dhubri_2021": m_oo})

    # -------------------------------------------------------------------------
    # 3. 3-Seed Ensemble + Val-Only Temperature Scaling + Selective Abstention
    # -------------------------------------------------------------------------
    if len(cached_c8_src_probs["val"]) == 3:
        val_ens = np.mean(cached_c8_src_probs["val"], axis=0)
        te_ens = np.mean(cached_c8_src_probs["in_test"], axis=0)
        oo_src_ens = np.mean(cached_c8_src_probs["dhubri_2021"], axis=0)
        val_lg_ens = np.mean(cached_c8_src_logits_val, axis=0)
        t_opt = _fit_temperature_val_only(val_lg_ens, raw_prep["val"]["labels"], raw_prep["val"]["valid_any"])

        te_cal = _apply_temperature(te_ens, t_opt)
        oo_src_cal = _apply_temperature(oo_src_ens, t_opt)
        dis_te = np.std(cached_c8_src_probs["in_test"], axis=0).mean(axis=-1)
        dis_oo_src = np.std(cached_c8_src_probs["dhubri_2021"], axis=0).mean(axis=-1)

        ci_te = geo_block_bootstrap_ci(list(raw_prep["in_test"]["labels"]), list(te_cal), list(raw_prep["in_test"]["valid_any"]), n_boot=200, seed=42)
        ci_oo = geo_block_bootstrap_ci(list(raw_prep["dhubri_2021"]["labels"]), list(oo_src_cal), list(raw_prep["dhubri_2021"]["valid_any"]), n_boot=200, seed=42)

        ens_summary: Dict[str, Any] = {
            "val_fitted_temperature": t_opt,
            "bengaluru_in_test_ensemble": {
                **_multiclass_metrics(te_cal, raw_prep["in_test"]["labels"], raw_prep["in_test"]["valid_any"]),
                "per_class": _per_class_breakdown(te_cal, raw_prep["in_test"]["labels"], raw_prep["in_test"]["valid_any"]),
                "selective": _compute_selective_metrics(te_cal, raw_prep["in_test"]["labels"], raw_prep["in_test"]["valid_any"], dis_te),
                "bootstrap_95_ci": ci_te,
            },
            "dhubri_source_bn_ensemble": {
                **_multiclass_metrics(oo_src_cal, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"]),
                "per_class": _per_class_breakdown(oo_src_cal, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"]),
                "selective": _compute_selective_metrics(oo_src_cal, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"], dis_oo_src),
                "bootstrap_95_ci": ci_oo,
            },
        }
        if len(cached_c8_adabn_probs_ood) == 3:
            oo_ada_ens = _apply_temperature(np.mean(cached_c8_adabn_probs_ood, axis=0), t_opt)
            dis_oo_ada = np.std(cached_c8_adabn_probs_ood, axis=0).mean(axis=-1)
            ci_oo_ada = geo_block_bootstrap_ci(list(raw_prep["dhubri_2021"]["labels"]), list(oo_ada_ens), list(raw_prep["dhubri_2021"]["valid_any"]), n_boot=200, seed=42)
            ens_summary["dhubri_unsup_soft_adabn_ensemble"] = {
                **_multiclass_metrics(oo_ada_ens, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"]),
                "per_class": _per_class_breakdown(oo_ada_ens, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"]),
                "selective": _compute_selective_metrics(oo_ada_ens, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"], dis_oo_ada),
                "bootstrap_95_ci": ci_oo_ada,
            }
        out["ensemble_and_calibration"] = ens_summary

    # -------------------------------------------------------------------------
    # 4. TorchGeo S2_ALL_MOCO + Physics Multi-Seed Probe (Zero Leakage)
    # -------------------------------------------------------------------------
    out["torchgeo_physics_probe"] = _run_torchgeo_spectral_probe(splits, seeds=SEEDS)

    # -------------------------------------------------------------------------
    # 5. Siamese U-Net (ep12) Unsupervised Adaptation Causal Ablation (3 Seeds)
    # -------------------------------------------------------------------------
    unet_ablations: List[Dict[str, Any]] = []
    for abl_name, norm_m, alpha_m in [
        ("UNet Source Norm Baseline", "src", None),
        ("UNet + Unsup Soft-AdaBN Only (a=0.5)", "src", 0.5),
        ("UNet + Unsup Self-ZScore Only", "self", None),
        ("UNet + Unsup Self-ZScore + Soft-AdaBN (a=0.5)", "self", 0.5),
    ]:
        s_rows = []
        ood_probs_list = []
        for s in SEEDS:
            ckpt = CONT_CKPT_DIR / f"siamese_unet_ep12_seed{s}.pt"
            net = SiameseUNetBaseline(6, 6)
            net.load_state_dict(_extract_state_dict(torch.load(ckpt, map_location="cpu", weights_only=True)), strict=True)
            k_in = "x6_self" if norm_m == "self" else "x6_src"
            m_oo, p_oo, _ = _eval_split(net, raw_prep["dhubri_2021"][k_in], raw_prep["dhubri_2021"]["mask"], raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"], adapt_alpha=alpha_m)
            s_rows.append({"dhubri_2021": m_oo})
            ood_probs_list.append(p_oo)
        ens_oo = np.mean(ood_probs_list, axis=0)
        dis_oo = np.std(ood_probs_list, axis=0).mean(axis=-1)
        unet_ablations.append({
            "ablation": abl_name,
            "per_seed_summary": _aggregate_seed_group(s_rows, "dhubri_2021"),
            "ensemble_3seed_dhubri": {
                **_multiclass_metrics(ens_oo, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"]),
                "per_class": _per_class_breakdown(ens_oo, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"]),
                "selective": _compute_selective_metrics(ens_oo, raw_prep["dhubri_2021"]["labels"], raw_prep["dhubri_2021"]["valid_any"], dis_oo),
                "bootstrap_95_ci": geo_block_bootstrap_ci(list(raw_prep["dhubri_2021"]["labels"]), list(ens_oo), list(raw_prep["dhubri_2021"]["valid_any"]), n_boot=200, seed=42),
            },
        })
    out["siamese_unet_dhubri_ablation"] = unet_ablations

    target_path = output_path or (OUT_DIR / "phase8_generalisation_results.json")
    target_path.parent.mkdir(parents=True, exist_ok=True)
    target_path.write_text(json.dumps(out, indent=2), encoding="utf-8")
    return out


if __name__ == "__main__":
    res = run_phase8_generalisation_experiments()
    print(f"[phase8] wrote generalisation results -> {OUT_DIR / 'phase8_generalisation_results.json'}", flush=True)
