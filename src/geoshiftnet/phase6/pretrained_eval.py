"""ORBINEX Phase 6 — Pretrained Earth Observation Integration & Geographic Generalisation.

Integrates genuine TorchGeo SSL4EO-S12 / SeCo Sentinel-1 & Sentinel-2 pretrained weights
alongside architectural & hardware audits for IBM-NASA Prithvi-EO-2.0-300M and Clay v1.5,
executes strictly fair CPU benchmarks on identical held-out splits with zero test leakage,
and quantitatively diagnoses Bengaluru -> Dhubri geographic domain shift.
"""

from __future__ import annotations

import gc
import hashlib
import json
import os
import shutil
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

from ..config import CANONICAL_CLASSES, IGNORE_INDEX
from ..data.preprocessing import apply_channel_normalization, fit_channel_stats
from ..evaluation.metrics import compute_classification_report, compute_ece
from ..models.baselines import SiameseUNetBaseline
from ..models.geoshiftnet import GeoShiftNet
from ..multimodal.adapters import BiTemporalChangeAdapter, SEN12MSAdapter
from ..multimodal.architecture import GeoShiftMultiTaskNet
from ..phase5.model_benchmark import (
    _binary_metrics_and_calibration,
    _current_rss_mb,
    _extract_state_dict,
    _file_sha256,
    _multiclass_metrics,
)
from ..v2.continuation_v2 import GeoShiftNetV2_1, build_feature_representation
from ..v2.diagnose_shift_v2 import CONT_CKPT_DIR, analyze_split_and_spectral_shift, get_frozen_splits
from ..v2.models_v2 import GeoShiftNetV2

REPO_ROOT = Path(__file__).resolve().parents[3]
CKPT_ROOT = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "models" / "checkpoints"
BENCH_ROOT = REPO_ROOT / ".cache" / "orbinex-multimodal" / "ai_benchmark"
TORCH_CACHE_DIR = REPO_ROOT / ".cache" / "torch"

# Sentinel-2 L2A canonical 6-band ordering inside phase18_real & OSCD:
# [0:B02, 1:B03, 2:B04, 3:B08, 4:B11, 5:B12]
S2_6CH_BANDS = ("B02", "B03", "B04", "B08", "B11", "B12")
S2_13CH_BANDS = ("B1", "B2", "B3", "B4", "B5", "B6", "B7", "B8", "B8a", "B9", "B10", "B11", "B12")
# Exact index mapping from 6-band ORBINEX S2 -> 13-band SSL4EO-S12 slot indices
S2_6_TO_13_INDICES = {
    0: 1,   # B02 -> B2
    1: 2,   # B03 -> B3
    2: 3,   # B04 -> B4
    3: 7,   # B08 -> B8
    4: 11,  # B11 -> B11
    5: 12,  # B12 -> B12
}
S2_RGB_INDICES = [2, 1, 0]  # ['B4', 'B3', 'B2'] expected by SENTINEL2_RGB_MOCO / SENTINEL2_RGB_SECO
IMAGENET_MEAN = torch.tensor([0.485, 0.456, 0.406], dtype=torch.float32).view(1, 3, 1, 1)
IMAGENET_STD = torch.tensor([0.229, 0.224, 0.225], dtype=torch.float32).view(1, 3, 1, 1)
S1_DB_MEAN = torch.tensor([-12.59, -20.26], dtype=torch.float32).view(1, 2, 1, 1)
S1_DB_STD = torch.tensor([5.26, 5.91], dtype=torch.float32).view(1, 2, 1, 1)


def _ensure_torch_home() -> None:
    TORCH_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    os.environ["TORCH_HOME"] = str(TORCH_CACHE_DIR)


def audit_existing_checkpoints() -> Dict[str, Any]:
    """Audits every preserved ORBINEX checkpoint plus downloaded TorchGeo pretrained weights."""
    existing_pt = sorted(CKPT_ROOT.rglob("*.pt")) if CKPT_ROOT.exists() else []
    onnx_files = sorted((REPO_ROOT / "public").rglob("*.onnx"))
    torchgeo_pths = sorted((TORCH_CACHE_DIR / "hub" / "checkpoints").glob("*.pth")) if TORCH_CACHE_DIR.exists() else []

    by_group: Dict[str, int] = {}
    for p in existing_pt:
        rel = p.relative_to(CKPT_ROOT)
        grp = rel.parts[0] if len(rel.parts) > 1 else "root_v1"
        by_group[grp] = by_group.get(grp, 0) + 1

    torchgeo_entries = []
    for p in torchgeo_pths:
        torchgeo_entries.append({
            "filename": p.name,
            "path": str(p.relative_to(REPO_ROOT)),
            "size_mb": round(p.stat().st_size / (1024.0 * 1024.0), 2),
            "sha256_prefix": _file_sha256(p)[:16],
        })

    return {
        "existing_orbinex_pt_count": len(existing_pt),
        "existing_onnx_count": len(onnx_files),
        "orbinex_groups": by_group,
        "missing_or_architecture_only": {
            "ChangeFormer_MiT_B1": "CHECKPOINT_MISSING",
            "SAR_Siamese_ResNet34_AttUNet": "CHECKPOINT_MISSING",
            "Prithvi_EO_2_0_300M": "ARCHITECTURE_ONLY (wrapper in src/lib/satellite/prithvi_cloud/prithvi_model.py, 1.33 GB HF weight absent)",
            "Clay_v1_5": "NOT_DOWNLOADED (5.16 GB checkpoint, 6-8 GB RAM / 8-12 GB VRAM requirement)",
        },
        "torchgeo_downloaded_weights": torchgeo_entries,
        "disk_free_gb": {
            "C": round(shutil.disk_usage("C:\\").free / 1e9, 2),
            "D": round(shutil.disk_usage("D:\\").free / 1e9, 2),
        },
    }


