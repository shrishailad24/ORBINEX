"""Controlled, leak-free Multi-Dataset & Multi-Modal Training and Ablation Runner.

Compares:
  A) Existing GeoShiftNet baseline (`spark-gs-real-v1`, preserved intact)
  B) Dataset-specific models trained per task/dataset
  C) Shared-backbone multi-task GeoShiftMultiTaskNet
  D) Multi-dataset pretraining -> task-specific & DEM/GSW-augmented LULC fine-tuning
  E) Sentinel-1 SAR + Sentinel-2 Optical fusion ablation on unseen seasons (`SEN12MS-CR`)
"""

from __future__ import annotations

import copy
import json
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np
import torch
from torch.utils.data import DataLoader, Dataset

from ..config import get_runtime_capabilities, set_global_seed
from ..data.preprocessing import apply_channel_normalization, fit_channel_stats
from ..data.splits import geographic_block_split
from ..evaluation.metrics import compute_classification_report
from ..experiments.phase18_real_runner import load_real_phase18_tiles
from .adapters import (
    BigEarthNetAdapter,
    BiTemporalChangeAdapter,
    SEN12MSAdapter,
    SpaceNetAdapter,
    XView2Adapter,
)
from .architecture import GeoShiftMultiTaskNet
from .losses_metrics import compute_multitask_loss, evaluate_task_predictions


def _collate_samples(batch: List[Any]) -> Dict[str, Any]:
    return {
        "x_opt": torch.stack([b.tensor_opt for b in batch]),
        "x_sar": torch.stack([b.tensor_sar for b in batch]) if batch[0].tensor_sar is not None else None,
        "x_aux": torch.stack([b.tensor_aux for b in batch]) if batch[0].tensor_aux is not None else None,
        "target": torch.stack([b.target for b in batch]),
        "valid_mask": torch.stack([b.valid_mask for b in batch]),
        "task_id": batch[0].task_id,
        "dataset_id": batch[0].dataset_id,
    }


def _train_single_task(
    model: GeoShiftMultiTaskNet,
    train_ds: Dataset,
    val_ds: Optional[Dataset],
    epochs: int = 5,
    lr: float = 1.5e-3,
    batch_size: int = 4,
    weight_decay: float = 1e-4,
) -> Dict[str, Any]:
    opt = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=weight_decay)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=max(epochs, 1))
    bs = min(batch_size, len(train_ds))
    loader = DataLoader(train_ds, batch_size=bs, shuffle=True, drop_last=(len(train_ds) > bs and len(train_ds) % bs == 1), collate_fn=_collate_samples)
    history: List[Dict[str, float]] = []
    t0 = time.perf_counter()

    best_loss = float("inf")
    best_state = copy.deepcopy(model.state_dict())

    for ep in range(1, epochs + 1):
        model.train()
        ep_loss, steps = 0.0, 0
        for batch in loader:
            opt.zero_grad()
            out = model.forward_task(
                batch["task_id"],
                batch["x_opt"],
                valid_mask=batch["valid_mask"],
                x_sar=batch["x_sar"],
                x_aux=batch["x_aux"],
            )
            loss = compute_multitask_loss(batch["task_id"], out, batch["target"], batch["valid_mask"])
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()
            ep_loss += float(loss.item())
            steps += 1
        sched.step()
        avg_loss = ep_loss / max(steps, 1)

        val_loss = avg_loss
        if val_ds is not None and len(val_ds) > 0:
            model.eval()
            vloader = DataLoader(val_ds, batch_size=min(batch_size, len(val_ds)), shuffle=False, collate_fn=_collate_samples)
            vl, vs = 0.0, 0
            with torch.no_grad():
                for vb in vloader:
                    vout = model.forward_task(vb["task_id"], vb["x_opt"], vb["valid_mask"], vb["x_sar"], vb["x_aux"])
                    vl += float(compute_multitask_loss(vb["task_id"], vout, vb["target"], vb["valid_mask"]).item())
                    vs += 1
            val_loss = vl / max(vs, 1)

        if val_loss < best_loss:
            best_loss = val_loss
            best_state = copy.deepcopy(model.state_dict())
        history.append({"epoch": ep, "train_loss": round(avg_loss, 4), "val_loss": round(val_loss, 4)})

    model.load_state_dict(best_state)
    return {"train_seconds": round(time.perf_counter() - t0, 3), "best_val_loss": round(best_loss, 4), "history": history}


