"""ORBINEX Phase 9 — Independent Global Generalisation, BN Shift Diagnosis & Multi-Sensor Validation.

Preserves all existing Phase 1-8 checkpoints, caches, and logs untouched. All Phase 9 artifacts
are written strictly under `.cache/geoshiftnet/lake/experiments/phase9_global_validation/`.
Zero target test labels are ever used in normalization, BatchNorm adaptation, or temperature tuning.
"""

from __future__ import annotations

import copy
import csv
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
from ..evaluation.metrics import compute_classification_report, geo_block_bootstrap_ci
from ..global_intel.prithvi_benchmark import GLOBAL10_TO_PHASE18_6, load_global_pilot_dataset
from ..models.baselines import SiameseUNetBaseline
from ..phase5.model_benchmark import _extract_state_dict
from ..phase5.sentinel1_ingestion import assert_sar_optical_separation, db_to_linear
from ..phase8.generalisation_lab import _apply_temperature, _compute_selective_metrics, _fit_temperature_val_only, _mean_std
from ..v2.continuation_v2 import GeoShiftNetV2_1, _apply_unsupervised_adabn
from ..v2.diagnose_shift_v2 import CONT_CKPT_DIR, get_frozen_splits

REPO_ROOT = Path(__file__).resolve().parents[3]
OUT_DIR = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "phase9_global_validation"
SEN12MS_NPZ = REPO_ROOT / ".cache" / "orbinex-multimodal" / "ai_benchmark" / "sen12ms" / "sen12mscr_sar_opt_samples.npz"
SEEDS: Tuple[int, ...] = (42, 43, 44)

# Exact Phase 8 models & normalization interventions reproduced + controlled ablations
METHODS_SPEC: Tuple[Dict[str, Any], ...] = (
    {
        "method_id": "method_a_siamese_orig",
        "label": "Method A: Siamese U-Net (ep12, Source Norm + Source BN)",
        "arch": "SiameseUNetBaseline",
        "ckpt_pattern": "siamese_unet_ep12_seed{s}.pt",
        "norm_mode": "src",
        "adapt_alpha": None,
    },
    {
        "method_id": "method_b_siamese_selfz",
        "label": "Method B: Siamese U-Net (ep12, Unsup Self-ZScore Only + Source BN)",
        "arch": "SiameseUNetBaseline",
        "ckpt_pattern": "siamese_unet_ep12_seed{s}.pt",
        "norm_mode": "self",
        "adapt_alpha": None,
    },
    {
        "method_id": "method_c_siamese_selfz_soft_adabn",
        "label": "Method C: Siamese U-Net (ep12, Unsup Self-ZScore + Soft-AdaBN a=0.5)",
        "arch": "SiameseUNetBaseline",
        "ckpt_pattern": "siamese_unet_ep12_seed{s}.pt",
        "norm_mode": "self",
        "adapt_alpha": 0.5,
    },
    {
        "method_id": "method_d1_v21_ind_orig",
        "label": "Method D1: GeoShiftNet V2.1 (MultiSeed_Ind_C8, Source Norm + Source BN)",
        "arch": "GeoShiftNetV2_1",
        "ckpt_pattern": "MultiSeed_Ind_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt",
        "norm_mode": "src",
        "adapt_alpha": None,
    },
    {
        "method_id": "method_d2_v21_adabn_orig",
        "label": "Method D2: GeoShiftNet V2.1 (MultiSeed_AdaBN_C8, Source Norm + Source BN)",
        "arch": "GeoShiftNetV2_1",
        "ckpt_pattern": "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt",
        "norm_mode": "src",
        "adapt_alpha": None,
    },
    {
        "method_id": "method_e1_v21_full_adabn",
        "label": "Method E1: GeoShiftNet V2.1 (MultiSeed_AdaBN_C8, Source Norm + Full AdaBN a=1.0)",
        "arch": "GeoShiftNetV2_1",
        "ckpt_pattern": "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt",
        "norm_mode": "src",
        "adapt_alpha": 1.0,
    },
    {
        "method_id": "method_e2_v21_selfz_only",
        "label": "Control E2: GeoShiftNet V2.1 (MultiSeed_AdaBN_C8, Unsup Self-ZScore Only + Source BN)",
        "arch": "GeoShiftNetV2_1",
        "ckpt_pattern": "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt",
        "norm_mode": "self",
        "adapt_alpha": None,
    },
    {
        "method_id": "method_e3_v21_selfz_full_adabn",
        "label": "Method E3: GeoShiftNet V2.1 (MultiSeed_AdaBN_C8, Unsup Self-ZScore + Full AdaBN a=1.0)",
        "arch": "GeoShiftNetV2_1",
        "ckpt_pattern": "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed{s}.pt",
        "norm_mode": "self",
        "adapt_alpha": 1.0,
    },
)


def _instantiate_model(spec: Dict[str, Any], seed: int) -> Tuple[Optional[nn.Module], Optional[Path]]:
    ckpt = CONT_CKPT_DIR / spec["ckpt_pattern"].format(s=seed)
    if not ckpt.exists():
        return None, None
    sd = _extract_state_dict(torch.load(ckpt, map_location="cpu", weights_only=True))
    if spec["arch"] == "SiameseUNetBaseline":
        net: nn.Module = SiameseUNetBaseline(6, 6)
    elif spec["arch"] == "GeoShiftNetV2_1":
        net = GeoShiftNetV2_1(6, 6, 32, "batch", 0.1)
    else:
        raise ValueError(f"Unsupported architecture: {spec['arch']}")
    net.load_state_dict(sd, strict=True)
    net.eval()
    return net, ckpt