def evaluate_pretrained_ecosystem() -> List[Dict[str, Any]]:
    """Documents real weights, licensing, channels, preprocessing & hardware feasibility."""
    import torchgeo  # verified installed in .venv-geoshift
    import timm

    return [
        {
            "candidate": "TorchGeo ResNet50 (SENTINEL2_RGB_SECO)",
            "library": f"torchgeo {torchgeo.__version__} / timm {timm.__version__}",
            "license": "MIT (code) + MIT / CC-BY (ServiceNow Seasonal Contrast SeCo)",
            "weights_size_mb": 94.34,
            "params": 25557032,
            "input_channels": "3 bands ['B4', 'B3', 'B2'] @ 10m GSD",
            "sensor_compatibility": "100% compatible with Sentinel-2 RGB subset (zero synthetic channels)",
            "preprocessing": "True-color reflectance scaled cleanly to [0, 1] -> ImageNet mean/std normalization",
            "requires_downstream_head": "Yes for multi-class LULC (6ch linear readout fit on Bengaluru train); optional zero-shot cosine distance for binary change",
            "cpu_feasible": True,
            "integration_status": "INTEGRATED_AND_BENCHMARKED",
        },
        {
            "candidate": "TorchGeo ResNet18 (SENTINEL2_RGB_MOCO)",
            "library": f"torchgeo {torchgeo.__version__}",
            "license": "MIT (code) + CC-BY-4.0 (SSL4EO-S12)",
            "weights_size_mb": 44.79,
            "params": 11689512,
            "input_channels": "3 bands ['B4', 'B3', 'B2'] @ 10m GSD",
            "sensor_compatibility": "100% compatible with Sentinel-2 RGB subset",
            "preprocessing": "Reflectance in [0, 1] (DN / 10,000), native SSL4EO-S12 MoCo scale",
            "requires_downstream_head": "Yes for multi-class LULC; zero-shot cosine distance verified on OSCD",
            "cpu_feasible": True,
            "integration_status": "INTEGRATED_AND_BENCHMARKED",
        },
        {
            "candidate": "TorchGeo ResNet18 (SENTINEL2_ALL_MOCO)",
            "library": f"torchgeo {torchgeo.__version__}",
            "license": "MIT (code) + CC-BY-4.0 (SSL4EO-S12)",
            "weights_size_mb": 44.92,
            "params": 11721320,
            "input_channels": "13 Sentinel-2 L1C/L2A bands ['B1'..'B12']",
            "sensor_compatibility": "Partial mismatch with 6-band ORBINEX cubes (7 bands B1,B5,B6,B7,B8a,B9,B10 zero-filled)",
            "preprocessing": "Reflectance in [0, 1] (DN / 10,000) mapped to exact band positions; zero-fill penalty audited explicitly",
            "requires_downstream_head": "Yes for multi-class LULC; zero-shot cosine distance verified on OSCD",
            "cpu_feasible": True,
            "integration_status": "INTEGRATED_AND_BENCHMARKED_WITH_PARTIAL_BAND_DISCLOSURE",
        },
        {
            "candidate": "TorchGeo ResNet50 (SENTINEL1_ALL_MOCO)",
            "library": f"torchgeo {torchgeo.__version__}",
            "license": "MIT (code) + CC-BY-4.0 (SSL4EO-S12)",
            "weights_size_mb": 94.35,
            "params": 25553896,
            "input_channels": "2 SAR channels ['VV', 'VH'] in dB backscatter",
            "sensor_compatibility": "100% sensor-isolated match for Sentinel-1 SAR (SEN12MS-CR VV/VH dB cubes)",
            "preprocessing": "Decibel backscatter normalized with SSL4EO-S12 stats mean=[-12.59,-20.26], std=[5.26,5.91]",
            "requires_downstream_head": "Yes — encoder representation only; no pretrained SAR change decoder",
            "cpu_feasible": True,
            "integration_status": "INTEGRATED_AND_FORWARD_VERIFIED",
        },
        {
            "candidate": "TorchGeo FCSiamDiff / ChangeStar",
            "library": f"torchgeo {torchgeo.__version__} (change-detection heads)",
            "license": "MIT",
            "weights_size_mb": "Encoder weights reusable; CD decoder/ChangeMixin randomly initialized unless fine-tuned",
            "params": "Architecture wrapper",
            "input_channels": "Siamese 3ch RGB or 6-13ch configurable",
            "sensor_compatibility": "High",
            "preprocessing": "Matches backbone encoder transform",
            "requires_downstream_head": "ChangeStar / FCSiamDiff ARE the change-detection heads, requiring supervised bitemporal training on OSCD/LEVIR/S2Looking",
            "cpu_feasible": True,
            "integration_status": "ARCHITECTURE_AUDITED (untrained CD decoder not faked)",
        },
        {
            "candidate": "IBM-NASA Prithvi-EO-2.0-300M",
            "library": "Local pure-PyTorch wrapper in src/lib/satellite/prithvi_cloud/prithvi_model.py",
            "license": "Apache-2.0",
            "weights_size_mb": 1326.28,
            "params": 304690176,
            "input_channels": "6 HLS bands [B02, B03, B04, B8A, B11, B12]",
            "sensor_compatibility": "Compatible with Sentinel-2 6ch (requires B8 vs B8A spectral note on L2A subsets)",
            "preprocessing": "Reflectance [0, 1] standardized by OFFICIAL_HLS_MEANS/STDS, 3D temporal tokens T=2",
            "requires_downstream_head": "Yes — ChangeUperNetDecoder (6.2M params) in prithvi_model.py is randomly initialized without fine-tuning",
            "cpu_feasible": False,
            "blocking_constraint": "1.33 GB checkpoint absent locally; C: has only 0.72 GB free; 304.9M ViT-L dense CPU latency is multi-second per 256x256 tile; requires fine-tuning ChangeUperNetDecoder on annotated bitemporal change labels",
            "integration_status": "ARCHITECTURE_VERIFIED_WEIGHTS_BLOCKED",
        },
        {
            "candidate": "Clay Foundation Model v1.5",
            "library": "made-with-clay/Clay",
            "license": "Apache-2.0",
            "weights_size_mb": 5160.0,
            "params": 300000000,
            "input_channels": "10 Sentinel-2 bands (wavelength- & GSD-conditioned ViT MAE)",
            "sensor_compatibility": "Partial mismatch with 6ch cubes (missing Red Edge B05, B06, B07 and B08 if HLS-only)",
            "preprocessing": "DOFA-style dynamic wavelength & GSD conditioning embeddings",
            "requires_downstream_head": "Yes — MAE embedding extractor requiring downstream segmentation/change decoder training",
            "cpu_feasible": False,
            "blocking_constraint": "5.16 GB checkpoint exceeds C: free disk (0.72 GB), needs 6-8 GB RAM to load & 8-12 GB VRAM GPU for dense inference, plus downstream head training",
            "integration_status": "ASSESSED_INFEASIBLE_ON_CURRENT_CPU_NODE",
        },
    ]


