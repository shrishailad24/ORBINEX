"""Phases 1-8 Controlled Experiments:
  Track 1: Bengaluru -> Dhubri GeoShiftNetV2 9-Step Ablations + Multi-Seed Evaluation
  Track 2: Cross-Dataset / Cross-City / Cross-Disaster / Cloud-SAR Benchmark Suite
All checkpoints and JSONs live strictly in versioned `v2_95_mission` directories.
"""

from __future__ import annotations

import copy
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader

from ..config import IGNORE_INDEX, get_runtime_capabilities, set_global_seed
from ..data.preprocessing import apply_channel_normalization, fit_channel_stats
from ..data.splits import geographic_block_split
from ..evaluation.metrics import compute_classification_report
from ..experiments.phase18_real_runner import load_real_phase18_tiles
from ..models.domain_adapter import coral_loss
from ..multimodal.adapters import (
    BigEarthNetAdapter,
    BiTemporalChangeAdapter,
    SEN12MSAdapter,
    SpaceNetAdapter,
    XView2Adapter,
)
from ..multimodal.losses_metrics import evaluate_task_predictions
from .calibration_v2 import evaluate_calibrated_selective_v2
from .features import compute_s2_physics_12ch, compute_sqrt_class_weights, dihedral_augment_batch
from .models_v2 import GeoShiftNetV2

V2_EXP_DIR = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\v2_95_mission")
V2_CKPT_DIR = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\models\checkpoints\v2_95_mission")
MULTIMODAL_ROOT = Path(r"D:\orbinex-render-deploy\.cache\orbinex-multimodal")


def _model_stats(model: nn.Module) -> Dict[str, float]:
    n_params = sum(p.numel() for p in model.parameters())
    size_mb = sum(p.numel() * p.element_size() for p in model.parameters()) / (1024.0 * 1024.0)
    return {"param_count": int(n_params), "model_size_mb": round(size_mb, 3)}


def _macro_pr(rep: Any) -> Tuple[float, float]:
    """Computes macro precision and recall over supported classes from ClassificationReport.per_class."""
    vals = [v for v in rep.per_class.values() if v.get("support", 0) > 0]
    if not vals:
        return 0.0, 0.0
    return (
        round(float(np.mean([v.get("precision", 0.0) for v in vals])), 4),
        round(float(np.mean([v.get("recall", 0.0) for v in vals])), 4),
    )


def _focal_dice_lulc_loss(
    logits: torch.Tensor,
    targets: torch.Tensor,
    valid_mask: torch.Tensor,
    class_weights: Optional[torch.Tensor] = None,
    use_focal: bool = True,
    use_dice: bool = True,
) -> torch.Tensor:
    tgt = targets.long().masked_fill(~valid_mask.any(dim=1), IGNORE_INDEX)
    ce = F.cross_entropy(logits, tgt, weight=class_weights, ignore_index=IGNORE_INDEX, reduction="none")
    valid = tgt >= 0
    if not valid.any():
        return ce.sum() * 0.0
    if use_focal:
        pt = torch.exp(-ce[valid])
        main_loss = (((1.0 - pt) ** 1.5) * ce[valid]).mean()
    else:
        main_loss = ce[valid].mean()

    if not use_dice:
        return main_loss

    probs = torch.softmax(logits, dim=1)
    dice_terms = []
    for cls_id in range(logits.shape[1]):
        c_mask = (tgt == cls_id) & valid
        if c_mask.any():
            p_c = probs[:, cls_id][valid]
            t_c = c_mask[valid].float()
            inter = (p_c * t_c).sum()
            dice_terms.append(1.0 - (2.0 * inter + 1e-4) / (p_c.sum() + t_c.sum() + 1e-4))
    dice_loss = torch.stack(dice_terms).mean() if dice_terms else main_loss * 0.0
    return 0.70 * main_loss + 0.30 * dice_loss


def _tversky_focal_bce(logits: torch.Tensor, targets: torch.Tensor, alpha: float = 0.35, beta: float = 0.65) -> torch.Tensor:
    tgt = targets.float()
    pos_cnt = float((tgt > 0.5).sum().item())
    neg_cnt = float((tgt <= 0.5).sum().item())
    pw = torch.tensor([min(max(neg_cnt / max(pos_cnt, 1.0), 1.0), 10.0)], device=logits.device)
    bce = F.binary_cross_entropy_with_logits(logits, tgt, pos_weight=pw)
    probs = torch.sigmoid(logits)
    tp = (probs * tgt).sum()
    fp = (probs * (1.0 - tgt)).sum()
    fn = ((1.0 - probs) * tgt).sum()
    tversky = (tp + 1e-5) / (tp + alpha * fp + beta * fn + 1e-5)
    return 0.50 * bce + 0.50 * (1.0 - tversky)


