"""Phase 5/9 Reproducible Research Experiment Runner, Benchmarks, Ablations & JSON Registry."""

from __future__ import annotations

import json
import os
import platform
import tempfile
import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch

from ..config import CANONICAL_CLASSES, DEFAULT_RESEARCH_CACHE, get_runtime_capabilities, set_global_seed
from ..data.splits import (
    DatasetSplit,
    geographic_block_split,
    leave_one_region_out_split,
    random_baseline_split,
    temporal_holdout_split,
)
from ..data.tiling import GeoTile, extract_tiles
from ..drift.detector import detect_distribution_shift
from ..evaluation.leakage_checks import check_spatial_leakage, check_temporal_leakage
from ..evaluation.metrics import compute_classification_report
from ..evaluation.validation_engine import ValidationGateCriteria, run_validation_gates
from ..models.baselines import ClassicalTabularBaseline, train_and_eval_torch_baseline
from ..models.geoshiftnet import GeoShiftNet
from ..models.selective_prediction import compute_risk_coverage_curve
from ..training.trainer import evaluate_geoshiftnet_with_gates, train_geoshiftnet


@dataclass
class ExperimentRecord:
    experiment_id: str
    research_question: str
    hypothesis: str
    dataset_id: str
    dataset_version: str
    region: str
    model_architecture: str
    split_strategy: str
    seed: int
    hyperparameters: Dict[str, Any]
    hardware: Dict[str, Any]
    metrics: Dict[str, Any]
    validation: Dict[str, Any]
    checkpoint_path: Optional[str]
    source_type: str
    created_at: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class ExperimentManager:
    """Stores reproducible experiment configs, metrics, and baseline/ablation comparisons."""

    def __init__(self, store_path: Optional[str | Path] = None) -> None:
        self.path = Path(store_path) if store_path else (DEFAULT_RESEARCH_CACHE / "experiments.json")

    def list_experiments(self) -> List[Dict[str, Any]]:
        if not self.path.exists():
            return []
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                data = json.load(f)
            return data if isinstance(data, list) else []
        except Exception:
            return []

    def get_experiment(self, exp_id: str) -> Optional[Dict[str, Any]]:
        for exp in self.list_experiments():
            if exp.get("experiment_id") == exp_id:
                return exp
        return None

    def save_experiment(self, rec: ExperimentRecord) -> Dict[str, Any]:
        all_exps = self.list_experiments()
        d = rec.to_dict()
        all_exps.insert(0, d)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=str(self.path.parent), prefix=".exp_", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(all_exps[:200], f, indent=2)
            os.replace(tmp, self.path)
        except Exception:
            if os.path.exists(tmp):
                os.unlink(tmp)
            raise
        return d