class FrozenResNetDenseExtractor(nn.Module):
    """Wraps a frozen TorchGeo ResNet backbone to emit upsampled multi-scale spatial maps in bounded RAM."""

    def __init__(self, backbone: nn.Module) -> None:
        super().__init__()
        self.backbone = backbone.eval()
        for p in self.backbone.parameters():
            p.requires_grad_(False)

    @torch.no_grad()
    def forward_spatial(self, x: torch.Tensor, target_hw: Tuple[int, int], batch_size: int = 8) -> torch.Tensor:
        b = self.backbone
        chunks: List[torch.Tensor] = []
        for idx in range(0, x.shape[0], batch_size):
            xb = x[idx : idx + batch_size]
            z = b.conv1(xb)
            z = b.bn1(z)
            z = b.act1(z) if hasattr(b, "act1") else b.relu(z)
            z = b.maxpool(z)
            f1 = b.layer1(z)
            f2 = b.layer2(f1)
            u1 = F.interpolate(f1, size=target_hw, mode="bilinear", align_corners=False)
            u2 = F.interpolate(f2, size=target_hw, mode="bilinear", align_corners=False)
            chunks.append(torch.cat([u1, u2], dim=1))
        return torch.cat(chunks, dim=0)

    @torch.no_grad()
    def cosine_change_prob(
        self,
        x1: torch.Tensor,
        x2: torch.Tensor,
        feat_hw: Tuple[int, int],
        out_hw: Tuple[int, int],
        batch_size: int = 4,
    ) -> np.ndarray:
        """Computes zero-shot multi-scale cosine change probabilities chunk-by-chunk without full-tensor OOM."""
        probs_list: List[torch.Tensor] = []
        for idx in range(0, x1.shape[0], batch_size):
            f1 = self.forward_spatial(x1[idx : idx + batch_size], target_hw=feat_hw, batch_size=batch_size)
            f2 = self.forward_spatial(x2[idx : idx + batch_size], target_hw=feat_hw, batch_size=batch_size)
            cos_sim = F.cosine_similarity(f1, f2, dim=1, eps=1e-6).unsqueeze(1)
            p_low = torch.clamp((1.0 - cos_sim) * 0.5, 0.0, 1.0)
            p_hi = F.interpolate(p_low, size=out_hw, mode="bilinear", align_corners=False).squeeze(1)
            probs_list.append(p_hi)
            del f1, f2, cos_sim, p_low
        return torch.cat(probs_list, dim=0).numpy()


def _prepare_torchgeo_input(x_s2: torch.Tensor, mode: str) -> torch.Tensor:
    """Prepares clean sensor-faithful inputs matching each TorchGeo weight's exact pretraining scale."""
    x_clean = torch.where(torch.isfinite(x_s2), x_s2, torch.zeros_like(x_s2))
    if mode == "rgb_moco":
        # Reorder [B02,B03,B04,...] -> [B04,B03,B02] in native [0, 1] reflectance
        return x_clean[:, S2_RGB_INDICES].clamp(0.0, 1.0)
    if mode == "rgb_seco":
        # SeCo expects visual RGB normalized with ImageNet stats
        rgb = x_clean[:, S2_RGB_INDICES]
        vis = torch.clamp(rgb * (10000.0 / 2800.0), 0.0, 1.0)
        return (vis - IMAGENET_MEAN.to(vis.device)) / IMAGENET_STD.to(vis.device)
    if mode == "all13_moco":
        b, _, h, w = x_clean.shape
        out13 = torch.zeros((b, 13, h, w), dtype=torch.float32, device=x_clean.device)
        for src_i, dst_i in S2_6_TO_13_INDICES.items():
            out13[:, dst_i] = x_clean[:, src_i].clamp(0.0, 1.0)
        return out13
    raise ValueError(f"Unknown TorchGeo input mode: {mode}")


