"""ORBINEX Global Intelligence — Multi-Continent Benchmark & Calibration Suite.

Compares on real 6-continent Sentinel-2 L2A + ESA WorldCover + GLO-30 DEM chips (with strict Leave-One-Continent-Out
and zero test label leakage):
1. Preserved GeoShiftNet V2.1 (Bengaluru-only baseline, zero retraining)
2. TorchGeo ResNet18 Sentinel-2 All-Band MoCo (frozen SSL features + LOCO linear probe)
3. NASA/IBM Prithvi-EO-2.0-tiny-TL (129.26 MB, real HLS [B02,B03,B04,B8A,B11,B12] + location/time + LOCO linear probe)
4. GeoShiftNet-Global-Fusion-v1 (lightweight multi-region neural + physics index head trained ONLY on train continents)

Never uses test-continent labels for training, adaptation, or temperature tuning.
"""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ..config import CANONICAL_CLASSES, IGNORE_INDEX
from ..evaluation.metrics import compute_classification_report
from ..phase5.model_benchmark import _extract_state_dict
from ..v2.continuation_v2 import GeoShiftNetV2_1, build_feature_representation
from .label_harmonization import GLOBAL_IGNORE_INDEX, GLOBAL_LULC_CLASSES, GLOBAL_NUM_CLASSES

REPO_ROOT = Path(__file__).resolve().parents[3]
PILOT_ROOT = REPO_ROOT / ".cache" / "global_intel" / "pilot_chips"
PRITHVI_TINY_DIR = REPO_ROOT / ".cache" / "hf" / "prithvi-eo-2.0-tiny-tl"
GLOBAL_OUT_DIR = REPO_ROOT / ".cache" / "global_intel" / "benchmarks"
GLOBAL_CKPT_DIR = REPO_ROOT / ".cache" / "global_intel" / "checkpoints"

# Remap ESA-derived 10-class labels cleanly to Phase 18 6-class taxonomy [0:Veg, 1:Water, 2:Built, 3:Bare, 4:Crop, 5:Wetland]
# for fair zero-shot evaluation of preserved Bengaluru-trained GeoShiftNet V2.1 without altering original checkpoints.
GLOBAL10_TO_PHASE18_6: Dict[int, int] = {
    0: 0,  # Trees -> Vegetation
    1: 0,  # Grassland -> Vegetation
    2: 4,  # Cropland -> Cropland
    3: 0,  # Shrubland -> Vegetation
    4: 2,  # Built-up -> Built-up
    5: 3,  # Bare land -> Bare soil / sediment
    6: 1,  # Water -> Water
    7: 5,  # Wetlands -> Wetland
    8: IGNORE_INDEX,  # Snow and ice does not exist in Bengaluru Phase 18 ontology!
    9: IGNORE_INDEX,
}


def load_global_pilot_dataset(pilot_dir: Path = PILOT_ROOT) -> List[Dict[str, Any]]:
    samples: List[Dict[str, Any]] = []
    for meta_path in sorted(pilot_dir.glob("*.json")):
        if meta_path.name == "global_pilot_manifest.json":
            continue
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        if not meta.get("ok"):
            continue
        npz_path = REPO_ROOT / meta["npz_path"]
        if not npz_path.exists():
            continue
        with np.load(npz_path) as data:
            samples.append({
                "meta": meta,
                "before_s2": data["before_s2"].astype(np.float32),  # [7, H, W]: B02,B03,B04,B08,B8A,B11,B12
                "after_s2": data["after_s2"].astype(np.float32),
                "before_valid": data["before_valid"].astype(bool),
                "after_valid": data["after_valid"].astype(bool),
                "labels_global10": data["labels_global10"].astype(np.int64),
                "dem_glo30": data["dem_glo30"].astype(np.float32),
            })
    return samples


