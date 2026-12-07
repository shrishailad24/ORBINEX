"""Phase M Spark Architecture Tests: Session, Parquet Lake, Spark SQL, Manifest Validation & Handover."""

from __future__ import annotations

import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from src.geoshiftnet.bigdata import (  # noqa: E402
    SparkMetricsCollector,
    atomic_write_json,
    compute_geodesic_bbox_area_km2,
    discover_and_ingest_to_parquet,
    ensure_lake_directories,
    get_spark_profile,
    get_spark_status_snapshot,
    load_geotiles_from_spark_manifest,
    managed_spark_session,
    probe_spark_environment,
    query_spark_sql_analytics,
    read_parquet_spark,
    run_non_distributed_tile_scan_baseline,
    validate_manifest_and_splits,
    write_dataframe_parquet,
)


def test_spark_environment_profile_and_geodesic_area(tmp_path: Path):
    env = probe_spark_environment()
    assert env["available"] is True
    assert env["pyspark_version"] == "3.5.5"
    assert env["pyarrow_version"] is not None

    prof = get_spark_profile("local")
    assert prof.profile == "local"
    dirs = ensure_lake_directories(tmp_path / "lake")
    assert dirs["manifests_tiles"].exists()
    assert dirs["outputs_transitions"].exists()

    j = atomic_write_json(tmp_path / "state.json", {"ok": True})
    assert j.exists()

    # Exact WGS-84 geodesic area check over Dhubri window (~54.4 km2)
    area = compute_geodesic_bbox_area_km2((89.90, 25.96, 89.97, 26.03))
    assert 50.0 < area < 60.0


def test_spark_parquet_roundtrip_sql_and_pytorch_manifest_handoff(tmp_path: Path):
    lake = tmp_path / "lake"
    prof = get_spark_profile("local", master="local[1]")
    metrics = SparkMetricsCollector("test-job-1")

    # Point to real cached Phase 18 data if present, else write tiny synthetic cache in tmp_path
    cache_dir = Path(".cache/geoshiftnet/phase18_real")
    if not (cache_dir / "dhubri_brahmaputra_2021.npz").exists():
        cache_dir = tmp_path / "synth_cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        for name, bounds in [
            ("bengaluru_urban_mix_2021", [77.60, 12.89, 77.67, 12.96]),
            ("bengaluru_periurban_2021", [77.38, 12.88, 77.45, 12.95]),
            ("dhubri_brahmaputra_2021", [89.90, 25.96, 89.97, 26.03]),
            ("dhubri_brahmaputra_2020", [89.90, 25.96, 89.97, 26.03]),
        ]:
            cube = np.full((2, 6, 64, 64), 0.2, dtype=np.float32)
            mask = np.ones((2, 64, 64), dtype=bool)
            lbl = np.zeros((64, 64), dtype=np.int64)
            lbl[:32, :32] = 1
            np.savez_compressed(cache_dir / f"{name}.npz", cube=cube, valid_mask=mask, labels=lbl, bounds=np.array(bounds))

    with managed_spark_session(prof) as spark:
        snap = get_spark_status_snapshot(spark)
        assert snap["spark_version"] == "3.5.5"

        # Parquet direct roundtrip test
        df_sample = spark.createDataFrame([("dhubri_2021", 10, 0.99), ("bengaluru_urban_2021", 12, 1.0)], ["region", "tiles", "valid"])
        pq_path = write_dataframe_parquet(df_sample, tmp_path / "sample.parquet", partition_by="region")
        df_back = read_parquet_spark(spark, pq_path)
        assert df_back.count() == 2

        # Full ingest -> SQL analytics -> manifest load -> leakage check
        ing = discover_and_ingest_to_parquet(spark, cache_dir=cache_dir, lake_root=lake, tile_size=32, metrics=metrics)
        assert ing["scenes_count"] == 4
        assert ing["tiles_count"] >= 16

        sql = query_spark_sql_analytics(spark, lake_root=lake, metrics=metrics)
        assert sql["total_scenes_filtered"] == 4
        assert sql["total_valid_tiles"] >= 16

        src_tiles = load_geotiles_from_spark_manifest(spark, lake_root=lake, region_ids=["bengaluru_urban_2021", "bengaluru_peri_2021"])
        tgt_tiles = load_geotiles_from_spark_manifest(spark, lake_root=lake, region_ids=["dhubri_2021"])
        assert len(src_tiles) >= 8 and len(tgt_tiles) >= 4

        split, split_rep = validate_manifest_and_splits(src_tiles, tgt_tiles, seed=42)
        assert len(split.train) > 0 and split_rep["spatial_leakage_violations"] == []

    seq = run_non_distributed_tile_scan_baseline(cache_dir=cache_dir, tile_size=32)
    assert seq["scenes_scanned"] == 4 and seq["tiles_scanned"] >= 16
    assert metrics.summary()["stage_count"] >= 3
