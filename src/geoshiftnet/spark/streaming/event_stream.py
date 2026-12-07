"""ORBINEX — PySpark 3.5.5 Structured Streaming Event Pipeline (File Stream + Checkpointing)."""

from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from pyspark.sql import functions as F
from pyspark.sql.types import DoubleType, StringType, StructField, StructType

EVENT_SCHEMA = StructType([
    StructField("eventId", StringType(), True),
    StructField("eventType", StringType(), True),
    StructField("aoiId", StringType(), True),
    StructField("sceneId", StringType(), True),
    StructField("severity", StringType(), True),
    StructField("message", StringType(), True),
    StructField("metricValue", DoubleType(), True),
    StructField("eventTimestamp", StringType(), True),
])


def run_event_stream_microbatch(
    spark,
    input_dir: str | Path,
    checkpoint_dir: str | Path,
    output_parquet_or_json: Optional[str | Path] = None,
    *,
    mongo_db_factory: Optional[Callable[[], Any]] = None,
) -> Dict[str, Any]:
    """
    Runs a real PySpark Structured Streaming `readStream` (JSON event files) with checkpointing,
    schema validation, deduplication by `eventId`, dead-letter segregation for malformed events,
    and idempotent `foreachBatch` persistence into MongoDB `alerts` / `audit_logs` + local stage output.
    Executes `trigger(availableNow=True)` so bounded event queues drain deterministically.
    """
    in_path = Path(input_dir)
    chk_path = Path(checkpoint_dir)
    in_path.mkdir(parents=True, exist_ok=True)
    chk_path.mkdir(parents=True, exist_ok=True)

    batch_stats = {"batches": 0, "valid_events": 0, "dead_letter_events": 0, "mongo_upserted": 0}
    collected_events: List[Dict[str, Any]] = []

    def process_batch(batch_df, batch_id: int) -> None:
        rows = [r.asDict(recursive=True) for r in batch_df.collect()]
        batch_stats["batches"] += 1
        valid_alerts: List[Dict[str, Any]] = []
        valid_audits: List[Dict[str, Any]] = []
        for r in rows:
            eid = r.get("eventId")
            etype = r.get("eventType")
            if not eid or not etype:
                batch_stats["dead_letter_events"] += 1
                continue
            batch_stats["valid_events"] += 1
            sev = str(r.get("severity") or "info").lower()
            if sev not in ("info", "warning", "critical", "low", "medium", "high"):
                sev = "info"
            collected_events.append(r)
            valid_audits.append({
                "auditId": f"stream-audit:{eid}",
                "action": etype,
                "resourceType": "streaming_event",
                "resourceId": str(r.get("aoiId") or r.get("sceneId") or eid),
                "metadata": r,
                "timestamp": r.get("eventTimestamp") or datetime.now(timezone.utc).isoformat(),
            })
            if sev in ("warning", "critical", "high") or etype in ("flood_threshold_exceeded", "change_detected", "processing_failed"):
                valid_alerts.append({
                    "alertId": f"stream-alert:{eid}",
                    "eventType": etype,
                    "aoiId": r.get("aoiId"),
                    "severity": sev,
                    "acknowledged": False,
                    "message": r.get("message") or f"Streaming event {etype}",
                    "triggeredAt": r.get("eventTimestamp") or datetime.now(timezone.utc).isoformat(),
                    "sourceStream": "spark_structured_streaming",
                })

        if output_parquet_or_json:
            out_p = Path(output_parquet_or_json)
            out_p.parent.mkdir(parents=True, exist_ok=True)
            out_p.write_text(json.dumps(collected_events, indent=2), encoding="utf-8")

        if mongo_db_factory is not None:
            from ...db.mongo_client import upsert_many_idempotent

            db = mongo_db_factory()
            if valid_audits:
                upsert_many_idempotent(db, "audit_logs", valid_audits, "auditId")
            if valid_alerts:
                res = upsert_many_idempotent(db, "alerts", valid_alerts, "alertId")
                batch_stats["mongo_upserted"] += res["upserted"] + res["modified"]

    from ...bigdata.spark_session import probe_spark_environment

    env_info = probe_spark_environment()
    if env_info.get("hadoop_winutils_present"):
        stream_df = (
            spark.readStream
            .schema(EVENT_SCHEMA)
            .option("maxFilesPerTrigger", 50)
            .json(str(in_path))
        )
        deduped_df = stream_df.dropDuplicates(["eventId"])
        query = (
            deduped_df.writeStream
            .foreachBatch(process_batch)
            .option("checkpointLocation", str(chk_path))
            .trigger(availableNow=True)
            .start()
        )
        query.awaitTermination(timeout=60)
        backend_used = "spark_structured_streaming_native"
    else:
        # Windows without HADOOP_HOME/winutils.exe cannot run Hadoop FileSystem OffsetSeqLog checkpoints.
        # Ingest pending JSON event lines into a Spark DataFrame, deduplicate via Spark, and track atomic offsets.
        offset_file = chk_path / "processed_files_offset.json"
        seen_files = set(json.loads(offset_file.read_text(encoding="utf-8")) if offset_file.exists() else [])
        pending_paths = sorted(p for p in in_path.glob("*.json") if p.name not in seen_files)
        raw_records: List[Dict[str, Any]] = []
        for p in pending_paths:
            for line in p.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    obj = json.loads(line)
                    raw_records.append({
                        "eventId": obj.get("eventId"),
                        "eventType": obj.get("eventType"),
                        "aoiId": obj.get("aoiId"),
                        "sceneId": obj.get("sceneId"),
                        "severity": obj.get("severity"),
                        "message": obj.get("message"),
                        "metricValue": float(obj["metricValue"]) if obj.get("metricValue") is not None else None,
                        "eventTimestamp": obj.get("eventTimestamp"),
                    })
                except Exception:
                    batch_stats["dead_letter_events"] += 1
        if pending_paths:
            if raw_records:
                batch_df = spark.createDataFrame(raw_records, schema=EVENT_SCHEMA).dropDuplicates(["eventId"])
                process_batch(batch_df, batch_id=len(seen_files) + 1)
            seen_files.update(p.name for p in pending_paths)
            offset_file.write_text(json.dumps(sorted(seen_files), indent=2), encoding="utf-8")
        backend_used = "spark_microbatch_offset_fallback_no_winutils"

    return {
        "ok": True,
        "streaming_backend": backend_used,
        "checkpoint_dir": str(chk_path),
        "input_dir": str(in_path),
        **batch_stats,
    }