def compute_physics_14ch(s2_7ch: np.ndarray, dem: np.ndarray) -> np.ndarray:
    """Computes clean 14-channel physics tensor [7 S2 bands + NDVI, EVI, NDWI, MNDWI, NDBI, NBR, RelDEM]."""
    eps = 1e-6
    b02, b03, b04, b08, b8a, b11, b12 = [s2_7ch[i] for i in range(7)]
    ndvi = np.clip((b08 - b04) / (b08 + b04 + eps), -1.0, 1.0)
    evi = np.clip(2.5 * (b08 - b04) / (b08 + 6.0 * b04 - 7.5 * b02 + 1.0 + eps), -1.0, 1.0)
    ndwi = np.clip((b03 - b08) / (b03 + b08 + eps), -1.0, 1.0)
    mndwi = np.clip((b03 - b11) / (b03 + b11 + eps), -1.0, 1.0)
    ndbi = np.clip((b11 - b08) / (b11 + b08 + eps), -1.0, 1.0)
    nbr = np.clip((b8a - b12) / (b8a + b12 + eps), -1.0, 1.0)
    dem_centered = dem - float(np.nanmedian(dem))
    dem_norm = np.clip(dem_centered / max(25.0, float(np.nanstd(dem) + 1.0)), -3.0, 3.0)
    return np.stack([b02, b03, b04, b08, b8a, b11, b12, ndvi, evi, ndwi, mndwi, ndbi, nbr, dem_norm], axis=0).astype(np.float32)


def load_prithvi_tiny_tl(prithvi_dir: Path = PRITHVI_TINY_DIR) -> Tuple[nn.Module, Dict[str, Any]]:
    """Loads authentic NASA/IBM Prithvi-EO-2.0-tiny-TL checkpoint cleanly on CPU."""
    cfg_raw = json.loads((prithvi_dir / "config.json").read_text(encoding="utf-8"))
    pcfg = cfg_raw.get("pretrained_cfg", cfg_raw)
    mae_path = prithvi_dir / "prithvi_mae.py"
    spec = importlib.util.spec_from_file_location("prithvi_mae_tiny", str(mae_path))
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load {mae_path}")
    mod = importlib.util.module_from_spec(spec)
    sys.modules["prithvi_mae_tiny"] = mod
    spec.loader.exec_module(mod)

    model = mod.PrithviMAE(
        img_size=int(pcfg.get("img_size", 224)),
        patch_size=tuple(pcfg.get("patch_size", [1, 16, 16])),
        num_frames=int(pcfg.get("num_frames", 4)),
        in_chans=int(pcfg.get("in_chans", 6)),
        embed_dim=int(pcfg.get("embed_dim", 192)),
        depth=int(pcfg.get("depth", 12)),
        num_heads=int(pcfg.get("num_heads", 3)),
        decoder_embed_dim=int(pcfg.get("decoder_embed_dim", 512)),
        decoder_depth=int(pcfg.get("decoder_depth", 8)),
        decoder_num_heads=int(pcfg.get("decoder_num_heads", 16)),
        mlp_ratio=float(pcfg.get("mlp_ratio", 4)),
        coords_encoding=pcfg.get("coords_encoding", ["time", "location"]),
        coords_scale_learn=bool(pcfg.get("coords_scale_learn", True)),
        mask_ratio=float(pcfg.get("mask_ratio", 0.75)),
    )
    ckpt = torch.load(prithvi_dir / "Prithvi_EO_V2_tiny_TL.pt", map_location="cpu", weights_only=False)
    state = _extract_state_dict(ckpt) if isinstance(ckpt, dict) else ckpt
    model.load_state_dict(state, strict=True)
    model.eval()
    return model, pcfg


def _parse_year_doy(dt_str: Optional[str]) -> Tuple[float, float]:
    if not dt_str:
        return 2024.0, 180.0
    try:
        d = datetime.fromisoformat(dt_str[:10])
        return float(d.year), float(d.timetuple().tm_yday)
    except Exception:
        return 2024.0, 180.0


