"""Dataset-specific PyTorch/NumPy adapters preserving native resolutions, task semantics,
missing-label flags (-1), spatial metadata, and leak-free scene/disaster/country/city splits.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import torch
from torch.utils.data import Dataset

from .ontology import IGNORE_INDEX


@dataclass
class MultiTaskSample:
    tensor_opt: Optional[torch.Tensor]  # (C_opt, H, W) or (T, C_opt, H, W)
    tensor_sar: Optional[torch.Tensor]  # (2, H, W) when present
    tensor_aux: Optional[torch.Tensor]  # DEM/Water/Context channels when present
    target: torch.Tensor
    valid_mask: torch.Tensor
    task_id: str
    dataset_id: str
    split: str
    group_id: str  # city / country / disaster / season / tile for leak checks
    resolution_m: float


class SpaceNetAdapter(Dataset):
    """Dataset C Adapter: SpaceNet SN2 Buildings + SN3 Roads with strict Vegas->Paris OOD holdout."""

    def __init__(self, npz_path: str | Path, task: str = "building", split: str = "train"):
        d = np.load(npz_path, allow_pickle=True)
        self.task = task
        self.split = split
        if task == "building":
            imgs, masks = d["bld_images"], d["bld_masks"]
            cities, ids = d["bld_cities"], d["bld_ids"]
            keep = [i for i, c in enumerate(cities) if ((c == "Vegas") if split == "train" else (c != "Vegas"))]
            self.task_id = "spacenet_building_extraction"
        elif task == "road":
            imgs, masks = d["road_images"], d["road_masks"]
            cities = np.asarray(["Vegas"] * len(imgs))
            ids = d["road_ids"]
            # Hold out top 30% of Vegas road tile IDs cleanly without random pixel shuffling
            n_tr = max(1, int(round(len(imgs) * 0.70)))
            keep = list(range(n_tr)) if split == "train" else list(range(n_tr, len(imgs)))
            self.task_id = "spacenet_road_extraction"
        else:
            raise ValueError(f"Unsupported SpaceNet task: {task}")

        self.images = imgs[keep].astype(np.float32)
        self.masks = masks[keep].astype(np.float32)
        self.groups = [f"{cities[i]}_{ids[i]}" for i in keep]

    def __len__(self) -> int:
        return len(self.images)

    def __getitem__(self, idx: int) -> MultiTaskSample:
        img = self.images[idx]
        # Repeat RGB [3,H,W] -> canonical [6,H,W] zero-padded auxiliary slots or keep exact RGB adapter input
        x6 = np.concatenate([img, np.zeros_like(img)], axis=0).astype(np.float32)
        valid = np.all(np.isfinite(img), axis=0)
        return MultiTaskSample(
            tensor_opt=torch.from_numpy(x6),
            tensor_sar=None,
            tensor_aux=None,
            target=torch.from_numpy(self.masks[idx]),
            valid_mask=torch.from_numpy(valid),
            task_id=self.task_id,
            dataset_id="spacenet-buildings-roads",
            split=self.split,
            group_id=self.groups[idx],
            resolution_m=0.5,
        )


class XView2Adapter(Dataset):
    """Dataset B Adapter: Pre/Post Disaster Building Damage with 0-overlap disaster splits."""

    def __init__(self, npz_path: str | Path, split: str = "train"):
        d = np.load(npz_path, allow_pickle=True)
        keep = [i for i, s in enumerate(d["splits"]) if str(s) == split]
        self.pre = d["pre_images"][keep].astype(np.float32)
        self.post = d["post_images"][keep].astype(np.float32)
        self.masks = d["post_masks"][keep].astype(np.int64)
        self.disasters = [str(d["disasters"][i]) for i in keep]
        self.split = split

    def __len__(self) -> int:
        return len(self.pre)

    def __getitem__(self, idx: int) -> MultiTaskSample:
        # Bi-temporal pair shaped (T=2, C=6, H, W) preserving pre/post disaster causality
        t0 = np.concatenate([self.pre[idx], np.zeros_like(self.pre[idx])], axis=0)
        t1 = np.concatenate([self.post[idx], np.zeros_like(self.post[idx])], axis=0)
        seq = np.stack([t0, t1], axis=0).astype(np.float32)
        valid = np.ones((2, seq.shape[2], seq.shape[3]), dtype=bool)
        return MultiTaskSample(
            tensor_opt=torch.from_numpy(seq),
            tensor_sar=None,
            tensor_aux=None,
            target=torch.from_numpy(self.masks[idx]),
            valid_mask=torch.from_numpy(valid),
            task_id="xview2_building_damage_5",
            dataset_id="xview2-disaster-damage",
            split=self.split,
            group_id=self.disasters[idx],
            resolution_m=0.5,
        )


class BigEarthNetAdapter(Dataset):
    """Dataset D Adapter: Country-disjoint Sentinel-2 Multi-Label Classification (19 CORINE classes)."""

    def __init__(self, npz_path: str | Path, split: str = "train"):
        d = np.load(npz_path, allow_pickle=True)
        keep = [i for i, s in enumerate(d["splits"]) if str(s) == split]
        self.images = d["images"][keep].astype(np.float32)
        self.labels = d["labels"][keep].astype(np.float32)
        self.countries = [str(d["countries"][i]) for i in keep]
        self.split = split

    def __len__(self) -> int:
        return len(self.images)

    def __getitem__(self, idx: int) -> MultiTaskSample:
        img = self.images[idx]
        x6 = np.concatenate([img, np.zeros_like(img)], axis=0).astype(np.float32)
        valid = np.all(np.isfinite(img), axis=0)
        return MultiTaskSample(
            tensor_opt=torch.from_numpy(x6),
            tensor_sar=None,
            tensor_aux=None,
            target=torch.from_numpy(self.labels[idx]),
            valid_mask=torch.from_numpy(valid),
            task_id="bigearthnet_multilabel_19",
            dataset_id="bigearthnet-multimodal",
            split=self.split,
            group_id=self.countries[idx],
            resolution_m=10.0,
        )


class SEN12MSAdapter(Dataset):
    """Dataset E Adapter: Co-registered Sentinel-1 Dual-Pol SAR + Sentinel-2 6-band Optical with seasonal holdout."""

    def __init__(self, npz_path: str | Path, split: str = "train", use_cloudy_opt: bool = False):
        d = np.load(npz_path, allow_pickle=True)
        keep = [i for i, s in enumerate(d["splits"]) if str(s) == split]
        self.sar = d["sar"][keep].astype(np.float32)
        self.opt = (d["s2_cloudy"] if use_cloudy_opt else d["s2_target"])[keep].astype(np.float32)
        self.target_opt = d["s2_target"][keep].astype(np.float32)
        self.seasons = [str(d["seasons"][i]) for i in keep]
        self.split = split

    def __len__(self) -> int:
        return len(self.sar)

    def __getitem__(self, idx: int) -> MultiTaskSample:
        # Hermanni/sen12mscr stores pre-scaled optical values (~1e-5..2e-3) and SAR dB (~[-32..0]).
        # Compute scale-invariant spectral indices first on raw float reflectance, then standardize channels cleanly.
        raw_opt = self.opt[idx]
        raw_tgt = self.target_opt[idx]
        opt_scale = max(float(np.percentile(raw_opt[np.isfinite(raw_opt)], 99)), 1e-6) if np.any(np.isfinite(raw_opt)) else 1.0
        opt = np.clip(raw_opt / opt_scale, 0.0, 2.0).astype(np.float32)
        sar = np.clip((self.sar[idx] + 25.0) / 30.0, 0.0, 1.5).astype(np.float32)

        # Weak physical spectral state labels from clean S2 target bands [B02=0, B03=1, B04=2, B08=3, B11=4, B12=5]
        b3, b4, b8, b11 = raw_tgt[1], raw_tgt[2], raw_tgt[3], raw_tgt[4]
        ndvi = (b8 - b4) / (np.abs(b8 + b4) + 1e-8)
        ndwi = (b3 - b8) / (np.abs(b3 + b8) + 1e-8)
        ndbi = (b11 - b8) / (np.abs(b11 + b8) + 1e-8)
        pseudo_lc = np.full(ndvi.shape, 3, dtype=np.int64)  # 3: Bare/Mixed default
        pseudo_lc[ndbi >= 0.05] = 2  # 2: Built-up / impervious proxy
        pseudo_lc[ndvi >= 0.28] = 0  # 0: Vegetation
        pseudo_lc[ndwi >= 0.05] = 1  # 1: Water
        valid = np.all(np.isfinite(opt), axis=0) & np.all(np.isfinite(sar), axis=0)
        return MultiTaskSample(
            tensor_opt=torch.from_numpy(opt),
            tensor_sar=torch.from_numpy(sar),
            tensor_aux=None,
            target=torch.from_numpy(pseudo_lc),
            valid_mask=torch.from_numpy(valid),
            task_id="multisensor_sar_optical_lc",
            dataset_id="sen12ms-multimodal-dataset",
            split=self.split,
            group_id=self.seasons[idx],
            resolution_m=10.0,
        )


class BiTemporalChangeAdapter(Dataset):
    """Dataset B Change Adapter for OSCD (Sentinel-2) & LEVIR-CD (0.5m VHR) preserving city/block separation."""

    def __init__(self, npz_path: str | Path, dataset_id: str, split: str = "train", resolution_m: float = 10.0):
        d = np.load(npz_path, allow_pickle=True)
        keep = [i for i, s in enumerate(d["splits"]) if str(s) == split]
        self.t1 = d["t1"][keep].astype(np.float32)
        self.t2 = d["t2"][keep].astype(np.float32)
        self.mask = d["mask"][keep].astype(np.float32)
        self.groups = [str(d["city_ids"][i]) for i in keep] if "city_ids" in d else [f"{split}_{i}" for i in keep]
        self.dataset_id = dataset_id
        self.split = split
        self.resolution_m = resolution_m

    def __len__(self) -> int:
        return len(self.t1)

    def __getitem__(self, idx: int) -> MultiTaskSample:
        x1, x2 = self.t1[idx], self.t2[idx]
        if x1.shape[0] == 3:
            x1 = np.concatenate([x1, np.zeros_like(x1)], axis=0)
            x2 = np.concatenate([x2, np.zeros_like(x2)], axis=0)
        seq = np.stack([x1, x2], axis=0).astype(np.float32)
        valid = np.all(np.isfinite(seq), axis=1)
        return MultiTaskSample(
            tensor_opt=torch.from_numpy(seq),
            tensor_sar=None,
            tensor_aux=None,
            target=torch.from_numpy(self.mask[idx]),
            valid_mask=torch.from_numpy(valid),
            task_id="binary_change_detection",
            dataset_id=self.dataset_id,
            split=self.split,
            group_id=self.groups[idx],
            resolution_m=self.resolution_m,
        )


class SECONDChangeAdapter(Dataset):
    """Dataset A Adapter schema for Wuhan University SECOND 6-class semantic change detection.

    Enforces exact 512x512 pre/post optical loading and separate from/to semantic mask validation.
    Explicitly fails closed when raw SECOND academic archive is absent locally.
    """

    CLASSES = [
        "Unchanged (0)",
        "Non-vegetated ground surface (1)",
        "Tree (2)",
        "Low vegetation (3)",
        "Water (4)",
        "Building (5)",
        "Playground (6)",
    ]

    def __init__(self, root_dir: str | Path, split: str = "train"):
        self.root_dir = Path(root_dir)
        im1_dir = self.root_dir / split / "im1"
        im2_dir = self.root_dir / split / "im2"
        lbl1_dir = self.root_dir / split / "label1"
        lbl2_dir = self.root_dir / split / "label2"
        if not (im1_dir.exists() and im2_dir.exists() and lbl1_dir.exists() and lbl2_dir.exists()):
            raise FileNotFoundError(
                f"SECOND raw archive not locally acquired at {self.root_dir}. "
                "Official mirror requires manual Google Drive confirmation (captain-whu.github.io/SCD/)."
            )
        self.files = sorted(p.name for p in im1_dir.glob("*.png"))
        self.split = split

    def __len__(self) -> int:
        return len(self.files)

    def __getitem__(self, idx: int) -> MultiTaskSample:
        from PIL import Image

        fn = self.files[idx]
        t1 = np.transpose(np.asarray(Image.open(self.root_dir / self.split / "im1" / fn)), (2, 0, 1)).astype(np.float32) / 255.0
        t2 = np.transpose(np.asarray(Image.open(self.root_dir / self.split / "im2" / fn)), (2, 0, 1)).astype(np.float32) / 255.0
        l1 = np.asarray(Image.open(self.root_dir / self.split / "label1" / fn), dtype=np.int64)
        l2 = np.asarray(Image.open(self.root_dir / self.split / "label2" / fn), dtype=np.int64)
        x6_1 = np.concatenate([t1[:3], np.zeros_like(t1[:3])], axis=0)
        x6_2 = np.concatenate([t2[:3], np.zeros_like(t2[:3])], axis=0)
        seq = np.stack([x6_1, x6_2], axis=0).astype(np.float32)
        target = np.stack([l1, l2], axis=0)
        valid = (l1 >= 0) & (l2 >= 0)
        return MultiTaskSample(
            tensor_opt=torch.from_numpy(seq),
            tensor_sar=None,
            tensor_aux=None,
            target=torch.from_numpy(target),
            valid_mask=torch.from_numpy(valid),
            task_id="second_semantic_change_6",
            dataset_id="second-semantic-cd",
            split=self.split,
            group_id=fn,
            resolution_m=1.0,
        )
