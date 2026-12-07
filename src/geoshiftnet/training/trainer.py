"""Reproducible GeoShiftNet trainer supporting checkpoints, early stopping, resume, and AMP."""

from __future__ import annotations

import contextlib
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn.functional as F

from ..config import IGNORE_INDEX, get_runtime_capabilities, set_global_seed
from ..data.preprocessing import fit_channel_stats
from ..data.tiling import GeoTile
from ..evaluation.metrics import compute_classification_report
from ..models.applicability import GeoApplicabilityEstimator
from ..models.baselines import tiles_to_composite_tensors
from ..models.geoshiftnet import GeoShiftNet
from ..models.selective_prediction import (
    SelectivePredictionResult,
    apply_dual_gate_abstention,
    calibrate_dual_gate_thresholds,
)
from ..models.uncertainty import fit_temperature_scaling, predict_with_mc_dropout
from .losses import GeoShiftLoss


@dataclass
class TrainingHistory:
    epochs_run: int
    train_losses: List[Dict[str, float]] = field(default_factory=list)
    val_macro_f1: List[float] = field(default_factory=list)
    best_val_macro_f1: float = 0.0
    train_seconds: float = 0.0
    hardware: Dict[str, Any] = field(default_factory=dict)


def _compute_inverse_freq_weights(y_tensor: torch.Tensor, num_classes: int = 6) -> Optional[torch.Tensor]:
    valid = y_tensor[(y_tensor != IGNORE_INDEX) & (y_tensor >= 0) & (y_tensor < num_classes)]
    if valid.numel() == 0:
        return None
    counts = torch.bincount(valid, minlength=num_classes).float()
    if torch.any(counts == 0):
        # Smooth unseen classes so loss stays stable on subset smoke runs
        counts = counts + 1.0
    inv = counts.sum() / (num_classes * counts)
    inv = torch.clamp(inv, min=0.25, max=4.0)
    return inv