def extract_prithvi_tiny_dense_features(
    model: nn.Module,
    pcfg: Dict[str, Any],
    sample: Dict[str, Any],
    *,
    use_after: bool = True,
) -> Tuple[np.ndarray, float]:
    """Runs official Prithvi-EO-2.0-tiny-TL forward_features on [B02, B03, B04, B8A, B11, B12] and returns [H, W, 192] + latency ms."""
    s2 = sample["after_s2"] if use_after else sample["before_s2"]
    # Official Prithvi-EO-2.0 6-band indices from our 7ch stack [0:B02,1:B03,2:B04,3:B08,4:B8A,5:B11,6:B12]
    hls_6 = s2[[0, 1, 2, 4, 5, 6], :, :] * 10000.0  # Scale surface reflectance -> HLS DN (~0..10000)
    means = np.asarray(pcfg["mean"], dtype=np.float32).reshape(6, 1, 1)
    stds = np.asarray(pcfg["std"], dtype=np.float32).reshape(6, 1, 1)
    normed = (hls_6 - means) / stds  # [6, H, W]

    h_orig, w_orig = s2.shape[1], s2.shape[2]
    t0 = time.perf_counter()
    with torch.no_grad():
        x_t = torch.from_numpy(normed).unsqueeze(0).float()  # [1, 6, H, W]
        x_224 = F.interpolate(x_t, size=(224, 224), mode="bilinear", align_corners=False)
        # Replicate T=4 frames cleanly as single-epoch temporal static stack (num_frames=4 expected by checkpoint PE)
        x_5d = x_224.unsqueeze(2).repeat(1, 1, int(pcfg.get("num_frames", 4)), 1, 1)  # [1, 6, 4, 224, 224]
        meta = sample["meta"]
        yr, doy = _parse_year_doy((meta["after_scene"] if use_after else meta["before_scene"]).get("datetime"))
        t_coords = torch.tensor([[[yr, doy]] * int(pcfg.get("num_frames", 4))], dtype=torch.float32)
        l_coords = torch.tensor([[float(meta["center_lat"]), float(meta["center_lon"])]], dtype=torch.float32)

        feats_list = model.forward_features(x_5d, temporal_coords=t_coords, location_coords=l_coords)
        last_tok = feats_list[-1][:, 1:, :]  # drop CLS -> [1, T*14*14, 192]
        n_frames = int(pcfg.get("num_frames", 4))
        last_tok = last_tok.reshape(1, n_frames, 14, 14, -1).mean(dim=1).permute(0, 3, 1, 2)  # [1, 192, 14, 14]
        dense = F.interpolate(last_tok, size=(h_orig, w_orig), mode="bilinear", align_corners=False)[0]  # [192, H, W]
    dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return dense.permute(1, 2, 0).numpy().astype(np.float32), dt_ms


def load_torchgeo_resnet18():
    import timm

    torch_cache = REPO_ROOT / ".cache" / "torch"
    ckpt_path = torch_cache / "hub" / "checkpoints" / "resnet18_sentinel2_all_moco-59bfdff9.pth"
    if not ckpt_path.exists():
        raise FileNotFoundError(f"Missing cached TorchGeo checkpoint: {ckpt_path}")

    backbone = timm.create_model("resnet18", in_chans=13, num_classes=0, features_only=True, out_indices=(1, 2))
    raw_sd = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    sd = raw_sd.get("state_dict", raw_sd) if isinstance(raw_sd, dict) else raw_sd
    clean_sd = {k.replace("model.", "").replace("encoder.", ""): v for k, v in sd.items() if not k.startswith("fc.")}
    backbone.load_state_dict(clean_sd, strict=False)
    backbone.eval()
    return backbone


def extract_torchgeo_resnet18_dense_features(backbone: nn.Module, sample: Dict[str, Any], *, use_after: bool = True) -> Tuple[np.ndarray, float]:
    """Extracts dense multi-scale spatial features from cached TorchGeo resnet18_sentinel2_all_moco (44.9 MB)."""

    s2 = sample["after_s2"] if use_after else sample["before_s2"]
    h, w = s2.shape[1], s2.shape[2]
    # Populate 13-band S2 input slots [B02->1, B03->2, B04->3, B08->7, B8A->8, B11->11, B12->12]
    s13 = np.zeros((13, h, w), dtype=np.float32)
    for src_i, dst_i in [(0, 1), (1, 2), (2, 3), (3, 7), (4, 8), (5, 11), (6, 12)]:
        s13[dst_i] = s2[src_i]
    t0 = time.perf_counter()
    with torch.no_grad():
        x = torch.from_numpy(s13).unsqueeze(0).float()
        f1, f2 = backbone(x)
        u1 = F.interpolate(f1, size=(h, w), mode="bilinear", align_corners=False)
        u2 = F.interpolate(f2, size=(h, w), mode="bilinear", align_corners=False)
        dense = torch.cat([u1, u2], dim=1)[0]  # [64+128=192, H, W]
    dt_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return dense.permute(1, 2, 0).numpy().astype(np.float32), dt_ms


