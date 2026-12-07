"""ORBINEX — Automated Tests for MongoDB 18-Collection Schemas, Migration, PySpark 3.5.5 Pipelines & Streaming."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import uuid
from pathlib import Path
from typing import Any, Dict, List

import pytest

SRC_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT = SRC_DIR.parent
if str(SRC_DIR) not in sys.path:
    sys.path.insert(0, str(SRC_DIR))

from geoshiftnet.bigdata.spark_session import SparkSessionManager  # noqa: E402
from geoshiftnet.db.migrate_json_to_mongo import build_migration_payloads, run_idempotent_migration  # noqa: E402
from geoshiftnet.db.mongo_client import (  # noqa: E402
    COLLECTION_SPECS,
    ORBINEX_COLLECTION_NAMES,
    bbox_to_geojson_polygon,
    check_mongo_health,
)
from geoshiftnet.spark.jobs.orbinex_pipelines import (  # noqa: E402
    run_environmental_analytics_job,
    run_geoshiftnet_registry_job,
    run_historical_analytics_sql_job,
    run_metadata_ingestion_job,
)
from geoshiftnet.spark.mongo.connector import (  # noqa: E402
    connector_compatibility_report,
    read_mongo_collection_spark,
    write_df_to_mongo_idempotent,
)
from geoshiftnet.spark.streaming.event_stream import run_event_stream_microbatch  # noqa: E402


class _FakeBulkResult:
    def __init__(self, matched: int, modified: int, upserted: int) -> None:
        self.matched_count = matched
        self.modified_count = modified
        self.upserted_count = upserted


class _FakeCollection:
    """In-memory MongoDB collection double executing real UpdateOne idempotent upsert semantics."""

    def __init__(self) -> None:
        self.docs: Dict[str, Dict[str, Any]] = {}
        self.fail_next_attempt = False

    def bulk_write(self, ops, ordered: bool = False):
        if self.fail_next_attempt:
            self.fail_next_attempt = False
            raise RuntimeError("Transient simulated write timeout")
        matched = 0
        modified = 0
        upserted = 0
        for op in ops:
            filt = op._filter
            doc = op._doc["$set"]
            key_name = next(iter(filt))
            key_val = str(filt[key_name])
            if key_val in self.docs:
                matched += 1
                self.docs[key_val] = dict(doc)
                modified += 1
            else:
                self.docs[key_val] = dict(doc)
                upserted += 1
        return _FakeBulkResult(matched, modified, upserted)

    def find(self, query_filter=None):
        return list(self.docs.values())


class _FakeDb:
    def __init__(self) -> None:
        self._cols: Dict[str, _FakeCollection] = {}

    def __getitem__(self, name: str) -> _FakeCollection:
        if name not in self._cols:
            self._cols[name] = _FakeCollection()
        return self._cols[name]


@pytest.fixture(scope="module")
def spark_session():
    mgr = SparkSessionManager()
    spark = mgr.get_or_create()
    yield spark
    mgr.stop()


def test_mongo_18_collection_schemas_and_2dsphere_indexes():
    names = [c["name"] for c in COLLECTION_SPECS]
    assert len(names) == 18
    assert tuple(names) == ORBINEX_COLLECTION_NAMES

    indexed_2dsphere = {
        c["name"]
        for c in COLLECTION_SPECS
        for keys, _ in c["indexes"]
        if any(k[1] == "2dsphere" for k in keys)
    }
    assert {"areas_of_interest", "satellite_scenes", "change_detection_results", "vegetation_analysis", "water_analysis", "flood_analysis", "alerts"}.issubset(indexed_2dsphere)


def test_migration_dry_run_preserves_files_and_maps_real_data():
    batches, manifest = build_migration_payloads()
    assert len(batches["areas_of_interest"][1]) >= 1
    assert len(batches["satellite_scenes"][1]) == 4  # Dhubri S2 L2A pair + S1 RTC pair
    assert len(batches["change_detection_results"][1]) == 1

    dry = run_idempotent_migration(dry_run=True)
    assert dry["database_status"] == "DRY_RUN_ONLY"
    assert dry["prepared_document_counts"]["areas_of_interest"] >= 1
    assert (REPO_ROOT / ".cache" / "orbinex-data" / "shared-aois.json").exists()

    poly = bbox_to_geojson_polygon([89.930018, 25.975084, 90.029982, 26.064916])
    assert poly["type"] == "Polygon"
    assert poly["coordinates"][0][0] == poly["coordinates"][0][-1]


def test_mongo_health_fails_closed_when_unconfigured(monkeypatch):
    monkeypatch.delenv("MONGODB_URI", raising=False)
    h = check_mongo_health()
    assert h["ok"] is False
    assert h["connected"] is False
    assert h["code"] == "MONGODB_URI_NOT_CONFIGURED"


def test_spark_pipelines_mongo_idempotency_dlq_and_retry(spark_session):
    compat = connector_compatibility_report(spark_session)
    assert "10.3.0" in compat["official_connector"]
    assert compat["spark_version"].startswith("3.5")

    fake_db = _FakeDb()

    # Job 1: Metadata ingestion with real Dhubri/Phase18 scenes -> Fake MongoDB idempotent upserts
    j1_a = run_metadata_ingestion_job(spark_session, db_factory=lambda: fake_db)
    assert j1_a["deduped_rows"] >= 4
    assert j1_a["mongo_sink"]["ok"] is True
    assert j1_a["mongo_sink"]["upserted"] == j1_a["deduped_rows"]

    # Re-run Job 1 to verify zero duplicate inserts (matched == deduped_rows, upserted == 0)
    fake_db["satellite_scenes"].fail_next_attempt = True  # Also exercises retry logic!
    j1_b = run_metadata_ingestion_job(spark_session, db_factory=lambda: fake_db)
    assert j1_b["mongo_sink"]["ok"] is True
    assert j1_b["mongo_sink"]["attempts"] == 2
    assert j1_b["mongo_sink"]["upserted"] == 0
    assert j1_b["mongo_sink"]["matched"] == j1_b["deduped_rows"]

    # Read back from MongoDB into Spark DataFrame
    df_read = read_mongo_collection_spark(spark_session, "satellite_scenes", db_factory=lambda: fake_db)
    assert df_read.count() == j1_a["deduped_rows"]

    # Dead-letter quarantine test when a Spark row omits key_field
    bad_df = spark_session.createDataFrame([{"sceneId": "", "info": "corrupt"}, {"sceneId": "ok-1", "info": "good"}])
    dl_res = write_df_to_mongo_idempotent(bad_df, "satellite_scenes", "sceneId", db_factory=lambda: fake_db)
    assert dl_res["dead_letter_count"] == 1
    assert dl_res["valid_docs"] == 1

    # Job 2: Spark SQL historical analytics
    j2 = run_historical_analytics_sql_job(spark_session)
    assert len(j2["summary_rows"]) >= 2

    # Job 3: Environmental analytics (strictly sensor-separated optical vs SAR)
    j3 = run_environmental_analytics_job(spark_session, db_factory=lambda: fake_db)
    families = {r["sensorFamily"] for r in j3["sensor_separated_totals"]}
    assert families == {"OPTICAL_SENTINEL2_L2A", "SAR_SENTINEL1_RTC"}

    # Job 4: GeoShiftNet AI checkpoint registry summary
    j4 = run_geoshiftnet_registry_job(spark_session, db_factory=lambda: fake_db)
    assert j4["total_checkpoints"] >= 60
    assert j4["mongo_sink"]["ok"] is True


def test_spark_structured_streaming_events_and_checkpoint(spark_session, tmp_path):
    in_dir = tmp_path / "events_in"
    chk_dir = tmp_path / "chk"
    out_file = tmp_path / "events_out.json"
    in_dir.mkdir()
    fake_db = _FakeDb()

    events = [
        {"eventId": "ev-001", "eventType": "flood_threshold_exceeded", "aoiId": "dhubri-assam-5km-canonical", "sceneId": "S1A_2024", "severity": "warning", "message": "Specular water shift > 5 km2", "metricValue": 5.84, "eventTimestamp": "2026-12-06T12:00:00Z"},
        {"eventId": "ev-001", "eventType": "flood_threshold_exceeded", "aoiId": "dhubri-assam-5km-canonical", "sceneId": "S1A_2024", "severity": "warning", "message": "Duplicate event should be deduped", "metricValue": 5.84, "eventTimestamp": "2026-12-06T12:00:00Z"},
        {"eventId": None, "eventType": "corrupt_event", "aoiId": "bad", "severity": "info", "message": "Missing ID -> DLQ"},
        {"eventId": "ev-002", "eventType": "scene_discovered", "aoiId": "dhubri-assam-5km-canonical", "sceneId": "S2B_2024", "severity": "info", "message": "New L2A COG", "metricValue": 99.91, "eventTimestamp": "2026-12-06T12:01:00Z"},
    ]
    (in_dir / "batch1.json").write_text("\n".join(json.dumps(e) for e in events), encoding="utf-8")

    res = run_event_stream_microbatch(
        spark_session,
        in_dir,
        chk_dir,
        output_parquet_or_json=out_file,
        mongo_db_factory=lambda: fake_db,
    )
    assert res["ok"] is True
    assert res["valid_events"] == 2
    assert res["dead_letter_events"] == 1
    assert len(fake_db["alerts"].docs) == 1
    assert len(fake_db["audit_logs"].docs) == 2

    # Second call with no new files uses offset checkpoint and skips already processed batch
    res2 = run_event_stream_microbatch(
        spark_session,
        in_dir,
        chk_dir,
        output_parquet_or_json=out_file,
        mongo_db_factory=lambda: fake_db,
    )
    assert res2["valid_events"] == 0


def test_ai_model_inventory_verified_artifacts():
    inv_path = REPO_ROOT / "ai_model_inventory.json"
    assert inv_path.exists()
    inv = json.loads(inv_path.read_text(encoding="utf-8"))
    assert inv["total_discovered_checkpoint_files"] >= 60
    statuses = inv["status_summary"]
    assert statuses.get("FAILED_TO_LOAD", 0) == 0
    assert statuses.get("VALIDATED_FOR_INFERENCE", 0) >= 60
