"""Automated unit & integration tests for GeoShiftNet multi-dataset adapters, ontology,
state machine, common geo foundation, and multi-task architecture.
"""

from __future__ import annotations

import numpy as np
import pytest
import torch
from PIL import Image
from rasterio.transform import from_bounds

from geoshiftnet.multimodal.adapters import (
    BigEarthNetAdapter,
    BiTemporalChangeAdapter,
    SECONDChangeAdapter,
    SEN12MSAdapter,
    SpaceNetAdapter,
    XView2Adapter,
)
from geoshiftnet.multimodal.architecture import GeoShiftMultiTaskNet
from geoshiftnet.multimodal.common_geo import normalize_channel_cube, rasterize_geojson_features
from geoshiftnet.multimodal.losses_metrics import compute_multitask_loss, evaluate_task_predictions
from geoshiftnet.multimodal.ontology import BENCHMARK_TASKS, IGNORE_INDEX, get_task_spec
from geoshiftnet.multimodal.state_machine import (
    AcquisitionState,
    DatasetManifestEntry,
    MultiDatasetRegistryStore,
)


def test_state_machine_and_ontology_isolation(tmp_path):
    store = MultiDatasetRegistryStore(tmp_path)
    e1 = DatasetManifestEntry(
        dataset_id="oscd-sentinel2-benchmark",
        dataset_name="OSCD",
        version="1.0",
        category="ai_benchmark",
        pipeline="B",
        provider="Inria",
        license="CC-BY-NC-SA-4.0",
        source_url="https://huggingface.co/datasets/blanchon/OSCD_MSI",
        sensor_bands=["B02", "B03", "B04", "B08", "B11", "B12"],
        native_resolution_m="10m",
        spatial_crs="UTM",
        label_format="Binary Change",
        task_type="binary_change_detection",
        acquisition_state=AcquisitionState.READY_FOR_TRAINING.value,
        samples_count=24,
    )
    e2 = DatasetManifestEntry(
        dataset_id="second-semantic-cd",
        dataset_name="SECOND",
        version="1.0",
        category="ai_benchmark",
        pipeline="B",
        provider="Wuhan Univ",
        license="Academic Only",
        source_url="https://captain-whu.github.io/SCD/",
        sensor_bands=["R", "G", "B"],
        native_resolution_m="1m",
        spatial_crs="Normalized",
        label_format="6-Class Change",
        task_type="second_semantic_change_6",
        acquisition_state=AcquisitionState.BLOCKED_OR_GATED.value,
        blocker_reason="GDrive gate",
    )
    store.upsert(e1)
    store.upsert(e2)
    loaded = store.load()
    assert loaded["oscd-sentinel2-benchmark"].acquisition_state == AcquisitionState.READY_FOR_TRAINING.value
    assert loaded["second-semantic-cd"].acquisition_state == AcquisitionState.BLOCKED_OR_GATED.value
    assert get_task_spec("bigearthnet_multilabel_19").num_classes == 19
    assert get_task_spec("xview2_building_damage_5").num_classes == 5
    assert IGNORE_INDEX == -1
    assert len(BENCHMARK_TASKS) >= 8


def test_common_geo_vector_rasterize_and_norm():
    geojson = {
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[0.2, 0.2], [0.8, 0.2], [0.8, 0.8], [0.2, 0.8], [0.2, 0.2]]],
                },
            }
        ],
    }
    tr = from_bounds(0.0, 0.0, 1.0, 1.0, 32, 32)
    mask = rasterize_geojson_features(geojson, (32, 32), tr, "EPSG:4326")
    assert mask.shape == (32, 32)
    assert np.sum(mask == 1) > 100 and np.sum(mask == 0) > 100

    cube = np.random.RandomState(0).rand(3, 32, 32).astype(np.float32) * 100.0
    vmask = np.ones((32, 32), dtype=bool)
    vmask[:4, :4] = False
    cube[:, :4, :4] = np.nan
    normed = normalize_channel_cube(cube, vmask)
    assert np.all(np.isfinite(normed))


def test_second_adapter_fail_closed_and_schema(tmp_path):
    with pytest.raises(FileNotFoundError):
        SECONDChangeAdapter(tmp_path / "missing_second", split="train")

    # Verify adapter loads clean pairs when directory follows official SECOND structure
    for sub in ("im1", "im2", "label1", "label2"):
        (tmp_path / "train" / sub).mkdir(parents=True)
    img = (np.random.RandomState(1).rand(64, 64, 3) * 255).astype(np.uint8)
    lbl = np.random.RandomState(2).randint(0, 7, size=(64, 64), dtype=np.uint8)
    Image.fromarray(img).save(tmp_path / "train" / "im1" / "00001.png")
    Image.fromarray(img).save(tmp_path / "train" / "im2" / "00001.png")
    Image.fromarray(lbl).save(tmp_path / "train" / "label1" / "00001.png")
    Image.fromarray(lbl).save(tmp_path / "train" / "label2" / "00001.png")

    ds = SECONDChangeAdapter(tmp_path, split="train")
    assert len(ds) == 1
    s = ds[0]
    assert tuple(s.tensor_opt.shape) == (2, 6, 64, 64)
    assert tuple(s.target.shape) == (2, 64, 64)