def generate_synthetic_multidomain_benchmark(seed: int = 42, tile_size: int = 16) -> Tuple[List[GeoTile], List[GeoTile]]:
    """Generates a clearly-labelled synthetic 2-region multispectral SITS dataset.

    Models spectral signatures for 6 classes across `source_region` (Period T1: 2022)
    and shifted `target_region` (Period T2: 2024 with covariate shift & partial cloud masks).
    Strictly tagged `synthetic_test_fixture` so validation gates never claim real-world verification.
    """
    rng = np.random.default_rng(seed)

    # Canonical class spectral prototypes (Blue, Green, Red, NIR, SWIR1, SWIR2)
    prototypes = np.array(
        [
            [0.05, 0.09, 0.04, 0.45, 0.16, 0.08],  # 0: Vegetation
            [0.04, 0.07, 0.03, 0.02, 0.01, 0.01],  # 1: Water
            [0.14, 0.16, 0.19, 0.21, 0.30, 0.27],  # 2: Built-up
            [0.16, 0.20, 0.24, 0.28, 0.38, 0.35],  # 3: Bare soil / sediment
            [0.07, 0.12, 0.09, 0.36, 0.22, 0.12],  # 4: Cropland
            [0.05, 0.10, 0.06, 0.24, 0.10, 0.06],  # 5: Wetland
        ],
        dtype=np.float32,
    )

    def _build_region(region_id: str, bounds: Tuple[float, float, float, float], dates: Tuple[str, ...], shift_bias: np.ndarray, shift_scale: float) -> List[GeoTile]:
        h, w, t_steps = tile_size * 2, tile_size * 2, len(dates)
        lbl = np.zeros((h, w), dtype=np.int64)
        # Partition into structured spatial patches across all 6 classes
        cell = max(4, h // 6)
        for cls_id in range(6):
            r0 = (cls_id // 2) * (h // 3)
            r1 = h if cls_id // 2 == 2 else (cls_id // 2 + 1) * (h // 3)
            c0 = (cls_id % 2) * (w // 2)
            c1 = w if cls_id % 2 == 1 else w // 2
            lbl[r0:r1, c0:c1] = cls_id

        cube = np.zeros((t_steps, 6, h, w), dtype=np.float32)
        mask = np.ones((t_steps, h, w), dtype=bool)
        for t in range(t_steps):
            seasonal = 1.0 + 0.08 * np.sin(t * np.pi / 2.0)
            for y in range(h):
                for x in range(w):
                    base = prototypes[lbl[y, x]] * seasonal * shift_scale + shift_bias
                    cube[t, :, y, x] = np.clip(base + rng.normal(0.0, 0.018, size=6), 0.0, 1.0)
            # Inject 10% simulated cloud mask on one frame
            if t == 1:
                mask[t, : max(2, h // 5), : max(2, w // 4)] = False

        # Deliberate OOD corner patch in target domain when shift_scale != 1.0
        if shift_scale > 1.0:
            cube[:, :, -4:, -4:] = 0.85  # anomalous bright glare/unseen distribution

        return extract_tiles(
            cube=cube,
            valid_mask=mask,
            bounds=bounds,
            crs="EPSG:4326",
            scene_id=f"{region_id}_synth",
            region_id=region_id,
            acquisition_dates=dates,
            tile_size=tile_size,
            labels=lbl,
            source_type="synthetic_test_fixture",
        )

    src_tiles = _build_region(
        "source_bengaluru_synth",
        (77.50, 12.90, 77.70, 13.10),
        ("2022-01-15", "2022-03-10", "2022-05-05"),
        shift_bias=np.zeros(6, dtype=np.float32),
        shift_scale=1.0,
    )
    tgt_tiles = _build_region(
        "target_dhubri_synth",
        (89.88, 25.93, 90.08, 26.11),
        ("2024-01-15", "2024-03-09", "2024-04-20"),
        shift_bias=np.array([0.02, 0.02, 0.03, -0.02, 0.03, 0.02], dtype=np.float32),
        shift_scale=1.06,
    )
    return src_tiles, tgt_tiles


def run_benchmark_and_ablations(
    seed: int = 42,
    epochs: int = 10,
    checkpoint_dir: Optional[str | Path] = None,
) -> Dict[str, Any]:
    """Executes reproducible baseline comparison + GeoShiftNet ablations (Phase 3 + Phase 5 smoke)."""
    set_global_seed(seed)
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=seed, tile_size=16)

    # Spatial block split on source region (train/val in-domain + in-domain test)
    in_split: DatasetSplit = geographic_block_split(src_tiles, n_blocks_x=2, n_blocks_y=2, seed=seed)
    train_tiles = in_split.train
    val_tiles = in_split.val if in_split.val else in_split.test
    in_test_tiles = in_split.test

    # Cross-region & temporal holdout target domain
    out_test_tiles = tgt_tiles
    y_in = np.stack([t.labels for t in in_test_tiles])
    y_out = np.stack([t.labels for t in out_test_tiles])

    results: List[Dict[str, Any]] = []

    # 1. Classical Baselines (RF, XGBoost, LightGBM)
    for kind in ("random_forest", "xgboost", "lightgbm"):
        clf = ClassicalTabularBaseline(kind=kind, seed=seed)
        summary = clf.fit(train_tiles)
        in_probs, in_t = clf.predict_proba(in_test_tiles)
        out_probs, out_t = clf.predict_proba(out_test_tiles)
        in_rep = compute_classification_report(y_in, in_probs)
        out_rep = compute_classification_report(y_out, out_probs)
        results.append(
            {
                "model": kind,
                "family": "classical",
                "in_domain_oa": in_rep.overall_accuracy,
                "in_domain_macro_f1": in_rep.macro_f1,
                "out_domain_oa": out_rep.overall_accuracy,
                "out_domain_macro_f1": out_rep.macro_f1,
                "out_domain_ece": out_rep.ece,
                "train_seconds": summary.train_seconds,
                "infer_seconds": round(in_t + out_t, 4),
            }
        )

    # 2. Deep Baselines (U-Net, Temporal Transformer)
    for dl_kind in ("unet", "temporal_transformer"):
        _, dl_in_probs, dl_sum = train_and_eval_torch_baseline(dl_kind, train_tiles, in_test_tiles, epochs=epochs, seed=seed)
        _, dl_out_probs, _ = train_and_eval_torch_baseline(dl_kind, train_tiles, out_test_tiles, epochs=epochs, seed=seed)
        in_rep = compute_classification_report(y_in, dl_in_probs)
        out_rep = compute_classification_report(y_out, dl_out_probs)
        results.append(
            {
                "model": dl_kind,
                "family": "deep_learning",
                "in_domain_oa": in_rep.overall_accuracy,
                "in_domain_macro_f1": in_rep.macro_f1,
                "out_domain_oa": out_rep.overall_accuracy,
                "out_domain_macro_f1": out_rep.macro_f1,
                "out_domain_ece": out_rep.ece,
                "train_seconds": dl_sum.train_seconds,
                "infer_seconds": dl_sum.infer_seconds,
            }
        )

    # 3. GeoShiftNet Ablations (No Adaptation vs CORAL vs Full Dual-Gate)
    ablations = [
        ("geoshiftnet_no_da", True, "none", 0.0),
        ("geoshiftnet_full_coral", True, "class_coral", 0.3),
        ("geoshiftnet_no_temporal", False, "class_coral", 0.3),
    ]
    full_bundle_out = None
    full_val = None
    for name, use_temp, dom_mode, lam_dom in ablations:
        net = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, use_temporal=use_temp, domain_mode=dom_mode)
        ckpt_file = (Path(checkpoint_dir) / f"{name}_seed{seed}.pt") if checkpoint_dir else None
        hist = train_geoshiftnet(
            net,
            train_tiles,
            val_tiles,
            target_unlabeled_tiles=out_test_tiles if lam_dom > 0 else None,
            epochs=epochs,
            seed=seed,
            lambda_domain=lam_dom,
            checkpoint_path=ckpt_file,
        )
        b_in = evaluate_geoshiftnet_with_gates(net, train_tiles, val_tiles, in_test_tiles, mc_samples=5, seed=seed)
        b_out = evaluate_geoshiftnet_with_gates(net, train_tiles, val_tiles, out_test_tiles, mc_samples=5, seed=seed)
        in_rep = compute_classification_report(y_in, b_in.probs)
        out_rep_all = compute_classification_report(y_out, b_out.probs)
        out_rep_sel = compute_classification_report(y_out, b_out.probs, accepted_mask=b_out.selective.accepted_mask)

        entry = {
            "model": name,
            "family": "geoshiftnet",
            "in_domain_oa": in_rep.overall_accuracy,
            "in_domain_macro_f1": in_rep.macro_f1,
            "out_domain_oa": out_rep_all.overall_accuracy,
            "out_domain_macro_f1": out_rep_all.macro_f1,
            "out_domain_selective_oa": out_rep_sel.overall_accuracy,
            "out_domain_selective_macro_f1": out_rep_sel.macro_f1,
            "out_domain_coverage_rate": b_out.selective.coverage_rate,
            "out_domain_ece": out_rep_all.ece,
            "train_seconds": hist.train_seconds,
            "best_val_macro_f1": hist.best_val_macro_f1,
        }
        results.append(entry)

        if name == "geoshiftnet_full_coral":
            full_bundle_out = b_out
            y_out_masks = np.stack([t.valid_mask.any(axis=0) for t in out_test_tiles])
            full_val = run_validation_gates(
                y_true_blocks=[t.labels for t in out_test_tiles],
                probs_blocks=list(b_out.probs),
                accepted_blocks=list(b_out.selective.accepted_mask),
                valid_overlap_pct=round(float(np.mean(y_out_masks) * 100.0), 2),
                data_source_type="synthetic_test_fixture",
                split_strategy="leave_one_region_out",
                in_domain_macro_f1=in_rep.macro_f1,
                criteria=ValidationGateCriteria(min_total_valid_pixels=100, min_samples_per_present_class=5),
            ).to_dict()

            rc_unc = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, y_out_masks, mode="uncertainty_only", steps=5)
            rc_dual = compute_risk_coverage_curve(y_out, b_out.probs, b_out.entropy, b_out.dissimilarity_index, y_out_masks, mode="dual_gate", steps=5)
            drift = detect_distribution_shift(
                ref_features=np.transpose(b_in.embeddings, (0, 2, 3, 1)).reshape(-1, 32),
                inc_features=np.transpose(b_out.embeddings, (0, 2, 3, 1)).reshape(-1, 32),
                aoa_in_mask=b_out.selective.accepted_mask,
            ).to_dict()

    return {
        "source_type": "synthetic_test_fixture",
        "disclaimer": "Controlled synthetic multi-region benchmark for architectural verification only; not real Earth Observation ground-truth performance.",
        "seed": seed,
        "hardware": get_runtime_capabilities(),
        "models": results,
        "validation_gate": full_val,
        "risk_coverage_uncertainty_only": rc_unc if full_bundle_out else [],
        "risk_coverage_dual_gate": rc_dual if full_bundle_out else [],
        "drift_analysis": drift if full_bundle_out else {},
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


def run_limited_label_experiment(
    fractions: Sequence[float] = (0.05, 0.1, 0.25, 0.5, 1.0),
    seed: int = 42,
    epochs: int = 8,
) -> Dict[str, Any]:
    """Evaluates GeoShiftNet vs Random Forest under sub-sampled training label fractions."""
    set_global_seed(seed)
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=seed, tile_size=16)
    in_split = geographic_block_split(src_tiles, n_blocks_x=2, n_blocks_y=2, seed=seed)
    train_tiles = in_split.train
    val_tiles = in_split.val if in_split.val else in_split.test
    y_out = np.stack([t.labels for t in tgt_tiles])

    rng = np.random.default_rng(seed)
    rows: List[Dict[str, Any]] = []

    for frac in fractions:
        frac_clamped = max(0.01, min(1.0, float(frac)))
        sub_tiles: List[GeoTile] = []
        total_kept = 0
        total_avail = 0
        for tile in train_tiles:
            assert tile.labels is not None
            lbl = tile.labels.copy()
            valid_coords = np.argwhere(lbl != -1)
            total_avail += len(valid_coords)
            keep_n = max(6, int(round(len(valid_coords) * frac_clamped)))
            keep_idx = rng.choice(len(valid_coords), size=min(keep_n, len(valid_coords)), replace=False)
            masked_lbl = np.full_like(lbl, -1)
            for yi, xi in valid_coords[keep_idx]:
                masked_lbl[yi, xi] = lbl[yi, xi]
            total_kept += int(np.sum(masked_lbl != -1))
            sub_tiles.append(
                GeoTile(
                    tile_id=tile.tile_id,
                    scene_id=tile.scene_id,
                    region_id=tile.region_id,
                    acquisition_dates=tile.acquisition_dates,
                    bounds=tile.bounds,
                    crs=tile.crs,
                    features=tile.features,
                    valid_mask=tile.valid_mask,
                    labels=masked_lbl,
                    source_type=tile.source_type,
                )
            )

        rf = ClassicalTabularBaseline("random_forest", seed=seed)
        rf.fit(sub_tiles)
        rf_probs, _ = rf.predict_proba(tgt_tiles)
        rf_rep = compute_classification_report(y_out, rf_probs)

        net = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, use_temporal=True, domain_mode="class_coral")
        train_geoshiftnet(net, sub_tiles, val_tiles, target_unlabeled_tiles=tgt_tiles, epochs=epochs, seed=seed, lambda_domain=0.3)
        b_out = evaluate_geoshiftnet_with_gates(net, sub_tiles, val_tiles, tgt_tiles, mc_samples=4, seed=seed)
        gs_rep = compute_classification_report(y_out, b_out.probs)

        rows.append(
            {
                "label_fraction": frac_clamped,
                "labelled_pixels": total_kept,
                "available_pixels": total_avail,
                "random_forest_out_macro_f1": rf_rep.macro_f1,
                "geoshiftnet_out_macro_f1": gs_rep.macro_f1,
                "geoshiftnet_selective_coverage": b_out.selective.coverage_rate,
            }
        )

    return {
        "source_type": "synthetic_test_fixture",
        "seed": seed,
        "limited_label_curve": rows,
    }


def run_sensitivity_sweep(seed: int = 42, epochs: int = 6) -> Dict[str, Any]:
    """Sweeps uncertainty threshold & AOA quantile on out-of-region predictions."""
    set_global_seed(seed)
    src_tiles, tgt_tiles = generate_synthetic_multidomain_benchmark(seed=seed, tile_size=16)
    in_split = geographic_block_split(src_tiles, n_blocks_x=2, n_blocks_y=2, seed=seed)
    train_tiles = in_split.train
    val_tiles = in_split.val if in_split.val else in_split.test
    y_out = np.stack([t.labels for t in tgt_tiles])

    net = GeoShiftNet(in_channels=6, hidden_dim=32, num_classes=6, use_temporal=True, domain_mode="class_coral")
    train_geoshiftnet(net, train_tiles, val_tiles, target_unlabeled_tiles=tgt_tiles, epochs=epochs, seed=seed)

    sweep: List[Dict[str, Any]] = []
    for u_th in (0.45, 0.65):
        for aoa_q in (0.85, 0.95):
            bundle = evaluate_geoshiftnet_with_gates(
                net, train_tiles, val_tiles, tgt_tiles, mc_samples=4, uncertainty_threshold=u_th, aoa_quantile=aoa_q, seed=seed
            )
            sel_rep = compute_classification_report(y_out, bundle.probs, accepted_mask=bundle.selective.accepted_mask)
            sweep.append(
                {
                    "uncertainty_threshold": u_th,
                    "aoa_quantile": aoa_q,
                    "aoa_di_threshold": round(bundle.aoa_threshold, 4),
                    "coverage_rate": bundle.selective.coverage_rate,
                    "abstention_rate": bundle.selective.abstention_rate,
                    "selective_oa": sel_rep.overall_accuracy,
                    "selective_macro_f1": sel_rep.macro_f1,
                }
            )
    return {"source_type": "synthetic_test_fixture", "seed": seed, "sensitivity_sweep": sweep}
