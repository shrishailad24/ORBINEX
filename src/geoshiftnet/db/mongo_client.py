"""ORBINEX — PyMongo / MongoDB Atlas Connection Manager, 18-Collection Schemas & Geospatial Indexes."""

from __future__ import annotations

import os
import time
from typing import Any, Dict, Iterable, List, Optional, Tuple

from pymongo import ASCENDING, DESCENDING, GEOSPHERE, MongoClient, UpdateOne
from pymongo.database import Database
from pymongo.errors import CollectionInvalid, PyMongoError

ORBINEX_COLLECTION_NAMES: Tuple[str, ...] = (
    "users",
    "projects",
    "areas_of_interest",
    "satellite_scenes",
    "satellite_observations",
    "processing_jobs",
    "spark_jobs",
    "change_detection_results",
    "vegetation_analysis",
    "water_analysis",
    "flood_analysis",
    "infrastructure_analysis",
    "ai_inference_results",
    "alerts",
    "intelligence_reports",
    "data_provenance",
    "audit_logs",
    "system_metrics",
)


def bbox_to_geojson_polygon(bbox: Iterable[float]) -> Dict[str, Any]:
    min_lon, min_lat, max_lon, max_lat = [float(v) for v in bbox]
    return {
        "type": "Polygon",
        "coordinates": [
            [
                [min_lon, min_lat],
                [max_lon, min_lat],
                [max_lon, max_lat],
                [min_lon, max_lat],
                [min_lon, min_lat],
            ]
        ],
    }


def _schema(required: List[str], props: Dict[str, Any]) -> Dict[str, Any]:
    return {"$jsonSchema": {"bsonType": "object", "required": required, "properties": props}}


_GEO_POLY_PROP = {
    "bsonType": "object",
    "required": ["type", "coordinates"],
    "properties": {
        "type": {"enum": ["Polygon", "MultiPolygon"]},
        "coordinates": {"bsonType": "array"},
    },
}