def train_geoshiftnet(
    model: GeoShiftNet,
    train_tiles: Sequence[GeoTile],
    val_tiles: Sequence[GeoTile],
    target_unlabeled_tiles: Optional[Sequence[GeoTile]] = None,
    *,
    epochs: int = 12,
    lr: float = 2e-3,
    batch_size: int = 4,
    patience: int = 5,
    seed: int = 42,
    lambda_temporal: float = 0.05,
    lambda_domain: float = 0.25,
    lambda_uncertainty: float = 0.02,
    lambda_consistency: float = 0.05,
    checkpoint_path: Optional[str | Path] = None,
    resume_from: Optional[str | Path] = None,
    use_amp: bool = False,
    domain_warmup_epochs: int = 2,
    use_class_weights: bool = True,
) -> TrainingHistory:
    """Trains GeoShiftNet deterministically with train-only normalization, domain adaptation, and resume."""
    set_global_seed(seed)
    caps = get_runtime_capabilities()
    device = torch.device(caps["device"])
    model = model.to(device)

    x_tr, m_tr, _, y_tr = tiles_to_composite_tensors(train_tiles, in_channels=model.in_channels)
    x_va, m_va, _, y_va = tiles_to_composite_tensors(val_tiles, in_channels=model.in_channels)

    # Fit channel mean/std strictly on valid pixels of training split only (zero val/test leakage)
    ch_mean, ch_std = fit_channel_stats(x_tr.numpy(), m_tr.numpy())
    model.set_normalization(ch_mean, ch_std)

    has_target = bool(target_unlabeled_tiles)
    if has_target:
        x_tg, m_tg, _, _ = tiles_to_composite_tensors(target_unlabeled_tiles or [], in_channels=model.in_channels)
    else:
        x_tg = m_tg = None

    cls_weights = _compute_inverse_freq_weights(y_tr, num_classes=model.num_classes) if use_class_weights else None
    if cls_weights is not None:
        cls_weights = cls_weights.to(device)

    criterion = GeoShiftLoss(
        lambda_temporal=lambda_temporal,
        lambda_domain=lambda_domain,
        lambda_uncertainty=lambda_uncertainty,
        lambda_consistency=lambda_consistency,
        class_weights=cls_weights,
    )
    optimizer = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1e-4)
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=max(1, epochs))

    start_epoch = 0
    best_val = -1.0
    history = TrainingHistory(epochs_run=0, hardware=caps)

    if resume_from and Path(resume_from).exists():
        ckpt = torch.load(resume_from, map_location=device, weights_only=True)
        model.load_state_dict(ckpt["model_state_dict"])
        optimizer.load_state_dict(ckpt["optimizer_state_dict"])
        start_epoch = int(ckpt.get("epoch", 0)) + 1
        best_val = float(ckpt.get("best_val_macro_f1", -1.0))

    amp_enabled = bool(use_amp and device.type == "cuda")
    scaler = torch.amp.GradScaler("cuda", enabled=amp_enabled) if hasattr(torch, "amp") else None

    t0 = time.perf_counter()
    no_improve = 0
    best_state: Optional[Dict[str, Any]] = None
    n_train = x_tr.shape[0]
    rng = np.random.default_rng(seed)

    for epoch in range(start_epoch, start_epoch + epochs):
        model.train()
        perm = rng.permutation(n_train)
        epoch_logs: Dict[str, float] = {"total": 0.0, "l_cls": 0.0, "l_domain": 0.0}
        steps = 0

        for i0 in range(0, n_train, max(1, batch_size)):
            b_idx = perm[i0 : i0 + max(1, batch_size)]
            xb = x_tr[b_idx].to(device)
            mb = m_tr[b_idx].to(device)
            yb = y_tr[b_idx].to(device)
            any_vb = mb.any(dim=1)

            optimizer.zero_grad()
            with torch.amp.autocast("cuda", enabled=amp_enabled) if hasattr(torch, "amp") else contextlib.nullcontext():
                out_s = model(xb, mb)

                # Optional per-step logits for temporal consistency regularizer
                seq_logits = None
                if lambda_temporal > 0 and xb.shape[1] > 1:
                    bt_x = xb.reshape(xb.shape[0] * xb.shape[1], xb.shape[2], xb.shape[3], xb.shape[4])
                    bt_m = mb.reshape(mb.shape[0] * mb.shape[1], mb.shape[2], mb.shape[3])
                    bt_emb = model.spatial_encoder(bt_x, bt_m)
                    seq_logits = model.classifier(bt_emb).reshape(xb.shape[0], xb.shape[1], model.num_classes, xb.shape[3], xb.shape[4])

                dom_loss = None
                if has_target and x_tg is not None and m_tg is not None and lambda_domain > 0 and epoch >= (start_epoch + domain_warmup_epochs):
                    tg_sel = rng.integers(0, x_tg.shape[0], size=min(xb.shape[0], x_tg.shape[0]))
                    xt = x_tg[tg_sel].to(device)
                    mt = m_tg[tg_sel].to(device)
                    out_t = model(xt, mt)
                    dom_loss = model.domain_adapter(
                        out_s["embeddings"],
                        yb,
                        any_vb,
                        out_t["embeddings"],
                        F.softmax(out_t["logits"], dim=1),
                        mt.any(dim=1),
                    )

                losses = criterion(
                    out_s["logits"],
                    yb,
                    any_vb,
                    domain_loss=dom_loss,
                    seq_logits=seq_logits,
                    seq_mask=mb,
                )

            if scaler and amp_enabled:
                scaler.scale(losses["total"]).backward()
                scaler.step(optimizer)
                scaler.update()
            else:
                losses["total"].backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), max_norm=1.0)
                optimizer.step()

            epoch_logs["total"] += float(losses["total"].item())
            epoch_logs["l_cls"] += float(losses["l_cls"].item())
            epoch_logs["l_domain"] += float(losses["l_domain"].item())
            steps += 1

        for k in epoch_logs:
            epoch_logs[k] = round(epoch_logs[k] / max(1, steps), 6)
        history.train_losses.append(epoch_logs)
        scheduler.step()

        # Validation Macro F1 (batched for low RAM usage on CPU)
        model.eval()
        va_chunks = []
        with torch.no_grad():
            for v0 in range(0, x_va.shape[0], max(1, batch_size)):
                va_out = model(x_va[v0 : v0 + max(1, batch_size)].to(device), m_va[v0 : v0 + max(1, batch_size)].to(device))
                va_chunks.append(F.softmax(va_out["logits"], dim=1).permute(0, 2, 3, 1).cpu().numpy())
        va_probs = np.concatenate(va_chunks, axis=0)
        rep = compute_classification_report(y_va.numpy(), va_probs)
        history.val_macro_f1.append(rep.macro_f1)
        history.epochs_run += 1

        if rep.macro_f1 >= best_val:
            best_val = rep.macro_f1
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
            no_improve = 0
            if checkpoint_path:
                cp = Path(checkpoint_path)
                cp.parent.mkdir(parents=True, exist_ok=True)
                torch.save(
                    {
                        "epoch": epoch,
                        "seed": seed,
                        "best_val_macro_f1": best_val,
                        "model_state_dict": best_state,
                        "optimizer_state_dict": optimizer.state_dict(),
                        "config": {
                            "in_channels": model.in_channels,
                            "hidden_dim": model.hidden_dim,
                            "num_classes": model.num_classes,
                            "use_temporal": model.use_temporal,
                            "domain_mode": model.domain_adapter.mode,
                        },
                    },
                    cp,
                )
        else:
            no_improve += 1
            if no_improve >= patience:
                break

    if best_state is not None:
        model.load_state_dict({k: v.to(device) for k, v in best_state.items()})

    history.best_val_macro_f1 = round(float(max(0.0, best_val)), 4)
    history.train_seconds = round(time.perf_counter() - t0, 4)
    return history


@dataclass
class GeoShiftInferenceBundle:
    probs: np.ndarray
    entropy: np.ndarray
    epistemic_mi: np.ndarray
    dissimilarity_index: np.ndarray
    selective: SelectivePredictionResult
    temperature: float
    aoa_threshold: float
    uncertainty_threshold: float
    embeddings: np.ndarray