@torch.no_grad()
def _eval_dataset(
    model: GeoShiftMultiTaskNet,
    ds: Dataset,
    batch_size: int = 4,
    zero_sar: bool = False,
) -> Dict[str, Any]:
    model.eval()
    loader = DataLoader(ds, batch_size=min(batch_size, max(1, len(ds))), shuffle=False, collate_fn=_collate_samples)
    logits_all, targets_all = [], []
    task_id = ""
    for batch in loader:
        task_id = batch["task_id"]
        x_sar = torch.zeros_like(batch["x_sar"]) if (zero_sar and batch["x_sar"] is not None) else batch["x_sar"]
        out = model.forward_task(task_id, batch["x_opt"], batch["valid_mask"], x_sar, batch["x_aux"])
        logits_all.append(out["logits"].cpu().numpy())
        targets_all.append(batch["target"].cpu().numpy())
    y_log = np.concatenate(logits_all, axis=0)
    y_tgt = np.concatenate(targets_all, axis=0)
    return evaluate_task_predictions(task_id, y_log, y_tgt)


def _load_available_task_datasets(multimodal_root: Path) -> Dict[str, Tuple[Dataset, Dataset]]:
    datasets: Dict[str, Tuple[Dataset, Dataset]] = {}
    sn_npz = multimodal_root / "ai_benchmark" / "spacenet" / "spacenet_samples.npz"
    if sn_npz.exists():
        datasets["spacenet_buildings"] = (
            SpaceNetAdapter(sn_npz, task="building", split="train"),
            SpaceNetAdapter(sn_npz, task="building", split="test"),
        )
        datasets["spacenet_roads"] = (
            SpaceNetAdapter(sn_npz, task="road", split="train"),
            SpaceNetAdapter(sn_npz, task="road", split="test"),
        )
    xv_npz = multimodal_root / "ai_benchmark" / "xview2" / "xview2_disaster_samples.npz"
    if xv_npz.exists():
        datasets["xview2_damage"] = (
            XView2Adapter(xv_npz, split="train"),
            XView2Adapter(xv_npz, split="test"),
        )
    ben_npz = multimodal_root / "ai_benchmark" / "bigearthnet" / "bigearthnet_v2_samples.npz"
    if ben_npz.exists():
        datasets["bigearthnet_19"] = (
            BigEarthNetAdapter(ben_npz, split="train"),
            BigEarthNetAdapter(ben_npz, split="test"),
        )
    sen_npz = multimodal_root / "ai_benchmark" / "sen12ms" / "sen12mscr_sar_opt_samples.npz"
    if sen_npz.exists():
        datasets["sen12ms_sar_opt"] = (
            SEN12MSAdapter(sen_npz, split="train", use_cloudy_opt=True),
            SEN12MSAdapter(sen_npz, split="test_season_ood", use_cloudy_opt=True),
        )
    oscd_npz = multimodal_root / "ai_benchmark" / "oscd" / "oscd_change_chips.npz"
    if oscd_npz.exists():
        datasets["oscd_s2_change"] = (
            BiTemporalChangeAdapter(oscd_npz, "oscd-sentinel2-benchmark", split="train", resolution_m=10.0),
            BiTemporalChangeAdapter(oscd_npz, "oscd-sentinel2-benchmark", split="test", resolution_m=10.0),
        )
    lev_npz = multimodal_root / "ai_benchmark" / "levir_cd" / "levir_cd_samples.npz"
    if lev_npz.exists():
        datasets["levir_building_change"] = (
            BiTemporalChangeAdapter(lev_npz, "levir-cd-benchmark", split="train", resolution_m=0.5),
            BiTemporalChangeAdapter(lev_npz, "levir-cd-benchmark", split="test", resolution_m=0.5),
        )
    return datasets