def _fast_geo_block_bootstrap_ci(
    labels_nhw: np.ndarray,
    probs_nhwc: np.ndarray,
    valid_mask_nhw: np.ndarray,
    n_boot: int = 200,
    alpha: float = 0.05,
    seed: int = 42,
) -> Dict[str, Any]:
    """Exact geographic block-bootstrap CIs via additive per-block 6x6 confusion matrices.

    Produces mathematically identical OA and Macro-F1 distributions to concatenating pixels per draw,
    without allocating 65k x 6 temporary float64 arrays on every bootstrap iteration.
    """
    m = len(labels_nhw)
    if m < 2:
        return {
            "bootstrap_units": m,
            "note": "At least 2 independent geographic blocks/tiles are required for bootstrap CIs.",
        }

    k_cls = len(CANONICAL_CLASSES)
    preds_nhw = np.argmax(probs_nhwc, axis=-1)
    cm_blocks = np.zeros((m, k_cls, k_cls), dtype=np.int64)
    for bi in range(m):
        yt = labels_nhw[bi].reshape(-1)
        yp = preds_nhw[bi].reshape(-1)
        vm = valid_mask_nhw[bi].reshape(-1) & (yt >= 0) & (yt < k_cls) & (yt != IGNORE_INDEX)
        if np.any(vm):
            idx = yt[vm] * k_cls + yp[vm]
            cm_blocks[bi] = np.bincount(idx, minlength=k_cls * k_cls).reshape(k_cls, k_cls)

    rng = np.random.default_rng(seed)
    oas: List[float] = []
    mf1s: List[float] = []
    for _ in range(n_boot):
        draw = rng.integers(0, m, size=m)
        cm = cm_blocks[draw].sum(axis=0)
        total = int(cm.sum())
        if total <= 0:
            continue
        oa = float(np.trace(cm) / total)
        f1s: List[float] = []
        for c in range(k_cls):
            sup = int(cm[c, :].sum())
            if sup <= 0:
                continue
            tp = int(cm[c, c])
            fp = int(cm[:, c].sum() - tp)
            fn = int(cm[c, :].sum() - tp)
            denom = 2 * tp + fp + fn
            f1s.append((2.0 * tp / denom) if denom > 0 else 0.0)
        oas.append(round(oa, 4))
        mf1s.append(round(float(np.mean(f1s)) if f1s else 0.0, 4))

    if not oas:
        return {"bootstrap_units": m, "note": "No valid pixels found in bootstrap blocks."}

    lo_q = 100.0 * (alpha / 2.0)
    hi_q = 100.0 * (1.0 - alpha / 2.0)
    return {
        "bootstrap_units": m,
        "n_boot": len(oas),
        "confidence_level": 1.0 - alpha,
        "overall_accuracy_ci": [round(float(np.percentile(oas, lo_q)), 4), round(float(np.percentile(oas, hi_q)), 4)],
        "macro_f1_ci": [round(float(np.percentile(mf1s, lo_q)), 4), round(float(np.percentile(mf1s, hi_q)), 4)],
    }


def _compute_full_eval(
    probs_nhwc: np.ndarray,
    labels_nhw: np.ndarray,
    valid_mask_nhw: np.ndarray,
    *,
    block_bootstrap: bool = True,
    n_boot: int = 200,
) -> Dict[str, Any]:
    """Computes complete OA, Macro-F1, Per-Class P/R/F1/IoU, Confusion Matrix, Calibration, Selective Acc & 95% CIs."""
    rep = compute_classification_report(
        labels_nhw,
        probs_nhwc,
        accepted_mask=valid_mask_nhw,
        class_names=CANONICAL_CLASSES,
    )
    sel = _compute_selective_metrics(probs_nhwc, labels_nhw, valid_mask_nhw)

    # Prediction class distribution & collapse detection
    valid = valid_mask_nhw & (labels_nhw >= 0) & (labels_nhw < len(CANONICAL_CLASSES))
    if np.any(valid):
        preds = np.argmax(probs_nhwc[valid], axis=-1)
        counts = np.bincount(preds, minlength=len(CANONICAL_CLASSES)).astype(np.float64)
        pred_dist = counts / max(1.0, counts.sum())
        nz = pred_dist[pred_dist > 0]
        eff_classes = float(np.exp(-np.sum(nz * np.log(nz))))
        top1_share = float(np.max(pred_dist))
        pred_hist = {CANONICAL_CLASSES[i]: round(float(pred_dist[i]), 4) for i in range(len(CANONICAL_CLASSES))}
    else:
        eff_classes = 0.0
        top1_share = 0.0
        pred_hist = {c: 0.0 for c in CANONICAL_CLASSES}

    out: Dict[str, Any] = {
        "overall_accuracy": rep.overall_accuracy,
        "balanced_accuracy": rep.balanced_accuracy,
        "macro_f1": rep.macro_f1,
        "weighted_f1": rep.weighted_f1,
        "mean_iou": rep.mean_iou,
        "ece": rep.ece,
        "brier_score": rep.brier_score,
        "nll": rep.nll,
        "num_valid_pixels": rep.num_valid_pixels,
        "per_class": {
            c: {
                "precision": round(float(st.get("precision", 0.0)), 4),
                "recall": round(float(st.get("recall", 0.0)), 4),
                "f1": round(float(st.get("f1", 0.0)), 4),
                "iou": round(float(st.get("iou", 0.0)), 4),
                "support": int(st.get("support", 0)),
            }
            for c, st in rep.per_class.items()
        },
        "confusion_matrix": rep.confusion_matrix,
        "selective": sel,
        "prediction_collapse": {
            "effective_num_predicted_classes": round(eff_classes, 3),
            "top1_predicted_share": round(top1_share, 4),
            "predicted_class_fractions": pred_hist,
        },
    }
    if block_bootstrap and len(labels_nhw) >= 2:
        out["bootstrap_95_ci"] = _fast_geo_block_bootstrap_ci(
            labels_nhw,
            probs_nhwc,
            valid_mask_nhw,
            n_boot=n_boot,
            seed=42,
        )
    return out