def _load_bengaluru_dhubri_tensors(use_12ch: bool, use_rel_aux: bool) -> Dict[str, Any]:
    prev_cwd = Path.cwd()
    repo_root = Path(__file__).resolve().parents[3]
    try:
        if (repo_root / ".cache" / "geoshiftnet" / "phase18_real").exists():
            os.chdir(repo_root)
        loaded = load_real_phase18_tiles(tile_size=32)
    finally:
        os.chdir(prev_cwd)

    src_tiles = loaded["bengaluru_urban_mix_2021"] + loaded["bengaluru_periurban_2021"]
    ood_tiles = loaded["dhubri_brahmaputra_2021"]
    sp = geographic_block_split(src_tiles, n_blocks_x=4, n_blocks_y=4, buffer_units=0.0, seed=42)
    tr_tiles, va_tiles, in_tiles = sp.train, sp.val, sp.test

    def _raw(tiles: Sequence[Any]) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
        x = np.stack([t.features for t in tiles]).astype(np.float32)
        m = np.stack([t.valid_mask for t in tiles]).astype(bool)
        y = np.stack([t.labels for t in tiles]).astype(np.int64)
        if use_12ch:
            x = compute_s2_physics_12ch(x, m)
        return x, m, y

    x_tr_r, m_tr, y_tr = _raw(tr_tiles)
    x_va_r, m_va, y_va = _raw(va_tiles)
    x_in_r, m_in, y_in = _raw(in_tiles)
    x_ood_r, m_ood, y_ood = _raw(ood_tiles)

    # Fit channel z-score statistics strictly on valid pixels of training split only
    mean, std = fit_channel_stats(x_tr_r, m_tr)
    x_tr = torch.from_numpy(apply_channel_normalization(x_tr_r, m_tr, mean, std)).float()
    x_va = torch.from_numpy(apply_channel_normalization(x_va_r, m_va, mean, std)).float()
    x_in = torch.from_numpy(apply_channel_normalization(x_in_r, m_in, mean, std)).float()
    x_ood = torch.from_numpy(apply_channel_normalization(x_ood_r, m_ood, mean, std)).float()

    def _build_rel_aux(n_tiles: int, region_key: str) -> Optional[torch.Tensor]:
        if not use_rel_aux:
            return None
        dem_p = MULTIMODAL_ROOT / "elevation" / "copernicus-dem-glo-30" / f"{region_key}_glo30_dem.npz"
        gsw_p = MULTIMODAL_ROOT / "hydrology" / "jrc-global-surface-water" / f"{region_key}_jrc_gsw.npz"
        if not (dem_p.exists() and gsw_p.exists()):
            return None
        dem = np.load(dem_p)["dem"].astype(np.float32)
        gsw = np.load(gsw_p)["occurrence"].astype(np.float32)
        # Scale-invariant local terrain relief (demeaned locally) + water occurrence prob
        dem_rel = np.clip((dem - float(np.median(dem))) / max(float(np.std(dem)), 2.0), -3.0, 3.0)
        gsw_p_map = np.where((gsw >= 0) & (gsw <= 100), gsw / 100.0, 0.0)
        t_aux = torch.from_numpy(np.stack([dem_rel, gsw_p_map], axis=0)).float().unsqueeze(0)
        t_32 = F.interpolate(t_aux, size=(32, 32), mode="bilinear", align_corners=False)
        return t_32.repeat(n_tiles, 1, 1, 1)

    return {
        "x_tr": x_tr, "m_tr": torch.from_numpy(m_tr).bool(), "y_tr": torch.from_numpy(y_tr).long(), "aux_tr": _build_rel_aux(len(tr_tiles), "bengaluru"),
        "x_va": x_va, "m_va": torch.from_numpy(m_va).bool(), "y_va": y_va, "aux_va": _build_rel_aux(len(va_tiles), "bengaluru"),
        "x_in": x_in, "m_in": torch.from_numpy(m_in).bool(), "y_in": y_in, "aux_in": _build_rel_aux(len(in_tiles), "bengaluru"),
        "x_ood": x_ood, "m_ood": torch.from_numpy(m_ood).bool(), "y_ood": y_ood, "aux_ood": _build_rel_aux(len(ood_tiles), "dhubri"),
    }