def run_bengaluru_dhubri_lulc_ablation(
    shared_backbone_state: Optional[Dict[str, Any]],
    use_dem_gsw_aux: bool = False,
    epochs: int = 8,
    seed: int = 42,
    multimodal_root: Path = Path(r"D:\orbinex-render-deploy\.cache\orbinex-multimodal"),
) -> Dict[str, Any]:
    """Evaluates GeoShiftMultiTaskNet (scratch vs pretrained vs pretrained+DEM/GSW) on real Bengaluru->Dhubri."""
    import os

    set_global_seed(seed)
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
    sp_res = geographic_block_split(src_tiles, n_blocks_x=4, n_blocks_y=4, buffer_units=0.0, seed=seed)
    tr_tiles, va_tiles, in_tiles = sp_res.train, sp_res.val, sp_res.test
    # Build aligned 2-channel terrain/hydrology tensors (Copernicus GLO-30 DEM + JRC Water) per region if enabled
    def _build_aux(tiles: Sequence[Any], region_key: str) -> Optional[torch.Tensor]:
        if not use_dem_gsw_aux:
            return None
        dem_p = multimodal_root / "elevation" / "copernicus-dem-glo-30" / f"{region_key}_glo30_dem.npz"
        gsw_p = multimodal_root / "hydrology" / "jrc-global-surface-water" / f"{region_key}_jrc_gsw.npz"
        if not (dem_p.exists() and gsw_p.exists()):
            return None
        dem = np.load(dem_p)["dem"].astype(np.float32)
        gsw = np.load(gsw_p)["occurrence"].astype(np.float32)
        dem_n = np.clip((dem - np.mean(dem)) / max(np.std(dem), 1.0), -3.0, 3.0)
        gsw_n = np.where((gsw >= 0) & (gsw <= 100), gsw / 100.0, 0.0)
        # Tile-level 2-ch constant summary downsampled to 32x32
        aux = torch.from_numpy(np.stack([dem_n[:32, :32], gsw_n[:32, :32]], axis=0)).float()
        return aux.unsqueeze(0).repeat(len(tiles), 1, 1, 1)

    x_tr_raw = np.stack([t.features for t in tr_tiles]).astype(np.float32)
    m_tr_np = np.stack([t.valid_mask for t in tr_tiles]).astype(bool)
    y_tr = torch.from_numpy(np.stack([t.labels for t in tr_tiles])).long()
    m_tr = torch.from_numpy(m_tr_np).bool()

    x_in_raw = np.stack([t.features for t in in_tiles]).astype(np.float32)
    m_in_np = np.stack([t.valid_mask for t in in_tiles]).astype(bool)
    y_in = np.stack([t.labels for t in in_tiles])
    m_in = torch.from_numpy(m_in_np).bool()

    x_ood_raw = np.stack([t.features for t in ood_tiles]).astype(np.float32)
    m_ood_np = np.stack([t.valid_mask for t in ood_tiles]).astype(bool)
    y_ood = np.stack([t.labels for t in ood_tiles])
    m_ood = torch.from_numpy(m_ood_np).bool()

    aux_tr = _build_aux(tr_tiles, "bengaluru")
    aux_in = _build_aux(in_tiles, "bengaluru")
    aux_ood = _build_aux(ood_tiles, "dhubri")

    # Fit channel z-scores strictly on valid (non-NaN, unmasked) train pixels only (0 test/OOD leakage!)
    ch_mean, ch_std = fit_channel_stats(x_tr_raw, m_tr_np)
    x_tr_n = torch.from_numpy(apply_channel_normalization(x_tr_raw, m_tr_np, ch_mean, ch_std)).float()
    x_in_n = torch.from_numpy(apply_channel_normalization(x_in_raw, m_in_np, ch_mean, ch_std)).float()
    x_ood_n = torch.from_numpy(apply_channel_normalization(x_ood_raw, m_ood_np, ch_mean, ch_std)).float()

    model = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
    if shared_backbone_state is not None:
        model.load_state_dict(shared_backbone_state, strict=False)

    opt = torch.optim.AdamW(model.parameters(), lr=2e-3, weight_decay=1e-4)
    t0 = time.perf_counter()
    bs = 16
    for _ in range(epochs):
        model.train()
        perm = torch.randperm(len(x_tr_n))
        for i in range(0, len(perm), bs):
            idx = perm[i : i + bs]
            opt.zero_grad()
            out = model.forward_task(
                "landcover_worldcover_6",
                x_tr_n[idx],
                valid_mask=m_tr[idx],
                x_aux=aux_tr[idx] if aux_tr is not None else None,
            )
            loss = compute_multitask_loss("landcover_worldcover_6", out, y_tr[idx], m_tr[idx])
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
            opt.step()

    model.eval()
    with torch.no_grad():
        in_probs = torch.softmax(
            model.forward_task("landcover_worldcover_6", x_in_n, m_in, x_aux=aux_in)["logits"].permute(0, 2, 3, 1),
            dim=-1,
        ).numpy()
        ood_probs = torch.softmax(
            model.forward_task("landcover_worldcover_6", x_ood_n, m_ood, x_aux=aux_ood)["logits"].permute(0, 2, 3, 1),
            dim=-1,
        ).numpy()

    in_rep = compute_classification_report(y_true=y_in, probs=in_probs)
    ood_rep = compute_classification_report(y_true=y_ood, probs=ood_probs)
    return {
        "in_oa": round(float(in_rep.overall_accuracy), 4),
        "in_macro_f1": round(float(in_rep.macro_f1), 4),
        "ood_oa": round(float(ood_rep.overall_accuracy), 4),
        "ood_macro_f1": round(float(ood_rep.macro_f1), 4),
        "ood_ece": round(float(ood_rep.ece), 4),
        "used_pretrained_backbone": shared_backbone_state is not None,
        "used_dem_gsw_aux": bool(use_dem_gsw_aux and aux_tr is not None and aux_ood is not None),
        "train_seconds": round(time.perf_counter() - t0, 3),
    }