def _fit_linear_readout_train_only(
    feats_bchw: torch.Tensor,
    labels_bhw: np.ndarray,
    valid_mask_bhw: np.ndarray,
    num_classes: int,
    seed: int = 42,
    max_pixels: int = 24000,
) -> Tuple[nn.Linear, torch.Tensor, torch.Tensor]:
    """Fits ONLY a 1-layer linear probe over frozen features strictly from the training split."""
    torch.manual_seed(seed)
    feat_nhwc = feats_bchw.permute(0, 2, 3, 1).reshape(-1, feats_bchw.shape[1])
    lbl_flat = torch.from_numpy(labels_bhw.reshape(-1)).long()
    msk_flat = torch.from_numpy((valid_mask_bhw & (labels_bhw >= 0) & (labels_bhw < num_classes)).reshape(-1))

    x_tr = feat_nhwc[msk_flat]
    y_tr = lbl_flat[msk_flat]
    if x_tr.shape[0] > max_pixels:
        gen = torch.Generator().manual_seed(seed)
        idx = torch.randperm(x_tr.shape[0], generator=gen)[:max_pixels]
        x_tr = x_tr[idx]
        y_tr = y_tr[idx]

    mu = x_tr.mean(dim=0, keepdim=True)
    sd = x_tr.std(dim=0, keepdim=True).clamp(min=1e-5)
    x_tr_n = (x_tr - mu) / sd

    # Inverse-frequency clipped class weights computed strictly on training pixels
    counts = torch.bincount(y_tr, minlength=num_classes).float()
    cls_weights = torch.where(counts > 0, (counts.sum() / (counts * num_classes)).clamp(0.5, 4.0), torch.ones(num_classes))

    head = nn.Linear(x_tr.shape[1], num_classes)
    opt = torch.optim.AdamW(head.parameters(), lr=0.05, weight_decay=1e-2)
    loss_fn = nn.CrossEntropyLoss(weight=cls_weights)
    for _ in range(45):
        opt.zero_grad()
        loss = loss_fn(head(x_tr_n), y_tr)
        loss.backward()
        opt.step()

    head.eval()
    return head, mu, sd