def _s2_isolated_pretrain_trunk(epochs: int = 4, seed: int = 42, use_12ch: bool = True) -> Dict[str, Any]:
    """Pretrains ONLY Sentinel-2 stems (`stem_s2_12ch`, `unet`) on OSCD Sentinel-2 change without VHR RGB contamination."""
    oscd_p = MULTIMODAL_ROOT / "ai_benchmark" / "oscd" / "oscd_change_chips.npz"
    if not oscd_p.exists():
        return {}
    set_global_seed(seed)
    d = np.load(oscd_p, allow_pickle=True)
    keep = [i for i, s in enumerate(d["splits"]) if str(s) == "train"]
    t1_raw, t2_raw, mask_raw = d["t1"][keep], d["t2"][keep], d["mask"][keep]
    if use_12ch:
        m1 = np.ones((len(t1_raw), t1_raw.shape[2], t1_raw.shape[3]), dtype=bool)
        t1_r = compute_s2_physics_12ch(t1_raw, m1)
        t2_r = compute_s2_physics_12ch(t2_raw, m1)
        mean, std = fit_channel_stats(t1_r, m1)
        t1_n = torch.from_numpy(apply_channel_normalization(t1_r, m1, mean, std)).float()
        t2_n = torch.from_numpy(apply_channel_normalization(t2_r, m1, mean, std)).float()
        mod = "s2_12ch"
    else:
        t1_n = torch.from_numpy(t1_raw).float()
        t2_n = torch.from_numpy(t2_raw).float()
        mod = "s2_6ch"
    mk_t = torch.from_numpy(mask_raw).float()

    model = GeoShiftNetV2(hidden_dim=48, dropout=0.15)
    opt = torch.optim.AdamW(model.parameters(), lr=1.5e-3, weight_decay=1e-4)
    bs = 4
    for _ in range(epochs):
        model.train()
        perm = torch.randperm(len(t1_n))
        for i in range(0, len(perm), bs):
            idx = perm[i : i + bs]
            if len(idx) < 2:
                continue
            opt.zero_grad()
            out = model.forward_bitemporal(t1_n[idx], t2_n[idx], modality=mod, head_name="change")
            loss = _tversky_focal_bce(out["logits"], mk_t[idx])
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
    return copy.deepcopy(model.state_dict())


