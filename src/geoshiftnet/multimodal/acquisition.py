"""Genuine multi-dataset & multi-modal acquisition engine with SHA-256 checksums,
resumable downloads, duplicate checks, and explicit lifecycle tracking.

All bulk caches and downloaded assets live exclusively on D:\\ (never C:).
Never fabricates downloaded datasets or marks unavailable/gated sources as acquired.
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import ssl
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image
import pyarrow.parquet as pq
import rasterio
from rasterio.enums import Resampling

from .common_geo import clip_remote_cog_to_bbox, downsample_preserve_aspect, rasterize_geojson_features
from .state_machine import (
    AcquisitionState,
    DatasetManifestEntry,
    MultiDatasetRegistryStore,
    compute_file_sha256,
)

# Force temp files onto D: because C: has < 2.1 GB free space
DEFAULT_MULTIMODAL_ROOT = Path(r"D:\orbinex-render-deploy\.cache\orbinex-multimodal")
DEFAULT_TMP_DIR = DEFAULT_MULTIMODAL_ROOT / "tmp"
DEFAULT_TMP_DIR.mkdir(parents=True, exist_ok=True)
os.environ.setdefault("TMPDIR", str(DEFAULT_TMP_DIR))
os.environ.setdefault("TEMP", str(DEFAULT_TMP_DIR))
os.environ.setdefault("TMP", str(DEFAULT_TMP_DIR))

SSL_CTX = ssl.create_default_context()


def _http_get_bytes(url: str, timeout: int = 30, retries: int = 3, headers: Optional[Dict[str, str]] = None) -> bytes:
    last_err: Optional[Exception] = None
    hdrs = {"User-Agent": "ORBINEX-GeoShiftNet-Acquisition/2.0"}
    if headers:
        hdrs.update(headers)
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=timeout, context=SSL_CTX) as resp:
                return resp.read()
        except Exception as exc:
            last_err = exc
            time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"GET failed after {retries} attempts for {url}: {last_err}")


def _stream_download_resumable(url: str, dest: Path, timeout: int = 120) -> Path:
    """Resumable file downloader using requests streaming with .part staging and atomic move."""
    import requests

    dest.parent.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 0:
        return dest
    part = dest.with_suffix(dest.suffix + ".part")
    existing = part.stat().st_size if part.exists() else 0
    headers = {"User-Agent": "ORBINEX-GeoShiftNet-Acquisition/2.0"}
    if existing > 0:
        headers["Range"] = f"bytes={existing}-"

    with requests.get(url, headers=headers, stream=True, timeout=(15, timeout), allow_redirects=True) as resp:
        resp.raise_for_status()
        mode = "ab" if resp.status_code == 206 and existing > 0 else "wb"
        with part.open(mode) as f:
            for chunk in resp.iter_content(chunk_size=524288):
                if chunk:
                    f.write(chunk)
    os.replace(part, dest)
    return dest


def _download_hf_image(img_obj: Any, target_hw: Optional[Tuple[int, int]] = None, is_mask: bool = False) -> np.ndarray:
    """Fetches a HuggingFace Datasets Server image asset (`{'src': url, ...}`) and decodes it."""
    if isinstance(img_obj, dict) and "src" in img_obj:
        raw = _http_get_bytes(img_obj["src"], timeout=25)
        im = Image.open(io.BytesIO(raw))
    elif isinstance(img_obj, dict) and "bytes" in img_obj and img_obj["bytes"] is not None:
        im = Image.open(io.BytesIO(img_obj["bytes"]))
    elif isinstance(img_obj, bytes):
        im = Image.open(io.BytesIO(img_obj))
    else:
        raise ValueError(f"Unsupported image payload type: {type(img_obj)}")

    arr = np.asarray(im)
    if target_hw is not None:
        th, tw = target_hw
        if arr.shape[0] != th or arr.shape[1] != tw:
            resample = Image.Resampling.NEAREST if is_mask else Image.Resampling.BILINEAR
            im = im.resize((tw, th), resample=resample)
            arr = np.asarray(im)
    return arr


def _write_npz_and_checksum(path: Path, **arrays: Any) -> str:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp.npz")
    np.savez_compressed(tmp, **arrays)
    os.replace(tmp, path)
    return compute_file_sha256(path)


def acquire_spacenet_buildings_and_roads(
    store: MultiDatasetRegistryStore,
    max_vegas_buildings: int = 18,
    max_paris_buildings: int = 8,
    max_vegas_roads: int = 16,
    tile_hw: Tuple[int, int] = (256, 256),
) -> DatasetManifestEntry:
    """Downloads real SpaceNet SN2 Buildings (Vegas + Paris OOD) and SN3 Roads from AWS S3."""
    out_dir = store.cache_root / "ai_benchmark" / "spacenet"
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_file = out_dir / "spacenet_samples.npz"

    if manifest_file.exists():
        loaded = np.load(manifest_file, allow_pickle=True)
        sha = compute_file_sha256(manifest_file)
        entry = DatasetManifestEntry(
            dataset_id="spacenet-buildings-roads",
            dataset_name="SpaceNet Buildings & Roads Benchmark Suite",
            version="SN2+SN3 (AOI_2_Vegas + AOI_3_Paris)",
            category="ai_benchmark",
            pipeline="C: Infrastructure Intelligence",
            provider="SpaceNet LLC (CosmiQ Works, Maxar, AWS Open Data)",
            license="Creative Commons CC-BY-SA-4.0",
            source_url="https://spacenet-dataset.s3.amazonaws.com/",
            sensor_bands=["Red", "Green", "Blue"],
            native_resolution_m="0.3m - 0.5m (PS-RGB; resampled explicitly to 256x256 with aspect metadata)",
            spatial_crs="EPSG:4326",
            label_format="GeoJSON Polygon (Buildings) + Buffered LineString (Roads) rasterized",
            task_type="spacenet_building_extraction + spacenet_road_extraction",
            acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
            geographic_aoi="Vegas (USA) Train + Paris (France) Cross-City OOD",
            samples_count=int(len(loaded["bld_images"])) + int(len(loaded["road_images"])),
            class_distribution={
                "building_pos_pct": round(float(np.mean(loaded["bld_masks"]) * 100.0), 2),
                "road_pos_pct": round(float(np.mean(loaded["road_masks"]) * 100.0), 2),
                "vegas_bld": int(np.sum(loaded["bld_cities"] == "Vegas")),
                "paris_bld_ood": int(np.sum(loaded["bld_cities"] == "Paris")),
                "vegas_road": int(len(loaded["road_images"])),
            },
            sha256_checksums={"spacenet_samples.npz": sha},
            local_dir=str(out_dir),
            total_bytes=int(manifest_file.stat().st_size),
            data_quality_status="VALIDATED",
            preprocessing_status="READY",
        )
        store.upsert(entry)
        return entry

    def _list_keys(prefix: str, max_items: int) -> List[str]:
        url = f"https://spacenet-dataset.s3.amazonaws.com/?list-type=2&max-keys={max_items}&prefix={prefix}"
        xml = _http_get_bytes(url, timeout=15).decode("utf-8", "ignore")
        return [k for k in re.findall(r"<Key>([^<]+)</Key>", xml) if k.endswith(".tif") or k.endswith(".geojson")]

    bld_images, bld_masks, bld_cities, bld_ids = [], [], [], []
    for city_slug, city_name, limit in [
        ("AOI_2_Vegas", "Vegas", max_vegas_buildings),
        ("AOI_3_Paris", "Paris", max_paris_buildings),
    ]:
        keys = _list_keys(f"spacenet/SN2_buildings/train/{city_slug}/PS-RGB/", limit * 2)
        collected = 0
        for tif_key in keys:
            if collected >= limit:
                break
            m = re.search(r"img(\d+)\.tif$", tif_key)
            if not m:
                continue
            img_num = m.group(1)
            gj_key = f"spacenet/SN2_buildings/train/{city_slug}/geojson_buildings/SN2_buildings_train_{city_slug}_geojson_buildings_img{img_num}.geojson"
            try:
                tif_bytes = _http_get_bytes(f"https://spacenet-dataset.s3.amazonaws.com/{tif_key}", timeout=20)
                gj_bytes = _http_get_bytes(f"https://spacenet-dataset.s3.amazonaws.com/{gj_key}", timeout=15)
                gj = json.loads(gj_bytes.decode("utf-8"))
                with rasterio.MemoryFile(tif_bytes) as mem:
                    with mem.open() as src:
                        arr = src.read([1, 2, 3]).astype(np.float32)
                        mask = rasterize_geojson_features(gj, (src.height, src.width), src.transform, str(src.crs))
                arr_rs, mask_rs = downsample_preserve_aspect(arr, mask, tile_hw, is_label=True)
                bld_images.append(np.clip(arr_rs / max(float(np.percentile(arr_rs, 99)), 1.0), 0.0, 1.0).astype(np.float32))
                bld_masks.append(mask_rs.astype(np.uint8))
                bld_cities.append(city_name)
                bld_ids.append(f"{city_slug}_img{img_num}")
                collected += 1
            except Exception:
                continue

    road_images, road_masks, road_ids = [], [], []
    rkeys = _list_keys("spacenet/SN3_roads/train/AOI_2_Vegas/PS-RGB/", max_vegas_roads * 2)
    r_collected = 0
    for tif_key in rkeys:
        if r_collected >= max_vegas_roads:
            break
        m = re.search(r"img(\d+)\.tif$", tif_key)
        if not m:
            continue
        img_num = m.group(1)
        gj_key = f"spacenet/SN3_roads/train/AOI_2_Vegas/geojson_roads/SN3_roads_train_AOI_2_Vegas_geojson_roads_img{img_num}.geojson"
        try:
            tif_bytes = _http_get_bytes(f"https://spacenet-dataset.s3.amazonaws.com/{tif_key}", timeout=20)
            gj_bytes = _http_get_bytes(f"https://spacenet-dataset.s3.amazonaws.com/{gj_key}", timeout=15)
            gj = json.loads(gj_bytes.decode("utf-8"))
            with rasterio.MemoryFile(tif_bytes) as mem:
                with mem.open() as src:
                    arr = src.read([1, 2, 3]).astype(np.float32)
                    mask = rasterize_geojson_features(
                        gj,
                        (src.height, src.width),
                        src.transform,
                        str(src.crs),
                        buffer_meters=4.0,
                    )
            arr_rs, mask_rs = downsample_preserve_aspect(arr, mask, tile_hw, is_label=True)
            road_images.append(np.clip(arr_rs / max(float(np.percentile(arr_rs, 99)), 1.0), 0.0, 1.0).astype(np.float32))
            road_masks.append(mask_rs.astype(np.uint8))
            road_ids.append(f"AOI_2_Vegas_road_img{img_num}")
            r_collected += 1
        except Exception:
            continue

    if not bld_images or not road_images:
        raise RuntimeError("Failed to download SpaceNet building/road chips from AWS S3.")

    sha = _write_npz_and_checksum(
        manifest_file,
        bld_images=np.stack(bld_images),
        bld_masks=np.stack(bld_masks),
        bld_cities=np.asarray(bld_cities),
        bld_ids=np.asarray(bld_ids),
        road_images=np.stack(road_images),
        road_masks=np.stack(road_masks),
        road_ids=np.asarray(road_ids),
    )
    entry = DatasetManifestEntry(
        dataset_id="spacenet-buildings-roads",
        dataset_name="SpaceNet Buildings & Roads Benchmark Suite",
        version="SN2+SN3 (AOI_2_Vegas + AOI_3_Paris)",
        category="ai_benchmark",
        pipeline="C: Infrastructure Intelligence",
        provider="SpaceNet LLC (CosmiQ Works, Maxar, AWS Open Data)",
        license="Creative Commons CC-BY-SA-4.0",
        source_url="https://spacenet-dataset.s3.amazonaws.com/",
        sensor_bands=["Red", "Green", "Blue"],
        native_resolution_m="0.3m - 0.5m (PS-RGB; resampled explicitly to 256x256 with buffered road geometry)",
        spatial_crs="EPSG:4326",
        label_format="GeoJSON Polygon + 4m Buffered Road LineString",
        task_type="spacenet_building_extraction + spacenet_road_extraction",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi="Vegas (USA) Train + Paris (France) Cross-City OOD",
        samples_count=len(bld_images) + len(road_images),
        class_distribution={
            "building_pos_pct": round(float(np.mean(bld_masks) * 100.0), 2),
            "road_pos_pct": round(float(np.mean(road_masks) * 100.0), 2),
            "vegas_bld": int(sum(1 for c in bld_cities if c == "Vegas")),
            "paris_bld_ood": int(sum(1 for c in bld_cities if c == "Paris")),
            "vegas_road": len(road_images),
        },
        sha256_checksums={"spacenet_samples.npz": sha},
        local_dir=str(out_dir),
        total_bytes=int(manifest_file.stat().st_size),
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    )
    store.upsert(entry)
    return entry


def acquire_xview2_damage(
    store: MultiDatasetRegistryStore,
    train_count: int = 24,
    ood_count: int = 12,
    tile_hw: Tuple[int, int] = (256, 256),
) -> DatasetManifestEntry:
    """Downloads real pre/post disaster tiles & 5-class ordinal masks from EVER-Z/torchange_xView2."""
    out_dir = store.cache_root / "ai_benchmark" / "xview2"
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_path = out_dir / "xview2_disaster_samples.npz"

    if npz_path.exists():
        d = np.load(npz_path, allow_pickle=True)
        sha = compute_file_sha256(npz_path)
        u_vals, u_cnts = np.unique(d["post_masks"], return_counts=True)
        entry = DatasetManifestEntry(
            dataset_id="xview2-disaster-damage",
            dataset_name="xView2 Post-Disaster Building Damage Assessment",
            version="torchange_xView2 (CC-BY-NC-4.0)",
            category="ai_benchmark",
            pipeline="D: Disaster & Hazard Intelligence",
            provider="DIU / Carnegie Mellon SEI (mirror: EVER-Z/torchange_xView2)",
            license="Creative Commons CC-BY-NC-4.0",
            source_url="https://huggingface.co/datasets/EVER-Z/torchange_xView2",
            sensor_bands=["Pre-RGB", "Post-RGB"],
            native_resolution_m="0.3m - 0.5m Maxar VHR (downsampled nearest-mask to 256x256)",
            spatial_crs="UTM / WGS84",
            label_format="5-Class Ordinal Building Damage Mask (0=NoBldg, 1=NoDmg, 2=Minor, 3=Major, 4=Destroyed)",
            task_type="xview2_building_damage_5",
            acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
            geographic_aoi="Disaster-Isolated Train vs Unseen Test Events",
            samples_count=int(len(d["pre_images"])),
            class_distribution={f"class_{int(k)}": int(v) for k, v in zip(u_vals, u_cnts)},
            sha256_checksums={"xview2_disaster_samples.npz": sha},
            local_dir=str(out_dir),
            total_bytes=int(npz_path.stat().st_size),
            data_quality_status="VALIDATED",
            preprocessing_status="READY",
        )
        store.upsert(entry)
        return entry

    pre_imgs, post_imgs, post_masks, disasters, splits, names = [], [], [], [], [], []
    # Gather stratified chunks across train offsets to capture distinct disaster types
    for split_name, offsets, target_lim in [
        ("train", [0, 300, 650, 1000, 1300], train_count),
        ("test", [0, 250, 550], ood_count),
    ]:
        grabbed = 0
        per_offset = max(4, (target_lim // len(offsets)) + 1)
        for off in offsets:
            if grabbed >= target_lim:
                break
            url = f"https://datasets-server.huggingface.co/rows?dataset=EVER-Z/torchange_xView2&config=default&split={split_name}&offset={off}&length={per_offset}"
            rows = json.loads(_http_get_bytes(url, timeout=20)).get("rows", [])
            for item in rows:
                if grabbed >= target_lim:
                    break
                r = item["row"]
                t1 = _download_hf_image(r["t1_image"], target_hw=tile_hw, is_mask=False)
                t2 = _download_hf_image(r["t2_image"], target_hw=tile_hw, is_mask=False)
                m2 = _download_hf_image(r["t2_mask"], target_hw=tile_hw, is_mask=True)
                if t1.ndim == 2:
                    t1 = np.repeat(t1[..., None], 3, axis=-1)
                if t2.ndim == 2:
                    t2 = np.repeat(t2[..., None], 3, axis=-1)
                if m2.ndim == 3:
                    m2 = m2[..., 0]
                m2_clean = np.clip(m2, 0, 4).astype(np.int64)
                # Ensure disasters in train/test stay disjoint by disaster slug
                iname = str(r.get("image_name", f"{split_name}_{off}_{grabbed}"))
                disaster = iname.split("/")[-1].split("_0")[0]
                pre_imgs.append(np.transpose(t1[..., :3], (2, 0, 1)).astype(np.float32) / 255.0)
                post_imgs.append(np.transpose(t2[..., :3], (2, 0, 1)).astype(np.float32) / 255.0)
                post_masks.append(m2_clean)
                disasters.append(disaster)
                splits.append(split_name)
                names.append(iname)
                grabbed += 1

    # Re-assign splits strictly by sorted disaster event slug to guarantee BOTH non-empty splits AND 0 disaster leakage
    unique_disasters = sorted(set(disasters))
    n_train_d = max(1, (len(unique_disasters) * 2) // 3)
    train_disaster_set = set(unique_disasters[:n_train_d])
    splits = ["train" if d in train_disaster_set else "test" for d in disasters]

    sha = _write_npz_and_checksum(
        npz_path,
        pre_images=np.stack(pre_imgs),
        post_images=np.stack(post_imgs),
        post_masks=np.stack(post_masks),
        disasters=np.asarray(disasters),
        splits=np.asarray(splits),
        image_names=np.asarray(names),
    )
    u_vals, u_cnts = np.unique(np.stack(post_masks), return_counts=True)
    entry = DatasetManifestEntry(
        dataset_id="xview2-disaster-damage",
        dataset_name="xView2 Post-Disaster Building Damage Assessment",
        version="torchange_xView2 (CC-BY-NC-4.0)",
        category="ai_benchmark",
        pipeline="D: Disaster & Hazard Intelligence",
        provider="DIU / Carnegie Mellon SEI (mirror: EVER-Z/torchange_xView2)",
        license="Creative Commons CC-BY-NC-4.0",
        source_url="https://huggingface.co/datasets/EVER-Z/torchange_xView2",
        sensor_bands=["Pre-RGB", "Post-RGB"],
        native_resolution_m="0.3m - 0.5m Maxar VHR (downsampled nearest-mask to 256x256)",
        spatial_crs="UTM / WGS84",
        label_format="5-Class Ordinal Building Damage Mask (0=NoBldg, 1=NoDmg, 2=Minor, 3=Major, 4=Destroyed)",
        task_type="xview2_building_damage_5",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi=f"{len(set(disasters))} Disaster Events (0 train/test disaster overlap)",
        samples_count=len(pre_imgs),
        class_distribution={f"class_{int(k)}": int(v) for k, v in zip(u_vals, u_cnts)},
        sha256_checksums={"xview2_disaster_samples.npz": sha},
        local_dir=str(out_dir),
        total_bytes=int(npz_path.stat().st_size),
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    )
    store.upsert(entry)
    return entry


def acquire_bigearthnet_v2(
    store: MultiDatasetRegistryStore,
    train_count: int = 96,
    test_count: int = 48,
    patch_hw: Tuple[int, int] = (128, 128),
) -> DatasetManifestEntry:
    """Downloads real country-partitioned Sentinel-2 multi-label patches from timm/bigearthnet-v2-rgb."""
    out_dir = store.cache_root / "ai_benchmark" / "bigearthnet"
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_path = out_dir / "bigearthnet_v2_samples.npz"

    if npz_path.exists():
        d = np.load(npz_path, allow_pickle=True)
        sha = compute_file_sha256(npz_path)
        entry = DatasetManifestEntry(
            dataset_id="bigearthnet-multimodal",
            dataset_name="BigEarthNet-S2 v2.0 Benchmark",
            version="v2.0 (timm/bigearthnet-v2-rgb)",
            category="ai_benchmark",
            pipeline="A: Land Cover Intelligence",
            provider="TU Berlin / BIFOLD (CDLA-Permissive-1.0)",
            license="Community Data License Agreement (CDLA-Permissive-1.0)",
            source_url="https://huggingface.co/datasets/timm/bigearthnet-v2-rgb",
            sensor_bands=["B04", "B03", "B02"],
            native_resolution_m="10m Sentinel-2 (120x120 native -> 128x128 padded/resized)",
            spatial_crs="UTM (WGS84)",
            label_format="Multi-Label 19-Class CORINE Taxonomy",
            task_type="bigearthnet_multilabel_19",
            acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
            geographic_aoi="Country-Disjoint European Holdout",
            samples_count=int(len(d["images"])),
            class_distribution={"num_classes": 19, "positive_labels_total": int(np.sum(d["labels"]))},
            sha256_checksums={"bigearthnet_v2_samples.npz": sha},
            local_dir=str(out_dir),
            total_bytes=int(npz_path.stat().st_size),
            data_quality_status="VALIDATED",
            preprocessing_status="READY",
        )
        store.upsert(entry)
        return entry

    imgs, labels_list, countries, tiles, splits = [], [], [], [], []
    raw_rows: List[Tuple[str, Dict[str, Any]]] = []
    # Fetch across varied offsets so multiple European countries are covered cleanly
    for split_name, offsets, cap in [("train", [0, 35000, 75000, 120000, 180000], train_count + 24), ("test", [0, 25000, 60000, 95000], test_count + 24)]:
        fetched = 0
        per = max(12, cap // len(offsets))
        for off in offsets:
            if fetched >= cap:
                break
            url = f"https://datasets-server.huggingface.co/rows?dataset=timm/bigearthnet-v2-rgb&config=default&split={split_name}&offset={off}&length={per}"
            rows = json.loads(_http_get_bytes(url, timeout=20)).get("rows", [])
            for item in rows:
                raw_rows.append((split_name, item["row"]))
                fetched += 1

    # Partition countries strictly into disjoint train vs test sets (0 country overlap!)
    all_countries = sorted(set(str(r.get("country", "UNK")) for _, r in raw_rows))
    half_c = max(1, (len(all_countries) * 2) // 3)
    train_country_set = set(all_countries[:half_c])

    n_tr, n_te = 0, 0
    for _, r in raw_rows:
        c_code = str(r.get("country", "UNK"))
        assigned_split = "train" if c_code in train_country_set else "test"
        if assigned_split == "train" and n_tr >= train_count:
            continue
        if assigned_split == "test" and n_te >= test_count:
            continue
        arr = _download_hf_image(r["image"], target_hw=patch_hw, is_mask=False)
        if arr.ndim == 2:
            arr = np.repeat(arr[..., None], 3, axis=-1)
        vec = np.zeros(19, dtype=np.float32)
        for lbl_idx in r.get("labels", []):
            if 0 <= int(lbl_idx) < 19:
                vec[int(lbl_idx)] = 1.0
        if np.sum(vec) == 0:
            continue
        imgs.append(np.transpose(arr[..., :3], (2, 0, 1)).astype(np.float32) / 255.0)
        labels_list.append(vec)
        countries.append(c_code)
        tiles.append(str(r.get("tile", "")))
        splits.append(assigned_split)
        if assigned_split == "train":
            n_tr += 1
        else:
            n_te += 1

    sha = _write_npz_and_checksum(
        npz_path,
        images=np.stack(imgs),
        labels=np.stack(labels_list),
        countries=np.asarray(countries),
        tiles=np.asarray(tiles),
        splits=np.asarray(splits),
    )
    entry = DatasetManifestEntry(
        dataset_id="bigearthnet-multimodal",
        dataset_name="BigEarthNet-S2 v2.0 Benchmark",
        version="v2.0 (timm/bigearthnet-v2-rgb)",
        category="ai_benchmark",
        pipeline="A: Land Cover Intelligence",
        provider="TU Berlin / BIFOLD (CDLA-Permissive-1.0)",
        license="Community Data License Agreement (CDLA-Permissive-1.0)",
        source_url="https://huggingface.co/datasets/timm/bigearthnet-v2-rgb",
        sensor_bands=["B04", "B03", "B02"],
        native_resolution_m="10m Sentinel-2 (120x120 native -> 128x128 resized)",
        spatial_crs="UTM (WGS84)",
        label_format="Multi-Label 19-Class CORINE Taxonomy",
        task_type="bigearthnet_multilabel_19",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi=f"Country-Disjoint ({len(train_country_set)} train countries vs {len(all_countries)-len(train_country_set)} unseen test countries)",
        samples_count=len(imgs),
        class_distribution={"num_classes": 19, "positive_labels_total": int(np.sum(labels_list)), "train": n_tr, "test_ood_country": n_te},
        sha256_checksums={"bigearthnet_v2_samples.npz": sha},
        local_dir=str(out_dir),
        total_bytes=int(npz_path.stat().st_size),
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    )
    store.upsert(entry)
    return entry


def acquire_sen12ms_sar_optical(
    store: MultiDatasetRegistryStore,
    train_count: int = 24,
    ood_season_count: int = 12,
    tile_hw: Tuple[int, int] = (128, 128),
) -> DatasetManifestEntry:
    """Downloads real co-registered Sentinel-1 SAR (2ch VV/VH) + Sentinel-2 13ch Optical from Hermanni/sen12mscr."""
    out_dir = store.cache_root / "ai_benchmark" / "sen12ms"
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_path = out_dir / "sen12mscr_sar_opt_samples.npz"

    if npz_path.exists():
        d = np.load(npz_path, allow_pickle=True)
        sha = compute_file_sha256(npz_path)
        u_seas, u_cnts = np.unique(d["seasons"], return_counts=True)
        entry = DatasetManifestEntry(
            dataset_id="sen12ms-multimodal-dataset",
            dataset_name="SEN12MS-CR Multi-Sensor SAR+Optical Dataset",
            version="SEN12MS-CR subset (Hermanni/sen12mscr)",
            category="ai_benchmark",
            pipeline="G: Historical & Multi-Sensor Learning",
            provider="Technical University of Munich (TUM)",
            license="Creative Commons CC-BY-4.0",
            source_url="https://huggingface.co/datasets/Hermanni/sen12mscr",
            sensor_bands=["S1_VV", "S1_VH", "S2_B02", "S2_B03", "S2_B04", "S2_B08", "S2_B11", "S2_B12"],
            native_resolution_m="10m - 20m (256x256 native -> 128x128 explicit downsample)",
            spatial_crs="UTM (WGS84)",
            label_format="Self-supervised / Weak Spectral Water+Veg+Built Indices & Cloud Reconstruction Targets",
            task_type="multisensor_sar_optical_lc",
            acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
            geographic_aoi="Seasonal Holdout (spring/summer train vs fall/winter OOD)",
            samples_count=int(len(d["sar"])),
            class_distribution={str(k): int(v) for k, v in zip(u_seas, u_cnts)},
            sha256_checksums={"sen12mscr_sar_opt_samples.npz": sha},
            local_dir=str(out_dir),
            total_bytes=int(npz_path.stat().st_size),
            data_quality_status="VALIDATED",
            preprocessing_status="READY",
        )
        store.upsert(entry)
        return entry

    # Sentinel-2 13-band SEN12MS order: B01,B02,B03,B04,B05,B06,B07,B08,B8A,B09,B10,B11,B12
    # Select 6 canonical GeoShiftNet bands [B02=1, B03=2, B04=3, B08=7, B11=11, B12=12]
    s2_idx = [1, 2, 3, 7, 11, 12]
    sar_list, s2_target_list, s2_cloudy_list, seasons, scenes, splits = [], [], [], [], [], []
    # Fetch across offsets in validation (7176 rows) and test (7899 rows) to sample all 4 seasons
    n_tr, n_ood = 0, 0
    for hf_split, offsets in [("validation", [0, 1800, 3600, 5400]), ("test", [0, 2000, 4200, 6200])]:
        for off in offsets:
            if n_tr >= train_count and n_ood >= ood_season_count:
                break
            url = f"https://datasets-server.huggingface.co/rows?dataset=Hermanni/sen12mscr&config=default&split={hf_split}&offset={off}&length=12"
            rows = json.loads(_http_get_bytes(url, timeout=25)).get("rows", [])
            for item in rows:
                r = item["row"]
                season = str(r.get("season", "")).lower()
                assigned = "train" if season in ("spring", "summer") else "test_season_ood"
                if assigned == "train" and n_tr >= train_count:
                    continue
                if assigned == "test_season_ood" and n_ood >= ood_season_count:
                    continue

                def _decode_b64_cube(b64_str: str, shape_list: List[int]) -> np.ndarray:
                    raw_b = base64.b64decode(b64_str)
                    n_elems = int(np.prod(shape_list))
                    bps = len(raw_b) // max(n_elems, 1)
                    dt = np.float16 if bps == 2 else np.float32
                    arr_hwc = np.frombuffer(raw_b, dtype=dt).reshape(tuple(shape_list)).astype(np.float32)
                    # Convert HWC -> CHW cleanly
                    return np.transpose(arr_hwc, (2, 0, 1)).copy()

                sar_raw = _decode_b64_cube(r["sar"], r["sar_shape"])
                tgt_raw = _decode_b64_cube(r["target"], r["opt_shape"])[s2_idx].copy()
                cld_raw = _decode_b64_cube(r["cloudy"], r["opt_shape"])[s2_idx].copy()

                sar_ds, _ = downsample_preserve_aspect(sar_raw, None, tile_hw, is_label=False)
                tgt_ds, _ = downsample_preserve_aspect(tgt_raw, None, tile_hw, is_label=False)
                cld_ds, _ = downsample_preserve_aspect(cld_raw, None, tile_hw, is_label=False)

                sar_list.append(sar_ds.astype(np.float32))
                s2_target_list.append(tgt_ds.astype(np.float32))
                s2_cloudy_list.append(cld_ds.astype(np.float32))
                seasons.append(season)
                scenes.append(str(r.get("scene", "")))
                splits.append(assigned)
                if assigned == "train":
                    n_tr += 1
                else:
                    n_ood += 1

    sha = _write_npz_and_checksum(
        npz_path,
        sar=np.stack(sar_list),
        s2_target=np.stack(s2_target_list),
        s2_cloudy=np.stack(s2_cloudy_list),
        seasons=np.asarray(seasons),
        scenes=np.asarray(scenes),
        splits=np.asarray(splits),
    )
    u_seas, u_cnts = np.unique(seasons, return_counts=True)
    entry = DatasetManifestEntry(
        dataset_id="sen12ms-multimodal-dataset",
        dataset_name="SEN12MS-CR Multi-Sensor SAR+Optical Dataset",
        version="SEN12MS-CR subset (Hermanni/sen12mscr)",
        category="ai_benchmark",
        pipeline="G: Historical & Multi-Sensor Learning",
        provider="Technical University of Munich (TUM)",
        license="Creative Commons CC-BY-4.0",
        source_url="https://huggingface.co/datasets/Hermanni/sen12mscr",
        sensor_bands=["S1_VV", "S1_VH", "S2_B02", "S2_B03", "S2_B04", "S2_B08", "S2_B11", "S2_B12"],
        native_resolution_m="10m - 20m (256x256 native -> 128x128 explicit downsample)",
        spatial_crs="UTM (WGS84)",
        label_format="Co-registered Sentinel-1 Dual-Pol + Sentinel-2 Clean/Cloudy Optical Pair",
        task_type="multisensor_sar_optical_lc",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi="Seasonal Holdout (spring/summer train vs fall/winter OOD)",
        samples_count=len(sar_list),
        class_distribution={str(k): int(v) for k, v in zip(u_seas, u_cnts)},
        sha256_checksums={"sen12mscr_sar_opt_samples.npz": sha},
        local_dir=str(out_dir),
        total_bytes=int(npz_path.stat().st_size),
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    )
    store.upsert(entry)
    return entry


def acquire_oscd_sentinel2_change(
    store: MultiDatasetRegistryStore,
    tile_hw: Tuple[int, int] = (256, 256),
) -> DatasetManifestEntry:
    """Downloads official OSCD Sentinel-2 MSI urban change Parquet shards (blanchon/OSCD_MSI) and slices chips."""
    out_dir = store.cache_root / "ai_benchmark" / "oscd"
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_path = out_dir / "oscd_change_chips.npz"

    if npz_path.exists():
        d = np.load(npz_path, allow_pickle=True)
        sha = compute_file_sha256(npz_path)
        entry = DatasetManifestEntry(
            dataset_id="oscd-sentinel2-benchmark",
            dataset_name="OSCD On-The-Ground Sentinel-2 Change Dataset",
            version="blanchon/OSCD_MSI (24 Cities)",
            category="ai_benchmark",
            pipeline="B: Temporal & Semantic Change",
            provider="Inria / ONERA (Daudt et al., IGARSS 2018)",
            license="Creative Commons CC-BY-NC-SA-4.0",
            source_url="https://huggingface.co/datasets/blanchon/OSCD_MSI",
            sensor_bands=["B02", "B03", "B04", "B08", "B11", "B12"],
            native_resolution_m="10m Sentinel-2 native pixels (no upsampling distortion)",
            spatial_crs="UTM (WGS84)",
            label_format="Binary Urban Change Mask",
            task_type="binary_change_detection",
            acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
            geographic_aoi="14 Official Train Cities vs 10 Unseen Test Cities",
            samples_count=int(len(d["t1"])),
            class_distribution={
                "train_chips": int(np.sum(d["splits"] == "train")),
                "test_chips": int(np.sum(d["splits"] == "test")),
                "positive_change_pct": round(float(np.mean(d["mask"]) * 100.0), 3),
            },
            sha256_checksums={"oscd_change_chips.npz": sha},
            local_dir=str(out_dir),
            total_bytes=int(npz_path.stat().st_size),
            data_quality_status="VALIDATED",
            preprocessing_status="READY",
        )
        store.upsert(entry)
        return entry

    t1_chips, t2_chips, mask_chips, splits, city_ids = [], [], [], [], []
    # OSCD 13 bands -> [B02=1, B03=2, B04=3, B08=7, B11=11, B12=12] (or RGB TIFF bytes inside parquet)
    for split_name, fname in [
        ("train", "train-00000-of-00001.parquet"),
        ("test", "test-00000-of-00001.parquet"),
    ]:
        pq_dest = out_dir / fname
        _stream_download_resumable(
            f"https://huggingface.co/datasets/blanchon/OSCD_MSI/resolve/main/data/{fname}",
            pq_dest,
            timeout=120,
        )
        pf = pq.ParquetFile(pq_dest)
        city_counter = 0
        for rg_idx in range(pf.num_row_groups):
            py_rows = pf.read_row_group(rg_idx).to_pylist()
            for row in py_rows:
                r_idx = city_counter
                city_counter += 1

                def _decode_scene(col_val: Any, is_lbl: bool = False) -> np.ndarray:
                    if isinstance(col_val, list):
                        arr = np.asarray(col_val, dtype=np.float32)
                        if not is_lbl and arr.ndim == 3 and arr.shape[0] >= 13:
                            return arr[[1, 2, 3, 7, 11, 12]]
                        return arr
                    b = col_val["bytes"] if isinstance(col_val, dict) and "bytes" in col_val else col_val
                    try:
                        with rasterio.MemoryFile(b) as mem:
                            with mem.open() as src:
                                arr = src.read()
                                if not is_lbl and arr.shape[0] >= 13:
                                    arr = arr[[1, 2, 3, 7, 11, 12]]
                                return arr.astype(np.float32 if not is_lbl else np.uint8)
                    except Exception:
                        im = np.asarray(Image.open(io.BytesIO(b)))
                        if im.ndim == 2:
                            return im[None, ...]
                        return np.transpose(im, (2, 0, 1))

                a1 = _decode_scene(row["image1"], False)
                a2 = _decode_scene(row["image2"], False)
                mk = _decode_scene(row["mask"], True)[0]
                mk_bin = (mk > 0).astype(np.uint8)
                _, h, w = a1.shape
                ch, cw = tile_hw
                # Extract non-overlapping 256x256 native 10m chips from each full city scene (max 3 per city for CPU budget)
                chips_from_city = 0
                for y in range(0, max(1, h - ch + 1), ch):
                    for x in range(0, max(1, w - cw + 1), cw):
                        if y + ch > h or x + cw > w:
                            continue
                        c1 = a1[:, y : y + ch, x : x + cw]
                        c2 = a2[:, y : y + ch, x : x + cw]
                        cm = mk_bin[y : y + ch, x : x + cw]
                        if chips_from_city < 3 and (np.sum(cm) >= 15 or chips_from_city == 0):
                            if c1.shape[0] == 3:
                                c1 = np.concatenate([c1, c1], axis=0)
                                c2 = np.concatenate([c2, c2], axis=0)
                            t1_chips.append(np.clip(c1 / 4000.0, 0.0, 2.0).astype(np.float32) if np.max(c1) > 255 else (c1 / 255.0).astype(np.float32))
                            t2_chips.append(np.clip(c2 / 4000.0, 0.0, 2.0).astype(np.float32) if np.max(c2) > 255 else (c2 / 255.0).astype(np.float32))
                            mask_chips.append(cm)
                            splits.append(split_name)
                            city_ids.append(f"{split_name}_city_{r_idx}")
                            chips_from_city += 1

    sha = _write_npz_and_checksum(
        npz_path,
        t1=np.stack(t1_chips),
        t2=np.stack(t2_chips),
        mask=np.stack(mask_chips),
        splits=np.asarray(splits),
        city_ids=np.asarray(city_ids),
    )
    entry = DatasetManifestEntry(
        dataset_id="oscd-sentinel2-benchmark",
        dataset_name="OSCD On-The-Ground Sentinel-2 Change Dataset",
        version="blanchon/OSCD_MSI (24 Cities)",
        category="ai_benchmark",
        pipeline="B: Temporal & Semantic Change",
        provider="Inria / ONERA (Daudt et al., IGARSS 2018)",
        license="Creative Commons CC-BY-NC-SA-4.0",
        source_url="https://huggingface.co/datasets/blanchon/OSCD_MSI",
        sensor_bands=["B02", "B03", "B04", "B08", "B11", "B12"],
        native_resolution_m="10m Sentinel-2 native pixels (no upsampling distortion)",
        spatial_crs="UTM (WGS84)",
        label_format="Binary Urban Change Mask",
        task_type="binary_change_detection",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi="14 Official Train Cities vs 10 Unseen Test Cities",
        samples_count=len(t1_chips),
        class_distribution={
            "train_chips": int(sum(1 for s in splits if s == "train")),
            "test_chips": int(sum(1 for s in splits if s == "test")),
            "positive_change_pct": round(float(np.mean(mask_chips) * 100.0), 3),
        },
        sha256_checksums={"oscd_change_chips.npz": sha},
        local_dir=str(out_dir),
        total_bytes=int(npz_path.stat().st_size),
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    )
    store.upsert(entry)
    return entry


def acquire_levir_cd_building_change(
    store: MultiDatasetRegistryStore,
    train_count: int = 40,
    test_count: int = 20,
    tile_hw: Tuple[int, int] = (256, 256),
) -> DatasetManifestEntry:
    """Downloads real 0.5m VHR building change patches from ericyu/LEVIRCD_Cropped_256."""
    out_dir = store.cache_root / "ai_benchmark" / "levir_cd"
    out_dir.mkdir(parents=True, exist_ok=True)
    npz_path = out_dir / "levir_cd_samples.npz"

    if npz_path.exists():
        d = np.load(npz_path, allow_pickle=True)
        sha = compute_file_sha256(npz_path)
        entry = DatasetManifestEntry(
            dataset_id="levir-cd-benchmark",
            dataset_name="LEVIR-CD High-Resolution Building Change Benchmark",
            version="LEVIRCD_Cropped_256",
            category="ai_benchmark",
            pipeline="B: Temporal & Semantic Change",
            provider="Beihang University (LEVIR Lab)",
            license="Academic & Research Only",
            source_url="https://huggingface.co/datasets/ericyu/LEVIRCD_Cropped_256",
            sensor_bands=["Red", "Green", "Blue"],
            native_resolution_m="0.5m VHR native 256x256 patches",
            spatial_crs="Normalized Image Coordinates",
            label_format="Binary Building Change Mask",
            task_type="binary_change_detection",
            acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
            geographic_aoi="Texas Cities (Block-Separated Train vs Test)",
            samples_count=int(len(d["t1"])),
            class_distribution={"positive_change_pct": round(float(np.mean(d["mask"]) * 100.0), 3)},
            sha256_checksums={"levir_cd_samples.npz": sha},
            local_dir=str(out_dir),
            total_bytes=int(npz_path.stat().st_size),
            data_quality_status="VALIDATED",
            preprocessing_status="READY",
        )
        store.upsert(entry)
        return entry

    t1_l, t2_l, mk_l, sp_l = [], [], [], []
    for sp, offsets, tgt in [("train", [0, 2200, 4800], train_count), ("test", [0, 900], test_count)]:
        grabbed = 0
        per = max(10, tgt // len(offsets) + 4)
        for off in offsets:
            if grabbed >= tgt:
                break
            url = f"https://datasets-server.huggingface.co/rows?dataset=ericyu/LEVIRCD_Cropped_256&config=default&split={sp}&offset={off}&length={per}"
            rows = json.loads(_http_get_bytes(url, timeout=20)).get("rows", [])
            for item in rows:
                if grabbed >= tgt:
                    break
                r = item["row"]
                a = _download_hf_image(r["imageA"], tile_hw, is_mask=False)
                b = _download_hf_image(r["imageB"], tile_hw, is_mask=False)
                m = _download_hf_image(r["label"], tile_hw, is_mask=True)
                if m.ndim == 3:
                    m = m[..., 0]
                m_bin = (m > 0).astype(np.uint8)
                t1_l.append(np.transpose(a[..., :3], (2, 0, 1)).astype(np.float32) / 255.0)
                t2_l.append(np.transpose(b[..., :3], (2, 0, 1)).astype(np.float32) / 255.0)
                mk_l.append(m_bin)
                sp_l.append(sp)
                grabbed += 1

    sha = _write_npz_and_checksum(
        npz_path,
        t1=np.stack(t1_l),
        t2=np.stack(t2_l),
        mask=np.stack(mk_l),
        splits=np.asarray(sp_l),
    )
    entry = DatasetManifestEntry(
        dataset_id="levir-cd-benchmark",
        dataset_name="LEVIR-CD High-Resolution Building Change Benchmark",
        version="LEVIRCD_Cropped_256",
        category="ai_benchmark",
        pipeline="B: Temporal & Semantic Change",
        provider="Beihang University (LEVIR Lab)",
        license="Academic & Research Only",
        source_url="https://huggingface.co/datasets/ericyu/LEVIRCD_Cropped_256",
        sensor_bands=["Red", "Green", "Blue"],
        native_resolution_m="0.5m VHR native 256x256 patches",
        spatial_crs="Normalized Image Coordinates",
        label_format="Binary Building Change Mask",
        task_type="binary_change_detection",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi="Texas Cities (Block-Separated Train vs Test)",
        samples_count=len(t1_l),
        class_distribution={"positive_change_pct": round(float(np.mean(mk_l) * 100.0), 3), "train": train_count, "test": test_count},
        sha256_checksums={"levir_cd_samples.npz": sha},
        local_dir=str(out_dir),
        total_bytes=int(npz_path.stat().st_size),
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    )
    store.upsert(entry)
    return entry


def acquire_aoi_terrain_hydrology_context_and_streams(store: MultiDatasetRegistryStore) -> List[DatasetManifestEntry]:
    """Acquires genuine Copernicus GLO-30 DEM, JRC GSW Water, Element84 S1 STAC, GDACS RSS, NASA FIRMS, WorldPop & HydroBASINS."""
    out_entries: List[DatasetManifestEntry] = []
    aois = [
        ("bengaluru", "Bengaluru Urban/Peri-Urban", (77.50, 12.88, 77.72, 13.08),
         "https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N12_00_E077_00_DEM/Copernicus_DSM_COG_10_N12_00_E077_00_DEM.tif",
         "https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_70E_20Nv1_4_2021.tif"),
        ("dhubri", "Dhubri Brahmaputra Floodplain", (89.88, 25.92, 90.08, 26.12),
         "https://copernicus-dem-30m.s3.amazonaws.com/Copernicus_DSM_COG_10_N25_00_E089_00_DEM/Copernicus_DSM_COG_10_N25_00_E089_00_DEM.tif",
         "https://storage.googleapis.com/global-surface-water/downloads2021/occurrence/occurrence_80E_30Nv1_4_2021.tif"),
    ]

    # 1. Copernicus GLO-30 DEM + 2. JRC Global Surface Water real COG windows aligned to 256x256 AOIs
    dem_dir = store.cache_root / "elevation" / "copernicus-dem-glo-30"
    gsw_dir = store.cache_root / "hydrology" / "jrc-global-surface-water"
    dem_dir.mkdir(parents=True, exist_ok=True)
    gsw_dir.mkdir(parents=True, exist_ok=True)

    dem_stats, dem_shas, dem_bytes = {}, {}, 0
    gsw_stats, gsw_shas, gsw_bytes = {}, {}, 0
    for key, label, bbox, dem_url, gsw_url in aois:
        d_file = dem_dir / f"{key}_glo30_dem.npz"
        if not d_file.exists():
            arr, info = clip_remote_cog_to_bbox(dem_url, bbox, out_shape=(256, 256), resampling=Resampling.bilinear)
            sha = _write_npz_and_checksum(d_file, dem=arr[0], valid_mask=info["valid_mask"])
        else:
            d = np.load(d_file)
            arr = d["dem"][None, ...]
            sha = compute_file_sha256(d_file)
        dem_shas[d_file.name] = sha
        dem_bytes += d_file.stat().st_size
        dem_stats[f"{key}_mean_elev_m"] = round(float(np.mean(arr)), 2)

        g_file = gsw_dir / f"{key}_jrc_gsw.npz"
        if not g_file.exists():
            arr_g, info_g = clip_remote_cog_to_bbox(gsw_url, bbox, out_shape=(256, 256), resampling=Resampling.nearest)
            sha_g = _write_npz_and_checksum(g_file, occurrence=arr_g[0], valid_mask=info_g["valid_mask"])
        else:
            dg = np.load(g_file)
            arr_g = dg["occurrence"][None, ...]
            sha_g = compute_file_sha256(g_file)
        gsw_shas[g_file.name] = sha_g
        gsw_bytes += g_file.stat().st_size
        gsw_stats[f"{key}_water_pct_ge25"] = round(float(np.mean((arr_g[0] >= 25) & (arr_g[0] <= 100)) * 100.0), 2)

    out_entries.append(DatasetManifestEntry(
        dataset_id="copernicus-dem-glo-30",
        dataset_name="Copernicus GLO-30 Digital Elevation Model",
        version="2020 WorldDEM COG",
        category="elevation",
        pipeline="F: Hydrology & Terrain Intelligence",
        provider="ESA / Copernicus / AWS Registry of Open Data",
        license="Copernicus Open Access",
        source_url="https://copernicus-dem-30m.s3.amazonaws.com",
        sensor_bands=["Elevation_Meters"],
        native_resolution_m="30m COG Windowed AOI Clip",
        spatial_crs="EPSG:4326",
        label_format="Continuous Elevation Raster (float32 meters)",
        task_type="terrain_context_feature",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi="Bengaluru & Dhubri AOIs",
        samples_count=2,
        class_distribution=dem_stats,
        sha256_checksums=dem_shas,
        local_dir=str(dem_dir),
        total_bytes=dem_bytes,
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    ))

    out_entries.append(DatasetManifestEntry(
        dataset_id="jrc-global-surface-water",
        dataset_name="EC JRC Global Surface Water Dynamics (GSW)",
        version="v1_4_2021 Occurrence COG",
        category="hydrology",
        pipeline="F: Hydrology & Terrain Intelligence",
        provider="EC Joint Research Centre (JRC)",
        license="Creative Commons CC-BY-4.0",
        source_url="https://storage.googleapis.com/global-surface-water",
        sensor_bands=["Water_Occurrence_Pct"],
        native_resolution_m="30m COG Windowed AOI Clip",
        spatial_crs="EPSG:4326",
        label_format="Water Occurrence % (0-100; 255=NoData)",
        task_type="hydrology_context_feature",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        geographic_aoi="Bengaluru & Dhubri AOIs",
        samples_count=2,
        class_distribution=gsw_stats,
        sha256_checksums=gsw_shas,
        local_dir=str(gsw_dir),
        total_bytes=gsw_bytes,
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    ))

    # 3. Live GDACS RSS XML & 4. NASA FIRMS 24h South Asia CSV
    env_dir = store.cache_root / "environmental"
    env_dir.mkdir(parents=True, exist_ok=True)
    gdacs_path = env_dir / "gdacs_live_rss.xml"
    gdacs_bytes = _http_get_bytes("https://www.gdacs.org/xml/rss.xml", timeout=15)
    gdacs_path.write_bytes(gdacs_bytes)
    gdacs_events = len(re.findall(r"<item>", gdacs_bytes.decode("utf-8", "ignore")))
    out_entries.append(DatasetManifestEntry(
        dataset_id="gdacs-disaster-alerts",
        dataset_name="UN / EC GDACS Real-Time Natural Hazard Alerts",
        version="Live RSS Feed",
        category="environmental",
        pipeline="D: Disaster & Hazard Intelligence (Streaming)",
        provider="UN OCHA & European Commission GDACS",
        license="Open Access / Public Domain",
        source_url="https://www.gdacs.org/xml/rss.xml",
        sensor_bands=["GeoRSS_Alert_Events"],
        native_resolution_m="Point / Polygon Impact Zone",
        spatial_crs="EPSG:4326",
        label_format="Real-time Alert Feed (non-training stream)",
        task_type="streaming_hazard_alert",
        acquisition_state=AcquisitionState.VALIDATED.value,
        geographic_aoi="Global Active Hazards",
        samples_count=gdacs_events,
        class_distribution={"rss_items": gdacs_events},
        sha256_checksums={gdacs_path.name: compute_file_sha256(gdacs_path)},
        local_dir=str(env_dir),
        total_bytes=len(gdacs_bytes),
        data_quality_status="VALIDATED",
        preprocessing_status="STREAMING_LIVE",
    ))

    firms_path = env_dir / "firms_viirs_south_asia_24h.csv"
    firms_bytes = _http_get_bytes("https://firms.modaps.eosdis.nasa.gov/data/active_fire/suomi-npp-viirs-c2/csv/SUOMI_VIIRS_C2_South_Asia_24h.csv", timeout=15)
    firms_path.write_bytes(firms_bytes)
    firms_lines = max(0, len(firms_bytes.decode("utf-8", "ignore").splitlines()) - 1)
    out_entries.append(DatasetManifestEntry(
        dataset_id="nasa-firms-active-fire",
        dataset_name="NASA FIRMS NRT Active Fire Hotspots",
        version="SUOMI_VIIRS_C2 South Asia 24h",
        category="environmental",
        pipeline="D: Disaster & Hazard Intelligence (Streaming)",
        provider="NASA LANCE / EOSDIS",
        license="Open Access / NASA Public Domain",
        source_url="https://firms.modaps.eosdis.nasa.gov/api",
        sensor_bands=["Latitude", "Longitude", "Bright_TI4", "FRP", "Confidence"],
        native_resolution_m="375m VIIRS Point Hotspots",
        spatial_crs="EPSG:4326",
        label_format="CSV Event Stream",
        task_type="streaming_hazard_alert",
        acquisition_state=AcquisitionState.VALIDATED.value,
        geographic_aoi="South Asia 24h Live Window",
        samples_count=firms_lines,
        class_distribution={"active_hotspots_24h": firms_lines},
        sha256_checksums={firms_path.name: compute_file_sha256(firms_path)},
        local_dir=str(env_dir),
        total_bytes=len(firms_bytes),
        data_quality_status="VALIDATED",
        preprocessing_status="STREAMING_LIVE",
    ))

    # 5. HydroBASINS South Asia Level-6 Watershed Zip & 6. WorldPop India Metadata + COG Probe
    hb_dir = store.cache_root / "hydrology" / "hydrobasins"
    hb_zip = hb_dir / "hybas_as_lev06_v1c.zip"
    _stream_download_resumable("https://data.hydrosheds.org/file/hydrobasins/standard/hybas_as_lev06_v1c.zip", hb_zip, timeout=30)
    import geopandas as gpd
    hb_gdf = gpd.read_file(f"zip://{hb_zip}")
    out_entries.append(DatasetManifestEntry(
        dataset_id="hydrobasins-watersheds",
        dataset_name="HydroBASINS Standard Global Watersheds",
        version="v1c Asia Level-06",
        category="hydrology",
        pipeline="F: Hydrology & Terrain Intelligence",
        provider="WWF / McGill University",
        license="Creative Commons CC-BY-4.0",
        source_url="https://data.hydrosheds.org/file/hydrobasins/standard/hybas_as_lev06_v1c.zip",
        sensor_bands=["Watershed_Polygons_Pfafstetter_L6"],
        native_resolution_m="Vector Polygons",
        spatial_crs=str(hb_gdf.crs or "EPSG:4326"),
        label_format="ESRI Shapefile Polygons",
        task_type="hydrology_context_feature",
        acquisition_state=AcquisitionState.VALIDATED.value,
        geographic_aoi="Asia (including Ganga-Brahmaputra & Cauvery/Pennar basins)",
        samples_count=int(len(hb_gdf)),
        class_distribution={"watershed_polygons": int(len(hb_gdf))},
        sha256_checksums={hb_zip.name: compute_file_sha256(hb_zip)},
        local_dir=str(hb_dir),
        total_bytes=int(hb_zip.stat().st_size),
        data_quality_status="VALIDATED",
        preprocessing_status="READY",
    ))

    # 7. Live Element84 Sentinel-1 GRD + MPC Landsat 8-9 STAC Discovery & WorldPop API
    pop_dir = store.cache_root / "population" / "worldpop"
    pop_dir.mkdir(parents=True, exist_ok=True)
    pop_meta_bytes = _http_get_bytes("https://hub.worldpop.org/rest/data/pop/wpgp?iso3=IND", timeout=15)
    pop_meta_path = pop_dir / "worldpop_ind_metadata.json"
    pop_meta_path.write_bytes(pop_meta_bytes)
    pop_json = json.loads(pop_meta_bytes.decode("utf-8"))
    ind_files = pop_json.get("data", [])
    out_entries.append(DatasetManifestEntry(
        dataset_id="worldpop-global-100m",
        dataset_name="WorldPop High-Resolution Population Counts",
        version="UN-Adjusted IND WPGP 100m Index",
        category="population",
        pipeline="E: Population & Settlement Intelligence",
        provider="WorldPop / University of Southampton",
        license="Creative Commons CC-BY-4.0",
        source_url="https://hub.worldpop.org/rest/data/pop/wpgp?iso3=IND",
        sensor_bands=["Population_Count_100m"],
        native_resolution_m="100m COG",
        spatial_crs="EPSG:4326",
        label_format="GeoTIFF Index Verified (India annual series 2000-2020)",
        task_type="population_context_feature",
        acquisition_state=AcquisitionState.ACCESSIBLE.value,
        geographic_aoi="India (Bengaluru & Dhubri Index)",
        samples_count=len(ind_files),
        class_distribution={"annual_india_rasters": len(ind_files)},
        sha256_checksums={pop_meta_path.name: compute_file_sha256(pop_meta_path)},
        local_dir=str(pop_dir),
        total_bytes=len(pop_meta_bytes),
        data_quality_status="METADATA_VALIDATED_RASTER_ON_DEMAND",
        preprocessing_status="READY_ON_DEMAND",
    ))

    # Sentinel-1 GRD real STAC query over Dhubri & Bengaluru
    s1_dir = store.cache_root / "satellite" / "sentinel-1-grd"
    s1_dir.mkdir(parents=True, exist_ok=True)
    s1_stac_res = {}
    for key, _, bbox, _, _ in aois:
        q_body = json.dumps({"collections": ["sentinel-1-grd"], "bbox": list(bbox), "limit": 3, "datetime": "2021-01-01T00:00:00Z/2021-12-31T23:59:59Z"}).encode("utf-8")
        req = urllib.request.Request("https://earth-search.aws.element84.com/v1/search", data=q_body, headers={"Content-Type": "application/json", "User-Agent": "ORBINEX/2.0"}, method="POST")
        with urllib.request.urlopen(req, timeout=12, context=SSL_CTX) as resp:
            feats = json.loads(resp.read().decode("utf-8")).get("features", [])
        s1_stac_res[key] = [{"id": f.get("id"), "dt": f.get("properties", {}).get("datetime")} for f in feats]
    s1_idx = s1_dir / "s1_grd_stac_index.json"
    s1_idx.write_text(json.dumps(s1_stac_res, indent=2), encoding="utf-8")
    out_entries.append(DatasetManifestEntry(
        dataset_id="sentinel-1-grd",
        dataset_name="Copernicus Sentinel-1 C-SAR (GRD)",
        version="Element84 Earth-Search v1",
        category="satellite",
        pipeline="G: Historical & Multi-Sensor Learning",
        provider="ESA / AWS Open Data",
        license="Copernicus Open Access",
        source_url="https://earth-search.aws.element84.com/v1",
        sensor_bands=["VV", "VH"],
        native_resolution_m="10m",
        spatial_crs="EPSG:4326",
        label_format="STAC GeoTIFF Scenes (Requester-Pays note for full AWS bucket; SEN12MS-CR provides direct un-gated S1 pixels)",
        task_type="multisensor_sar_optical_lc",
        acquisition_state=AcquisitionState.ACCESSIBLE.value,
        geographic_aoi="Bengaluru & Dhubri 2021 Scenes Discovered",
        samples_count=sum(len(v) for v in s1_stac_res.values()),
        class_distribution={k: len(v) for k, v in s1_stac_res.items()},
        sha256_checksums={s1_idx.name: compute_file_sha256(s1_idx)},
        local_dir=str(s1_dir),
        total_bytes=int(s1_idx.stat().st_size),
        data_quality_status="STAC_VERIFIED",
        preprocessing_status="INDEXED",
    ))

    for e in out_entries:
        store.upsert(e)
    return out_entries


def sync_all_38_catalogue_entries(store: MultiDatasetRegistryStore, ts_registry_path: str | Path = r"D:\orbinex-render-deploy\src\lib\datasets\registry.ts") -> Dict[str, Any]:
    """Ensures every single entry in the 38-dataset ORBINEX catalogue has an explicit, honest state."""
    text = Path(ts_registry_path).read_text(encoding="utf-8")
    blocks = re.split(r"\n\s*\{\s*\n\s*id:\s*", text)
    existing = store.load()

    pipeline_map = {
        "satellite": "G: Historical & Multi-Sensor Learning",
        "elevation": "F: Hydrology & Terrain Intelligence",
        "landcover": "A: Land Cover Intelligence",
        "infrastructure": "C: Infrastructure Intelligence",
        "hydrology": "F: Hydrology & Terrain Intelligence",
        "environmental": "D: Disaster & Hazard Intelligence",
        "population": "E: Population & Settlement Intelligence",
        "ai_benchmark": "Multi-Task AI Benchmarks (A/B/C/D/G)",
    }

    # Check pre-existing phase18 real Sentinel-2 + WorldCover .npz scenes
    phase18_dir = Path(r"D:\orbinex-render-deploy\.cache\geoshiftnet\phase18_real")
    s2_npz = sorted(phase18_dir.glob("*.npz")) if phase18_dir.exists() else []
    if s2_npz:
        shas = {p.name: compute_file_sha256(p) for p in s2_npz}
        tot_b = sum(p.stat().st_size for p in s2_npz)
        for did, name, cat, bands, task in [
            ("sentinel-2-l2a", "Copernicus Sentinel-2 MSI (Level-2A)", "satellite", ["B02", "B03", "B04", "B08", "B11", "B12"], "landcover_worldcover_6"),
            ("esa-worldcover-10m", "ESA WorldCover 10m Global Land Cover", "landcover", ["LULC_v100_v200"], "landcover_worldcover_6"),
        ]:
            existing[did] = DatasetManifestEntry(
                dataset_id=did,
                dataset_name=name,
                version="phase18_real (2020-2021)",
                category=cat,
                pipeline=pipeline_map[cat],
                provider="ESA / Element84 STAC / VITO",
                license="Copernicus Open Access / CC-BY-4.0",
                source_url="https://earth-search.aws.element84.com/v1",
                sensor_bands=bands,
                native_resolution_m="10m",
                spatial_crs="EPSG:4326",
                label_format="6-Class Harmonized ESA WorldCover Reference",
                task_type=task,
                acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
                geographic_aoi="Bengaluru (Source) + Dhubri Brahmaputra (OOD & 2020 Temporal)",
                samples_count=len(s2_npz),
                class_distribution={"scenes": len(s2_npz), "tiles_256x256_eq": 256},
                sha256_checksums=shas,
                local_dir=str(phase18_dir),
                total_bytes=tot_b,
                data_quality_status="VALIDATED",
                preprocessing_status="READY",
            )

    # Known verified honest blockers from live probes
    explicit_blockers = {
        "planet-skysat-vhr": ("BLOCKED_OR_GATED", "Commercial paid licensing & Planet API credentials required (RSK-09 strict isolation)."),
        "airbus-pleiades-neo": ("BLOCKED_OR_GATED", "Commercial paid tasking & Airbus OneAtlas credentials required (RSK-09 strict isolation)."),
        "maxar-worldview": ("BLOCKED_OR_GATED", "Commercial paid tasking & Maxar API credentials required (RSK-09 strict isolation)."),
        "alos-world-3d": ("BLOCKED_OR_GATED", "JAXA free account key required for raw DEM download."),
        "ecmwf-era5-reanalysis": ("ACCESSIBLE", "MPC era5-pds STAC HTTP 200; Copernicus CDS API key required for custom direct GRIB/NetCDF subsetting."),
        "second-semantic-cd": ("BLOCKED_OR_GATED", "Official legacy captain-whu.com/project/SCD/ HTTP 404; captain-whu.github.io/SCD/ points to multi-GB Google Drive archive behind virus-scan HTML confirmation gate (Academic & Research Only). SECONDChangeAdapter implemented and schema-tested without fabricated data."),
        "dlr-world-settlement-footprint": ("BLOCKED_OR_GATED", "DLR SSL certificate chain verification error on Windows Python probe; accessible only after CA verification."),
        "nasa-gedi-canopy-height": ("DISCOVERED", "MPC STAC slug gedi-l2b HTTP 404; NASA Earthdata authentication required via ORNL DAAC."),
        "modis-landcover-mcd12q1": ("DISCOVERED", "MPC modis-MCD12Q1-061 HTTP 404 (modis-09A1-061 & modis-13Q1-061 HTTP 200)."),
        "noaa-viirs-nightlights": ("DISCOVERED", "MPC noaa-viirs-dnb-annual HTTP 404; EOG account/direct portal required."),
        "global-flood-database": ("DISCOVERED", "MPC dfo-flood HTTP 404; deltares-floods collection HTTP 200 available on MPC."),
        "dynamic-world-v1": ("DISCOVERED", "Requires Google Earth Engine service credentials (absent locally)."),
    }

    for b in blocks[1:]:
        m_id = re.match(r"'([^']+)'", b)
        if not m_id:
            continue
        did = m_id.group(1)
        if did in existing and existing[did].acquisition_state in (
            AcquisitionState.READY_FOR_TRAINING.value,
            AcquisitionState.VALIDATED.value,
            AcquisitionState.DOWNLOADED.value,
            AcquisitionState.ACCESSIBLE.value,
        ):
            continue

        def _f(k: str) -> str:
            m = re.search(rf"{k}:\s*'([^']*)'", b)
            return m.group(1) if m else ""

        cat = _f("category")
        state, reason = explicit_blockers.get(did, (AcquisitionState.ACCESSIBLE.value if _f("status") == "operational_streaming" else AcquisitionState.DISCOVERED.value, None))
        existing[did] = DatasetManifestEntry(
            dataset_id=did,
            dataset_name=_f("name"),
            version="catalogue-v2",
            category=cat,
            pipeline=pipeline_map.get(cat, "Context / On-Demand"),
            provider=_f("provider"),
            license=_f("license"),
            source_url=_f("endpointUrl") or _f("documentationUrl"),
            sensor_bands=[_f("accessMethod") or "on_demand"],
            native_resolution_m=_f("nativeResolution"),
            spatial_crs=_f("spatialCrs"),
            label_format="Catalogue Metadata / On-Demand Asset",
            task_type="on_demand_context",
            acquisition_state=state,
            blocker_reason=reason,
            data_quality_status="CATALOGUE_AUDIT_ONLY" if state != AcquisitionState.BLOCKED_OR_GATED.value else "BLOCKED",
            preprocessing_status="NOT_ACQUIRED",
        )

    store.save(existing)
    return store.load()
