"""ORBINEX Phase 5 — Verified Model Integration, Channel/Sensor Guards & CPU Benchmark Harness.

Evaluates ONLY existing checkpoints on disk (zero training / fine-tuning) across geographically
and temporally disjoint cached test splits. Reports P/R/F1/IoU/FPR/FNR/ECE/Entropy/Latency/Memory
per dataset & sensor without mixing incompatible tasks into one synthetic number.
"""

from __future__ import annotations

import ctypes
import gc
import hashlib
import json
import os
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
import torch.nn.functional as F

from ..config import CANONICAL_CLASSES, IGNORE_INDEX
from ..data.preprocessing import apply_channel_normalization, fit_channel_stats
from ..evaluation.metrics import compute_classification_report, compute_ece
from ..models.baselines import SiameseUNetBaseline
from ..models.geoshiftnet import GeoShiftNet
from ..multimodal.adapters import (
    BiTemporalChangeAdapter,
    SEN12MSAdapter,
    SpaceNetAdapter,
    XView2Adapter,
)
from ..multimodal.architecture import GeoShiftMultiTaskNet
from ..v2.continuation_v2 import GeoShiftNetV2_1
from ..v2.diagnose_shift_v2 import CONT_CKPT_DIR, get_frozen_splits
from ..v2.models_v2 import GeoShiftNetV2

REPO_ROOT = Path(__file__).resolve().parents[3]
CKPT_ROOT = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "models" / "checkpoints"
BENCH_ROOT = REPO_ROOT / ".cache" / "orbinex-multimodal" / "ai_benchmark"