COLLECTION_SPECS: List[Dict[str, Any]] = [
    {
        "name": "users",
        "validator": _schema(["userId", "email", "role"], {"userId": {"bsonType": "string"}, "email": {"bsonType": "string"}, "role": {"bsonType": "string"}}),
        "indexes": [([("userId", ASCENDING)], {"unique": True, "name": "ux_users_userId"}), ([("email", ASCENDING)], {"unique": True, "name": "ux_users_email"})],
    },
    {
        "name": "projects",
        "validator": _schema(["projectId", "ownerId", "name"], {"projectId": {"bsonType": "string"}, "ownerId": {"bsonType": "string"}, "name": {"bsonType": "string"}}),
        "indexes": [([("projectId", ASCENDING)], {"unique": True, "name": "ux_projects_projectId"}), ([("ownerId", ASCENDING), ("updatedAt", DESCENDING)], {"name": "ix_projects_owner_updated"})],
    },
    {
        "name": "areas_of_interest",
        "validator": _schema(["aoiId", "name", "geometry", "geodesicAreaKm2"], {"aoiId": {"bsonType": "string"}, "name": {"bsonType": "string"}, "geometry": _GEO_POLY_PROP, "geodesicAreaKm2": {"bsonType": ["double", "int"]}}),
        "indexes": [([("aoiId", ASCENDING)], {"unique": True, "name": "ux_aoi_aoiId"}), ([("geometry", GEOSPHERE)], {"name": "geo_aoi_geometry"}), ([("center", GEOSPHERE)], {"name": "geo_aoi_center"}), ([("ownerId", ASCENDING), ("createdAt", DESCENDING)], {"name": "ix_aoi_owner_created"})],
    },
    {
        "name": "satellite_scenes",
        "validator": _schema(["sceneId", "collection", "sensorFamily", "geometry"], {"sceneId": {"bsonType": "string"}, "collection": {"bsonType": "string"}, "sensorFamily": {"enum": ["OPTICAL", "SAR", "THERMAL", "MULTISPECTRAL", "OTHER"]}, "geometry": _GEO_POLY_PROP}),
        "indexes": [([("sceneId", ASCENDING)], {"unique": True, "name": "ux_scenes_sceneId"}), ([("geometry", GEOSPHERE)], {"name": "geo_scenes_geometry"}), ([("collection", ASCENDING), ("acquisitionAt", DESCENDING)], {"name": "ix_scenes_collection_acq"}), ([("mgrsTile", ASCENDING), ("acquisitionAt", DESCENDING)], {"name": "ix_scenes_mgrs_acq"})],
    },
    {
        "name": "satellite_observations",
        "validator": _schema(["observationId", "sceneId", "aoiId", "provenanceBadge"], {"observationId": {"bsonType": "string"}, "sceneId": {"bsonType": "string"}, "aoiId": {"bsonType": "string"}, "provenanceBadge": {"enum": ["VERIFIED", "EXPERIMENTAL", "UNVERIFIED", "BLOCKED", "INSUFFICIENT EVIDENCE"]}}),
        "indexes": [([("observationId", ASCENDING)], {"unique": True, "name": "ux_obs_id"}), ([("aoiId", ASCENDING), ("observedAt", DESCENDING)], {"name": "ix_obs_aoi_date"}), ([("sceneId", ASCENDING)], {"name": "ix_obs_sceneId"})],
    },
    {
        "name": "processing_jobs",
        "validator": _schema(["jobId", "jobType", "status"], {"jobId": {"bsonType": "string"}, "jobType": {"bsonType": "string"}, "status": {"enum": ["queued", "running", "completed", "failed", "cancelled"]}}),
        "indexes": [([("jobId", ASCENDING)], {"unique": True, "name": "ux_procjobs_jobId"}), ([("status", ASCENDING), ("createdAt", DESCENDING)], {"name": "ix_procjobs_status_created"}), ([("ownerId", ASCENDING), ("aoiId", ASCENDING)], {"name": "ix_procjobs_owner_aoi"})],
    },
    {
        "name": "spark_jobs",
        "validator": _schema(["jobId", "executionMode", "jobName", "status"], {"jobId": {"bsonType": "string"}, "executionMode": {"enum": ["local", "cluster"]}, "jobName": {"bsonType": "string"}, "status": {"enum": ["queued", "running", "completed", "failed", "cancelled"]}}),
        "indexes": [([("jobId", ASCENDING)], {"unique": True, "name": "ux_sparkjobs_jobId"}), ([("status", ASCENDING), ("startedAt", DESCENDING)], {"name": "ix_sparkjobs_status_started"}), ([("jobName", ASCENDING), ("completedAt", DESCENDING)], {"name": "ix_sparkjobs_name_completed"})],
    },
    {
        "name": "change_detection_results",
        "validator": _schema(["changeId", "aoiId", "sensorFamily", "provenanceBadge"], {"changeId": {"bsonType": "string"}, "aoiId": {"bsonType": "string"}, "sensorFamily": {"bsonType": "string"}, "provenanceBadge": {"enum": ["VERIFIED", "EXPERIMENTAL", "UNVERIFIED", "BLOCKED", "INSUFFICIENT EVIDENCE"]}}),
        "indexes": [([("changeId", ASCENDING)], {"unique": True, "name": "ux_changes_changeId"}), ([("geometry", GEOSPHERE)], {"name": "geo_changes_geometry"}), ([("aoiId", ASCENDING), ("createdAt", DESCENDING)], {"name": "ix_changes_aoi_created"}), ([("sparkJobId", ASCENDING)], {"name": "ix_changes_sparkJobId"})],
    },
    {
        "name": "vegetation_analysis",
        "validator": _schema(["recordId", "aoiId", "sensorFamily"], {"recordId": {"bsonType": "string"}, "aoiId": {"bsonType": "string"}, "sensorFamily": {"bsonType": "string"}}),
        "indexes": [([("recordId", ASCENDING)], {"unique": True, "name": "ux_veg_recordId"}), ([("aoiId", ASCENDING), ("acquisitionAt", ASCENDING)], {"name": "ix_veg_aoi_acq"}), ([("aoiGeometry", GEOSPHERE)], {"name": "geo_veg_geometry"})],
    },
    {
        "name": "water_analysis",
        "validator": _schema(["recordId", "aoiId", "sensorFamily"], {"recordId": {"bsonType": "string"}, "aoiId": {"bsonType": "string"}, "sensorFamily": {"bsonType": "string"}}),
        "indexes": [([("recordId", ASCENDING)], {"unique": True, "name": "ux_water_recordId"}), ([("aoiId", ASCENDING), ("acquisitionAt", ASCENDING)], {"name": "ix_water_aoi_acq"}), ([("aoiGeometry", GEOSPHERE)], {"name": "geo_water_geometry"})],
    },
    {
        "name": "flood_analysis",
        "validator": _schema(["floodId", "aoiId", "calibrationType"], {"floodId": {"bsonType": "string"}, "aoiId": {"bsonType": "string"}, "calibrationType": {"bsonType": "string"}}),
        "indexes": [([("floodId", ASCENDING)], {"unique": True, "name": "ux_flood_floodId"}), ([("aoiId", ASCENDING), ("analyzedAt", DESCENDING)], {"name": "ix_flood_aoi_analyzed"}), ([("aoiGeometry", GEOSPHERE)], {"name": "geo_flood_geometry"})],
    },
    {
        "name": "infrastructure_analysis",
        "validator": _schema(["infraId", "aoiId"], {"infraId": {"bsonType": "string"}, "aoiId": {"bsonType": "string"}}),
        "indexes": [([("infraId", ASCENDING)], {"unique": True, "name": "ux_infra_infraId"}), ([("aoiId", ASCENDING), ("analyzedAt", DESCENDING)], {"name": "ix_infra_aoi_analyzed"})],
    },
    {
        "name": "ai_inference_results",
        "validator": _schema(["inferenceId", "modelName", "modelVersion", "evaluationScope"], {"inferenceId": {"bsonType": "string"}, "modelName": {"bsonType": "string"}, "modelVersion": {"bsonType": "string"}, "evaluationScope": {"enum": ["in_domain", "ood_benchmark", "experimental_inference", "checkpoint_verification"]}}),
        "indexes": [([("inferenceId", ASCENDING)], {"unique": True, "name": "ux_ai_inferenceId"}), ([("modelName", ASCENDING), ("executedAt", DESCENDING)], {"name": "ix_ai_model_executed"})],
    },
    {
        "name": "alerts",
        "validator": _schema(["alertId", "eventType", "severity"], {"alertId": {"bsonType": "string"}, "eventType": {"bsonType": "string"}, "severity": {"enum": ["info", "warning", "critical", "low", "medium", "high"]}}),
        "indexes": [([("alertId", ASCENDING)], {"unique": True, "name": "ux_alerts_alertId"}), ([("acknowledged", ASCENDING), ("severity", ASCENDING), ("triggeredAt", DESCENDING)], {"name": "ix_alerts_ack_sev_time"}), ([("geometry", GEOSPHERE)], {"name": "geo_alerts_geometry"})],
    },
    {
        "name": "intelligence_reports",
        "validator": _schema(["reportId", "aoiId", "configSha256"], {"reportId": {"bsonType": "string"}, "aoiId": {"bsonType": "string"}, "configSha256": {"bsonType": "string"}}),
        "indexes": [([("reportId", ASCENDING)], {"unique": True, "name": "ux_reports_reportId"}), ([("configSha256", ASCENDING)], {"unique": True, "name": "ux_reports_sha256"}), ([("aoiId", ASCENDING), ("generatedAt", DESCENDING)], {"name": "ix_reports_aoi_generated"})],
    },
    {
        "name": "data_provenance",
        "validator": _schema(["provenanceId", "entityType", "entityId"], {"provenanceId": {"bsonType": "string"}, "entityType": {"bsonType": "string"}, "entityId": {"bsonType": "string"}}),
        "indexes": [([("provenanceId", ASCENDING)], {"unique": True, "name": "ux_prov_provenanceId"}), ([("entityType", ASCENDING), ("entityId", ASCENDING)], {"name": "ix_prov_entity"})],
    },
    {
        "name": "audit_logs",
        "validator": _schema(["auditId", "action", "resourceType"], {"auditId": {"bsonType": "string"}, "action": {"bsonType": "string"}, "resourceType": {"bsonType": "string"}}),
        "indexes": [([("auditId", ASCENDING)], {"unique": True, "name": "ux_audit_auditId"}), ([("actorId", ASCENDING), ("timestamp", DESCENDING)], {"name": "ix_audit_actor_ts"}), ([("resourceType", ASCENDING), ("timestamp", DESCENDING)], {"name": "ix_audit_resource_ts"})],
    },
    {
        "name": "system_metrics",
        "validator": _schema(["metricId", "component"], {"metricId": {"bsonType": "string"}, "component": {"enum": ["mongodb", "spark", "nextjs", "python_worker"]}}),
        "indexes": [([("metricId", ASCENDING)], {"unique": True, "name": "ux_sysmetrics_id"}), ([("component", ASCENDING), ("recordedAt", DESCENDING)], {"name": "ix_sysmetrics_comp_time"})],
    },
]