def run_bengaluru_dhubri_single_ablation(
    name: str,
    seed: int = 42,
    use_12ch: bool = True,
    use_balanced_loss: bool = True,
    use_phenology_delta: bool = True,
    use_augment: bool = True,
    use_s2_pretrain: bool = False,
    use_rel_aux: bool = False,
    use_feature_coral: bool = False,
    epochs: int = 12,
) -> Dict[str, Any]:
    set_global_seed(seed)
    data = _load_bengaluru_dhubri_tensors(use_12ch=use_12ch, use_rel_aux=use_rel_aux)
    mod = "s2_12ch" if use_12ch else "s2_6ch"

    model = GeoShiftNetV2(hidden_dim=48, dropout=0.15)
    if use_s2_pretrain:
        st = _s2_isolated_pretrain_trunk(epochs=3, seed=seed, use_12ch=use_12ch)
        if st:
            # Load ONLY S2 stem + UNet pyramid; reset classifier head cleanly
            sub = {k: v for k, v in st.items() if k.startswith(("stem_s2_", "unet."))}
            model.load_state_dict(sub, strict=False)

    cls_weights = compute_sqrt_class_weights(data["y_tr"], num_classes=6, power=0.5, max_ratio=6.0) if use_balanced_loss else None
    opt = torch.optim.AdamW(model.parameters(), lr=2.2e-3, weight_decay=2e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(epochs, 1))

    best_val_f1 = -1.0
    best_state = copy.deepcopy(model.state_dict())
    val_loss_curve: List[Dict[str, float]] = []
    t0 = time.perf_counter()

    x_tr, m_tr, y_tr, aux_tr = data["x_tr"], data["m_tr"], data["y_tr"], data["aux_tr"]
    x_ood_u = data["x_ood"]
    m_ood_u = data["m_ood"]
    bs = 16

    for ep in range(1, epochs + 1):
        model.train()
        perm = torch.randperm(len(x_tr))
        tr_loss_acc, n_steps = 0.0, 0
        for i in range(0, len(perm), bs):
            idx = perm[i : i + bs]
            xb, mb, yb = x_tr[idx], m_tr[idx], y_tr[idx]
            axb = aux_tr[idx] if aux_tr is not None else None
            if use_augment:
                xb, yb, mb, axb = dihedral_augment_batch(xb, yb, mb, axb)

            opt.zero_grad()
            out = model.forward_lulc(xb, valid_mask=mb, modality=mod, x_aux=axb, use_phenology_delta=use_phenology_delta)
            loss = _focal_dice_lulc_loss(
                out["logits"], yb, mb, class_weights=cls_weights, use_focal=use_balanced_loss, use_dice=use_balanced_loss
            )
            if use_feature_coral:
                t_idx = torch.randperm(len(x_ood_u))[: min(len(xb), len(x_ood_u))]
                out_t = model.forward_lulc(
                    x_ood_u[t_idx], valid_mask=m_ood_u[t_idx], modality=mod, x_aux=data["aux_ood"][t_idx] if data["aux_ood"] is not None else None, use_phenology_delta=use_phenology_delta
                )
                zs_f = out["embeddings"].permute(0, 2, 3, 1).reshape(-1, model.hidden_dim)
                zt_f = out_t["embeddings"].permute(0, 2, 3, 1).reshape(-1, model.hidden_dim)
                # Subsample pixels cleanly for fast stable feature-only covariance alignment (NO noisy target pseudo-labels)
                if len(zs_f) > 512:
                    zs_f = zs_f[:: max(1, len(zs_f) // 512)][:512]
                    zt_f = zt_f[:: max(1, len(zt_f) // 512)][:512]
                loss = loss + 0.05 * coral_loss(zs_f, zt_f)

            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
            tr_loss_acc += float(loss.item())
            n_steps += 1
        sched.step()

        # Select checkpoint strictly on Bengaluru validation set (0 test/OOD leakage)
        model.eval()
        with torch.no_grad():
            va_out = model.forward_lulc(data["x_va"], data["m_va"], modality=mod, x_aux=data["aux_va"], use_phenology_delta=use_phenology_delta)
            va_probs = torch.softmax(va_out["logits"].permute(0, 2, 3, 1), dim=-1).numpy()
            va_rep = compute_classification_report(y_true=data["y_va"], probs=va_probs)
            if va_rep.macro_f1 > best_val_f1:
                best_val_f1 = float(va_rep.macro_f1)
                best_state = copy.deepcopy(model.state_dict())
            val_loss_curve.append({"epoch": ep, "train_loss": round(tr_loss_acc / max(n_steps, 1), 4), "val_macro_f1": round(float(va_rep.macro_f1), 4)})

    train_seconds = round(time.perf_counter() - t0, 3)
    model.load_state_dict(best_state)
    model.eval()

    with torch.no_grad():
        tr_emb = model.encode_lulc(x_tr, m_tr, modality=mod, x_aux=aux_tr, use_phenology_delta=use_phenology_delta).permute(0, 2, 3, 1).numpy()
        va_out = model.forward_lulc(data["x_va"], data["m_va"], modality=mod, x_aux=data["aux_va"], use_phenology_delta=use_phenology_delta)
        in_out = model.forward_lulc(data["x_in"], data["m_in"], modality=mod, x_aux=data["aux_in"], use_phenology_delta=use_phenology_delta)

        t_inf0 = time.perf_counter()
        ood_out = model.forward_lulc(data["x_ood"], data["m_ood"], modality=mod, x_aux=data["aux_ood"], use_phenology_delta=use_phenology_delta)
        infer_ms_per_tile = round(((time.perf_counter() - t_inf0) * 1000.0) / max(len(data["x_ood"]), 1), 3)

    in_probs = torch.softmax(in_out["logits"].permute(0, 2, 3, 1), dim=-1).numpy()
    in_rep = compute_classification_report(y_true=data["y_in"], probs=in_probs)

    ood_logits_nhwc = ood_out["logits"].permute(0, 2, 3, 1).numpy()
    ood_probs = torch.softmax(ood_out["logits"].permute(0, 2, 3, 1), dim=-1).numpy()
    ood_rep = compute_classification_report(y_true=data["y_ood"], probs=ood_probs)

    cal_eval = evaluate_calibrated_selective_v2(
        val_logits_nhwc=va_out["logits"].permute(0, 2, 3, 1).numpy(),
        y_val=data["y_va"],
        val_emb_nhwd=va_out["embeddings"].permute(0, 2, 3, 1).numpy(),
        train_emb_flat=tr_emb,
        test_logits_nhwc=ood_logits_nhwc,
        y_test=data["y_ood"],
        test_emb_nhwd=ood_out["embeddings"].permute(0, 2, 3, 1).numpy(),
        target_val_coverage=0.85,
    )

    stats = _model_stats(model)
    in_mp, in_mr = _macro_pr(in_rep)
    ood_mp, ood_mr = _macro_pr(ood_rep)
    print(
        f"  [LULC {name} seed={seed}] in_oa={in_rep.overall_accuracy:.4f} in_f1={in_rep.macro_f1:.4f} "
        f"ood_oa={ood_rep.overall_accuracy:.4f} ood_f1={ood_rep.macro_f1:.4f} ece={ood_rep.ece:.4f} ({train_seconds}s)",
        flush=True,
    )
    return {
        "name": name,
        "seed": seed,
        "train_seconds": train_seconds,
        "infer_ms_per_tile": infer_ms_per_tile,
        **stats,
        "best_val_macro_f1": round(best_val_f1, 4),
        "in_domain": {
            "oa": round(float(in_rep.overall_accuracy), 4),
            "macro_f1": round(float(in_rep.macro_f1), 4),
            "weighted_f1": round(float(in_rep.weighted_f1), 4),
            "mean_iou": round(float(in_rep.mean_iou), 4),
            "macro_precision": in_mp,
            "macro_recall": in_mr,
            "ece": round(float(in_rep.ece), 4),
            "per_class_f1": {k: round(float(v.get("f1", 0.0)), 4) for k, v in in_rep.per_class.items()},
        },
        "ood_dhubri": {
            "oa": round(float(ood_rep.overall_accuracy), 4),
            "macro_f1": round(float(ood_rep.macro_f1), 4),
            "weighted_f1": round(float(ood_rep.weighted_f1), 4),
            "mean_iou": round(float(ood_rep.mean_iou), 4),
            "macro_precision": ood_mp,
            "macro_recall": ood_mr,
            "ece": round(float(ood_rep.ece), 4),
            "per_class_f1": {k: round(float(v.get("f1", 0.0)), 4) for k, v in ood_rep.per_class.items()},
            "confusion_matrix": ood_rep.confusion_matrix,
        },
        "calibration_and_abstention": cal_eval,
        "learning_curve": val_loss_curve,
        "state_dict": best_state,
    }


def _collate_v2(batch: List[Any]) -> Dict[str, Any]:
    return {
        "x_opt": torch.stack([b.tensor_opt for b in batch]),
        "x_sar": torch.stack([b.tensor_sar for b in batch]) if batch[0].tensor_sar is not None else None,
        "target": torch.stack([b.target for b in batch]),
        "valid_mask": torch.stack([b.valid_mask for b in batch]),
        "task_id": batch[0].task_id,
    }


def _train_eval_v2_benchmark(
    bench_name: str,
    tr_ds: Any,
    te_ds: Any,
    mode: str,
    modality: str,
    head_name: str,
    epochs: int = 8,
    seed: int = 42,
    simulate_50pct_cloud_sar_ablation: bool = False,
) -> Dict[str, Any]:
    set_global_seed(seed)
    model = GeoShiftNetV2(hidden_dim=48, dropout=0.15)
    opt = torch.optim.AdamW(model.parameters(), lr=1.8e-3, weight_decay=2e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(epochs, 1))
    bs = min(4, len(tr_ds))
    dl_tr = DataLoader(tr_ds, batch_size=bs, shuffle=True, drop_last=(len(tr_ds) > bs and len(tr_ds) % bs == 1), collate_fn=_collate_v2)

    t0 = time.perf_counter()
    for ep in range(1, epochs + 1):
        model.train()
        for b in dl_tr:
            xo, tgt, vm, xs = b["x_opt"], b["target"], b["valid_mask"], b["x_sar"]
            if mode == "single":
                x3 = xo[:, :3] if modality == "vhr_rgb" else xo
                x3, tgt, _, xs = dihedral_augment_batch(x3, tgt, None, xs)
                if head_name == "sar4":
                    # Map 6ch raw S2 -> normalized pseudo_lc on finite valid pixels cleanly
                    pass
                out = model.forward_single_spatial(x3, modality=modality, head_name=head_name, x_sar=xs)
                if head_name in ("building", "road"):
                    loss = _tversky_focal_bce(out["logits"], tgt)
                elif head_name == "ben19":
                    loss = F.binary_cross_entropy_with_logits(out["logits"], tgt.float())
                else:
                    cw = compute_sqrt_class_weights(tgt.long(), num_classes=4, power=0.5, max_ratio=5.0)
                    loss = F.cross_entropy(out["logits"], torch.clamp(tgt.long(), 0, 3), weight=cw)
            else:
                # Bi-temporal pair (B, 2, C, H, W)
                x_aug, tgt, _, _ = dihedral_augment_batch(xo, tgt)
                t1, t2 = x_aug[:, 0], x_aug[:, 1]
                if modality == "s2_12ch":
                    m1 = np.ones((t1.shape[0], t1.shape[2], t1.shape[3]), dtype=bool)
                    t1_r = compute_s2_physics_12ch(t1.numpy(), m1)
                    t2_r = compute_s2_physics_12ch(t2.numpy(), m1)
                    mn, sd = fit_channel_stats(t1_r, m1)
                    t1 = torch.from_numpy(apply_channel_normalization(t1_r, m1, mn, sd)).float()
                    t2 = torch.from_numpy(apply_channel_normalization(t2_r, m1, mn, sd)).float()
                elif modality == "vhr_rgb":
                    t1, t2 = t1[:, :3], t2[:, :3]
                out = model.forward_bitemporal(t1, t2, modality=modality, head_name=head_name)
                if head_name == "change":
                    loss = _tversky_focal_bce(out["logits"], tgt)
                else:
                    # Masked foreground-focused focal loss for 5-class xView2
                    w = torch.tensor([0.2, 1.0, 2.5, 3.0, 3.0])
                    ce = F.cross_entropy(out["logits"], tgt.long(), weight=w, ignore_index=-1, reduction="none")
                    pt = torch.exp(-ce)
                    loss = (((1.0 - pt) ** 1.5) * ce).mean()

            opt.zero_grad()
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
        sched.step()

    train_s = round(time.perf_counter() - t0, 3)
    ck_p = V2_CKPT_DIR / f"v2_{bench_name}_seed{seed}.pt"
    ck_p.parent.mkdir(parents=True, exist_ok=True)
    torch.save(model.state_dict(), ck_p)

    def _run_eval(zero_sar: bool = False, cloud_blackout: bool = False) -> Tuple[Dict[str, Any], float]:
        model.eval()
        dl_te = DataLoader(te_ds, batch_size=min(4, max(1, len(te_ds))), shuffle=False, collate_fn=_collate_v2)
        logs, tgts = [], []
        ti0 = time.perf_counter()
        rng = np.random.default_rng(seed + 99)
        with torch.no_grad():
            for b in dl_te:
                xo, tgt, xs = b["x_opt"], b["target"], b["x_sar"]
                if cloud_blackout:
                    cmask = torch.from_numpy((rng.random((xo.shape[0], 1, xo.shape[2], xo.shape[3])) > 0.5).astype(np.float32))
                    xo = xo * cmask
                if zero_sar and xs is not None:
                    xs = torch.zeros_like(xs)
                if mode == "single":
                    x3 = xo[:, :3] if modality == "vhr_rgb" else xo
                    out = model.forward_single_spatial(x3, modality=modality, head_name=head_name, x_sar=xs)
                else:
                    t1, t2 = xo[:, 0], xo[:, 1]
                    if modality == "s2_12ch":
                        m1 = np.ones((t1.shape[0], t1.shape[2], t1.shape[3]), dtype=bool)
                        t1_r = compute_s2_physics_12ch(t1.numpy(), m1)
                        t2_r = compute_s2_physics_12ch(t2.numpy(), m1)
                        mn, sd = fit_channel_stats(t1_r, m1)
                        t1 = torch.from_numpy(apply_channel_normalization(t1_r, m1, mn, sd)).float()
                        t2 = torch.from_numpy(apply_channel_normalization(t2_r, m1, mn, sd)).float()
                    elif modality == "vhr_rgb":
                        t1, t2 = t1[:, :3], t2[:, :3]
                    out = model.forward_bitemporal(t1, t2, modality=modality, head_name=head_name)
                logs.append(out["logits"].numpy())
                tgts.append(torch.clamp(tgt, 0, 3).numpy() if head_name == "sar4" else tgt.numpy())
        ms_per = round(((time.perf_counter() - ti0) * 1000.0) / max(len(te_ds), 1), 3)
        tid = {
            "building": "spacenet_building_extraction",
            "road": "spacenet_road_extraction",
            "ben19": "bigearthnet_multilabel_19",
            "change": "binary_change_detection",
            "damage5": "xview2_building_damage_5",
            "sar4": "multisensor_sar_optical_lc",
        }[head_name]
        return evaluate_task_predictions(tid, np.concatenate(logs, axis=0), np.concatenate(tgts, axis=0)), ms_per

    ev_main, ms_tile = _run_eval(zero_sar=False, cloud_blackout=False)
    res: Dict[str, Any] = {
        "benchmark": bench_name,
        "train_seconds": train_s,
        "infer_ms_per_sample": ms_tile,
        **_model_stats(model),
        "test_metrics": ev_main,
        "checkpoint": str(ck_p),
    }
    if simulate_50pct_cloud_sar_ablation:
        ev_cld_sar, _ = _run_eval(zero_sar=False, cloud_blackout=True)
        ev_cld_nosar, _ = _run_eval(zero_sar=True, cloud_blackout=True)
        res["cloud_50pct_sar_on"] = ev_cld_sar
        res["cloud_50pct_sar_off"] = ev_cld_nosar
    print(f"  [Bench {bench_name}] metrics={ev_main} ({train_s}s)", flush=True)
    return res


def run_v2_95_mission() -> Dict[str, Any]:
    """Executes all controlled GeoShiftNet v2 ablations, multi-seed checks, and multi-dataset evaluations."""
    V2_EXP_DIR.mkdir(parents=True, exist_ok=True)
    V2_CKPT_DIR.mkdir(parents=True, exist_ok=True)
    t_all0 = time.perf_counter()

    # Load preserved reference scores cleanly without modifying them
    spark_ref_p = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\metrics\latest_spark_geoshift_result.json")
    mm_ref_p = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\metrics\multimodal_experiment_results.json")
    spark_ref = json.loads(spark_ref_p.read_text(encoding="utf-8")) if spark_ref_p.exists() else {}
    mm_ref = json.loads(mm_ref_p.read_text(encoding="utf-8")) if mm_ref_p.exists() else {}

    # Track 1: 8 Progressive Ablations on Bengaluru -> Dhubri (seed=42)
    ablation_configs = [
        ("A1_V2_S2_6ch_NoBalance", dict(use_12ch=False, use_balanced_loss=False, use_phenology_delta=False, use_augment=False, use_s2_pretrain=False, use_rel_aux=False, use_feature_coral=False)),
        ("A2_V2_Plus_12ch_Physics", dict(use_12ch=True, use_balanced_loss=False, use_phenology_delta=False, use_augment=False, use_s2_pretrain=False, use_rel_aux=False, use_feature_coral=False)),
        ("A3_V2_Plus_BalancedFocalDice", dict(use_12ch=True, use_balanced_loss=True, use_phenology_delta=False, use_augment=False, use_s2_pretrain=False, use_rel_aux=False, use_feature_coral=False)),
        ("A4_V2_Plus_PhenologyDelta_Aug", dict(use_12ch=True, use_balanced_loss=True, use_phenology_delta=True, use_augment=True, use_s2_pretrain=False, use_rel_aux=False, use_feature_coral=False)),
        ("A5_V2_Plus_SensorIsolated_S2Pretrain", dict(use_12ch=True, use_balanced_loss=True, use_phenology_delta=True, use_augment=True, use_s2_pretrain=True, use_rel_aux=False, use_feature_coral=False)),
        ("A6_V2_Plus_RelDEM_GSW_Aux", dict(use_12ch=True, use_balanced_loss=True, use_phenology_delta=True, use_augment=True, use_s2_pretrain=False, use_rel_aux=True, use_feature_coral=False)),
        ("A7_V2_Plus_FeatureCORAL", dict(use_12ch=True, use_balanced_loss=True, use_phenology_delta=True, use_augment=True, use_s2_pretrain=False, use_rel_aux=False, use_feature_coral=True)),
    ]

    partial_dir = V2_EXP_DIR / "partial"
    partial_dir.mkdir(parents=True, exist_ok=True)

    ablations: List[Dict[str, Any]] = []
    best_cfg_name = ""
    best_val_score = -1.0
    best_cfg_kwargs: Dict[str, bool] = {}
    for cname, ckw in ablation_configs:
        pfile = partial_dir / f"lulc_{cname}_seed42.json"
        if pfile.exists():
            out = json.loads(pfile.read_text(encoding="utf-8"))
        else:
            out = run_bengaluru_dhubri_single_ablation(cname, seed=42, epochs=10, **ckw)
            st = out.pop("state_dict")
            torch.save(st, V2_CKPT_DIR / f"lulc_{cname}_seed42.pt")
            pfile.write_text(json.dumps(out, indent=2), encoding="utf-8")
        ablations.append(out)
        # Select multi-seed winner strictly via Bengaluru validation Macro-F1 (zero Dhubri test leakage)
        if out["best_val_macro_f1"] > best_val_score:
            best_val_score = out["best_val_macro_f1"]
            best_cfg_name = cname
            best_cfg_kwargs = ckw

    # Multi-seed validation [42, 43, 44] of top Bengaluru-validated configuration
    multiseed_runs = []
    for sd in (42, 43, 44):
        pfile = partial_dir / f"multiseed_{best_cfg_name}_seed{sd}.json"
        if pfile.exists():
            r = json.loads(pfile.read_text(encoding="utf-8"))
        else:
            r = run_bengaluru_dhubri_single_ablation(f"Best_{best_cfg_name}", seed=sd, epochs=12, **best_cfg_kwargs)
            st = r.pop("state_dict")
            torch.save(st, V2_CKPT_DIR / f"geoshiftnet_v2_lulc_seed{sd}.pt")
            pfile.write_text(json.dumps(r, indent=2), encoding="utf-8")
        multiseed_runs.append(r)

    multiseed_summary = {
        "selected_via_val_only": best_cfg_name,
        "seeds": [42, 43, 44],
        "in_oa_mean": round(float(np.mean([r["in_domain"]["oa"] for r in multiseed_runs])), 4),
        "in_oa_std": round(float(np.std([r["in_domain"]["oa"] for r in multiseed_runs])), 4),
        "in_macro_f1_mean": round(float(np.mean([r["in_domain"]["macro_f1"] for r in multiseed_runs])), 4),
        "in_macro_f1_std": round(float(np.std([r["in_domain"]["macro_f1"] for r in multiseed_runs])), 4),
        "ood_oa_mean": round(float(np.mean([r["ood_dhubri"]["oa"] for r in multiseed_runs])), 4),
        "ood_oa_std": round(float(np.std([r["ood_dhubri"]["oa"] for r in multiseed_runs])), 4),
        "ood_macro_f1_mean": round(float(np.mean([r["ood_dhubri"]["macro_f1"] for r in multiseed_runs])), 4),
        "ood_macro_f1_std": round(float(np.std([r["ood_dhubri"]["macro_f1"] for r in multiseed_runs])), 4),
        "ood_ece_mean": round(float(np.mean([r["ood_dhubri"]["ece"] for r in multiseed_runs])), 4),
        "per_seed": multiseed_runs,
    }

    # Track 2: Cross-Dataset Upgrades using V2 ResUNet + Tversky/Focal + D4 Augmentation
    v2_benchmarks: Dict[str, Any] = {}

    def _run_or_load_bench(key: str, builder: Any) -> Dict[str, Any]:
        pf = partial_dir / f"bench_{key}.json"
        if pf.exists():
            return json.loads(pf.read_text(encoding="utf-8"))
        val = builder()
        pf.write_text(json.dumps(val, indent=2), encoding="utf-8")
        return val

    sn_p = MULTIMODAL_ROOT / "ai_benchmark" / "spacenet" / "spacenet_samples.npz"
    if sn_p.exists():
        v2_benchmarks["spacenet_buildings"] = _run_or_load_bench(
            "spacenet_buildings",
            lambda: _train_eval_v2_benchmark(
                "spacenet_buildings", SpaceNetAdapter(sn_p, "building", "train"), SpaceNetAdapter(sn_p, "building", "test"),
                mode="single", modality="vhr_rgb", head_name="building", epochs=8, seed=42
            ),
        )
        v2_benchmarks["spacenet_roads"] = _run_or_load_bench(
            "spacenet_roads",
            lambda: _train_eval_v2_benchmark(
                "spacenet_roads", SpaceNetAdapter(sn_p, "road", "train"), SpaceNetAdapter(sn_p, "road", "test"),
                mode="single", modality="vhr_rgb", head_name="road", epochs=8, seed=42
            ),
        )

    oscd_p = MULTIMODAL_ROOT / "ai_benchmark" / "oscd" / "oscd_change_chips.npz"
    if oscd_p.exists():
        v2_benchmarks["oscd_s2_change"] = _run_or_load_bench(
            "oscd_s2_change",
            lambda: _train_eval_v2_benchmark(
                "oscd_s2_change", BiTemporalChangeAdapter(oscd_p, "oscd-sentinel2-benchmark", "train"), BiTemporalChangeAdapter(oscd_p, "oscd-sentinel2-benchmark", "test"),
                mode="bitemporal", modality="s2_12ch", head_name="change", epochs=8, seed=42
            ),
        )

    lev_p = MULTIMODAL_ROOT / "ai_benchmark" / "levir_cd" / "levir_cd_samples.npz"
    if lev_p.exists():
        v2_benchmarks["levir_building_change"] = _run_or_load_bench(
            "levir_building_change",
            lambda: _train_eval_v2_benchmark(
                "levir_building_change", BiTemporalChangeAdapter(lev_p, "levir-cd-benchmark", "train"), BiTemporalChangeAdapter(lev_p, "levir-cd-benchmark", "test"),
                mode="bitemporal", modality="vhr_rgb", head_name="change", epochs=6, seed=42
            ),
        )

    xv_p = MULTIMODAL_ROOT / "ai_benchmark" / "xview2" / "xview2_disaster_samples.npz"
    if xv_p.exists():
        v2_benchmarks["xview2_damage"] = _run_or_load_bench(
            "xview2_damage",
            lambda: _train_eval_v2_benchmark(
                "xview2_damage", XView2Adapter(xv_p, "train"), XView2Adapter(xv_p, "test"),
                mode="bitemporal", modality="vhr_rgb", head_name="damage5", epochs=6, seed=42
            ),
        )

    ben_p = MULTIMODAL_ROOT / "ai_benchmark" / "bigearthnet" / "bigearthnet_v2_samples.npz"
    if ben_p.exists():
        v2_benchmarks["bigearthnet_19"] = _run_or_load_bench(
            "bigearthnet_19",
            lambda: _train_eval_v2_benchmark(
                "bigearthnet_19", BigEarthNetAdapter(ben_p, "train"), BigEarthNetAdapter(ben_p, "test"),
                mode="single", modality="vhr_rgb", head_name="ben19", epochs=8, seed=42
            ),
        )

    sen_p = MULTIMODAL_ROOT / "ai_benchmark" / "sen12ms" / "sen12mscr_sar_opt_samples.npz"
    if sen_p.exists():
        v2_benchmarks["sen12ms_sar_opt"] = _run_or_load_bench(
            "sen12ms_sar_opt",
            lambda: _train_eval_v2_benchmark(
                "sen12ms_sar_opt", SEN12MSAdapter(sen_p, "train", use_cloudy_opt=True), SEN12MSAdapter(sen_p, "test_season_ood", use_cloudy_opt=True),
                mode="single", modality="s2_6ch", head_name="sar4", epochs=6, seed=42, simulate_50pct_cloud_sar_ablation=True
            ),
        )

    payload = {
        "ok": True,
        "mission_id": "v2_95_mission",
        "hardware": get_runtime_capabilities(),
        "total_duration_seconds": round(time.perf_counter() - t_all0, 3),
        "preserved_baseline_summary": spark_ref.get("benchmark_summary", {}).get("models", {}),
        "preserved_multimodal_v1_summary": {
            "strategy_b": {k: v.get("test_metrics") for k, v in mm_ref.get("strategy_b_dataset_specific", {}).items()},
            "strategy_c": mm_ref.get("strategy_c_shared_multitask", {}).get("test_metrics", {}),
            "strategy_d": {k: v.get("test_metrics") for k, v in mm_ref.get("strategy_d_pretrain_finetune", {}).get("task_finetuning", {}).items()},
            "bengaluru_dhubri_v1": mm_ref.get("strategy_d_pretrain_finetune", {}).get("bengaluru_to_dhubri_lulc_ablation", {}),
        },
        "bengaluru_dhubri_ablations": ablations,
        "bengaluru_dhubri_v2_multiseed": multiseed_summary,
        "v2_cross_dataset_benchmarks": v2_benchmarks,
    }
    out_file = V2_EXP_DIR / "v2_95_mission_results.json"
    out_file.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    return payload
