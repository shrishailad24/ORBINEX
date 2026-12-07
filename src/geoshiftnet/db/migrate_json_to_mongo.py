"""ORBINEX — Idempotent JSON-to-MongoDB Migration & Source Store Classification Utility.

Reads existing flat JSON/JSONL records under `.cache/orbinex-data/` and `.cache/geoshiftnet/lake/`,
classifies all eligible files vs non-DB CSV/cache blobs, preserves every original file untouched,
and generates deterministic upserts + a verifiable migration manifest.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .mongo_client import (
    bbox_to_geojson_polygon,
    check_mongo_health,
    ensure_mongo_collections_and_indexes,
    get_mongo_db,
    upsert_many_idempotent,
)

REPO_ROOT = Path(__file__).resolve().parents[3]
ORBINEX_DATA_DIR = REPO_ROOT / ".cache" / "orbinex-data"
LAKE_DIR = REPO_ROOT / ".cache" / "geoshiftnet" / "lake"


def _file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _safe_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def build_migration_payloads() -> Tuple[Dict[str, Tuple[str, List[Dict[str, Any]]]], List[Dict[str, Any]]]:
    """
    Transform existing flat JSON/JSONL records into schema-validated documents keyed by collection + id_field,
    plus return a complete classification manifest of inspected cache files.
    """
    batches: Dict[str, Tuple[str, List[Dict[str, Any]]]] = {
        "areas_of_interest": ("aoiId", []),
        "processing_jobs": ("jobId", []),
        "data_provenance": ("provenanceId", []),
        "ai_inference_results": ("inferenceId", []),
        "change_detection_results": ("changeId", []),
        "alerts": ("alertId", []),
        "spark_jobs": ("jobId", []),
        "satellite_scenes": ("sceneId", []),
        "vegetation_analysis": ("recordId", []),
        "water_analysis": ("recordId", []),
        "flood_analysis": ("floodId", []),
    }
    manifest_entries: List[Dict[str, Any]] = []

    # 1. shared-aois.json -> areas_of_interest (GeoJSON Polygon + geodesic area)
    shared_aoi_path = ORBINEX_DATA_DIR / "shared-aois.json"
    if shared_aoi_path.exists():
        raw = _safe_json(shared_aoi_path)
        items = raw.get("aois", raw) if isinstance(raw, dict) else raw
        if isinstance(items, dict):
            items = list(items.values())
        aois = batches["areas_of_interest"][1]
        for idx, row in enumerate(items or []):
            if not isinstance(row, dict):
                continue
            bbox = row.get("bbox")
            if not (isinstance(bbox, list) and len(bbox) == 4):
                continue
            lat = float(row.get("lat") or 0.5 * (bbox[1] + bbox[3]))
            lng = float(row.get("lng") or 0.5 * (bbox[0] + bbox[2]))
            aois.append({
                "aoiId": str(row.get("id") or f"shared-aoi-{idx}"),
                "name": str(row.get("name") or "Named AOI"),
                "sector": str(row.get("region") or row.get("sector") or "preset"),
                "ownerId": str(row.get("ownerId") or "system-preset"),
                "bbox": [float(v) for v in bbox],
                "geometry": bbox_to_geojson_polygon(bbox),
                "center": {"type": "Point", "coordinates": [lng, lat]},
                "geodesicAreaKm2": float(row.get("areaKm2") or row.get("area_km2") or 100.0),
                "radiusKm": float(row.get("radiusKm") or 10.0),
                "sourcePreset": "shared-aois.json",
                "createdAt": str(row.get("createdAt") or datetime.now(timezone.utc).isoformat()),
            })
        manifest_entries.append({
            "source_file": str(shared_aoi_path.relative_to(REPO_ROOT)),
            "sha256": _file_sha256(shared_aoi_path),
            "destination_collection": "areas_of_interest",
            "record_count": len(aois),
        })

    # Also ensure canonical 5 km Dhubri tactical AOI is stored cleanly alongside 10 km preset
    batches["areas_of_interest"][1].append({
        "aoiId": "dhubri-assam-5km-canonical",
        "name": "Dhubri Riverine & Border Sector (5km Canonical)",
        "sector": "Brahmaputra Floodplain / MGRS 45RYJ",
        "ownerId": "system-preset",
        "bbox": [89.930018, 25.975084, 90.029982, 26.064916],
        "geometry": bbox_to_geojson_polygon([89.930018, 25.975084, 90.029982, 26.064916]),
        "center": {"type": "Point", "coordinates": [89.98, 26.02]},
        "geodesicAreaKm2": 99.5878,
        "radiusKm": 5.0,
        "sourcePreset": "DHUBRI_AOI_AUDIT_V2.md",
        "createdAt": datetime.now(timezone.utc).isoformat(),
    })

    # 2. gee-jobs.json -> processing_jobs
    gee_jobs_path = ORBINEX_DATA_DIR / "gee-jobs.json"
    if gee_jobs_path.exists():
        raw = _safe_json(gee_jobs_path)
        rows = raw.get("jobs", raw) if isinstance(raw, dict) else raw
        pjobs = batches["processing_jobs"][1]
        for idx, r in enumerate(rows if isinstance(rows, list) else []):
            if not isinstance(r, dict):
                continue
            status = str(r.get("status") or "completed").lower()
            if status not in ("queued", "running", "completed", "failed", "cancelled"):
                status = "completed"
            pjobs.append({
                "jobId": str(r.get("jobId") or r.get("id") or f"gee-legacy-{idx}"),
                "jobType": str(r.get("jobType") or r.get("type") or "gee_analysis"),
                "ownerId": str(r.get("ownerId") or "legacy-gee"),
                "aoiId": str(r.get("aoiId") or "unspecified"),
                "status": status,
                "payload": r,
                "createdAt": str(r.get("createdAt") or datetime.now(timezone.utc).isoformat()),
            })
        manifest_entries.append({
            "source_file": str(gee_jobs_path.relative_to(REPO_ROOT)),
            "sha256": _file_sha256(gee_jobs_path),
            "destination_collection": "processing_jobs",
            "record_count": len(pjobs),
        })

    # 3. research-datasets.json -> data_provenance
    ds_path = ORBINEX_DATA_DIR / "research-datasets.json"
    if ds_path.exists():
        raw = _safe_json(ds_path)
        rows = raw if isinstance(raw, list) else raw.get("datasets", [])
        prov = batches["data_provenance"][1]
        for r in rows:
            if not isinstance(r, dict) or not r.get("datasetId"):
                continue
            prov.append({
                "provenanceId": f"dataset:{r['datasetId']}",
                "entityType": "research_dataset",
                "entityId": str(r["datasetId"]),
                "dataGateway": str(r.get("source") or "ORBINEX Research Registry"),
                "sourceSha256": str(r.get("sha256") or ""),
                "verifiedStatus": str(r.get("sourceType") or "registered"),
                "details": r,
                "recordedAt": str(r.get("createdAt") or datetime.now(timezone.utc).isoformat()),
            })
        manifest_entries.append({
            "source_file": str(ds_path.relative_to(REPO_ROOT)),
            "sha256": _file_sha256(ds_path),
            "destination_collection": "data_provenance",
            "record_count": len(prov),
        })

    # 4. research-experiments.json -> ai_inference_results
    exp_path = ORBINEX_DATA_DIR / "research-experiments.json"
    if exp_path.exists():
        raw = _safe_json(exp_path)
        rows = raw if isinstance(raw, list) else raw.get("experiments", [])
        ai_res = batches["ai_inference_results"][1]
        for r in rows:
            if not isinstance(r, dict) or not r.get("experimentId"):
                continue
            ai_res.append({
                "inferenceId": f"exp:{r['experimentId']}",
                "modelName": str(r.get("modelArchitecture") or "GeoShiftNet"),
                "modelVersion": "research-store",
                "evaluationScope": "ood_benchmark",
                "title": r.get("title"),
                "datasetId": r.get("datasetId"),
                "status": r.get("status"),
                "results": r.get("results"),
                "executedAt": str(r.get("updatedAt") or r.get("createdAt") or datetime.now(timezone.utc).isoformat()),
            })
        manifest_entries.append({
            "source_file": str(exp_path.relative_to(REPO_ROOT)),
            "sha256": _file_sha256(exp_path),
            "destination_collection": "ai_inference_results",
            "record_count": len(ai_res),
        })

    # 5. alerts.jsonl -> alerts
    alerts_path = ORBINEX_DATA_DIR / "alerts.jsonl"
    if alerts_path.exists():
        alerts_list = batches["alerts"][1]
        for idx, line in enumerate(alerts_path.read_text(encoding="utf-8").splitlines()):
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except Exception:
                continue
            sev = str(obj.get("severity") or "info").lower()
            if sev not in ("info", "warning", "critical", "low", "medium", "high"):
                sev = "info"
            alerts_list.append({
                "alertId": str(obj.get("id") or obj.get("alertId") or f"legacy-alert-{idx}"),
                "eventType": str(obj.get("type") or obj.get("category") or "LEGACY_ALERT"),
                "severity": sev,
                "acknowledged": bool(obj.get("acknowledged", False)),
                "message": obj.get("message") or obj.get("summary") or "",
                "triggeredAt": str(obj.get("timestamp") or obj.get("createdAt") or datetime.now(timezone.utc).isoformat()),
                "sourceStream": "legacy_jsonl_import",
            })
        manifest_entries.append({
            "source_file": str(alerts_path.relative_to(REPO_ROOT)),
            "sha256": _file_sha256(alerts_path),
            "destination_collection": "alerts",
            "record_count": len(alerts_list),
        })

    # 6. .cache/geoshiftnet/lake/jobs/*.json -> spark_jobs
    jobs_dir = LAKE_DIR / "jobs"
    if jobs_dir.exists():
        sjobs = batches["spark_jobs"][1]
        for jp in sorted(jobs_dir.glob("*.json")):
            if jp.name.startswith(".tmp_"):
                continue
            try:
                r = _safe_json(jp)
            except Exception:
                continue
            status = str(r.get("status") or "completed").lower()
            if status not in ("queued", "running", "completed", "failed", "cancelled"):
                status = "completed"
            sjobs.append({
                "jobId": str(r.get("job_id") or jp.stem),
                "executionMode": "cluster" if r.get("profile") == "cluster" else "local",
                "jobName": str(r.get("mode") or "spark_geoshift"),
                "status": status,
                "payload": r,
                "startedAt": str(r.get("created_at") or datetime.now(timezone.utc).isoformat()),
                "completedAt": r.get("updated_at"),
            })
        manifest_entries.append({
            "source_file": str(jobs_dir.relative_to(REPO_ROOT)),
            "destination_collection": "spark_jobs",
            "record_count": len(sjobs),
        })

    # 7. dhubri_provenance_manifest_v2.json -> satellite_scenes, vegetation_analysis, water_analysis, flood_analysis, change_detection_results
    dhubri_m = LAKE_DIR / "experiments" / "dhubri_v2_audit" / "dhubri_provenance_manifest_v2.json"
    if dhubri_m.exists():
        m = _safe_json(dhubri_m)
        bbox = m["aoi"]["canonical_5km_bbox_wgs84"]
        poly = bbox_to_geojson_polygon(bbox)
        s2 = m["sentinel2_l2a_audit"]
        s1_rtc = m["sentinel1_sar_audit"]["rtc_executed_analysis"]
        cs = s2["change_statistics"]

        for slot in ("before_scene", "after_scene"):
            sc = s2[slot]
            batches["satellite_scenes"][1].append({
                "sceneId": sc["scene_id"],
                "collection": "sentinel-2-l2a",
                "platform": sc["platform"],
                "sensorFamily": "OPTICAL",
                "acquisitionAt": sc["datetime"],
                "cloudCoverPct": sc["stac_cloud_cover_tile_pct"],
                "mgrsTile": sc["mgrs_tile"],
                "processingBaseline": sc["processing_baseline"],
                "boaOffsetApplied": sc["earthsearch_boa_offset_applied"],
                "epsg": sc["aoi_crs"],
                "resolutionM": 10.0,
                "bbox": bbox,
                "geometry": poly,
                "dataGateway": s2["data_gateway"],
            })

        for slot in ("before_scene", "after_scene"):
            sc = s1_rtc[slot]
            batches["satellite_scenes"][1].append({
                "sceneId": sc["scene_id"],
                "collection": "sentinel-1-rtc",
                "platform": "sentinel-1a",
                "sensorFamily": "SAR",
                "acquisitionAt": sc["datetime"],
                "orbitState": sc["orbit_state"],
                "epsg": s1_rtc["crs"],
                "resolutionM": 10.0,
                "bbox": bbox,
                "geometry": poly,
                "dataGateway": s1_rtc["data_gateway"],
            })

        batches["vegetation_analysis"][1].append({
            "recordId": "dhubri-s2-veg-20200214-20240210",
            "aoiId": "dhubri-assam-5km-canonical",
            "sceneId": s2["after_scene"]["scene_id"],
            "aoiGeometry": poly,
            "acquisitionAt": s2["after_scene"]["datetime"],
            "sensorFamily": "OPTICAL_SENTINEL2_L2A",
            "vegLossKm2": cs["vegetation_loss"]["area_km2"],
            "vegGainKm2": cs["vegetation_gain"]["area_km2"],
            "sensitivityRangeKm2": cs["vegetation_gain"]["sensitivity_km2_range"],
            "validPixelPct": s2["joint_pixel_accounting"]["valid_overlap_pct"],
            "provenanceBadge": "VERIFIED",
        })
        batches["water_analysis"][1].append({
            "recordId": "dhubri-s2-water-20200214-20240210",
            "aoiId": "dhubri-assam-5km-canonical",
            "sceneId": s2["after_scene"]["scene_id"],
            "aoiGeometry": poly,
            "acquisitionAt": s2["after_scene"]["datetime"],
            "sensorFamily": "OPTICAL_SENTINEL2_L2A",
            "surfaceWaterBeforeKm2": cs["water_before_km2"],
            "surfaceWaterKm2": cs["water_after_km2"],
            "netWaterShiftKm2": cs["water_net_shift_km2"],
            "waterGainKm2": cs["water_gain"]["area_km2"],
            "waterLossKm2": cs["water_loss"]["area_km2"],
            "validPixelPct": s2["joint_pixel_accounting"]["valid_overlap_pct"],
            "provenanceBadge": "VERIFIED",
        })
        batches["flood_analysis"][1].append({
            "floodId": "dhubri-s1-rtc-20200220-20240223",
            "aoiId": "dhubri-assam-5km-canonical",
            "sarBeforeSceneId": s1_rtc["before_scene"]["scene_id"],
            "sarAfterSceneId": s1_rtc["after_scene"]["scene_id"],
            "aoiGeometry": poly,
            "calibrationType": "gamma0_rtc_dB",
            "vvMedianBeforeDb": s1_rtc["before_scene"]["median_vv_db"],
            "vvMedianAfterDb": s1_rtc["after_scene"]["median_vv_db"],
            "specularInundationKm2": s1_rtc["specular_water_decrease_gt3db_km2"],
            "roughEmergenceKm2": s1_rtc["rough_surface_increase_gt3db_km2"],
            "provenanceBadge": "VERIFIED",
            "analyzedAt": m["generated_at_utc"],
        })
        batches["change_detection_results"][1].append({
            "changeId": "dhubri-v2-multispectral-20200214-20240210",
            "aoiId": "dhubri-assam-5km-canonical",
            "geometry": poly,
            "beforeSceneId": s2["before_scene"]["scene_id"],
            "afterSceneId": s2["after_scene"]["scene_id"],
            "sensorFamily": "OPTICAL_SENTINEL2_L2A",
            "methodologyMode": "Calibrated Sentinel-2 L2A Multispectral (10m/20m COG) + Independent S1 RTC Cross-Check",
            "provenanceBadge": "VERIFIED",
            "totalChangePct": cs["union_changed_footprint"]["pct_valid"],
            "changedAreaKm2": cs["union_changed_footprint"]["area_km2"],
            "validOverlapPct": s2["joint_pixel_accounting"]["valid_overlap_pct"],
            "temporalGapDays": s2["temporal_baseline"]["temporal_gap_days"],
            "uncertaintyKm2": s2["joint_pixel_accounting"]["mask_epistemic_uncertainty_km2"],
            "createdAt": m["generated_at_utc"],
        })
        manifest_entries.append({
            "source_file": str(dhubri_m.relative_to(REPO_ROOT)),
            "sha256": _file_sha256(dhubri_m),
            "destination_collection": "satellite_scenes + vegetation/water/flood/change_detection",
            "record_count": 8,
        })

    return batches, manifest_entries


def classify_migration_inventory() -> Dict[str, Any]:
    """Classify persistent eligible JSON/JSONL records vs excluded CSVs, caches, datasets, and checkpoints."""
    eligible_names = {
        "shared-aois.json",
        "gee-jobs.json",
        "research-datasets.json",
        "research-experiments.json",
        "research-validations.json",
        "research-evidence.json",
        "alerts.jsonl",
        "landwatch-isolated-store.json",
    }
    discovered_files = 0
    eligible_files: List[str] = []
    excluded_artifacts: List[Dict[str, str]] = []

    if ORBINEX_DATA_DIR.exists():
        for entry in sorted(ORBINEX_DATA_DIR.iterdir()):
            if entry.is_dir():
                excluded_artifacts.append({"path": str(entry.relative_to(REPO_ROOT)), "reason": "raster_or_benchmark_directory"})
                continue
            discovered_files += 1
            if entry.name.startswith(".tmp_"):
                excluded_artifacts.append({"path": str(entry.relative_to(REPO_ROOT)), "reason": "temporary_atomic_write_artifact"})
            elif entry.suffix.lower() == ".csv":
                excluded_artifacts.append({"path": str(entry.relative_to(REPO_ROOT)), "reason": "export_csv_excluded"})
            elif entry.name in eligible_names:
                eligible_files.append(str(entry.relative_to(REPO_ROOT)))
            else:
                excluded_artifacts.append({"path": str(entry.relative_to(REPO_ROOT)), "reason": "auxiliary_manifest_or_excluded"})

    dhubri_m = LAKE_DIR / "experiments" / "dhubri_v2_audit" / "dhubri_provenance_manifest_v2.json"
    if dhubri_m.exists():
        discovered_files += 1
        eligible_files.append(str(dhubri_m.relative_to(REPO_ROOT)))

    jobs_dir = LAKE_DIR / "jobs"
    if jobs_dir.exists():
        for jp in sorted(jobs_dir.glob("*.json")):
            discovered_files += 1
            if jp.name.startswith(".tmp_"):
                excluded_artifacts.append({"path": str(jp.relative_to(REPO_ROOT)), "reason": "temporary_atomic_write_artifact"})
            else:
                eligible_files.append(str(jp.relative_to(REPO_ROOT)))

    ckpt_dir = LAKE_DIR / "models" / "checkpoints"
    if ckpt_dir.exists():
        ckpt_count = len(list(ckpt_dir.rglob("*.pt")))
        if ckpt_count:
            excluded_artifacts.append({"path": f"{ckpt_dir.relative_to(REPO_ROOT)} ({ckpt_count} .pt files)", "reason": "model_checkpoints_binary_excluded"})

    return {
        "discovered_files": discovered_files,
        "eligible_files": eligible_files,
        "excluded_non_db_artifacts_count": len(excluded_artifacts),
        "excluded_sample": excluded_artifacts[:15],
    }


def validate_migration_record(collection_name: str, key_field: str, doc: Dict[str, Any]) -> Tuple[bool, Optional[str]]:
    """Pre-validate a record against deterministic key & GeoJSON Polygon requirements before MongoDB bulk upsert."""
    if not isinstance(doc, dict):
        return False, "Record is not a JSON object."
    if not doc.get(key_field) or not isinstance(doc.get(key_field), str):
        return False, f"Missing or non-string deterministic key '{key_field}'."
    if collection_name in ("areas_of_interest", "satellite_scenes"):
        geom = doc.get("geometry")
        if not isinstance(geom, dict) or geom.get("type") not in ("Polygon", "MultiPolygon") or not isinstance(geom.get("coordinates"), list):
            return False, f"Collection '{collection_name}' requires valid GeoJSON Polygon geometry."
    return True, None


def run_idempotent_migration(
    uri: Optional[str] = None,
    dry_run: bool = False,
    batch_limit: Optional[int] = None,
    extra_batches: Optional[Dict[str, Tuple[str, List[Dict[str, Any]]]]] = None,
) -> Dict[str, Any]:
    inventory = classify_migration_inventory()
    batches, manifest_entries = build_migration_payloads()

    if extra_batches:
        for col, (k, docs) in extra_batches.items():
            if col in batches:
                batches[col][1].extend(docs)
            else:
                batches[col] = (k, list(docs))

    # Optional LandWatch isolated store records (if present and non-empty)
    lw_path = ORBINEX_DATA_DIR / "landwatch-isolated-store.json"
    if lw_path.exists():
        try:
            lw = _safe_json(lw_path)
            if isinstance(lw, dict):
                batches.setdefault("users", ("userId", []))
                for c in lw.get("customers") or []:
                    if isinstance(c, dict) and c.get("userId"):
                        batches["users"][1].append({**c, "schemaVersion": "2.0"})
                for p in lw.get("properties") or []:
                    if isinstance(p, dict) and p.get("aoiId") and isinstance(p.get("metrics"), dict):
                        batches["areas_of_interest"][1].append({**p, "geodesicAreaKm2": float(p["metrics"].get("areaKm2", 0.0)), "schemaVersion": "2.0"})
        except Exception:
            pass

    validated_batches: Dict[str, Tuple[str, List[Dict[str, Any]]]] = {}
    rejected_records: List[Dict[str, Any]] = []
    total_discovered_records = 0
    total_eligible_records = 0

    for col, (key_field, docs) in batches.items():
        if not docs:
            continue
        valid_docs: List[Dict[str, Any]] = []
        for idx, doc in enumerate(docs):
            total_discovered_records += 1
            if batch_limit is not None and total_eligible_records >= batch_limit:
                continue
            ok, reason = validate_migration_record(col, key_field, doc)
            if ok:
                valid_docs.append(doc)
                total_eligible_records += 1
            else:
                rejected_records.append({"collection": col, "index": idx, "reason": reason})
        if valid_docs:
            validated_batches[col] = (key_field, valid_docs)

    counts = {col: len(docs) for col, (_, docs) in validated_batches.items()}
    summary_counts = {
        "discovered": total_discovered_records,
        "eligible": total_eligible_records,
        "imported": 0,
        "already_present": 0,
        "modified": 0,
        "rejected": len(rejected_records),
        "failed": 0,
    }

    result: Dict[str, Any] = {
        "dry_run": dry_run,
        "generated_at_utc": datetime.now(timezone.utc).isoformat(),
        "inventory": inventory,
        "prepared_document_counts": counts,
        "summary_counts": summary_counts,
        "rejected_records": rejected_records,
        "source_manifest": manifest_entries,
        "database_status": "DRY_RUN_ONLY",
        "upsert_results": {},
    }
    if dry_run:
        return result

    health = check_mongo_health(uri=uri)
    if not health.get("ok"):
        result["database_status"] = health.get("code", "BLOCKED")
        result["error"] = health.get("error")
        return result

    db = get_mongo_db(uri=uri)
    schema_info = ensure_mongo_collections_and_indexes(db)
    upsert_summary: Dict[str, Any] = {}
    for col, (key_field, docs) in validated_batches.items():
        try:
            u = upsert_many_idempotent(db, col, docs, key_field)
            upsert_summary[col] = u
            summary_counts["imported"] += u["upserted"]
            summary_counts["modified"] += u["modified"]
            summary_counts["already_present"] += max(0, u["matched"] - u["modified"])
        except Exception as exc:
            upsert_summary[col] = {"error": str(exc), "failed": len(docs)}
            summary_counts["failed"] += len(docs)

    result["database_status"] = "CONNECTED_AND_MIGRATED" if summary_counts["failed"] == 0 else "PARTIAL_MIGRATION_WITH_FAILURES"
    result["schema_info"] = schema_info
    result["upsert_results"] = upsert_summary
    return result


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="Migrate ORBINEX JSON caches to MongoDB idempotently")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--batch-limit", type=int, default=None)
    args = parser.parse_args()
    out = run_idempotent_migration(dry_run=args.dry_run, batch_limit=args.batch_limit)
    print(json.dumps(out, indent=2))