def _extract_state_dict(loaded: Any) -> Dict[str, torch.Tensor]:
    if isinstance(loaded, dict):
        for k in ("model_state_dict", "state_dict"):
            if k in loaded and isinstance(loaded[k], dict):
                return loaded[k]
    return loaded


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def verify_model_input_contract(
    *,
    model_id: str,
    expected_channels: int,
    expected_band_order: Sequence[str],
    expected_sensor: str,
    supplied_channels: int,
    supplied_band_order: Sequence[str],
    supplied_sensor: str,
    checkpoint_path: Optional[Path] = None,
    sar_channels_expected: Optional[int] = None,
    sar_channels_supplied: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Validates model checkpoint presence, input channel count, band order, sensor family,
    and multimodal SAR channel compatibility before executing inference.
    """
    if checkpoint_path is not None and not checkpoint_path.exists():
        return {
            "compatible": False,
            "code": "CHECKPOINT_MISSING",
            "reason": f"Checkpoint file not found on disk: {checkpoint_path}",
            "model_id": model_id,
        }

    if expected_sensor.lower() != supplied_sensor.lower():
        # Block e.g. Sentinel-2 multispectral fed into RGB-only model or vice versa
        if ("rgb" in expected_sensor.lower() and "sentinel-2" in supplied_sensor.lower()) or (
            "sentinel-2" in expected_sensor.lower() and "rgb" in supplied_sensor.lower()
        ):
            return {
                "compatible": False,
                "code": "MODEL_SENSOR_MISMATCH",
                "reason": f"Model '{model_id}' expects '{expected_sensor}', received '{supplied_sensor}'.",
                "model_id": model_id,
            }

    if int(supplied_channels) != int(expected_channels):
        return {
            "compatible": False,
            "code": "MODEL_CHANNEL_MISMATCH",
            "reason": f"Model '{model_id}' expects {expected_channels} channels {list(expected_band_order)}, received {supplied_channels} channels {list(supplied_band_order)}.",
            "model_id": model_id,
        }

    if list(supplied_band_order) != list(expected_band_order):
        return {
            "compatible": False,
            "code": "MODEL_BAND_ORDER_MISMATCH",
            "reason": f"Expected band order {list(expected_band_order)}, got {list(supplied_band_order)}.",
            "model_id": model_id,
        }

    if sar_channels_expected is not None and sar_channels_supplied != sar_channels_expected:
        return {
            "compatible": False,
            "code": "MULTIMODAL_CHANNEL_MISMATCH",
            "reason": f"Multimodal SAR encoder expects {sar_channels_expected} channels (VV, VH), received {sar_channels_supplied}.",
            "model_id": model_id,
        }

    sha = _file_sha256(checkpoint_path) if checkpoint_path is not None else None
    return {
        "compatible": True,
        "code": "VERIFIED_COMPATIBLE",
        "model_id": model_id,
        "checkpoint_path": str(checkpoint_path.relative_to(REPO_ROOT)) if checkpoint_path else None,
        "checkpoint_sha256": sha,
        "expected_channels": expected_channels,
        "expected_band_order": list(expected_band_order),
        "expected_sensor": expected_sensor,
        "device": "cpu",
    }


def _binary_metrics_and_calibration(probs: np.ndarray, targets: np.ndarray) -> Dict[str, Any]:
    yt = (targets > 0.5).astype(np.int64).ravel()
    p = np.clip(probs.astype(np.float64).ravel(), 1e-7, 1.0 - 1e-7)
    preds = (p >= 0.5).astype(np.int64)

    tp = int(np.sum((preds == 1) & (yt == 1)))
    fp = int(np.sum((preds == 1) & (yt == 0)))
    fn = int(np.sum((preds == 0) & (yt == 1)))
    tn = int(np.sum((preds == 0) & (yt == 0)))

    prec = tp / max(tp + fp, 1)
    rec = tp / max(tp + fn, 1)
    f1 = (2.0 * prec * rec) / max(prec + rec, 1e-8)
    iou = tp / max(tp + fp + fn, 1)
    fpr = fp / max(fp + tn, 1)
    fnr = fn / max(fn + tp, 1)

    p2 = np.stack([1.0 - p, p], axis=-1)
    ece = compute_ece(p2, yt, n_bins=10)
    ent = -(p * np.log(p) + (1.0 - p) * np.log(1.0 - p)) / np.log(2.0)

    return {
        "precision": round(prec, 4),
        "recall": round(rec, 4),
        "f1": round(f1, 4),
        "iou": round(iou, 4),
        "fpr": round(fpr, 4),
        "fnr": round(fnr, 4),
        "overall_accuracy": round((tp + tn) / max(len(yt), 1), 4),
        "ece": round(float(ece), 5),
        "mean_entropy": round(float(np.mean(ent)), 4),
        "support_positive_px": int(tp + fn),
        "support_total_px": int(len(yt)),
    }


def _multiclass_metrics(probs_nhwc: np.ndarray, y_true: np.ndarray, mask: np.ndarray) -> Dict[str, Any]:
    c_count = probs_nhwc.shape[-1]
    cls_names = CANONICAL_CLASSES if c_count == len(CANONICAL_CLASSES) else tuple(f"class_{i}" for i in range(c_count))
    rep = compute_classification_report(y_true, probs_nhwc, accepted_mask=mask, class_names=cls_names)
    cm = np.asarray(rep.confusion_matrix, dtype=np.float64)
    total = np.sum(cm)
    fprs: List[float] = []
    fnrs: List[float] = []
    prec_vals: List[float] = []
    rec_vals: List[float] = []
    for c_name, stats in rep.per_class.items():
        if stats.get("support", 0) > 0:
            prec_vals.append(float(stats.get("precision", 0.0)))
            rec_vals.append(float(stats.get("recall", 0.0)))
    for c in range(cm.shape[0]):
        tp = cm[c, c]
        fn = np.sum(cm[c, :]) - tp
        fp = np.sum(cm[:, c]) - tp
        tn = total - tp - fn - fp
        if (tp + fn) > 0:
            fnrs.append(float(fn / max(tp + fn, 1.0)))
            fprs.append(float(fp / max(fp + tn, 1.0)))

    flat_p = np.clip(probs_nhwc[mask & (y_true >= 0)], 1e-7, 1.0)
    ent = -np.sum(flat_p * np.log(flat_p), axis=-1) / np.log(float(probs_nhwc.shape[-1]))
    return {
        "precision_macro": round(float(np.mean(prec_vals)) if prec_vals else 0.0, 4),
        "recall_macro": round(float(np.mean(rec_vals)) if rec_vals else 0.0, 4),
        "macro_f1": round(float(rep.macro_f1), 4),
        "mean_iou": round(float(rep.mean_iou), 4),
        "overall_accuracy": round(float(rep.overall_accuracy), 4),
        "macro_fpr": round(float(np.mean(fprs)) if fprs else 0.0, 4),
        "macro_fnr": round(float(np.mean(fnrs)) if fnrs else 0.0, 4),
        "ece": round(float(rep.ece), 5),
        "mean_entropy": round(float(np.mean(ent)) if ent.size else 0.0, 4),
        "valid_pixels": int(rep.num_valid_pixels),
    }


def _current_rss_mb() -> float:
    """Reads actual process Resident Set Size via OS native API without external dependencies."""
    if sys.platform == "win32":
        from ctypes import wintypes

        class _MEM_COUNTERS(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD),
                ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t),
                ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t),
                ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = _MEM_COUNTERS()
        counters.cb = ctypes.sizeof(counters)
        GetCurrentProcess = ctypes.windll.kernel32.GetCurrentProcess
        GetCurrentProcess.restype = wintypes.HANDLE
        GetProcessMemoryInfo = ctypes.windll.psapi.GetProcessMemoryInfo
        GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(_MEM_COUNTERS), wintypes.DWORD]
        GetProcessMemoryInfo.restype = wintypes.BOOL

        if GetProcessMemoryInfo(GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return round(counters.WorkingSetSize / (1024.0 * 1024.0), 2)
        return 0.0
    import resource
    return round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024.0, 2)


@torch.no_grad()
def run_phase5_cpu_benchmarks() -> Dict[str, Any]:
    """
    Runs independent CPU inference benchmarks on cached held-out geographic/disaster/city splits
    using verified checkpoints on disk without any new training.
    """
    torch.set_num_threads(min(4, os.cpu_count() or 2))
    results: Dict[str, Any] = {
        "generated_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "device": "cpu",
        "retraining_performed": False,
        "rss_before_mb": _current_rss_mb(),
        "benchmarks": [],
    }

    # ------------------------------------------------------------------
    # 1. Phase18 Real Sentinel-2 6ch (Bengaluru Holdout + Dhubri OOD)
    # ------------------------------------------------------------------
    splits = get_frozen_splits()
    x_tr_raw = np.stack([t.features for t in splits["train"]]).astype(np.float32)
    m_tr = np.stack([t.valid_mask for t in splits["train"]]).astype(bool)
    mean_tr, std_tr = fit_channel_stats(x_tr_raw, m_tr)  # fit strictly on train split ONLY (0 test leakage)

    eval_sets = {}
    raw_sets = {}
    for sname in ("in_test", "dhubri_2021"):
        tiles = splits[sname]
        xr = np.stack([t.features for t in tiles]).astype(np.float32)
        mr = np.stack([t.valid_mask for t in tiles]).astype(bool)
        yr = np.stack([t.labels for t in tiles]).astype(np.int64)
        xn = torch.from_numpy(apply_channel_normalization(xr, mr, mean_tr, std_tr, fill_invalid=0.0)).float()
        xr_fill = torch.from_numpy(np.where(mr[:, :, None, :, :] & np.isfinite(xr), xr, 0.0)).float()
        mt = torch.from_numpy(mr).bool()
        eval_sets[sname] = (xn, mt, yr, np.any(mr, axis=1))
        raw_sets[sname] = (xr_fill, mt, yr, np.any(mr, axis=1))

    phase18_specs = [
        (
            "GeoShiftNet V2.1 (C8 Raw6 RadJitter)",
            "v2.1-continuation",
            CONT_CKPT_DIR / "MultiSeed_AdaBN_C8_SiameseV2_Raw6_RadJitter_seed42.pt",
            lambda: GeoShiftNetV2_1(in_channels=6, num_classes=6, base_dim=32, norm_kind="batch", dropout=0.1),
            True,
        ),
        (
            "GeoShiftNet (Phase 18 CORAL Baseline)",
            "v1.0-coral",
            CKPT_ROOT / "geoshiftnet_coral_seed42.pt",
            lambda: GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6),
            False,
        ),
        (
            "Siamese U-Net Baseline (ep12)",
            "baseline-v1",
            CONT_CKPT_DIR / "siamese_unet_ep12_seed42.pt",
            lambda: SiameseUNetBaseline(in_channels=6, num_classes=6),
            True,
        ),
    ]

    for model_label, version, ckpt_path, factory, use_normalized in phase18_specs:
        if not ckpt_path.exists():
            continue
        model = factory()
        sd = _extract_state_dict(torch.load(ckpt_path, map_location="cpu", weights_only=True))
        model.load_state_dict(sd, strict=True)
        model.eval()
        sha = _file_sha256(ckpt_path)

        for split_key, split_desc in [
            ("in_test", "Bengaluru 2021 Geographically Held-Out Test Block"),
            ("dhubri_2021", "Dhubri Brahmaputra 2021 Cross-Region Geographic OOD"),
        ]:
            xn, mt, yr, m_any = (eval_sets if use_normalized else raw_sets)[split_key]
            t0 = time.perf_counter()
            out = model(xn, mt)
            latency_ms = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(xn)), 2)
            logits = out["logits"] if isinstance(out, dict) else out
            probs = F.softmax(logits, dim=1).permute(0, 2, 3, 1).numpy()
            metrics = _multiclass_metrics(probs, yr, m_any)
            results["benchmarks"].append({
                "dataset": f"phase18_real ({split_key})",
                "split_description": split_desc,
                "sensor": "Sentinel-2 L2A (6ch B02,B03,B04,B08,B11,B12)",
                "gsd_m": 10.0,
                "task": "6-class Land-Cover Semantic Segmentation",
                "model_name": model_label,
                "model_version": version,
                "checkpoint_sha256_prefix": sha[:16],
                "samples_evaluated": int(len(xn)),
                "latency_ms_per_sample": latency_ms,
                "rss_memory_mb": _current_rss_mb(),
                "metrics": metrics,
            })

    # ------------------------------------------------------------------
    # 2. OSCD Sentinel-2 6ch Change Detection (`splits == 'test'`)
    # ------------------------------------------------------------------
    oscd_npz = BENCH_ROOT / "oscd" / "oscd_change_chips.npz"
    if oscd_npz.exists():
        ds_oscd = BiTemporalChangeAdapter(oscd_npz, "oscd-s2-change", split="test", resolution_m=10.0)
        x_seq = torch.stack([ds_oscd[i].tensor_opt for i in range(len(ds_oscd))])
        y_tgt = np.stack([ds_oscd[i].target.numpy() for i in range(len(ds_oscd))])

        ckpt_mt = CKPT_ROOT / "multimodal" / "strategy_b_oscd_s2_change_seed42.pt"
        if ckpt_mt.exists():
            mt_net = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
            mt_net.load_state_dict(_extract_state_dict(torch.load(ckpt_mt, map_location="cpu", weights_only=True)), strict=True)
            mt_net.eval()
            t0 = time.perf_counter()
            logits = mt_net.forward_task("binary_change_detection", x_seq)["logits"].numpy()
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_seq)), 2)
            probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
            results["benchmarks"].append({
                "dataset": "OSCD (test cities)",
                "split_description": f"Unseen test cities ({len(ds_oscd)} chips @ 256x256)",
                "sensor": "Sentinel-2 L2A (6ch)",
                "gsd_m": 10.0,
                "task": "Binary Urban Change Detection",
                "model_name": "GeoShiftMultiTaskNet (Strategy B OSCD)",
                "model_version": "multimodal-v1",
                "checkpoint_sha256_prefix": _file_sha256(ckpt_mt)[:16],
                "samples_evaluated": int(len(ds_oscd)),
                "latency_ms_per_sample": lat,
                "rss_memory_mb": _current_rss_mb(),
                "metrics": _binary_metrics_and_calibration(probs, y_tgt),
            })

        ckpt_v2 = CKPT_ROOT / "v2_95_mission" / "v2_oscd_s2_change_seed42.pt"
        if ckpt_v2.exists():
            v2_net = GeoShiftNetV2(hidden_dim=48)
            v2_net.load_state_dict(_extract_state_dict(torch.load(ckpt_v2, map_location="cpu", weights_only=True)), strict=True)
            v2_net.eval()
            t0 = time.perf_counter()
            logits = v2_net.forward_bitemporal(x_seq[:, 0], x_seq[:, 1], modality="s2_6ch", head_name="change")["logits"].numpy()
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_seq)), 2)
            probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
            results["benchmarks"].append({
                "dataset": "OSCD (test cities)",
                "split_description": f"Unseen test cities ({len(ds_oscd)} chips @ 256x256)",
                "sensor": "Sentinel-2 L2A (6ch)",
                "gsd_m": 10.0,
                "task": "Binary Urban Change Detection",
                "model_name": "GeoShiftNet V2 (s2_6ch stem)",
                "model_version": "v2.0",
                "checkpoint_sha256_prefix": _file_sha256(ckpt_v2)[:16],
                "samples_evaluated": int(len(ds_oscd)),
                "latency_ms_per_sample": lat,
                "rss_memory_mb": _current_rss_mb(),
                "metrics": _binary_metrics_and_calibration(probs, y_tgt),
            })

    # ------------------------------------------------------------------
    # 3. SEN12MS-CR Multi-Sensor (SAR 2ch + S2 6ch, seasonal holdout)
    # ------------------------------------------------------------------
    sen_npz = BENCH_ROOT / "sen12ms" / "sen12mscr_sar_opt_samples.npz"
    ckpt_sen = CKPT_ROOT / "multimodal" / "strategy_b_sen12ms_sar_opt_seed42.pt"
    if sen_npz.exists() and ckpt_sen.exists():
        ds_sen = SEN12MSAdapter(sen_npz, split="test_season_ood", use_cloudy_opt=True)
        if len(ds_sen) == 0:
            ds_sen = SEN12MSAdapter(sen_npz, split="val", use_cloudy_opt=True)
        mt_sen = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
        mt_sen.load_state_dict(torch.load(ckpt_sen, map_location="cpu", weights_only=True), strict=True)
        mt_sen.eval()

        x_opt = torch.stack([ds_sen[i].tensor_opt for i in range(len(ds_sen))])
        x_sar = torch.stack([ds_sen[i].tensor_sar for i in range(len(ds_sen))])
        y_sen = np.stack([ds_sen[i].target.numpy() for i in range(len(ds_sen))])
        m_sen = np.stack([ds_sen[i].valid_mask.numpy() for i in range(len(ds_sen))])

        for mode_label, sar_in in [("Optical+SAR Late/Gated Fusion", x_sar), ("Optical Only Ablation", None)]:
            t0 = time.perf_counter()
            out = mt_sen.forward_task("multisensor_sar_optical_lc", x_opt, x_sar=sar_in)
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_opt)), 2)
            probs = F.softmax(out["logits"], dim=1).permute(0, 2, 3, 1).numpy()
            results["benchmarks"].append({
                "dataset": f"SEN12MS-CR ({ds_sen.split} split, weak spectral ref)",
                "split_description": f"Cloudy S2 + SAR dual-pol ({mode_label}; labels from spectral indices, not manual ground truth)",
                "sensor": "Sentinel-1 (VV,VH) + Sentinel-2 L2A (6ch)" if sar_in is not None else "Sentinel-2 L2A (6ch)",
                "gsd_m": 10.0,
                "task": "4/6-class Multi-Sensor Surface Classification (Weak-Label Reference)",
                "model_name": "GeoShiftMultiTaskNet (Strategy B SEN12MS)",
                "model_version": "multimodal-v1",
                "checkpoint_sha256_prefix": _file_sha256(ckpt_sen)[:16],
                "samples_evaluated": int(len(ds_sen)),
                "latency_ms_per_sample": lat,
                "rss_memory_mb": _current_rss_mb(),
                "metrics": _multiclass_metrics(probs, y_sen, m_sen),
            })

    # ------------------------------------------------------------------
    # 4. LEVIR-CD VHR Building Change (`splits == 'test'`)
    # ------------------------------------------------------------------
    levir_npz = BENCH_ROOT / "levir_cd" / "levir_cd_samples.npz"
    ckpt_levir_v2 = CKPT_ROOT / "v2_95_mission" / "v2_levir_building_change_seed42.pt"
    if levir_npz.exists() and ckpt_levir_v2.exists():
        d_lev = np.load(levir_npz, allow_pickle=True)
        keep = [i for i, s in enumerate(d_lev["splits"]) if str(s) == "test"]
        if keep:
            t1 = torch.from_numpy(d_lev["t1"][keep].astype(np.float32))
            t2 = torch.from_numpy(d_lev["t2"][keep].astype(np.float32))
            y_lev = d_lev["mask"][keep].astype(np.float32)
            v2_lev = GeoShiftNetV2(hidden_dim=48)
            v2_lev.load_state_dict(torch.load(ckpt_levir_v2, map_location="cpu", weights_only=True), strict=True)
            v2_lev.eval()
            t0 = time.perf_counter()
            logits = v2_lev.forward_bitemporal(t1, t2, modality="vhr_rgb", head_name="change")["logits"].numpy()
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(t1)), 2)
            probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
            results["benchmarks"].append({
                "dataset": "LEVIR-CD (test split)",
                "split_description": f"Disjoint test patches ({len(keep)} chips @ 256x256)",
                "sensor": "VHR Optical RGB (3ch)",
                "gsd_m": 0.5,
                "task": "VHR Building Change Detection",
                "model_name": "GeoShiftNet V2 (stem_vhr_rgb)",
                "model_version": "v2.0",
                "checkpoint_sha256_prefix": _file_sha256(ckpt_levir_v2)[:16],
                "samples_evaluated": int(len(keep)),
                "latency_ms_per_sample": lat,
                "rss_memory_mb": _current_rss_mb(),
                "metrics": _binary_metrics_and_calibration(probs, y_lev),
            })
            del t1, t2, y_lev, logits, probs, v2_lev
        gc.collect()

    # ------------------------------------------------------------------
    # 5. XView2 (`test`) & SpaceNet Buildings (`test`, non-Vegas OOD)
    # ------------------------------------------------------------------
    xv_npz = BENCH_ROOT / "xview2" / "xview2_disaster_samples.npz"
    ckpt_xv = CKPT_ROOT / "multimodal" / "strategy_b_xview2_damage_seed42.pt"
    if xv_npz.exists() and ckpt_xv.exists():
        ds_xv = XView2Adapter(xv_npz, split="test")
        if len(ds_xv) > 0:
            mt_xv = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
            mt_xv.load_state_dict(torch.load(ckpt_xv, map_location="cpu", weights_only=True), strict=True)
            mt_xv.eval()
            t0 = time.perf_counter()
            prob_chunks = []
            y_chunks = []
            for idx_xv in range(len(ds_xv)):
                s_xv = ds_xv[idx_xv]
                x_one = s_xv.tensor_opt.unsqueeze(0)
                out_one = mt_xv.forward_task("xview2_building_damage_5", x_one)
                prob_chunks.append(F.softmax(out_one["logits"], dim=1).permute(0, 2, 3, 1).numpy())
                y_chunks.append(s_xv.target.numpy()[None, ...])
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(ds_xv)), 2)
            probs = np.concatenate(prob_chunks, axis=0)
            y_xv = np.concatenate(y_chunks, axis=0)
            m_xv = np.ones_like(y_xv, dtype=bool)
            results["benchmarks"].append({
                "dataset": "xView2 (test disasters)",
                "split_description": f"Held-out disasters ({len(ds_xv)} pre/post pairs)",
                "sensor": "VHR Optical RGB (zero-padded to 6ch encoder)",
                "gsd_m": 0.5,
                "task": "5-class Post-Disaster Building Damage",
                "model_name": "GeoShiftMultiTaskNet (Strategy B xView2)",
                "model_version": "multimodal-v1",
                "checkpoint_sha256_prefix": _file_sha256(ckpt_xv)[:16],
                "samples_evaluated": int(len(ds_xv)),
                "latency_ms_per_sample": lat,
                "rss_memory_mb": _current_rss_mb(),
                "metrics": _multiclass_metrics(probs, y_xv, m_xv),
            })
            del probs, prob_chunks, y_chunks, y_xv, m_xv, mt_xv
            gc.collect()

    sn_npz = BENCH_ROOT / "spacenet" / "spacenet_samples.npz"
    ckpt_sn = CKPT_ROOT / "multimodal" / "strategy_b_spacenet_buildings_seed42.pt"
    if sn_npz.exists() and ckpt_sn.exists():
        ds_sn = SpaceNetAdapter(sn_npz, task="building", split="test")
        if len(ds_sn) > 0:
            x_sn = torch.stack([ds_sn[i].tensor_opt for i in range(len(ds_sn))])
            y_sn = np.stack([ds_sn[i].target.numpy() for i in range(len(ds_sn))])
            mt_sn = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
            mt_sn.load_state_dict(torch.load(ckpt_sn, map_location="cpu", weights_only=True), strict=True)
            mt_sn.eval()
            t0 = time.perf_counter()
            logits = mt_sn.forward_task("spacenet_building_extraction", x_sn)["logits"].numpy()
            lat = round(((time.perf_counter() - t0) * 1000.0) / max(1, len(x_sn)), 2)
            probs = 1.0 / (1.0 + np.exp(-np.clip(logits, -20.0, 20.0)))
            results["benchmarks"].append({
                "dataset": "SpaceNet Buildings (OOD non-Vegas)",
                "split_description": f"Vegas-trained -> non-Vegas OOD test ({len(ds_sn)} tiles)",
                "sensor": "VHR Optical RGB (zero-padded to 6ch encoder)",
                "gsd_m": 0.5,
                "task": "Building Footprint Extraction",
                "model_name": "GeoShiftMultiTaskNet (Strategy B SpaceNet)",
                "model_version": "multimodal-v1",
                "checkpoint_sha256_prefix": _file_sha256(ckpt_sn)[:16],
                "samples_evaluated": int(len(ds_sn)),
                "latency_ms_per_sample": lat,
                "rss_memory_mb": _current_rss_mb(),
                "metrics": _binary_metrics_and_calibration(probs, y_sn),
            })

    results["rss_after_mb"] = _current_rss_mb()
    out_path = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "phase5_benchmark_results.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(results, indent=2), encoding="utf-8")
    return results
