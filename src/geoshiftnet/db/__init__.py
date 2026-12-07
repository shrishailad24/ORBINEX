"""ORBINEX MongoDB Atlas / PyMongo Connection & Schema Package."""

from .mongo_client import (
    ORBINEX_COLLECTION_NAMES,
    bbox_to_geojson_polygon,
    check_mongo_health,
    ensure_mongo_collections_and_indexes,
    get_mongo_client,
    get_mongo_db,
    get_mongo_db_name,
    upsert_many_idempotent,
)

__all__ = [
    "ORBINEX_COLLECTION_NAMES",
    "bbox_to_geojson_polygon",
    "check_mongo_health",
    "ensure_mongo_collections_and_indexes",
    "get_mongo_client",
    "get_mongo_db",
    "get_mongo_db_name",
    "upsert_many_idempotent",
]