def _fit_binary_change_probe_train_only(
    feat_diff_bchw: torch.Tensor,
    y_train_bhw: np.ndarray,
    seed: int = 42,
    max_pixels: int = 40000,
) -> Tuple[nn.Linear, torch.Tensor, torch.Tensor]:
    """Fits ONLY a linear binary logistic readout strictly on OSCD train chips."""
    torch.manual_seed(seed)
    x_flat = feat_diff_bchw.permute(0, 2, 3, 1).reshape(-1, feat_diff_bchw.shape[1])
    y_flat = torch.from_numpy((y_train_bhw > 0.5).astype(np.float32).reshape(-1))
    if x_flat.shape[0] > max_pixels:
        pos_idx = torch.nonzero(y_flat > 0.5, as_tuple=True)[0]
        neg_idx = torch.nonzero(y_flat <= 0.5, as_tuple=True)[0]
        gen = torch.Generator().manual_seed(seed)
        n_pos = min(len(pos_idx), max_pixels // 3)
        n_neg = min(len(neg_idx), max_pixels - n_pos)
        sel = torch.cat([
            pos_idx[torch.randperm(len(pos_idx), generator=gen)[:n_pos]],
            neg_idx[torch.randperm(len(neg_idx), generator=gen)[:n_neg]],
        ])
        x_flat = x_flat[sel]
        y_flat = y_flat[sel]

    mu = x_flat.mean(dim=0, keepdim=True)
    sd = x_flat.std(dim=0, keepdim=True).clamp(min=1e-5)
    x_n = (x_flat - mu) / sd
    pos_cnt = float(y_flat.sum().item())
    neg_cnt = float(len(y_flat) - pos_cnt)
    pos_weight = torch.tensor([min(6.0, max(1.0, neg_cnt / max(pos_cnt, 1.0)))], dtype=torch.float32)

    head = nn.Linear(x_flat.shape[1], 1)
    opt = torch.optim.AdamW(head.parameters(), lr=0.04, weight_decay=2e-2)
    loss_fn = nn.BCEWithLogitsLoss(pos_weight=pos_weight)
    for _ in range(45):
        opt.zero_grad()
        loss = loss_fn(head(x_n).squeeze(-1), y_flat)
        loss.backward()
        opt.step()
    head.eval()
    return head, mu, sd


def _temporal_composite_s2(x_seq: torch.Tensor, mask_seq: torch.Tensor) -> torch.Tensor:
    """Computes clean masked temporal mean (N, 6, H, W) across T frames without test-stat fitting."""
    m = mask_seq.unsqueeze(2).float()
    x_clean = torch.where(torch.isfinite(x_seq) & (m > 0), x_seq, torch.zeros_like(x_seq))
    return x_clean.sum(dim=1) / m.sum(dim=1).clamp(min=1.0)


@torch.no_grad()
def run_phase6_benchmarks(output_path: Optional[Path] = None) -> Dict[str, Any]:
    """Runs Phase 6 identical-split CPU comparisons across existing models + TorchGeo weights."""
    _ensure_torch_home()
    import torchgeo.models as gm

    torch.set_num_threads(min(4, os.cpu_count() or 2))
    out: Dict[str, Any] = {
        "generated_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": "cpu",
        "training_from_scratch_performed": False,
        "dhubri_labels_used_for_training_or_selection": False,
        "rss_before_mb": _current_rss_mb(),
        "phase18_comparisons": [],
        "phase18_ensembles": [],
        "oscd_comparisons": [],
        "sen12ms_sar_verification": {},
    }

    # =========================================================================
    # A. Phase18 Real 6-Class Land-Cover Benchmark (Bengaluru vs Dhubri 2021)
    # =========================================================================
    splits = get_frozen_splits()
    x_tr_raw = np.stack([t.features for t in splits["train"]]).astype(np.float32)
    m_tr = np.stack([t.valid_mask for t in splits["train"]]).astype(bool)
    y_tr = np.stack([t.labels for t in splits["train"]]).astype(np.int64)
    mean_tr_6, std_tr_6 = fit_channel_stats(x_tr_raw, m_tr)

    x12_tr_raw = build_feature_representation(x_tr_raw, m_tr, "phys12")
    mean_tr_12, std_tr_12 = fit_channel_stats(x12_tr_raw, m_tr)

    prepared: Dict[str, Dict[str, Any]] = {}
    for sp in ("train", "val", "in_test", "dhubri_2021"):
        tiles = splits[sp]
        xr = np.stack([t.features for t in tiles]).astype(np.float32)
        mr = np.stack([t.valid_mask for t in tiles]).astype(bool)
        yr = np.stack([t.labels for t in tiles]).astype(np.int64)
        x6_norm = torch.from_numpy(apply_channel_normalization(xr, mr, mean_tr_6, std_tr_6, fill_invalid=0.0)).float()
        x12_raw = build_feature_representation(xr, mr, "phys12")
        x12_norm = torch.from_numpy(apply_channel_normalization(x12_raw, mr, mean_tr_12, std_tr_12, fill_invalid=0.0)).float()
        xr_fill = torch.from_numpy(np.where(mr[:, :, None, :, :] & np.isfinite(xr), xr, 0.0)).float()
        prepared[sp] = {
            "x6_norm": x6_norm,
            "x12_norm": x12_norm,
            "x6_raw": xr_fill,
            "mask": torch.from_numpy(mr).bool(),
            "labels": yr,
            "valid_any": np.any(mr, axis=1),
        }

    existing_p18_specs = [
        ("GeoShiftNet V2.1 (MultiSeed AdaBN C8 RadJitter)", "v2.1", CONT_CKPT_DIR / "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed42.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), "x6_norm"),
        ("GeoShiftNet V2.1 (C10 Raw6 SoftAdaBN)", "v2.1", CONT_CKPT_DIR / "C10_SiameseV2_Raw6_SoftAdaBN_seed42.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), "x6_norm"),
        ("GeoShiftNet V2.1 (C0 Raw6 Uniform)", "v2.1", CONT_CKPT_DIR / "C0_SiameseV2_Raw6_Uniform_seed42.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "batch", 0.1), "x6_norm"),
        ("GeoShiftNet V2.1 (C9 Raw6 GroupNorm)", "v2.1", CONT_CKPT_DIR / "C9_SiameseV2_Raw6_GroupNorm_seed42.pt", lambda: GeoShiftNetV2_1(6, 6, 32, "group", 0.1), "x6_norm"),
        ("GeoShiftNet V2.1 (C1 12ch Physics)", "v2.1", CONT_CKPT_DIR / "C1_SiameseV2_12chPhysics_Uniform_seed42.pt", lambda: GeoShiftNetV2_1(12, 6, 32, "batch", 0.1), "x12_norm"),
        ("Siamese U-Net Baseline (ep12)", "baseline-v1", CONT_CKPT_DIR / "siamese_unet_ep12_seed42.pt", lambda: SiameseUNetBaseline(6, 6), "x6_norm"),
        ("GeoShiftNet (Phase 18 CORAL Baseline)", "v1.0-coral", CKPT_ROOT / "geoshiftnet_coral_seed42.pt", lambda: GeoShiftNet(6, 32, 6), "x6_raw"),
    ]

    cached_probs: Dict[str, Dict[str, np.ndarray]] = {"val": {}, "in_test": {}, "dhubri_2021": {}}

    for label, ver, ckpt_path, factory, input_key in existing_p18_specs:
        if not ckpt_path.exists():
            continue
        model = factory()
        model.load_state_dict(_extract_state_dict(torch.load(ckpt_path, map_location="cpu", weights_only=True)), strict=True)
        model.eval()
        sha = _file_sha256(ckpt_path)[:16]
        params = sum(p.numel() for p in model.parameters())

        row: Dict[str, Any] = {
            "model_name": label,
            "family": ver,
            "checkpoint_sha256_prefix": sha,
            "params": params,
            "pretrained_source": "ORBINEX Phase18/V2 Checkpoint",
            "downstream_head": "End-to-End Trained Decoder",
            "splits": {},
        }
        for sp in ("val", "in_test", "dhubri_2021"):
            d = prepared[sp]
            rss0 = _current_rss_mb()
            t0 = time.perf_counter()
            res_out = model(d[input_key], d["mask"])
            lat_ms = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(d["x6_raw"])), 2)
            rss1 = _current_rss_mb()
            logits = res_out["logits"] if isinstance(res_out, dict) else res_out
            probs = F.softmax(logits, dim=1).permute(0, 2, 3, 1).numpy()
            cached_probs[sp][label] = probs
            metrics = _multiclass_metrics(probs, d["labels"], d["valid_any"])
            metrics["latency_ms_per_sample"] = lat_ms
            metrics["rss_mb"] = rss1
            metrics["rss_delta_mb"] = round(max(0.0, rss1 - rss0), 2)
            row["splits"][sp] = metrics
        out["phase18_comparisons"].append(row)
        print(f"[phase6] phase18 existing done: {label} (rss={row['splits']['dhubri_2021']['rss_mb']} MB)", flush=True)

    # TorchGeo Frozen Pretrained Encoders + Linear Readout fit ONLY on Bengaluru train split
    tg_p18_specs = [
        ("TorchGeo ResNet50 (SENTINEL2_RGB_SECO) + Linear Head", "torchgeo-seco", gm.resnet50, gm.ResNet50_Weights.SENTINEL2_RGB_SECO, "rgb_seco", "3ch [B04,B03,B02]"),
        ("TorchGeo ResNet18 (SENTINEL2_RGB_MOCO) + Linear Head", "torchgeo-moco", gm.resnet18, gm.ResNet18_Weights.SENTINEL2_RGB_MOCO, "rgb_moco", "3ch [B04,B03,B02]"),
        ("TorchGeo ResNet18 (SENTINEL2_ALL_MOCO, 6->13ch) + Linear Head", "torchgeo-moco-13", gm.resnet18, gm.ResNet18_Weights.SENTINEL2_ALL_MOCO, "all13_moco", "13ch S2 (7 bands zero-filled)"),
    ]

    for label, fam, fn, weights_enum, mode, chan_note in tg_p18_specs:
        backbone = fn(weights=weights_enum)
        extractor = FrozenResNetDenseExtractor(backbone)
        total_params = sum(p.numel() for p in backbone.parameters())

        # Extract spatial multi-scale features strictly from train split (upsampled 2x -> 64x64 then 32x32 map)
        tr_comp = _temporal_composite_s2(prepared["train"]["x6_raw"], prepared["train"]["mask"])
        tr_in = F.interpolate(_prepare_torchgeo_input(tr_comp, mode), size=(64, 64), mode="bilinear", align_corners=False)
        tr_feats = extractor.forward_spatial(tr_in, target_hw=(32, 32))

        with torch.enable_grad():
            head, mu, sd = _fit_linear_readout_train_only(
                tr_feats,
                prepared["train"]["labels"],
                np.any(m_tr, axis=1),
                num_classes=len(CANONICAL_CLASSES),
            )

        row = {
            "model_name": label,
            "family": fam,
            "checkpoint_sha256_prefix": Path(weights_enum.url).name,
            "params": total_params + sum(p.numel() for p in head.parameters()),
            "pretrained_source": f"TorchGeo {weights_enum.name} ({chan_note})",
            "downstream_head": "1-Layer Linear Readout (fit on Bengaluru train only)",
            "splits": {},
        }
        for sp in ("val", "in_test", "dhubri_2021"):
            d = prepared[sp]
            comp = _temporal_composite_s2(d["x6_raw"], d["mask"])
            rss0 = _current_rss_mb()
            t0 = time.perf_counter()
            inp = F.interpolate(_prepare_torchgeo_input(comp, mode), size=(64, 64), mode="bilinear", align_corners=False)
            feats = extractor.forward_spatial(inp, target_hw=(32, 32))
            feat_n = (feats.permute(0, 2, 3, 1) - mu.view(1, 1, 1, -1)) / sd.view(1, 1, 1, -1)
            logits_nhwc = head(feat_n)
            lat_ms = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(comp)), 2)
            rss1 = _current_rss_mb()
            probs = F.softmax(logits_nhwc, dim=-1).numpy()
            cached_probs[sp][label] = probs
            metrics = _multiclass_metrics(probs, d["labels"], d["valid_any"])
            metrics["latency_ms_per_sample"] = lat_ms
            metrics["rss_mb"] = rss1
            metrics["rss_delta_mb"] = round(max(0.0, rss1 - rss0), 2)
            row["splits"][sp] = metrics
        out["phase18_comparisons"].append(row)
        print(f"[phase6] phase18 torchgeo done: {label} (rss={row['splits']['dhubri_2021']['rss_mb']} MB)", flush=True)
        del backbone, extractor
        gc.collect()

    # Ensemble evaluation (check Bengaluru val FIRST — only recommend if val improves strictly)
    c8_name = "GeoShiftNet V2.1 (MultiSeed AdaBN C8 RadJitter)"
    unet_name = "Siamese U-Net Baseline (ep12)"
    seco_name = "TorchGeo ResNet50 (SENTINEL2_RGB_SECO) + Linear Head"
    for ens_name, m1, m2 in [
        ("Ensemble: GeoShiftNet V2.1 (C8) + Siamese U-Net (50/50)", c8_name, unet_name),
        ("Ensemble: GeoShiftNet V2.1 (C8) + TorchGeo ResNet50 SeCo Linear (50/50)", c8_name, seco_name),
    ]:
        if m1 in cached_probs["val"] and m2 in cached_probs["val"]:
            ens_row: Dict[str, Any] = {"ensemble_name": ens_name, "splits": {}}
            for sp in ("val", "in_test", "dhubri_2021"):
                p_avg = 0.5 * (cached_probs[sp][m1] + cached_probs[sp][m2])
                ens_row["splits"][sp] = _multiclass_metrics(p_avg, prepared[sp]["labels"], prepared[sp]["valid_any"])
            val_best_single = max(
                next(r["splits"]["val"]["macro_f1"] for r in out["phase18_comparisons"] if r["model_name"] == m1),
                next(r["splits"]["val"]["macro_f1"] for r in out["phase18_comparisons"] if r["model_name"] == m2),
            )
            ens_row["improves_bengaluru_val_macro_f1"] = ens_row["splits"]["val"]["macro_f1"] > val_best_single
            out["phase18_ensembles"].append(ens_row)

    del cached_probs, prepared, splits
    gc.collect()

    # =========================================================================
    # B. OSCD Sentinel-2 6ch Binary Urban Change Detection (19 Held-Out Cities)
    # =========================================================================
    oscd_npz = BENCH_ROOT / "oscd" / "oscd_change_chips.npz"
    if oscd_npz.exists():
        ds_tr = BiTemporalChangeAdapter(oscd_npz, "oscd-s2-change", split="train", resolution_m=10.0)
        ds_te = BiTemporalChangeAdapter(oscd_npz, "oscd-s2-change", split="test", resolution_m=10.0)
        x_oscd_tr = torch.stack([ds_tr[i].tensor_opt for i in range(len(ds_tr))])
        y_oscd_tr = np.stack([ds_tr[i].target.numpy() for i in range(len(ds_tr))])
        x_oscd_te = torch.stack([ds_te[i].tensor_opt for i in range(len(ds_te))])
        y_oscd_te = np.stack([ds_te[i].target.numpy() for i in range(len(ds_te))])

        # Existing ORBINEX supervised OSCD checkpoints (mini-batched to avoid large commit spikes)
        ckpt_mt = CKPT_ROOT / "multimodal" / "strategy_b_oscd_s2_change_seed42.pt"
        if ckpt_mt.exists():
            mt_net = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
            mt_net.load_state_dict(_extract_state_dict(torch.load(ckpt_mt, map_location="cpu", weights_only=True)), strict=True)
            mt_net.eval()
            rss0 = _current_rss_mb()
            t0 = time.perf_counter()
            mt_logits_list = [
                mt_net.forward_task("binary_change_detection", x_oscd_te[idx : idx + 4])["logits"]
                for idx in range(0, len(x_oscd_te), 4)
            ]
            logits = torch.cat(mt_logits_list, dim=0).numpy()
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_oscd_te)), 2)
            rss1 = _current_rss_mb()
            probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
            m = _binary_metrics_and_calibration(probs, y_oscd_te)
            m.update({"latency_ms_per_sample": lat, "rss_mb": rss1, "rss_delta_mb": round(max(0.0, rss1 - rss0), 2)})
            out["oscd_comparisons"].append({
                "model_name": "GeoShiftMultiTaskNet (Strategy B OSCD)",
                "params": sum(p.numel() for p in mt_net.parameters()),
                "downstream_head": "Supervised OSCD Change Head",
                "metrics": m,
            })
            print(f"[phase6] oscd existing done: GeoShiftMultiTaskNet (rss={rss1} MB)", flush=True)
            del mt_net, mt_logits_list, logits
            gc.collect()

        ckpt_v2 = CKPT_ROOT / "v2_95_mission" / "v2_oscd_s2_change_seed42.pt"
        if ckpt_v2.exists():
            v2_net = GeoShiftNetV2(hidden_dim=48)
            v2_net.load_state_dict(_extract_state_dict(torch.load(ckpt_v2, map_location="cpu", weights_only=True)), strict=True)
            v2_net.eval()
            rss0 = _current_rss_mb()
            t0 = time.perf_counter()
            v2_logits_list = [
                v2_net.forward_bitemporal(x_oscd_te[idx : idx + 4, 0], x_oscd_te[idx : idx + 4, 1], modality="s2_6ch", head_name="change")["logits"]
                for idx in range(0, len(x_oscd_te), 4)
            ]
            logits = torch.cat(v2_logits_list, dim=0).numpy()
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_oscd_te)), 2)
            rss1 = _current_rss_mb()
            probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
            m = _binary_metrics_and_calibration(probs, y_oscd_te)
            m.update({"latency_ms_per_sample": lat, "rss_mb": rss1, "rss_delta_mb": round(max(0.0, rss1 - rss0), 2)})
            out["oscd_comparisons"].append({
                "model_name": "GeoShiftNet V2 (s2_6ch stem)",
                "params": sum(p.numel() for p in v2_net.parameters()),
                "downstream_head": "Supervised OSCD Change Head",
                "metrics": m,
            })
            print(f"[phase6] oscd existing done: GeoShiftNet V2 (rss={rss1} MB)", flush=True)
            del v2_net, v2_logits_list, logits
            gc.collect()

        # Zero-Shot Cosine Feature Distance & Supervised Linear Probe on TorchGeo Pretrained Weights
        oscd_tg_specs = [
            ("TorchGeo ResNet50 (SENTINEL2_RGB_SECO)", gm.resnet50, gm.ResNet50_Weights.SENTINEL2_RGB_SECO, "rgb_seco", True),
            ("TorchGeo ResNet18 (SENTINEL2_RGB_MOCO)", gm.resnet18, gm.ResNet18_Weights.SENTINEL2_RGB_MOCO, "rgb_moco", False),
            ("TorchGeo ResNet18 (SENTINEL2_ALL_MOCO, 6->13ch)", gm.resnet18, gm.ResNet18_Weights.SENTINEL2_ALL_MOCO, "all13_moco", False),
        ]
        for label, fn, weights_enum, mode, fit_probe in oscd_tg_specs:
            backbone = fn(weights=weights_enum)
            extractor = FrozenResNetDenseExtractor(backbone)
            params = sum(p.numel() for p in backbone.parameters())

            rss0 = _current_rss_mb()
            t0 = time.perf_counter()
            cos_probs = extractor.cosine_change_prob(
                _prepare_torchgeo_input(x_oscd_te[:, 0], mode),
                _prepare_torchgeo_input(x_oscd_te[:, 1], mode),
                feat_hw=(64, 64),
                out_hw=(256, 256),
                batch_size=4,
            )
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_oscd_te)), 2)
            rss1 = _current_rss_mb()

            m_zs = _binary_metrics_and_calibration(cos_probs, y_oscd_te)
            m_zs.update({"latency_ms_per_sample": lat, "rss_mb": rss1, "rss_delta_mb": round(max(0.0, rss1 - rss0), 2)})
            out["oscd_comparisons"].append({
                "model_name": f"{label} — Zero-Shot Cosine Change",
                "params": params,
                "downstream_head": "None (Zero-Shot Feature Cosine Distance)",
                "metrics": m_zs,
            })
            print(f"[phase6] oscd zeroshot done: {label} (rss={m_zs['rss_mb']} MB)", flush=True)

            if fit_probe:
                # Stream train chips in batch_size=4 to sample pixels without allocating large 3D tensors (~15 MB vs ~1.3 GB)
                in1_tr = _prepare_torchgeo_input(x_oscd_tr[:, 0], mode)
                in2_tr = _prepare_torchgeo_input(x_oscd_tr[:, 1], mode)
                y_tr_64_all = F.interpolate(
                    torch.from_numpy(y_oscd_tr).float().unsqueeze(1),
                    size=(64, 64),
                    mode="nearest",
                ).squeeze(1)
                sample_x_list: List[torch.Tensor] = []
                sample_y_list: List[torch.Tensor] = []
                gen = torch.Generator().manual_seed(42)
                for idx in range(0, len(in1_tr), 4):
                    f1_b = extractor.forward_spatial(in1_tr[idx : idx + 4], target_hw=(64, 64), batch_size=4)
                    f2_b = extractor.forward_spatial(in2_tr[idx : idx + 4], target_hw=(64, 64), batch_size=4)
                    diff_b = torch.abs(f2_b - f1_b).permute(0, 2, 3, 1).reshape(-1, f1_b.shape[1])
                    y_b = (y_tr_64_all[idx : idx + 4] > 0.5).reshape(-1)
                    take = min(4800, diff_b.shape[0])
                    perm = torch.randperm(diff_b.shape[0], generator=gen)[:take]
                    sample_x_list.append(diff_b[perm])
                    sample_y_list.append(y_b[perm].float())
                    del f1_b, f2_b, diff_b
                x_tr_samp = torch.cat(sample_x_list, dim=0)
                y_tr_samp = torch.cat(sample_y_list, dim=0).numpy()
                del sample_x_list, sample_y_list, y_tr_64_all, in1_tr, in2_tr
                with torch.enable_grad():
                    head, mu, sd = _fit_binary_change_probe_train_only(
                        x_tr_samp.unsqueeze(0).unsqueeze(0).permute(0, 3, 1, 2),
                        y_tr_samp.reshape(1, 1, -1),
                    )
                del x_tr_samp, y_tr_samp
                rss0_p = _current_rss_mb()
                t0_p = time.perf_counter()
                logits_chunks: List[torch.Tensor] = []
                in1_te = _prepare_torchgeo_input(x_oscd_te[:, 0], mode)
                in2_te = _prepare_torchgeo_input(x_oscd_te[:, 1], mode)
                for idx in range(0, len(in1_te), 4):
                    f1_b = extractor.forward_spatial(in1_te[idx : idx + 4], target_hw=(64, 64), batch_size=4)
                    f2_b = extractor.forward_spatial(in2_te[idx : idx + 4], target_hw=(64, 64), batch_size=4)
                    diff_b = torch.abs(f2_b - f1_b).permute(0, 2, 3, 1)
                    lg_low = head((diff_b - mu.view(1, 1, 1, -1)) / sd.view(1, 1, 1, -1)).permute(0, 3, 1, 2)
                    logits_chunks.append(F.interpolate(lg_low, size=(256, 256), mode="bilinear", align_corners=False).squeeze(1))
                    del f1_b, f2_b, diff_b, lg_low
                logits_p = torch.cat(logits_chunks, dim=0).numpy()
                lat_p = round(((time.perf_counter() - t0_p) * 1000.0) / max(1, len(x_oscd_te)), 2)
                rss1_p = _current_rss_mb()
                probs_p = 1.0 / (1.0 + np.exp(-np.clip(logits_p, -20.0, 20.0)))
                m_p = _binary_metrics_and_calibration(probs_p, y_oscd_te)
                m_p.update({"latency_ms_per_sample": lat_p, "rss_mb": rss1_p, "rss_delta_mb": round(max(0.0, rss1_p - rss0_p), 2)})
                out["oscd_comparisons"].append({
                    "model_name": f"{label} + OSCD-Train Linear Head",
                    "params": params + sum(p.numel() for p in head.parameters()),
                    "downstream_head": "1-Layer Linear Binary Head (fit on OSCD train only)",
                    "metrics": m_p,
                })
                print(f"[phase6] oscd probe done: {label} (rss={m_p['rss_mb']} MB)", flush=True)

            del backbone, extractor
            gc.collect()

    # =========================================================================
    # C. Sentinel-1 SAR Pretrained Encoder Verification (SEN12MS-CR test_season_ood)
    # =========================================================================
    sen_npz = BENCH_ROOT / "sen12ms" / "sen12mscr_sar_opt_samples.npz"
    if sen_npz.exists():
        ds_sar = SEN12MSAdapter(sen_npz, split="test_season_ood")
        x_sar = torch.stack([ds_sar[i].tensor_sar for i in range(len(ds_sar))])  # (12, 2, 128, 128) in dB
        x_sar_n = (x_sar - S1_DB_MEAN) / S1_DB_STD
        s1_backbone = gm.resnet50(weights=gm.ResNet50_Weights.SENTINEL1_ALL_MOCO)
        s1_ext = FrozenResNetDenseExtractor(s1_backbone)
        rss0 = _current_rss_mb()
        t0 = time.perf_counter()
        feats_sar = s1_ext.forward_spatial(x_sar_n, target_hw=(128, 128))
        lat_sar = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_sar)), 2)
        rss1 = _current_rss_mb()
        out["sen12ms_sar_verification"] = {
            "model_name": "TorchGeo ResNet50 (SENTINEL1_ALL_MOCO)",
            "weights_size_mb": 94.35,
            "params": sum(p.numel() for p in s1_backbone.parameters()),
            "samples_evaluated": int(len(ds_sar)),
            "input_shape": list(x_sar.shape),
            "feature_map_shape": list(feats_sar.shape),
            "all_finite": bool(torch.isfinite(feats_sar).all().item()),
            "latency_ms_per_sample": lat_sar,
            "rss_mb": rss1,
            "rss_delta_mb": round(max(0.0, rss1 - rss0), 2),
            "note": "Encoder verified on Sentinel-1 VV/VH dB cubes; downstream SAR change decoder required for pixel change masks.",
        }
        del s1_backbone, s1_ext
        gc.collect()

    out["rss_after_mb"] = _current_rss_mb()
    if output_path is not None:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(out, indent=2), encoding="utf-8")
    return out


def analyze_dhubri_geographic_generalisation() -> Dict[str, Any]:
    """Computes empirical geographic/spectral/class/calibration shift report (zero target training)."""
    splits = get_frozen_splits()
    return analyze_split_and_spectral_shift(splits)
