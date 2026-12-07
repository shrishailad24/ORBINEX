"""ORBINEX Phase 4 — Migration Safety, Spark<->Mongo Round-Trip & Credential Redaction Tests."""

import os
from pathlib import Path
from typing import Any, Dict, List
from unittest.mock import patch

import pytest
from pymongo.errors import PyMongoError

from src.geoshiftnet.bigdata.spark_session import SparkSessionManager
from src.geoshiftnet.db.migrate_json_to_mongo import (
    classify_migration_inventory,
    run_idempotent_migration,
    validate_migration_record,
)
from src.geoshiftnet.db.mongo_client import check_mongo_health, sanitize_mongo_error
from src.geoshiftnet.spark.mongo.connector import read_mongo_collection_spark, write_df_to_mongo_idempotent


class _P4BulkRes:
    def __init__(self, matched: int, modified: int, upserted: int) -> None:
        self.matched_count = matched
        self.modified_count = modified
        self.upserted_count = upserted


class _P4Collection:
    def __init__(self) -> None:
        self.docs: Dict[str, Dict[str, Any]] = {}

    def bulk_write(self, ops, ordered: bool = False):
        matched = 0
        modified = 0
        upserted = 0
        for op in ops:
            flt = op._filter
            doc = op._doc["$set"]
            key = str(next(iter(flt.values())))
            if key in self.docs:
                matched += 1
                if self.docs[key] != doc:
                    modified += 1
                self.docs[key] = dict(doc)
            else:
                upserted += 1
                self.docs[key] = dict(doc)
        return _P4BulkRes(matched, modified, upserted)

    def find(self, query_filter=None, projection=None):
        qf = query_filter or {}
        return [dict(d) for d in self.docs.values() if all(d.get(k) == v for k, v in qf.items())]


class _P4FakeDb:
    def __init__(self) -> None:
        self.colls: Dict[str, _P4Collection] = {}

    def __getitem__(self, name: str) -> _P4Collection:
        if name not in self.colls:
            self.colls[name] = _P4Collection()
        return self.colls[name]


def test_credential_redaction_and_fail_closed_health():
    raw_err = "Authentication failed on mongodb+srv://produser:SecretPass#2026@atlas-mumbai.mongodb.net/orbinex_dev"
    cleaned = sanitize_mongo_error(raw_err)
    assert "SecretPass#2026" not in cleaned
    assert "produser" not in cleaned
    assert "mongodb+srv://***:***@" in cleaned

    with patch.dict(os.environ, {}, clear=False):
        os.environ.pop("MONGODB_URI", None)
        health = check_mongo_health()
        assert health["ok"] is False
        assert health["connected"] is False
        assert health["code"] == "MONGODB_URI_NOT_CONFIGURED"

    with patch("src.geoshiftnet.db.mongo_client.get_mongo_client", side_effect=PyMongoError(raw_err)):
        bad_health = check_mongo_health(uri="mongodb+srv://produser:SecretPass#2026@bad.mongodb.net/orbinex_dev")
        assert bad_health["ok"] is False
        assert bad_health["code"] == "MONGODB_CONNECTION_FAILED"
        assert "SecretPass#2026" not in bad_health["error"]


def test_migration_inventory_exclusions_and_dry_run_preservation():
    inv = classify_migration_inventory()
    assert inv["excluded_non_db_artifacts_count"] >= 100
    assert any(p.endswith("shared-aois.json") for p in inv["eligible_files"])
    assert any("export_csv_excluded" in item["reason"] for item in inv["excluded_sample"]) or inv["excluded_non_db_artifacts_count"] > 0

    dry = run_idempotent_migration(dry_run=True, batch_limit=20)
    assert dry["database_status"] == "DRY_RUN_ONLY"
    assert dry["summary_counts"]["eligible"] <= 20
    assert dry["summary_counts"]["rejected"] == 0
    assert Path(".cache/orbinex-data/shared-aois.json").exists()


def test_migration_validation_rejects_bad_geojson_and_deduplicates():
    bad_ok, reason = validate_migration_record("areas_of_interest", "aoiId", {"aoiId": "x", "geometry": {"type": "Point"}})
    assert bad_ok is False
    assert "Polygon" in (reason or "")

    fake_db = _P4FakeDb()
    extra = {
        "areas_of_interest": (
            "aoiId",
            [
                {"aoiId": "bad-aoi", "geometry": {"type": "Point", "coordinates": [0, 0]}},
                {
                    "aoiId": "good-aoi-phase4",
                    "name": "Phase 4 Test Parcel",
                    "geometry": {"type": "Polygon", "coordinates": [[[77.5, 12.9], [77.6, 12.9], [77.6, 13.0], [77.5, 13.0], [77.5, 12.9]]]},
                    "geodesicAreaKm2": 100.0,
                },
            ],
        )
    }

    with (
        patch("src.geoshiftnet.db.migrate_json_to_mongo.check_mongo_health", return_value={"ok": True, "code": "OK"}),
        patch("src.geoshiftnet.db.migrate_json_to_mongo.get_mongo_db", return_value=fake_db),
        patch("src.geoshiftnet.db.migrate_json_to_mongo.ensure_mongo_collections_and_indexes", return_value={"created": [], "updated": [], "indexes_ensured": 0}),
    ):
        r1 = run_idempotent_migration(uri="mongodb://mock/orbinex_dev", dry_run=False, extra_batches=extra)
        assert r1["database_status"] == "CONNECTED_AND_MIGRATED"
        assert r1["summary_counts"]["rejected"] >= 1
        assert r1["summary_counts"]["imported"] >= 1

        r2 = run_idempotent_migration(uri="mongodb://mock/orbinex_dev", dry_run=False, extra_batches=extra)
        assert r2["summary_counts"]["imported"] == 0
        assert r2["summary_counts"]["already_present"] >= 1


def test_spark_property_roundtrip_and_failed_write_handling():
    spark = SparkSessionManager().get_or_create()
    fake_db = _P4FakeDb()
    fake_db["areas_of_interest"].docs["prop_p4_roundtrip"] = {
        "aoiId": "prop_p4_roundtrip",
        "tenantId": "ten_p4",
        "name": "Bengaluru Pilot Parcel",
        "geodesicAreaKm2": 0.02,
        "preferredSensor": "Sentinel-2",
    }

    props_df = read_mongo_collection_spark(spark, "areas_of_interest", db_factory=lambda: fake_db)
    assert props_df.count() == 1

    transformed = props_df.selectExpr(
        "aoiId",
        "concat('chg_', aoiId) as changeId",
        "'OPTICAL' as sensorFamily",
        "'EXPERIMENTAL' as provenanceBadge",
        "geodesicAreaKm2 * 1000000.0 as propertyAreaM2",
    )
    write_res = write_df_to_mongo_idempotent(
        transformed,
        "change_detection_results",
        "changeId",
        db_factory=lambda: fake_db,
    )
    assert write_res["ok"] is True
    assert write_res["upserted"] == 1

    read_back = read_mongo_collection_spark(spark, "change_detection_results", db_factory=lambda: fake_db)
    rows = read_back.collect()
    assert len(rows) == 1
    assert rows[0]["changeId"] == "chg_prop_p4_roundtrip"
    assert float(rows[0]["propertyAreaM2"]) == pytest.approx(20000.0, rel=1e-4)

    def broken_db():
        raise TimeoutError("Simulated Atlas timeout during Spark sink flush")

    failed = write_df_to_mongo_idempotent(transformed, "change_detection_results", "changeId", max_retries=1, db_factory=broken_db)
    assert failed["ok"] is False
    assert failed["code"] == "MONGODB_WRITE_FAILED"
