"""MongoDB <-> PySpark 3.5.5 Connector & Idempotent Partition-Upsert Integration Layer."""

from .connector import (
    MONGO_SPARK_CONNECTOR_COORDS,
    connector_compatibility_report,
    read_mongo_collection_spark,
    write_df_to_mongo_idempotent,
)

__all__ = [
    "MONGO_SPARK_CONNECTOR_COORDS",
    "connector_compatibility_report",
    "read_mongo_collection_spark",
    "write_df_to_mongo_idempotent",
]