_ENV_LOCAL_LOADED = False


def _load_env_local_if_present() -> None:
    """Safely load MONGODB_* keys once from repository .env.local if not already in process env."""
    global _ENV_LOCAL_LOADED
    if _ENV_LOCAL_LOADED:
        return
    _ENV_LOCAL_LOADED = True
    from pathlib import Path
    repo_root = Path(__file__).resolve().parents[3]
    env_local = repo_root / ".env.local"
    if not env_local.exists():
        return
    try:
        for line in env_local.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if not stripped or stripped.startswith("#") or "=" not in stripped:
                continue
            k, v = stripped.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k in ("MONGODB_URI", "MONGODB_DB_NAME", "MONGODB_DATABASE", "MONGODB_MAX_POOL_SIZE") and v and not os.environ.get(k):
                os.environ[k] = v
    except OSError:
        pass


_load_env_local_if_present()


def sanitize_mongo_error(raw: str) -> str:
    """Redact credentials embedded inside mongodb(+srv):// connection strings."""
    import re
    return re.sub(r"mongodb(\+srv)?://([^@\s]+)@", r"mongodb\1://***:***@", raw, flags=re.IGNORECASE)


def get_mongo_db_name() -> str:
    _load_env_local_if_present()
    return (os.environ.get("MONGODB_DB_NAME") or os.environ.get("MONGODB_DATABASE") or "orbinex_dev").strip()