def test_multitask_architecture_all_heads_and_adapters(tmp_path):
    # Save small schema-accurate NPZ shards in tmp_path to verify every adapter & forward/loss/eval path
    sn_p = tmp_path / "sn.npz"
    np.savez(
        sn_p,
        bld_images=np.random.rand(4, 3, 32, 32).astype(np.float32),
        bld_masks=np.random.randint(0, 2, size=(4, 32, 32), dtype=np.uint8),
        bld_cities=np.asarray(["Vegas", "Vegas", "Paris", "Paris"]),
        bld_ids=np.asarray(["1", "2", "3", "4"]),
        road_images=np.random.rand(4, 3, 32, 32).astype(np.float32),
        road_masks=np.random.randint(0, 2, size=(4, 32, 32), dtype=np.uint8),
        road_ids=np.asarray(["1", "2", "3", "4"]),
    )
    xv_p = tmp_path / "xv.npz"
    np.savez(
        xv_p,
        pre_images=np.random.rand(4, 3, 32, 32).astype(np.float32),
        post_images=np.random.rand(4, 3, 32, 32).astype(np.float32),
        post_masks=np.random.randint(0, 5, size=(4, 32, 32), dtype=np.int64),
        disasters=np.asarray(["fire", "fire", "flood", "flood"]),
        splits=np.asarray(["train", "train", "test", "test"]),
    )
    ben_p = tmp_path / "ben.npz"
    np.savez(
        ben_p,
        images=np.random.rand(4, 3, 32, 32).astype(np.float32),
        labels=(np.random.rand(4, 19) > 0.7).astype(np.float32),
        countries=np.asarray(["IE", "IE", "FI", "FI"]),
        splits=np.asarray(["train", "train", "test", "test"]),
    )
    sen_p = tmp_path / "sen.npz"
    np.savez(
        sen_p,
        sar=np.random.rand(4, 2, 32, 32).astype(np.float32) * -10.0,
        s2_target=np.random.rand(4, 6, 32, 32).astype(np.float32) * 3000.0,
        s2_cloudy=np.random.rand(4, 6, 32, 32).astype(np.float32) * 3000.0,
        seasons=np.asarray(["summer", "summer", "winter", "winter"]),
        splits=np.asarray(["train", "train", "test_season_ood", "test_season_ood"]),
    )
    chg_p = tmp_path / "chg.npz"
    np.savez(
        chg_p,
        t1=np.random.rand(4, 6, 32, 32).astype(np.float32),
        t2=np.random.rand(4, 6, 32, 32).astype(np.float32),
        mask=np.random.randint(0, 2, size=(4, 32, 32), dtype=np.uint8),
        city_ids=np.asarray(["a", "b", "c", "d"]),
        splits=np.asarray(["train", "train", "test", "test"]),
    )

    net = GeoShiftMultiTaskNet(in_channels=6, hidden_dim=32)
    adapters = [
        SpaceNetAdapter(sn_p, "building", "train"),
        SpaceNetAdapter(sn_p, "road", "train"),
        XView2Adapter(xv_p, "train"),
        BigEarthNetAdapter(ben_p, "train"),
        SEN12MSAdapter(sen_p, "train"),
        BiTemporalChangeAdapter(chg_p, "oscd-sentinel2-benchmark", "train"),
    ]
    for ad in adapters:
        s0 = ad[0]
        s1 = ad[1] if len(ad) > 1 else ad[0]
        xo = torch.stack([s0.tensor_opt, s1.tensor_opt])
        xs = torch.stack([s0.tensor_sar, s1.tensor_sar]) if s0.tensor_sar is not None else None
        yt = torch.stack([s0.target, s1.target])
        vm = torch.stack([s0.valid_mask, s1.valid_mask])
        out = net.forward_task(s0.task_id, xo, valid_mask=vm, x_sar=xs)
        loss = compute_multitask_loss(s0.task_id, out, yt, vm)
        assert torch.isfinite(loss)
        loss.backward()
        net.zero_grad()
        ev = evaluate_task_predictions(s0.task_id, out["logits"].detach().numpy(), yt.numpy())
        assert ev["task_id"] == s0.task_id