def evaluate_geoshiftnet_with_gates(
    model: GeoShiftNet,
    train_tiles: Sequence[GeoTile],
    val_tiles: Sequence[GeoTile],
    eval_tiles: Sequence[GeoTile],
    *,
    mc_samples: int = 8,
    uncertainty_threshold: Optional[float] = None,
    aoa_quantile: float = 0.95,
    target_in_domain_coverage: float = 0.85,
    batch_size: int = 8,
    seed: int = 42,
) -> GeoShiftInferenceBundle:
    """Fits temperature, AOA DI, and uncertainty gate strictly on train/val splits, then evaluates MC-Dropout."""
    device = next(model.parameters()).device
    x_tr, m_tr, _, _ = tiles_to_composite_tensors(train_tiles, in_channels=model.in_channels)
    x_va, m_va, _, y_va = tiles_to_composite_tensors(val_tiles, in_channels=model.in_channels)
    x_ev, m_ev, _, _ = tiles_to_composite_tensors(eval_tiles, in_channels=model.in_channels)

    def _encode_batched(x_t: torch.Tensor, m_t: torch.Tensor) -> Tuple[np.ndarray, np.ndarray]:
        embs, logs = [], []
        for i0 in range(0, x_t.shape[0], max(1, batch_size)):
            o = model(x_t[i0 : i0 + max(1, batch_size)].to(device), m_t[i0 : i0 + max(1, batch_size)].to(device))
            embs.append(o["embeddings"].cpu().numpy())
            logs.append(o["logits"].permute(0, 2, 3, 1).cpu().numpy())
        return np.concatenate(embs, axis=0), np.concatenate(logs, axis=0)

    model.eval()
    with torch.no_grad():
        tr_emb, _ = _encode_batched(x_tr, m_tr)
        va_emb, va_logits_nhwc = _encode_batched(x_va, m_va)
        temp = fit_temperature_scaling(va_logits_nhwc, y_va.numpy())

        aoa = GeoApplicabilityEstimator(quantile=aoa_quantile, seed=seed)
        aoa.fit(
            train_embeddings=tr_emb,
            train_valid_mask=m_tr.any(dim=1).numpy(),
            feature_importance=model.get_feature_importance(),
            val_embeddings=va_emb,
            val_valid_mask=m_va.any(dim=1).numpy(),
        )
        ev_emb, _ = _encode_batched(x_ev, m_ev)

    # Calibrate uncertainty threshold strictly on validation split if not explicitly pinned
    eff_u_th = float(uncertainty_threshold) if uncertainty_threshold is not None else 0.72
    eff_aoa_th = float(aoa.threshold_)
    if uncertainty_threshold is None:
        va_unc = predict_with_mc_dropout(model, x_va.to(device), m_va.to(device), mc_samples=max(2, min(4, mc_samples)), temperature=temp)
        va_valid = m_va.any(dim=1).numpy()
        va_app = aoa.score(va_emb, valid_mask=va_valid)
        cal = calibrate_dual_gate_thresholds(
            val_entropy=va_unc.predictive_entropy,
            val_di=va_app.dissimilarity_index,
            val_valid_mask=va_valid,
            val_y_true=y_va.numpy(),
            val_y_pred=va_unc.predicted_class,
            target_in_domain_coverage=target_in_domain_coverage,
            aoa_quantile=aoa_quantile,
        )
        eff_u_th = cal["uncertainty_threshold"]
        eff_aoa_th = max(eff_aoa_th, cal["aoa_threshold"])

    # Batched MC-Dropout inference on eval set
    ev_probs, ev_ent, ev_mi = [], [], []
    for i0 in range(0, x_ev.shape[0], max(1, batch_size)):
        u = predict_with_mc_dropout(
            model,
            x_ev[i0 : i0 + max(1, batch_size)].to(device),
            m_ev[i0 : i0 + max(1, batch_size)].to(device),
            mc_samples=mc_samples,
            temperature=temp,
        )
        ev_probs.append(u.mean_probs)
        ev_ent.append(u.predictive_entropy)
        ev_mi.append(u.epistemic_mi)

    probs_all = np.concatenate(ev_probs, axis=0)
    ent_all = np.concatenate(ev_ent, axis=0)
    mi_all = np.concatenate(ev_mi, axis=0)
    ev_valid = m_ev.any(dim=1).numpy()
    app = aoa.score(ev_emb, valid_mask=ev_valid)

    sel = apply_dual_gate_abstention(
        probs=probs_all,
        entropy=ent_all,
        dissimilarity_index=app.dissimilarity_index,
        valid_mask=ev_valid,
        uncertainty_threshold=eff_u_th,
        aoa_threshold=eff_aoa_th,
    )

    return GeoShiftInferenceBundle(
        probs=probs_all,
        entropy=ent_all,
        epistemic_mi=mi_all,
        dissimilarity_index=app.dissimilarity_index,
        selective=sel,
        temperature=temp,
        aoa_threshold=round(eff_aoa_th, 6),
        uncertainty_threshold=round(eff_u_th, 4),
        embeddings=ev_emb,
    )