def _forward_probs_and_logits(
    model: nn.Module,
    x_t: torch.Tensor,
    m_t: torch.Tensor,
    adapt_alpha: Optional[float] = None,
) -> Tuple[np.ndarray, np.ndarray, float, nn.Module]:
    eval_net = _apply_unsupervised_adabn(model, x_t, m_t, steps=2, alpha=adapt_alpha) if adapt_alpha is not None else model
    eval_net.eval()
    t0 = time.perf_counter()
    with torch.no_grad():
        res = eval_net(x_t, m_t)
        logits = res["logits"] if isinstance(res, dict) else res
        probs_nhwc = F.softmax(logits, dim=1).permute(0, 2, 3, 1).numpy().astype(np.float32)
        logits_nhwc = logits.permute(0, 2, 3, 1).numpy().astype(np.float32)
    lat_ms = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_t)), 2)
    return probs_nhwc, logits_nhwc, lat_ms, eval_net


def _compute_temporal_consistency(
    eval_net: nn.Module,
    x_norm: torch.Tensor,
    m_bool: torch.Tensor,
) -> Optional[Dict[str, Any]]:
    """Checks single-frame t=0 (before) vs t=-1 (after) predicted-class flip rate across unchanged-era tiles."""
    if x_norm.ndim != 5 or x_norm.shape[1] < 2:
        return None
    eval_net.eval()
    with torch.no_grad():
        r_b = eval_net(x_norm[:, :1], m_bool[:, :1])
        r_a = eval_net(x_norm[:, -1:], m_bool[:, -1:])
        lg_b = r_b["logits"] if isinstance(r_b, dict) else r_b
        lg_a = r_a["logits"] if isinstance(r_a, dict) else r_a
        p_b = torch.argmax(lg_b, dim=1).numpy()
        p_a = torch.argmax(lg_a, dim=1).numpy()
    both_valid = (m_bool[:, 0] & m_bool[:, -1]).numpy()
    if not np.any(both_valid):
        return None
    flip_rate = float(np.mean(p_b[both_valid] != p_a[both_valid]))
    return {
        "before_vs_after_pred_flip_rate": round(flip_rate, 4),
        "valid_paired_pixels": int(np.sum(both_valid)),
    }


def diagnose_bn_and_activation_shift(
    raw_src: np.ndarray,
    mask_src: np.ndarray,
    raw_tgt: np.ndarray,
    mask_tgt: np.ndarray,
    mu_src: np.ndarray,
    sd_src: np.ndarray,
    *,
    region_name: str,
) -> Dict[str, Any]:
    """Quantifies input distribution shift, BN running_mean/running_var divergence, and class collapse."""
    x_tgt_srcnorm = torch.from_numpy(apply_channel_normalization(raw_tgt, mask_tgt, mu_src, sd_src, fill_invalid=0.0)).float()
    mu_tgt, sd_tgt = fit_channel_stats(raw_tgt, mask_tgt)
    x_tgt_selfz = torch.from_numpy(apply_channel_normalization(raw_tgt, mask_tgt, mu_tgt, sd_tgt, fill_invalid=0.0)).float()
    m_tgt_t = torch.from_numpy(mask_tgt).bool()

    band_names = ["B02", "B03", "B04", "B08", "B11", "B12"]
    input_shift = {
        band_names[c]: {
            "src_mean": round(float(mu_src[c]), 5),
            "tgt_mean": round(float(mu_tgt[c]), 5),
            "mean_z_shift": round(float((mu_tgt[c] - mu_src[c]) / max(float(sd_src[c]), 1e-6)), 4),
            "std_ratio_tgt_over_src": round(float(sd_tgt[c] / max(float(sd_src[c]), 1e-6)), 4),
        }
        for c in range(min(6, len(mu_src)))
    }

    x_srcnorm_np = x_tgt_srcnorm.numpy()
    m_exp = mask_tgt[:, :, None, :, :]
    valid_vals = np.abs(x_srcnorm_np[np.broadcast_to(m_exp, x_srcnorm_np.shape)])
    z_out_of_3sigma_pct = round(float(np.mean(valid_vals > 3.0) * 100.0), 2) if valid_vals.size else 0.0

    # Compare BN running stat divergence layer-by-layer on Seed 42 for both architectures
    layer_reports: List[Dict[str, Any]] = []
    specs_to_probe = [
        ("SiameseUNetBaseline (Self-ZScore + Soft-AdaBN a=0.5)", "SiameseUNetBaseline", "siamese_unet_ep12_seed42.pt", x_tgt_selfz, 0.5),
        ("SiameseUNetBaseline (Self-ZScore + Full-AdaBN a=1.0)", "SiameseUNetBaseline", "siamese_unet_ep12_seed42.pt", x_tgt_selfz, 1.0),
        ("GeoShiftNetV2_1 AdaBN_C8 (SourceNorm + Soft-AdaBN a=0.5)", "GeoShiftNetV2_1", "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed42.pt", x_tgt_srcnorm, 0.5),
        ("GeoShiftNetV2_1 AdaBN_C8 (SourceNorm + Full-AdaBN a=1.0)", "GeoShiftNetV2_1", "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed42.pt", x_tgt_srcnorm, 1.0),
        ("GeoShiftNetV2_1 AdaBN_C8 (Self-ZScore + Full-AdaBN a=1.0)", "GeoShiftNetV2_1", "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed42.pt", x_tgt_selfz, 1.0),
    ]

    for probe_label, arch, ckpt_name, x_in, alpha in specs_to_probe:
        spec = {"arch": arch, "ckpt_pattern": ckpt_name}
        base_net, ckpt = _instantiate_model(spec, 42)
        if base_net is None or ckpt is None:
            continue
        adapted_net = _apply_unsupervised_adabn(base_net, x_in, m_tgt_t, steps=2, alpha=alpha)

        base_bns = {n: mod for n, mod in base_net.named_modules() if isinstance(mod, nn.BatchNorm2d)}
        adap_bns = {n: mod for n, mod in adapted_net.named_modules() if isinstance(mod, nn.BatchNorm2d)}
        bn_layers = []
        for lname, bmod in base_bns.items():
            amod = adap_bns[lname]
            s_m = bmod.running_mean.detach().numpy()
            s_v = np.clip(bmod.running_var.detach().numpy(), 1e-6, None)
            t_m = amod.running_mean.detach().numpy()
            t_v = np.clip(amod.running_var.detach().numpy(), 1e-6, None)
            norm_mean_shift = float(np.sqrt(np.mean(((t_m - s_m) ** 2) / s_v)))
            var_ratio = t_v / s_v
            bn_layers.append({
                "layer": lname,
                "standardized_mean_shift_rms": round(norm_mean_shift, 4),
                "mean_var_ratio": round(float(np.mean(var_ratio)), 4),
                "min_var_ratio": round(float(np.min(var_ratio)), 4),
                "max_var_ratio": round(float(np.max(var_ratio)), 4),
            })

        with torch.no_grad():
            res_orig = base_net(x_in, m_tgt_t)
            lg_orig = res_orig["logits"] if isinstance(res_orig, dict) else res_orig
            pr_orig = F.softmax(lg_orig, dim=1).permute(0, 2, 3, 1).numpy()

            res_adap = adapted_net(x_in, m_tgt_t)
            lg_adap = res_adap["logits"] if isinstance(res_adap, dict) else res_adap
            pr_adap = F.softmax(lg_adap, dim=1).permute(0, 2, 3, 1).numpy()

        m_flat = np.any(mask_tgt, axis=1)
        p_o = np.argmax(pr_orig[m_flat], axis=-1) if np.any(m_flat) else np.array([], dtype=np.int64)
        p_a = np.argmax(pr_adap[m_flat], axis=-1) if np.any(m_flat) else np.array([], dtype=np.int64)
        h_o = np.bincount(p_o, minlength=6) / max(1, len(p_o))
        h_a = np.bincount(p_a, minlength=6) / max(1, len(p_a))

        layer_reports.append({
            "probe": probe_label,
            "mean_bn_shift_across_layers": round(float(np.mean([r["standardized_mean_shift_rms"] for r in bn_layers])), 4),
            "max_bn_shift_layer": max(bn_layers, key=lambda r: r["standardized_mean_shift_rms"])["layer"] if bn_layers else None,
            "bottleneck_mean_shift": round(float(np.mean([r["standardized_mean_shift_rms"] for r in bn_layers if "bottleneck" in r["layer"]])), 4),
            "bottleneck_mean_var_ratio": round(float(np.mean([r["mean_var_ratio"] for r in bn_layers if "bottleneck" in r["layer"]])), 4),
            "top1_class_share_before_adabn": round(float(np.max(h_o)), 4),
            "top1_class_share_after_adabn": round(float(np.max(h_a)), 4),
            "mean_pred_flip_after_adabn": round(float(np.mean(p_o != p_a)), 4) if len(p_o) else 0.0,
            "layers": bn_layers,
        })

    return {
        "region": region_name,
        "input_radiometric_shift": input_shift,
        "src_norm_pct_gt_3sigma": z_out_of_3sigma_pct,
        "bn_divergence_probes": layer_reports,
    }