def get_mongo_client(uri: Optional[str] = None) -> MongoClient:
    _load_env_local_if_present()
    conn = (uri or os.environ.get("MONGODB_URI") or "").strip()
    if not conn:
        raise RuntimeError("MONGODB_URI environment variable is not configured.")
    max_pool = max(2, int(os.environ.get("MONGODB_MAX_POOL_SIZE", "20")))
    return MongoClient(
        conn,
        maxPoolSize=max_pool,
        minPoolSize=2,
        serverSelectionTimeoutMS=5000,
        connectTimeoutMS=5000,
        socketTimeoutMS=15000,
        retryWrites=True,
        retryReads=True,
    )


def get_mongo_db(uri: Optional[str] = None, db_name: Optional[str] = None) -> Database:
    client = get_mongo_client(uri=uri)
    return client[db_name or get_mongo_db_name()]


def ensure_mongo_collections_and_indexes(db: Database) -> Dict[str, Any]:
    existing = set(db.list_collection_names())
    created: List[str] = []
    updated: List[str] = []
    idx_count = 0

    for spec in COLLECTION_SPECS:
        name = spec["name"]
        if name not in existing:
            try:
                db.create_collection(name, validator=spec["validator"], validationLevel="moderate", validationAction="error")
                created.append(name)
            except CollectionInvalid:
                updated.append(name)
        else:
            db.command({"collMod": name, "validator": spec["validator"], "validationLevel": "moderate", "validationAction": "error"})
            updated.append(name)

        coll = db[name]
        for keys, kwargs in spec["indexes"]:
            coll.create_index(keys, **kwargs)
            idx_count += 1

    return {"created": created, "updated": updated, "indexes_ensured": idx_count}


def upsert_many_idempotent(
    db: Database,
    collection_name: str,
    docs: List[Dict[str, Any]],
    key_field: str,
) -> Dict[str, int]:
    """Perform idempotent bulk UpdateOne upserts with deterministic key_field."""
    if not docs:
        return {"matched": 0, "modified": 0, "upserted": 0}
    ops = [UpdateOne({key_field: doc[key_field]}, {"$set": doc}, upsert=True) for doc in docs]
    res = db[collection_name].bulk_write(ops, ordered=False)
    return {
        "matched": int(res.matched_count),
        "modified": int(res.modified_count),
        "upserted": int(res.upserted_count),
    }


def check_mongo_health(uri: Optional[str] = None) -> Dict[str, Any]:
    db_name = get_mongo_db_name()
    conn = (uri or os.environ.get("MONGODB_URI") or "").strip()
    if not conn:
        return {
            "ok": False,
            "configured": False,
            "connected": False,
            "database": db_name,
            "code": "MONGODB_URI_NOT_CONFIGURED",
            "error": "MONGODB_URI environment variable is not set.",
        }
    t0 = time.perf_counter()
    try:
        client = get_mongo_client(uri=conn)
        db = client[db_name]
        client.admin.command("ping")
        cols = set(db.list_collection_names())
        missing = [c for c in ORBINEX_COLLECTION_NAMES if c not in cols]
        return {
            "ok": True,
            "configured": True,
            "connected": True,
            "database": db_name,
            "collection_count": len(cols),
            "missing_collections": missing,
            "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            "code": "OK",
        }
    except Exception as exc:
        return {
            "ok": False,
            "configured": True,
            "connected": False,
            "database": db_name,
            "latency_ms": round((time.perf_counter() - t0) * 1000.0, 2),
            "code": "MONGODB_CONNECTION_FAILED",
            "error": sanitize_mongo_error(f"{type(exc).__name__}: {exc}"),
        }