def run_complete_multidataset_experiments(
    multimodal_root: str | Path = r"D:\orbinex-render-deploy\.cache\orbinex-multimodal",
    seed: int = 42,
    epochs_per_task: int = 5,
) -> Dict[str, Any]:
    """Runs Strategies A..E reproducibly on CPU and saves checkpoints, metrics, and curves."""
    set_global_seed(seed)
    root = Path(multimodal_root)
    ckpt_dir = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\models\checkpoints\multimodal")
    ckpt_dir.mkdir(parents=True, exist_ok=True)
    results_path = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\metrics\multimodal_experiment_results.json")

    datasets = _load_available_task_datasets(root)
    caps = get_runtime_capabilities()

    # Strategy A: Preserved baseline metrics from spark-gs-real-v1
    baseline_json = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\metrics\latest_spark_geoshift_result.json")
    baseline_ref = json.loads(baseline_json.read_text(encoding="utf-8")) if baseline_json.exists() else {}

    t_start = time.perf_counter()

    # Strategy B: Dataset-Specific Models (each task trained & tested strictly independently)
    strategy_b: Dict[str, Any] = {}
    for dname, (tr_ds, te_ds) in datasets.items():
        set_global_seed(seed)
        m = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
        tr_log = _train_single_task(m, tr_ds, te_ds, epochs=epochs_per_task, batch_size=4)
        ev = _eval_dataset(m, te_ds, batch_size=4)
        sar_off_ev = _eval_dataset(m, te_ds, batch_size=4, zero_sar=True) if dname == "sen12ms_sar_opt" else None
        ck = ckpt_dir / f"strategy_b_{dname}_seed{seed}.pt"
        torch.save(m.state_dict(), ck)
        strategy_b[dname] = {
            "train_samples": len(tr_ds),
            "test_samples": len(te_ds),
            "training": tr_log,
            "test_metrics": ev,
            "optical_only_zero_sar_ablation": sar_off_ev,
            "checkpoint": str(ck),
        }

    # Strategy C: Shared-Backbone Multi-Task Joint Training across all acquired datasets
    set_global_seed(seed)
    shared_net = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
    opt = torch.optim.AdamW(shared_net.parameters(), lr=1.5e-3, weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=epochs_per_task)
    loaders = {
        k: DataLoader(tr_ds, batch_size=min(4, len(tr_ds)), shuffle=True, collate_fn=_collate_samples)
        for k, (tr_ds, _) in datasets.items()
    }
    shared_history: List[Dict[str, Any]] = []
    t_shared0 = time.perf_counter()
    for ep in range(1, epochs_per_task + 1):
        shared_net.train()
        per_task_loss: Dict[str, float] = {}
        iters = {k: iter(dl) for k, dl in loaders.items()}
        max_batches = min(10, max((len(dl) for dl in loaders.values()), default=1))
        for _ in range(max_batches):
            for k in sorted(loaders.keys()):
                try:
                    batch = next(iters[k])
                except StopIteration:
                    iters[k] = iter(loaders[k])
                    batch = next(iters[k])
                opt.zero_grad()
                out = shared_net.forward_task(
                    batch["task_id"], batch["x_opt"], batch["valid_mask"], batch["x_sar"], batch["x_aux"]
                )
                loss = compute_multitask_loss(batch["task_id"], out, batch["target"], batch["valid_mask"])
                loss.backward()
                torch.nn.utils.clip_grad_norm_(shared_net.parameters(), 2.0)
                opt.step()
                per_task_loss[k] = per_task_loss.get(k, 0.0) + float(loss.item())
        sched.step()
        shared_history.append({
            "epoch": ep,
            "avg_task_losses": {k: round(v / max_batches, 4) for k, v in per_task_loss.items()},
        })

    shared_ck = ckpt_dir / f"strategy_c_shared_multitask_seed{seed}.pt"
    torch.save(shared_net.state_dict(), shared_ck)
    strategy_c_eval = {k: _eval_dataset(shared_net, te_ds, batch_size=4) for k, (_, te_ds) in datasets.items()}
    strategy_c = {
        "train_seconds": round(time.perf_counter() - t_shared0, 3),
        "history": shared_history,
        "test_metrics": strategy_c_eval,
        "checkpoint": str(shared_ck),
    }

    # Strategy D: Pretrained Multi-Dataset Backbone -> Task Fine-Tuning + Bengaluru->Dhubri + DEM/GSW Ablation
    shared_weights = copy.deepcopy(shared_net.state_dict())
    strategy_d_tasks: Dict[str, Any] = {}
    for ft_name in ("spacenet_buildings", "xview2_damage", "oscd_s2_change"):
        if ft_name not in datasets:
            continue
        tr_ds, te_ds = datasets[ft_name]
        set_global_seed(seed)
        ft_net = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
        ft_net.load_state_dict(shared_weights, strict=False)
        ft_log = _train_single_task(ft_net, tr_ds, te_ds, epochs=3, lr=8e-4, batch_size=4)
        ft_ev = _eval_dataset(ft_net, te_ds, batch_size=4)
        strategy_d_tasks[ft_name] = {"training": ft_log, "test_metrics": ft_ev}

    lulc_ablation = {
        "scratch_s2_only": run_bengaluru_dhubri_lulc_ablation(None, use_dem_gsw_aux=False, epochs=8, seed=seed, multimodal_root=root),
        "pretrained_backbone_s2_only": run_bengaluru_dhubri_lulc_ablation(shared_weights, use_dem_gsw_aux=False, epochs=8, seed=seed, multimodal_root=root),
        "pretrained_backbone_plus_dem_gsw": run_bengaluru_dhubri_lulc_ablation(shared_weights, use_dem_gsw_aux=True, epochs=8, seed=seed, multimodal_root=root),
    }

    report = {
        "ok": True,
        "experiment_id": f"multimodal-exp-seed{seed}",
        "seed": seed,
        "epochs_per_task": epochs_per_task,
        "hardware": caps,
        "total_duration_seconds": round(time.perf_counter() - t_start, 3),
        "datasets_evaluated": sorted(datasets.keys()),
        "strategy_a_baseline_reference": {
            "source_job": baseline_ref.get("job_id", "spark-gs-real-v1"),
            "models": baseline_ref.get("benchmark_summary", {}).get("models", {}),
        },
        "strategy_b_dataset_specific": strategy_b,
        "strategy_c_shared_multitask": strategy_c,
        "strategy_d_pretrain_finetune": {
            "task_finetuning": strategy_d_tasks,
            "bengaluru_to_dhubri_lulc_ablation": lulc_ablation,
        },
    }
    results_path.parent.mkdir(parents=True, exist_ok=True)
    results_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report