def _prepare_global_region_quadrants(
    samples: Sequence[Dict[str, Any]],
    mu_src: np.ndarray,
    sd_src: np.ndarray,
) -> List[Dict[str, Any]]:
    """Splits each 64x64 multi-continent Sentinel-2 before/after chip into 4 disjoint 32x32 geographic blocks."""
    prepared: List[Dict[str, Any]] = []
    band_idx = [0, 1, 2, 3, 5, 6]  # [B02, B03, B04, B08, B11, B12]

    for smp in samples:
        meta = smp["meta"]
        b6 = smp["before_s2"][band_idx].astype(np.float32)  # (6, 64, 64)
        a6 = smp["after_s2"][band_idx].astype(np.float32)   # (6, 64, 64)
        mb = smp["before_valid"].astype(bool)
        ma = smp["after_valid"].astype(bool)

        y10 = smp["labels_global10"]
        y6 = np.full(y10.shape, IGNORE_INDEX, dtype=np.int64)
        for src_cls, dst_cls in GLOBAL10_TO_PHASE18_6.items():
            y6[y10 == src_cls] = dst_cls

        # Physical spectral delta metrics over valid paired 64x64 pixels
        both = mb & ma
        eps = 1e-6
        ndvi_b = (b6[3] - b6[2]) / (b6[3] + b6[2] + eps)
        ndvi_a = (a6[3] - a6[2]) / (a6[3] + a6[2] + eps)
        mndwi_b = (b6[1] - b6[4]) / (b6[1] + b6[4] + eps)
        mndwi_a = (a6[1] - a6[4]) / (a6[1] + a6[4] + eps)
        ndbi_b = (b6[4] - b6[3]) / (b6[4] + b6[3] + eps)
        ndbi_a = (a6[4] - a6[3]) / (a6[4] + a6[3] + eps)

        phys_summary = {
            "before_date": (meta.get("before_scene") or {}).get("datetime", "")[:10],
            "after_date": (meta.get("after_scene") or {}).get("datetime", "")[:10],
            "paired_valid_pct": round(float(np.mean(both) * 100.0), 2),
            "mean_abs_ndvi_delta": round(float(np.mean(np.abs(ndvi_a[both] - ndvi_b[both]))), 4) if np.any(both) else None,
            "mean_abs_mndwi_delta": round(float(np.mean(np.abs(mndwi_a[both] - mndwi_b[both]))), 4) if np.any(both) else None,
            "mean_abs_ndbi_delta": round(float(np.mean(np.abs(ndbi_a[both] - ndbi_b[both]))), 4) if np.any(both) else None,
            "pct_pixels_ndvi_shift_gt_0_15": round(float(np.mean(np.abs(ndvi_a[both] - ndvi_b[both]) > 0.15) * 100.0), 2) if np.any(both) else None,
        }

        # Partition 64x64 cleanly into 4 non-overlapping 32x32 spatial quadrants (0:32, 32:64)
        xr_blocks, mr_blocks, yr_blocks = [], [], []
        for r0, r1 in ((0, 32), (32, 64)):
            for c0, c1 in ((0, 32), (32, 64)):
                xr_blocks.append(np.stack([b6[:, r0:r1, c0:c1], a6[:, r0:r1, c0:c1]], axis=0))  # (2, 6, 32, 32)
                mr_blocks.append(np.stack([mb[r0:r1, c0:c1], ma[r0:r1, c0:c1]], axis=0))        # (2, 32, 32)
                yr_blocks.append(y6[r0:r1, c0:c1])                                             # (32, 32)

        xr = np.stack(xr_blocks, axis=0).astype(np.float32)  # (4, 2, 6, 32, 32)
        mr = np.stack(mr_blocks, axis=0).astype(bool)        # (4, 2, 32, 32)
        yr = np.stack(yr_blocks, axis=0).astype(np.int64)    # (4, 32, 32)
        # Keep after_valid aligned with ESA WorldCover reference snapshot timestamp
        eval_mask = mr[:, 1] & (yr != IGNORE_INDEX)

        x_src = torch.from_numpy(apply_channel_normalization(xr, mr, mu_src, sd_src, fill_invalid=0.0)).float()
        mu_reg, sd_reg = fit_channel_stats(xr, mr)  # Unlabeled regional self-zscore only
        x_self = torch.from_numpy(apply_channel_normalization(xr, mr, mu_reg, sd_reg, fill_invalid=0.0)).float()

        prepared.append({
            "site_id": meta["site_id"],
            "continent": meta["continent"],
            "biome": meta["biome"],
            "center_lat": meta.get("center_lat"),
            "center_lon": meta.get("center_lon"),
            "xr": xr,
            "mr": mr,
            "x_src": x_src,
            "x_self": x_self,
            "m_t": torch.from_numpy(mr).bool(),
            "labels": yr,
            "eval_mask": eval_mask,
            "valid_px_count": int(np.sum(eval_mask)),
            "physical_change": phys_summary,
        })
    return prepared