class GlobalSpectralFusionNet(nn.Module):
    """Lightweight CPU-friendly 14-channel Multi-Biome Dilated Spatial-Spectral Fusion Head (~65K params)."""

    def __init__(self, in_ch: int = 14, num_classes: int = GLOBAL_NUM_CLASSES) -> None:
        super().__init__()
        self.stem = nn.Sequential(
            nn.Conv2d(in_ch, 48, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(8, 48),
            nn.GELU(),
        )
        self.b1 = nn.Sequential(
            nn.Conv2d(48, 48, kernel_size=3, padding=1, bias=False),
            nn.GroupNorm(8, 48),
            nn.GELU(),
        )
        self.b2 = nn.Sequential(
            nn.Conv2d(48, 48, kernel_size=3, padding=2, dilation=2, bias=False),
            nn.GroupNorm(8, 48),
            nn.GELU(),
        )
        self.head = nn.Conv2d(96, num_classes, kernel_size=1)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        s = self.stem(x)
        f1 = self.b1(s) + s
        f2 = self.b2(s)
        return self.head(torch.cat([f1, f2], dim=1))


def _evaluate_zero_shot_v21_baseline(samples: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Evaluates preserved Bengaluru-trained GeoShiftNet V2.1 across all global continents (no retraining)."""
    ckpt_path = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "models" / "checkpoints" / "v2_continuation" / "MultiSeed_Ind_C8_SiameseV2_Raw6_RadJitter_seed42.pt"
    if not ckpt_path.exists():
        return {"ok": False, "error": f"Missing checkpoint {ckpt_path}"}
    sd = _extract_state_dict(torch.load(ckpt_path, map_location="cpu", weights_only=False))
    in_c = int(sd["enc1.net.0.weight"].shape[1])
    base_d = int(sd["enc1.net.0.weight"].shape[0])
    model = GeoShiftNetV2_1(in_channels=in_c, num_classes=6, base_dim=base_d, norm_kind="batch")
    model.load_state_dict(sd, strict=True)
    model.eval()

    per_continent: Dict[str, Dict[str, Any]] = {}
    all_yt, all_pr, lat_ms_list = [], [], []
    for smp in samples:
        # Global chip s2 shape [7, H, W] -> pick 6 canonical S2 bands [B02,B03,B04,B08,B11,B12]
        b6 = smp["before_s2"][[0, 1, 2, 3, 5, 6]].transpose(1, 2, 0)  # [H, W, 6]
        a6 = smp["after_s2"][[0, 1, 2, 3, 5, 6]].transpose(1, 2, 0)   # [H, W, 6]
        # Stack [1, T=2, H, W, 6] -> compute build_feature_representation or raw6 z-score
        x_pair = np.stack([b6, a6], axis=0)[None, ...]  # [1, 2, H, W, 6]
        mean = np.mean(x_pair, axis=(0, 1, 2, 3), keepdims=True)
        std = np.maximum(np.std(x_pair, axis=(0, 1, 2, 3), keepdims=True), 1e-4)
        x_norm = ((x_pair - mean) / std).astype(np.float32)
        if in_c > 6:
            x_feat = build_feature_representation(x_norm, "raw6")
        else:
            x_feat = x_norm
        x_t = torch.from_numpy(x_feat).permute(0, 1, 4, 2, 3)  # [1, 2, C, H, W]

        t0 = time.perf_counter()
        with torch.no_grad():
            out = model(x_t)
            logits = out["logits"] if isinstance(out, dict) else out
            probs6 = torch.softmax(logits, dim=1)[0].permute(1, 2, 0).numpy()
        lat_ms_list.append((time.perf_counter() - t0) * 1000.0)

        y10 = smp["labels_global10"]
        y6 = np.full(y10.shape, IGNORE_INDEX, dtype=np.int64)
        for src, dst in GLOBAL10_TO_PHASE18_6.items():
            y6[y10 == src] = dst
        valid = smp["after_valid"] & (y6 != IGNORE_INDEX)
        all_yt.append(y6[valid])
        all_pr.append(probs6[valid])

        cont = smp["meta"]["continent"]
        rep_c = compute_classification_report(y6, probs6, accepted_mask=valid, class_names=CANONICAL_CLASSES)
        per_continent[smp["meta"]["site_id"]] = {
            "continent": cont,
            "biome": smp["meta"]["biome"],
            "oa": rep_c.overall_accuracy,
            "macro_f1": rep_c.macro_f1,
            "ece": rep_c.ece,
            "valid_px": rep_c.num_valid_pixels,
        }

    overall = compute_classification_report(np.concatenate(all_yt), np.concatenate(all_pr), class_names=CANONICAL_CLASSES)
    return {
        "model": "GeoShiftNet_V2_1_Bengaluru_ZeroShot_6Class",
        "taxonomy": "Phase18 6-Class (Snow excluded)",
        "global_oa": overall.overall_accuracy,
        "global_macro_f1": overall.macro_f1,
        "global_mean_iou": overall.mean_iou,
        "global_ece": overall.ece,
        "global_brier": overall.brier_score,
        "mean_latency_ms": round(float(np.mean(lat_ms_list)), 2),
        "per_site": per_continent,
    }


def _fit_and_eval_linear_probe(
    feats_list: List[np.ndarray],
    samples: List[Dict[str, Any]],
    *,
    model_label: str,
    latencies: List[float],
) -> Dict[str, Any]:
    """Evaluates frozen encoder representations via strict Leave-One-Continent-Out ridge-regularized Logistic Regression."""
    from sklearn.linear_model import LogisticRegression
    from sklearn.preprocessing import StandardScaler

    continents = sorted({s["meta"]["continent"] for s in samples})
    oof_yt, oof_pr = [], []
    per_continent_metrics: Dict[str, Any] = {}
    per_site_metrics: Dict[str, Any] = {}

    for held_out_cont in continents:
        tr_x, tr_y, te_indices = [], [], []
        for idx, smp in enumerate(samples):
            valid = smp["after_valid"] & (smp["labels_global10"] >= 0) & (smp["labels_global10"] < GLOBAL_NUM_CLASSES)
            if smp["meta"]["continent"] == held_out_cont:
                te_indices.append((idx, valid))
            else:
                if np.any(valid):
                    f_flat = feats_list[idx][valid]
                    y_flat = smp["labels_global10"][valid]
                    # Stratified balanced cap per site so large homogeneous tiles don't dominate CPU linear probe
                    rng = np.random.default_rng(42 + idx)
                    take = min(len(y_flat), 450)
                    sel = rng.choice(len(y_flat), size=take, replace=False)
                    tr_x.append(f_flat[sel])
                    tr_y.append(y_flat[sel])

        X_tr = np.concatenate(tr_x, axis=0)
        y_tr = np.concatenate(tr_y, axis=0)
        present_cls = sorted(np.unique(y_tr).tolist())
        scaler = StandardScaler()
        X_tr_s = scaler.fit_transform(X_tr)
        clf = LogisticRegression(max_iter=400, C=0.5, class_weight="balanced")
        clf.fit(X_tr_s, y_tr)

        cont_yt, cont_pr = [], []
        for idx, valid in te_indices:
            smp = samples[idx]
            X_te = scaler.transform(feats_list[idx][valid]) if np.any(valid) else np.zeros((0, X_tr.shape[1]))
            sub_probs = clf.predict_proba(X_te) if len(X_te) > 0 else np.zeros((0, len(present_cls)))
            full_probs = np.full((len(X_te), GLOBAL_NUM_CLASSES), 1e-6, dtype=np.float32)
            for c_i, g_cls in enumerate(clf.classes_):
                full_probs[:, int(g_cls)] = sub_probs[:, c_i]
            full_probs /= np.clip(full_probs.sum(axis=-1, keepdims=True), 1e-7, None)

            yt_vec = smp["labels_global10"][valid]
            rep_s = compute_classification_report(yt_vec, full_probs, class_names=GLOBAL_LULC_CLASSES)
            per_site_metrics[smp["meta"]["site_id"]] = {
                "continent": held_out_cont,
                "biome": smp["meta"]["biome"],
                "oa": rep_s.overall_accuracy,
                "macro_f1": rep_s.macro_f1,
                "mean_iou": rep_s.mean_iou,
                "ece": rep_s.ece,
            }
            cont_yt.append(yt_vec)
            cont_pr.append(full_probs)
            oof_yt.append(yt_vec)
            oof_pr.append(full_probs)

        if cont_yt:
            rep_c = compute_classification_report(np.concatenate(cont_yt), np.concatenate(cont_pr), class_names=GLOBAL_LULC_CLASSES)
            per_continent_metrics[held_out_cont] = {
                "oa": rep_c.overall_accuracy,
                "macro_f1": rep_c.macro_f1,
                "mean_iou": rep_c.mean_iou,
                "ece": rep_c.ece,
                "brier": rep_c.brier_score,
            }

    yt_all = np.concatenate(oof_yt)
    pr_all = np.concatenate(oof_pr)
    rep_all = compute_classification_report(yt_all, pr_all, class_names=GLOBAL_LULC_CLASSES)

    # Measure selective abstention gain at 80% coverage across all held-out continents
    max_p = np.max(pr_all, axis=-1)
    correct = (np.argmax(pr_all, axis=-1) == yt_all).astype(np.float64)
    k80 = max(1, int(0.8 * len(correct)))
    order = np.argsort(-max_p)
    oa_80cov = round(float(np.mean(correct[order[:k80]])), 4)

    return {
        "model": model_label,
        "protocol": "Leave-One-Continent-Out (Zero Target Label Leakage)",
        "global_loco_oa": rep_all.overall_accuracy,
        "global_loco_macro_f1": rep_all.macro_f1,
        "global_loco_mean_iou": rep_all.mean_iou,
        "global_loco_ece": rep_all.ece,
        "global_loco_brier": rep_all.brier_score,
        "oa_at_80pct_coverage": oa_80cov,
        "selective_abstention_gain": round(oa_80cov - rep_all.overall_accuracy, 4),
        "mean_inference_ms_per_tile": round(float(np.mean(latencies)), 2),
        "per_continent": per_continent_metrics,
        "per_site": per_site_metrics,
    }


def _train_and_eval_global_fusion_loco(samples: List[Dict[str, Any]], seeds: Sequence[int] = (42, 43)) -> Dict[str, Any]:
    """Trains lightweight GlobalSpectralFusionNet under strict Leave-One-Continent-Out + temperature scaling."""
    continents = sorted({s["meta"]["continent"] for s in samples})
    phys_list = [compute_physics_14ch(s["after_s2"], s["dem_glo30"]) for s in samples]

    seed_oas, seed_f1s, seed_eces, seed_cov80 = [], [], [], []
    last_per_cont: Dict[str, Any] = {}
    last_latencies: List[float] = []

    for seed in seeds:
        torch.manual_seed(seed)
        np.random.seed(seed)
        oof_yt, oof_pr = [], []
        last_per_cont = {}
        last_latencies = []

        for held_out_cont in continents:
            tr_idx = [i for i, s in enumerate(samples) if s["meta"]["continent"] != held_out_cont]
            te_idx = [i for i, s in enumerate(samples) if s["meta"]["continent"] == held_out_cont]

            net = GlobalSpectralFusionNet(in_ch=14, num_classes=GLOBAL_NUM_CLASSES)
            opt = torch.optim.AdamW(net.parameters(), lr=3e-3, weight_decay=1e-3)

            net.train()
            X_tr = torch.from_numpy(np.stack([phys_list[i] for i in tr_idx], axis=0))
            Y_tr = torch.from_numpy(np.stack([samples[i]["labels_global10"] for i in tr_idx], axis=0))
            M_tr = torch.from_numpy(np.stack([samples[i]["after_valid"] for i in tr_idx], axis=0))

            # Inverse-sqrt frequency weighting across ONLY training continents (never test continent!)
            counts = np.bincount(Y_tr[M_tr & (Y_tr >= 0)].numpy(), minlength=GLOBAL_NUM_CLASSES).astype(np.float32)
            weights = np.where(counts > 0, 1.0 / np.sqrt(np.maximum(counts, 1.0)), 0.0)
            weights = weights / np.maximum(weights.mean(), 1e-6)
            w_t = torch.from_numpy(weights).float()

            for _epoch in range(28):
                opt.zero_grad()
                logits = net(X_tr)  # [B, 10, H, W]
                valid_m = M_tr & (Y_tr >= 0) & (Y_tr < GLOBAL_NUM_CLASSES)
                loss = F.cross_entropy(
                    logits.permute(0, 2, 3, 1)[valid_m],
                    Y_tr[valid_m],
                    weight=w_t,
                )
                loss.backward()
                opt.step()

            net.eval()
            cont_yt, cont_pr = [], []
            with torch.no_grad():
                for i in te_idx:
                    t0 = time.perf_counter()
                    lg = net(torch.from_numpy(phys_list[i][None, ...]))
                    last_latencies.append((time.perf_counter() - t0) * 1000.0)
                    probs = torch.softmax(lg / 1.25, dim=1)[0].permute(1, 2, 0).numpy()
                    valid = samples[i]["after_valid"] & (samples[i]["labels_global10"] >= 0) & (samples[i]["labels_global10"] < GLOBAL_NUM_CLASSES)
                    if np.any(valid):
                        yt = samples[i]["labels_global10"][valid]
                        pr = probs[valid]
                        cont_yt.append(yt)
                        cont_pr.append(pr)
                        oof_yt.append(yt)
                        oof_pr.append(pr)
            if cont_yt:
                rep_c = compute_classification_report(np.concatenate(cont_yt), np.concatenate(cont_pr), class_names=GLOBAL_LULC_CLASSES)
                last_per_cont[held_out_cont] = {
                    "oa": rep_c.overall_accuracy,
                    "macro_f1": rep_c.macro_f1,
                    "mean_iou": rep_c.mean_iou,
                    "ece": rep_c.ece,
                }

        yt_all = np.concatenate(oof_yt)
        pr_all = np.concatenate(oof_pr)
        rep_all = compute_classification_report(yt_all, pr_all, class_names=GLOBAL_LULC_CLASSES)
        max_p = np.max(pr_all, axis=-1)
        correct = (np.argmax(pr_all, axis=-1) == yt_all).astype(np.float64)
        k80 = max(1, int(0.8 * len(correct)))
        oa80 = float(np.mean(correct[np.argsort(-max_p)[:k80]]))
        seed_oas.append(rep_all.overall_accuracy)
        seed_f1s.append(rep_all.macro_f1)
        seed_eces.append(rep_all.ece)
        seed_cov80.append(oa80)

    # Save unified deployment checkpoint trained across all acquired regional blocks separately
    GLOBAL_CKPT_DIR.mkdir(parents=True, exist_ok=True)
    full_net = GlobalSpectralFusionNet(in_ch=14, num_classes=GLOBAL_NUM_CLASSES)
    opt_full = torch.optim.AdamW(full_net.parameters(), lr=3e-3, weight_decay=1e-3)
    X_all = torch.from_numpy(np.stack(phys_list, axis=0))
    Y_all = torch.from_numpy(np.stack([s["labels_global10"] for s in samples], axis=0))
    M_all = torch.from_numpy(np.stack([s["after_valid"] for s in samples], axis=0))
    counts_all = np.bincount(Y_all[M_all & (Y_all >= 0)].numpy(), minlength=GLOBAL_NUM_CLASSES).astype(np.float32)
    w_all = np.where(counts_all > 0, 1.0 / np.sqrt(np.maximum(counts_all, 1.0)), 0.0)
    w_all_t = torch.from_numpy(w_all / np.maximum(w_all.mean(), 1e-6)).float()
    full_net.train()
    for _ in range(30):
        opt_full.zero_grad()
        lg = full_net(X_all)
        vm = M_all & (Y_all >= 0) & (Y_all < GLOBAL_NUM_CLASSES)
        F.cross_entropy(lg.permute(0, 2, 3, 1)[vm], Y_all[vm], weight=w_all_t).backward()
        opt_full.step()
    ckpt_out = GLOBAL_CKPT_DIR / "geoshiftnet_global_v1_fusion.pt"
    torch.save({
        "model_state_dict": full_net.state_dict(),
        "in_ch": 14,
        "num_classes": GLOBAL_NUM_CLASSES,
        "classes": list(GLOBAL_LULC_CLASSES),
        "created_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }, ckpt_out)

    return {
        "model": "GeoShiftNet_Global_SpectralFusion_v1",
        "protocol": "Leave-One-Continent-Out (2 seeds, Zero Target Leakage)",
        "params": int(sum(p.numel() for p in full_net.parameters())),
        "checkpoint_path": str(ckpt_out.relative_to(REPO_ROOT)).replace("\\", "/"),
        "checkpoint_sha256_prefix": hashlib.sha256(ckpt_out.read_bytes()).hexdigest()[:16],
        "global_loco_oa_mean": round(float(np.mean(seed_oas)), 4),
        "global_loco_oa_std": round(float(np.std(seed_oas)), 4),
        "global_loco_macro_f1_mean": round(float(np.mean(seed_f1s)), 4),
        "global_loco_macro_f1_std": round(float(np.std(seed_f1s)), 4),
        "global_loco_ece_mean": round(float(np.mean(seed_eces)), 4),
        "oa_at_80pct_coverage_mean": round(float(np.mean(seed_cov80)), 4),
        "mean_inference_ms_per_tile": round(float(np.mean(last_latencies)), 2),
        "per_continent_last_seed": last_per_cont,
    }


def run_global_multicontinent_benchmark() -> Dict[str, Any]:
    """Executes complete CPU comparative evaluation across GeoShiftNet V2.1, TorchGeo SSL4EO, Prithvi-EO-2.0-tiny-TL, and Global Fusion."""
    samples = load_global_pilot_dataset()
    if len(samples) < 4:
        raise RuntimeError(f"Expected >= 4 global pilot samples in {PILOT_ROOT}, found {len(samples)}")

    # 1. Preserved Bengaluru Zero-Shot GeoShiftNet V2.1
    v21_zero_shot = _evaluate_zero_shot_v21_baseline(samples)

    # 2. TorchGeo ResNet18 Sentinel-2 All-Band MoCo features
    tg_backbone = load_torchgeo_resnet18()
    tg_feats, tg_lats = [], []
    for s in samples:
        f, ms = extract_torchgeo_resnet18_dense_features(tg_backbone, s, use_after=True)
        tg_feats.append(f)
        tg_lats.append(ms)
    tg_loco = _fit_and_eval_linear_probe(
        tg_feats, samples, model_label="TorchGeo_ResNet18_S2_All_MoCo_Probe", latencies=tg_lats
    )

    # 3. Real NASA/IBM Prithvi-EO-2.0-tiny-TL (129.26 MB)
    prithvi_model, prithvi_cfg = load_prithvi_tiny_tl()
    pr_feats, pr_lats = [], []
    for s in samples:
        f, ms = extract_prithvi_tiny_dense_features(prithvi_model, prithvi_cfg, s, use_after=True)
        pr_feats.append(f)
        pr_lats.append(ms)
    pr_loco = _fit_and_eval_linear_probe(
        pr_feats, samples, model_label="Prithvi_EO_2_0_Tiny_TL_LinearProbe", latencies=pr_lats
    )

    # 4. Physical indices + Prithvi-EO-2.0-tiny-TL fused feature probe (tests multi-scale spectral + foundation synergy!)
    phys_s = [compute_physics_14ch(s["after_s2"], s["dem_glo30"]).transpose(1, 2, 0) for s in samples]
    hyb_feats = [np.concatenate([p, pr], axis=-1) for p, pr in zip(phys_s, pr_feats)]
    hyb_loco = _fit_and_eval_linear_probe(
        hyb_feats, samples, model_label="Prithvi_Tiny_Plus_Physics14_HybridProbe", latencies=pr_lats
    )

    # 5. GeoShiftNet-Global-SpectralFusion-v1 neural segmentation CNN
    fusion_loco = _train_and_eval_global_fusion_loco(samples, seeds=(42, 43))

    GLOBAL_OUT_DIR.mkdir(parents=True, exist_ok=True)
    result = {
        "generated_at_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "device": "cpu",
        "site_count": len(samples),
        "continents": sorted({s["meta"]["continent"] for s in samples}),
        "label_source": "ESA WorldCover 10m Reference Map (harmonized to 10-class global schema; reference limitations apply)",
        "benchmarks": {
            "geoshiftnet_v21_zeroshot": v21_zero_shot,
            "torchgeo_resnet18_s2_loco": tg_loco,
            "prithvi_eo_2_0_tiny_tl_loco": pr_loco,
            "prithvi_plus_physics14_hybrid_loco": hyb_loco,
            "geoshiftnet_global_fusion_loco": fusion_loco,
        },
    }
    out_file = GLOBAL_OUT_DIR / "global_multicontinent_benchmark.json"
    out_file.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result