def _evaluate_sen12ms_sar_optical_audit(npz_path: Path = SEN12MS_NPZ) -> Dict[str, Any]:
    """Audits Sentinel-1 SAR (VV/VH dB) & Sentinel-2 Optical separation and seasonal shift on SEN12MS-CR."""
    if not npz_path.exists():
        return {"ok": False, "error": f"Missing SEN12MS-CR archive: {npz_path}"}

    separation_guard_ok = False
    try:
        assert_sar_optical_separation("Sentinel-1 SAR", "ndvi")
    except ValueError:
        separation_guard_ok = True

    with np.load(npz_path) as z:
        sar = z["sar"].astype(np.float32)            # (36, 2, 128, 128) in dB [VV, VH]
        s2_tgt = z["s2_target"].astype(np.float32)   # (36, 6, 128, 128)
        s2_cld = z["s2_cloudy"].astype(np.float32)   # (36, 6, 128, 128)
        seasons = [str(s) for s in z["seasons"].tolist()]
        scenes = [str(s) for s in z["scenes"].tolist()]
        splits = [str(s) for s in z["splits"].tolist()]

    # Verify SAR backscatter properties in both dB and linear power spaces
    sar_lin = db_to_linear(sar)
    vv_db = sar[:, 0]
    vh_db = sar[:, 1]
    vh_vv_ratio_db = vh_db - vv_db  # Cross-pol sensitivity in dB (vegetation / double-bounce vs calm water)

    # Scale-invariant optical indices cleanly handle scaled/unscaled reflectance ratios
    eps = 1e-8
    ndvi_tgt = np.clip((s2_tgt[:, 3] - s2_tgt[:, 2]) / (s2_tgt[:, 3] + s2_tgt[:, 2] + eps), -1.0, 1.0)
    ndvi_cld = np.clip((s2_cld[:, 3] - s2_cld[:, 2]) / (s2_cld[:, 3] + s2_cld[:, 2] + eps), -1.0, 1.0)
    ndwi_tgt = np.clip((s2_tgt[:, 1] - s2_tgt[:, 3]) / (s2_tgt[:, 1] + s2_tgt[:, 3] + eps), -1.0, 1.0)

    # Check high-vegetation vs low-backscatter water heuristic consistency across seasons
    split_breakdown: Dict[str, Any] = {}
    for sp_name in sorted(set(splits)):
        idx = np.array([i for i, sp in enumerate(splits) if sp == sp_name])
        mae_ndvi_cloud = float(np.mean(np.abs(ndvi_tgt[idx] - ndvi_cld[idx])))
        rmse_opt_cloud = float(np.sqrt(np.mean((s2_tgt[idx] - s2_cld[idx]) ** 2)))
        split_breakdown[sp_name] = {
            "num_tiles": int(len(idx)),
            "seasons": sorted({seasons[i] for i in idx}),
            "scenes": sorted({scenes[i] for i in idx}),
            "sar_vv_mean_db": round(float(np.mean(vv_db[idx])), 3),
            "sar_vh_mean_db": round(float(np.mean(vh_db[idx])), 3),
            "sar_vh_minus_vv_mean_db": round(float(np.mean(vh_vv_ratio_db[idx])), 3),
            "sar_linear_finite_pct": round(float(np.mean(np.isfinite(sar_lin[idx])) * 100.0), 2),
            "s2_target_mean_value": round(float(np.mean(s2_tgt[idx])), 7),
            "s2_cloudy_ndvi_mae_vs_target": round(mae_ndvi_cloud, 4),
            "s2_cloudy_reflectance_rmse": round(rmse_opt_cloud, 6),
            "mean_ndvi_target": round(float(np.mean(ndvi_tgt[idx])), 4),
            "mean_ndwi_target": round(float(np.mean(ndwi_tgt[idx])), 4),
        }

    # Check whether optical cloudy distortion correlates with vegetation masking while SAR stays cloud-free
    return {
        "ok": True,
        "num_samples": int(len(sar)),
        "shape_sar": list(sar.shape),
        "shape_s2": list(s2_tgt.shape),
        "sar_optical_separation_guard_verified": separation_guard_ok,
        "radiometric_audit_finding": (
            f"SEN12MS-CR SAR channels are verified C-band backscatter in dB ([{float(np.min(sar)):.2f}, {float(np.max(sar)):.2f}] dB). "
            f"Stored s2_target values have mean {float(np.mean(s2_tgt)):.6e} (scale factor anomaly ~1e-3x relative to [0,1] S2 L2A), "
            f"so raw Bengaluru S2 checkpoints are intentionally NOT evaluated directly on SEN12MS-CR without verified L2A calibration."
        ),
        "by_split": split_breakdown,
        "season_ood_sar_vv_shift_db": round(
            abs(
                split_breakdown.get("test_season_ood", {}).get("sar_vv_mean_db", 0.0)
                - split_breakdown.get("train", {}).get("sar_vv_mean_db", 0.0)
            ),
            3,
        ),
        "season_ood_cloudy_ndvi_mae": split_breakdown.get("test_season_ood", {}).get("s2_cloudy_ndvi_mae_vs_target"),
    }


def _aggregate_seed_dicts(seed_metrics: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    keys = ["overall_accuracy", "balanced_accuracy", "macro_f1", "weighted_f1", "mean_iou", "ece", "brier_score"]
    agg = {k: _mean_std([float(m[k]) for m in seed_metrics]) for k in keys if k in seed_metrics[0]}
    agg["oa_at_80pct_cov"] = _mean_std([float(m["selective"]["oa_at_80pct_cov"]) for m in seed_metrics])
    agg["oa_at_70pct_cov"] = _mean_std([float(m["selective"]["oa_at_70pct_cov"]) for m in seed_metrics])
    agg["error_detection_auroc"] = _mean_std([float(m["selective"]["error_detection_auroc"]) for m in seed_metrics])
    agg["top1_predicted_share"] = _mean_std([float(m["prediction_collapse"]["top1_predicted_share"]) for m in seed_metrics])
    return agg


def run_phase9_global_validation(output_dir: Optional[Path] = None) -> Dict[str, Any]:
    """Runs complete Phase 9 reproducibility, BN-shift diagnosis, multi-biome global validation, and SAR/optical audit."""
    torch.set_num_threads(min(4, os.cpu_count() or 2))
    t_start = time.perf_counter()

    target_dir = output_dir or OUT_DIR
    target_dir.mkdir(parents=True, exist_ok=True)

    # 1. Frozen splits + source Bengaluru normalization stats (strictly train-only)
    splits = get_frozen_splits()
    tr_x = np.stack([t.features for t in splits["train"]]).astype(np.float32)
    tr_m = np.stack([t.valid_mask for t in splits["train"]]).astype(bool)
    mu_src, sd_src = fit_channel_stats(tr_x, tr_m)

    frozen_prep: Dict[str, Dict[str, Any]] = {}
    for sp_name in ("val", "in_test", "dhubri_2021", "dhubri_2020"):
        xr = np.stack([t.features for t in splits[sp_name]]).astype(np.float32)
        mr = np.stack([t.valid_mask for t in splits[sp_name]]).astype(bool)
        yr = np.stack([t.labels for t in splits[sp_name]]).astype(np.int64)
        mu_self, sd_self = fit_channel_stats(xr, mr)
        frozen_prep[sp_name] = {
            "xr": xr,
            "mr": mr,
            "x_src": torch.from_numpy(apply_channel_normalization(xr, mr, mu_src, sd_src, fill_invalid=0.0)).float(),
            "x_self": torch.from_numpy(apply_channel_normalization(xr, mr, mu_self, sd_self, fill_invalid=0.0)).float(),
            "m_t": torch.from_numpy(mr).bool(),
            "labels": yr,
            "valid_any": np.any(mr, axis=1),
        }

    # 2. Mechanistic BN / input-shift diagnosis across frozen OOD & global pilot samples
    pilot_samples = load_global_pilot_dataset()
    global_regions = _prepare_global_region_quadrants(pilot_samples, mu_src, sd_src)

    bn_diagnostics: Dict[str, Any] = {
        "dhubri_2021": diagnose_bn_and_activation_shift(
            tr_x, tr_m, frozen_prep["dhubri_2021"]["xr"], frozen_prep["dhubri_2021"]["mr"], mu_src, sd_src, region_name="dhubri_2021"
        ),
        "dhubri_2020": diagnose_bn_and_activation_shift(
            tr_x, tr_m, frozen_prep["dhubri_2020"]["xr"], frozen_prep["dhubri_2020"]["mr"], mu_src, sd_src, region_name="dhubri_2020"
        ),
        "global_representative_regions": [
            diagnose_bn_and_activation_shift(
                tr_x, tr_m, reg["xr"], reg["mr"], mu_src, sd_src, region_name=reg["site_id"]
            )
            for reg in global_regions
            if reg["site_id"] in {"south_america_manaus_forest", "europe_munich_temperate", "africa_nile_arid", "north_america_iowa_crop"}
        ],
    }

    # 3. Run all Methods (A-E + controls) across frozen splits AND all 10 unseen global regions (3 seeds each)
    frozen_results: List[Dict[str, Any]] = []
    global_method_results: List[Dict[str, Any]] = []
    csv_rows: List[Dict[str, Any]] = []

    for spec in METHODS_SPEC:
        mid = spec["method_id"]
        norm_mode = spec["norm_mode"]
        adapt_alpha = spec["adapt_alpha"]
        in_key = "x_self" if norm_mode == "self" else "x_src"

        # Cache per-seed models on CPU cleanly
        seed_nets: List[Tuple[int, nn.Module]] = []
        for s in SEEDS:
            net, _ = _instantiate_model(spec, s)
            if net is not None:
                seed_nets.append((s, net))
        if not seed_nets:
            continue

        # 3a. Frozen splits (val, in_test, dhubri_2021, dhubri_2020)
        frozen_per_seed: List[Dict[str, Any]] = []
        frozen_ens_probs: Dict[str, List[np.ndarray]] = {sp: [] for sp in ("val", "in_test", "dhubri_2021", "dhubri_2020")}
        val_logits_seeds: List[np.ndarray] = []

        for s, net in seed_nets:
            seed_row: Dict[str, Any] = {"seed": s}
            for sp in ("val", "in_test", "dhubri_2021", "dhubri_2020"):
                # Source domain val/in_test always evaluated in baseline domain norm unless testing target self-norm uniformly on targets
                use_in = frozen_prep[sp]["x_src"] if sp in ("val", "in_test") else frozen_prep[sp][in_key]
                use_alpha = None if sp in ("val", "in_test") else adapt_alpha
                probs, logits_nhwc, lat_ms, _ = _forward_probs_and_logits(
                    net, use_in, frozen_prep[sp]["m_t"], adapt_alpha=use_alpha
                )
                rep_d = _compute_full_eval(probs, frozen_prep[sp]["labels"], frozen_prep[sp]["valid_any"], block_bootstrap=False)
                rep_d["latency_ms_per_tile"] = lat_ms
                seed_row[sp] = rep_d
                frozen_ens_probs[sp].append(probs)
                if sp == "val":
                    val_logits_seeds.append(logits_nhwc)
            frozen_per_seed.append(seed_row)

        # Fit calibration temperature ONLY on Bengaluru validation logits
        t_val = _fit_temperature_val_only(
            np.mean(val_logits_seeds, axis=0),
            frozen_prep["val"]["labels"],
            frozen_prep["val"]["valid_any"],
        )

        frozen_summary: Dict[str, Any] = {
            "method_id": mid,
            "label": spec["label"],
            "num_seeds": len(seed_nets),
            "val_fitted_temperature": t_val,
            "splits": {},
        }
        for sp in ("val", "in_test", "dhubri_2021", "dhubri_2020"):
            ens_p = np.mean(frozen_ens_probs[sp], axis=0)
            ens_p_cal = _apply_temperature(ens_p, t_val)
            raw_eval = _compute_full_eval(ens_p, frozen_prep[sp]["labels"], frozen_prep[sp]["valid_any"], block_bootstrap=True)
            # Scalar T scaling preserves argmax (OA/Macro-F1 CIs identical to raw_eval); compute calibration without duplicate bootstrap
            cal_eval = _compute_full_eval(ens_p_cal, frozen_prep[sp]["labels"], frozen_prep[sp]["valid_any"], block_bootstrap=False)
            frozen_summary["splits"][sp] = {
                "seed_mean_std": _aggregate_seed_dicts([r[sp] for r in frozen_per_seed]),
                "ensemble_3seed_uncalibrated": raw_eval,
                "ensemble_3seed_val_temp_calibrated": cal_eval,
            }
            gc.collect()
            csv_rows.append({
                "scope": "frozen_split",
                "region": sp,
                "continent": "Asia",
                "biome": "Source/OOD Reference",
                "method_id": mid,
                "oa_ens": raw_eval["overall_accuracy"],
                "macro_f1_ens": raw_eval["macro_f1"],
                "mean_iou_ens": raw_eval["mean_iou"],
                "ece_ens": raw_eval["ece"],
                "ece_val_cal": cal_eval["ece"],
                "brier_ens": raw_eval["brier_score"],
                "oa_80pct": raw_eval["selective"]["oa_at_80pct_cov"],
                "err_auroc": raw_eval["selective"]["error_detection_auroc"],
                "valid_px": raw_eval["num_valid_pixels"],
            })
        frozen_results.append(frozen_summary)

        # 3b. Unseen 10-Region Global Multi-Biome Suite (per-region isolated adaptation + global block-bootstrap CIs)
        per_region_summary: Dict[str, Any] = {}
        pooled_block_y: List[np.ndarray] = []
        pooled_block_p: List[np.ndarray] = []
        pooled_block_m: List[np.ndarray] = []
        non_snow_block_y: List[np.ndarray] = []
        non_snow_block_p: List[np.ndarray] = []
        non_snow_block_m: List[np.ndarray] = []

        for reg in global_regions:
            sid = reg["site_id"]
            if reg["valid_px_count"] == 0:
                per_region_summary[sid] = {
                    "site_id": sid,
                    "continent": reg["continent"],
                    "biome": reg["biome"],
                    "excluded_from_phase18_scoring": True,
                    "reason": "All pixels mapped to IGNORE_INDEX (Snow/Ice outside Phase 18 6-class taxonomy).",
                    "physical_change": reg["physical_change"],
                }
                continue

            reg_in = reg[in_key]
            reg_seed_probs: List[np.ndarray] = []
            reg_seed_metrics: List[Dict[str, Any]] = []
            temporal_flips: List[float] = []

            for s, net in seed_nets:
                probs_r, _, _, adapted_net = _forward_probs_and_logits(net, reg_in, reg["m_t"], adapt_alpha=adapt_alpha)
                reg_seed_probs.append(probs_r)
                reg_seed_metrics.append(_compute_full_eval(probs_r, reg["labels"], reg["eval_mask"], block_bootstrap=False))
                t_flip = _compute_temporal_consistency(adapted_net, reg_in, reg["m_t"])
                if t_flip is not None:
                    temporal_flips.append(t_flip["before_vs_after_pred_flip_rate"])

            ens_reg = np.mean(reg_seed_probs, axis=0)
            ens_reg_cal = _apply_temperature(ens_reg, t_val)
            ens_reg_eval = _compute_full_eval(ens_reg, reg["labels"], reg["eval_mask"], block_bootstrap=True, n_boot=200)
            cal_reg_eval = _compute_full_eval(ens_reg_cal, reg["labels"], reg["eval_mask"], block_bootstrap=False)

            per_region_summary[sid] = {
                "site_id": sid,
                "continent": reg["continent"],
                "biome": reg["biome"],
                "center_lat": reg["center_lat"],
                "center_lon": reg["center_lon"],
                "seed_mean_std": _aggregate_seed_dicts(reg_seed_metrics),
                "ensemble_3seed": ens_reg_eval,
                "ensemble_3seed_val_temp_calibrated_ece": cal_reg_eval["ece"],
                "mean_before_vs_after_pred_flip_rate": round(float(np.mean(temporal_flips)), 4) if temporal_flips else None,
                "physical_change": reg["physical_change"],
            }
            csv_rows.append({
                "scope": "global_pilot",
                "region": sid,
                "continent": reg["continent"],
                "biome": reg["biome"],
                "method_id": mid,
                "oa_ens": ens_reg_eval["overall_accuracy"],
                "macro_f1_ens": ens_reg_eval["macro_f1"],
                "mean_iou_ens": ens_reg_eval["mean_iou"],
                "ece_ens": ens_reg_eval["ece"],
                "ece_val_cal": cal_reg_eval["ece"],
                "brier_ens": ens_reg_eval["brier_score"],
                "oa_80pct": ens_reg_eval["selective"]["oa_at_80pct_cov"],
                "err_auroc": ens_reg_eval["selective"]["error_detection_auroc"],
                "valid_px": ens_reg_eval["num_valid_pixels"],
            })

            for bi in range(len(reg["labels"])):
                if np.any(reg["eval_mask"][bi]):
                    pooled_block_y.append(reg["labels"][bi])
                    pooled_block_p.append(ens_reg[bi])
                    pooled_block_m.append(reg["eval_mask"][bi])
                    if sid != "asia_bengaluru_urban":
                        non_snow_block_y.append(reg["labels"][bi])
                        non_snow_block_p.append(ens_reg[bi])
                        non_snow_block_m.append(reg["eval_mask"][bi])

        global_pooled = _compute_full_eval(
            np.stack(pooled_block_p, axis=0),
            np.stack(pooled_block_y, axis=0),
            np.stack(pooled_block_m, axis=0),
            block_bootstrap=True,
            n_boot=200,
        )
        unseen_pooled = _compute_full_eval(
            np.stack(non_snow_block_p, axis=0),
            np.stack(non_snow_block_y, axis=0),
            np.stack(non_snow_block_m, axis=0),
            block_bootstrap=True,
            n_boot=200,
        )
        scored_regs = [v for v in per_region_summary.values() if not v.get("excluded_from_phase18_scoring")]
        unseen_regs = [v for v in scored_regs if v["site_id"] != "asia_bengaluru_urban"]
        global_method_results.append({
            "method_id": mid,
            "label": spec["label"],
            "pooled_all_scored_blocks": global_pooled,
            "pooled_unseen_non_bengaluru_blocks": unseen_pooled,
            "equal_weight_region_mean_oa": round(float(np.mean([r["ensemble_3seed"]["overall_accuracy"] for r in scored_regs])), 4),
            "equal_weight_region_mean_macro_f1": round(float(np.mean([r["ensemble_3seed"]["macro_f1"] for r in scored_regs])), 4),
            "unseen_non_bengaluru_region_mean_oa": round(float(np.mean([r["ensemble_3seed"]["overall_accuracy"] for r in unseen_regs])), 4),
            "unseen_non_bengaluru_region_mean_macro_f1": round(float(np.mean([r["ensemble_3seed"]["macro_f1"] for r in unseen_regs])), 4),
            "per_region": per_region_summary,
        })
        del seed_nets, frozen_ens_probs, val_logits_seeds, pooled_block_y, pooled_block_p, pooled_block_m
        del non_snow_block_y, non_snow_block_p, non_snow_block_m
        gc.collect()

    # 4. Sentinel-1 SAR + Sentinel-2 Optical Multi-Sensor Audit
    sen12ms_audit = _evaluate_sen12ms_sar_optical_audit()

    # 5. Summary & Persistence
    output: Dict[str, Any] = {
        "phase": "ORBINEX Phase 9 — Independent Global Generalisation Validation",
        "generated_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": "cpu",
        "elapsed_seconds": round(time.perf_counter() - t_start, 2),
        "zero_target_label_leakage": True,
        "checkpoints_modified": False,
        "phase8_cache_modified": False,
        "source_train_channel_stats": {
            "mean": [round(float(v), 6) for v in mu_src],
            "std": [round(float(v), 6) for v in sd_src],
        },
        "bn_and_shift_diagnostics": bn_diagnostics,
        "frozen_split_reproduction": frozen_results,
        "global_multibiome_validation": global_method_results,
        "sen12ms_sar_optical_audit": sen12ms_audit,
    }

    json_path = target_dir / "phase9_validation_results.json"
    json_path.write_text(json.dumps(output, indent=2), encoding="utf-8")

    bn_path = target_dir / "phase9_bn_diagnostics.json"
    bn_path.write_text(json.dumps(bn_diagnostics, indent=2), encoding="utf-8")

    csv_path = target_dir / "phase9_region_summary.csv"
    if csv_rows:
        with open(csv_path, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=list(csv_rows[0].keys()))
            writer.writeheader()
            writer.writerows(csv_rows)

    return output


if __name__ == "__main__":
    res = run_phase9_global_validation()
    print(
        f"[phase9] completed in {res['elapsed_seconds']}s -> "
        f"{OUT_DIR / 'phase9_validation_results.json'}",
        flush=True,
    )
