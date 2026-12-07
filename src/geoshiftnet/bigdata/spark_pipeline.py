"""PySpark 3.5.x distributed geospatial feature extraction, Spark SQL aggregations, PSI shift, and MLlib baseline."""

from __future__ import annotations

import os
import sys
import time
from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

from ..config import CANONICAL_CLASSES, IGNORE_INDEX
from ..data.tiling import GeoTile
from ..evaluation.metrics import compute_classification_report
from ..models.baselines import extract_pixel_features_from_tiles

FEATURE_COLUMNS: Tuple[str, ...] = (
    "B02_mean",
    "B03_mean",
    "B04_mean",
    "B08_mean",
    "B11_mean",
    "B12_mean",
    "B02_std",
    "B03_std",
    "B04_std",
    "B08_std",
    "B11_std",
    "B12_std",
    "NDVI",
    "NDWI",
    "MNDWI",
    "NDBI",
    "NDMI",
    "EVI",
    "valid_frac",
)


@dataclass
class SparkGeospatialSummary:
    spark_version: str
    master: str
    total_valid_pixels: int
    partition_count: int
    sql_class_stats: List[Dict[str, Any]]
    spark_psi_by_feature: Dict[str, float]
    mllib_rf_in_domain: Dict[str, Any]
    mllib_rf_out_domain: Dict[str, Any]
    etl_seconds: float
    mllib_train_seconds: float
    note: str

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


def check_pyspark_runtime() -> Dict[str, Any]:
    """Reports PySpark package and local JVM configuration cleanly without starting a cluster."""
    try:
        import pyspark

        return {
            "available": True,
            "pyspark_version": pyspark.__version__,
            "python_executable": sys.executable,
            "java_home": os.environ.get("JAVA_HOME"),
        }
    except ImportError as exc:
        return {"available": False, "error": str(exc)}


def create_spark_session(
    app_name: str = "ORBINEX-GeoShiftNet-PySpark",
    master: str = "local[2]",
    driver_memory: str = "2g",
):
    """Creates a local Apache SparkSession pinned to the active `.venv-geoshift` Python binary."""
    os.environ["PYSPARK_PYTHON"] = sys.executable
    os.environ["PYSPARK_DRIVER_PYTHON"] = sys.executable

    from pyspark.sql import SparkSession

    spark = (
        SparkSession.builder
        .master(master)
        .appName(app_name)
        .config("spark.driver.host", "127.0.0.1")
        .config("spark.driver.bindAddress", "127.0.0.1")
        .config("spark.driver.port", "0")
        .config("spark.blockManager.port", "0")
        .config("spark.python.worker.reuse", "true")
        .config("spark.driver.memory", driver_memory)
        .config("spark.sql.shuffle.partitions", "4")
        .config("spark.ui.enabled", "false")
        .getOrCreate()
    )
    spark.sparkContext.setLogLevel("ERROR")
    return spark


def _tiles_to_spark_df(
    spark,
    tiles: Sequence[GeoTile],
    split_tag: str,
    max_pixels_per_split: int = 80_000,
    seed: int = 42,
):
    """Materializes masked multi-temporal GeoTiles into a partitioned Spark DataFrame."""
    from pyspark.sql.types import DoubleType, IntegerType, StringType, StructField, StructType

    x_all, y_all, valid = extract_pixel_features_from_tiles(tiles)
    idx = np.flatnonzero(valid)
    if idx.size > max_pixels_per_split:
        rng = np.random.default_rng(seed)
        idx = np.sort(rng.choice(idx, size=max_pixels_per_split, replace=False))

    # Map pixel index -> (region_id, tile_id) cleanly
    tile_h, tile_w = tiles[0].features.shape[2], tiles[0].features.shape[3]
    px_per_tile = tile_h * tile_w

    rows = []
    for p_idx in idx.tolist():
        t_idx = p_idx // px_per_tile
        t_obj = tiles[t_idx]
        feats = [float(v) for v in x_all[p_idx]]
        rows.append(
            (
                str(t_obj.region_id),
                str(t_obj.tile_id),
                split_tag,
                int(y_all[p_idx]),
                *feats,
            )
        )

    schema = StructType(
        [
            StructField("region_id", StringType(), False),
            StructField("tile_id", StringType(), False),
            StructField("split", StringType(), False),
            StructField("label", IntegerType(), False),
        ]
        + [StructField(col_name, DoubleType(), False) for col_name in FEATURE_COLUMNS]
    )
    return spark.createDataFrame(rows, schema=schema).repartition(4, "region_id")


def run_pyspark_geospatial_pipeline(
    *,
    train_tiles: Sequence[GeoTile],
    in_test_tiles: Sequence[GeoTile],
    out_test_tiles: Sequence[GeoTile],
    seed: int = 42,
    num_trees: int = 60,
    max_depth: int = 10,
    max_train_pixels: int = 40_000,
    spark_master: str = "local[2]",
) -> SparkGeospatialSummary:
    """Runs Spark SQL spectral aggregation, Spark PSI drift check, and MLlib RandomForest on identical splits."""
    from pyspark.ml.classification import RandomForestClassifier
    from pyspark.ml.feature import VectorAssembler

    t0 = time.perf_counter()
    spark = create_spark_session(master=spark_master)
    try:
        df_train = _tiles_to_spark_df(spark, train_tiles, "train", max_pixels_per_split=max_train_pixels, seed=seed)
        df_in = _tiles_to_spark_df(spark, in_test_tiles, "in_test", max_pixels_per_split=60_000, seed=seed)
        df_out = _tiles_to_spark_df(spark, out_test_tiles, "out_test", max_pixels_per_split=60_000, seed=seed)

        df_all = df_train.unionByName(df_in).unionByName(df_out).cache()
        df_all.createOrReplaceTempView("geoshift_pixels")

        sql_rows = spark.sql(
            """
            SELECT
                region_id,
                split,
                label,
                COUNT(*) AS pixel_count,
                ROUND(AVG(NDVI), 4) AS mean_ndvi,
                ROUND(AVG(NDWI), 4) AS mean_ndwi,
                ROUND(AVG(NDBI), 4) AS mean_ndbi,
                ROUND(AVG(valid_frac), 4) AS mean_valid_frac
            FROM geoshift_pixels
            GROUP BY region_id, split, label
            ORDER BY region_id, split, label
            """
        ).collect()

        sql_stats = [
            {
                "region_id": str(r["region_id"]),
                "split": str(r["split"]),
                "label": int(r["label"]),
                "class_name": CANONICAL_CLASSES[int(r["label"])] if 0 <= int(r["label"]) < len(CANONICAL_CLASSES) else "Unknown",
                "pixel_count": int(r["pixel_count"]),
                "mean_ndvi": float(r["mean_ndvi"]),
                "mean_ndwi": float(r["mean_ndwi"]),
                "mean_ndbi": float(r["mean_ndbi"]),
                "mean_valid_frac": float(r["mean_valid_frac"]),
            }
            for r in sql_rows
        ]

        # Batched Spark approxQuantile across all PSI features in a single JVM pass
        psi_features = ["NDVI", "NDWI", "MNDWI", "NDBI", "B04_mean", "B08_mean", "B11_mean"]
        psi_out: Dict[str, float] = {}
        split_counts = {
            str(r["split"]): int(r["n"])
            for r in spark.sql("SELECT split, COUNT(*) AS n FROM geoshift_pixels WHERE split IN ('train','out_test') GROUP BY split").collect()
        }
        n_tr = max(1, split_counts.get("train", 1))
        n_out = max(1, split_counts.get("out_test", 1))
        edges_list = df_train.approxQuantile(psi_features, [i / 10.0 for i in range(1, 10)], 0.01)

        case_selects = []
        col_bins: Dict[str, int] = {}
        for col, raw_edges in zip(psi_features, edges_list):
            edges = sorted(set(float(e) for e in raw_edges))
            if len(edges) < 2:
                psi_out[col] = 0.0
                continue
            bins = [-1e9] + edges + [1e9]
            col_bins[col] = len(bins) - 1
            whens = " ".join(f"WHEN {col} > {bins[b]} AND {col} <= {bins[b + 1]} THEN {b}" for b in range(len(bins) - 1))
            case_selects.append(f"CASE {whens} ELSE 0 END AS bin_{col}")

        if case_selects:
            binned = spark.sql(f"SELECT split, {', '.join(case_selects)} FROM geoshift_pixels WHERE split IN ('train','out_test')").collect()
            for col, n_b in col_bins.items():
                key = f"bin_{col}"
                tr_h = {b: 0 for b in range(n_b)}
                ou_h = {b: 0 for b in range(n_b)}
                for row in binned:
                    if row["split"] == "train":
                        tr_h[int(row[key])] = tr_h.get(int(row[key]), 0) + 1
                    else:
                        ou_h[int(row[key])] = ou_h.get(int(row[key]), 0) + 1
                psi_val = 0.0
                for b in range(n_b):
                    p = max(1e-6, float(tr_h[b]) / float(n_tr))
                    q = max(1e-6, float(ou_h[b]) / float(n_out))
                    psi_val += (q - p) * float(np.log(q / p))
                psi_out[col] = round(max(0.0, psi_val), 6)

        total_valid = int(df_all.count())
        part_count = int(df_all.rdd.getNumPartitions())
        etl_seconds = round(time.perf_counter() - t0, 4)

        # MLlib RandomForest training on source train_tiles ONLY
        assembler = VectorAssembler(inputCols=list(FEATURE_COLUMNS), outputCol="features")
        vec_tr = assembler.transform(df_train).select("features", "label")
        t1 = time.perf_counter()
        rf = RandomForestClassifier(
            featuresCol="features",
            labelCol="label",
            numTrees=num_trees,
            maxDepth=max_depth,
            seed=seed,
        ).fit(vec_tr)
        mllib_train_sec = round(time.perf_counter() - t1, 4)

        def _eval_full_tiles(eval_tiles: Sequence[GeoTile]) -> Dict[str, Any]:
            x_ev, y_ev, val_ev = extract_pixel_features_from_tiles(eval_tiles)
            # Assemble Spark rows over valid pixels cleanly to compute calibrated MLlib probabilities
            val_idx = np.flatnonzero(val_ev)
            ev_rows = [(int(i), *[float(v) for v in x_ev[i]]) for i in val_idx.tolist()]
            ev_schema = ["px_idx", *FEATURE_COLUMNS]
            df_ev = spark.createDataFrame(ev_rows, schema=ev_schema)
            vec_ev = assembler.transform(df_ev).select("px_idx", "features")
            pred_df = rf.transform(vec_ev).select("px_idx", "probability").collect()

            probs_flat = np.zeros((x_ev.shape[0], len(CANONICAL_CLASSES)), dtype=np.float32)
            probs_flat[:, 0] = 1.0
            for r in pred_df:
                p_vec = np.asarray(r["probability"].toArray(), dtype=np.float32)
                n_c = min(len(CANONICAL_CLASSES), len(p_vec))
                row_p = np.zeros(len(CANONICAL_CLASSES), dtype=np.float32)
                row_p[:n_c] = p_vec[:n_c]
                s = float(np.sum(row_p))
                probs_flat[int(r["px_idx"])] = row_p / s if s > 0 else row_p

            rep = compute_classification_report(y_ev, probs_flat)
            return {
                "overall_accuracy": rep.overall_accuracy,
                "balanced_accuracy": rep.balanced_accuracy,
                "macro_f1": rep.macro_f1,
                "weighted_f1": rep.weighted_f1,
                "mean_iou": rep.mean_iou,
                "ece": rep.ece,
                "brier_score": rep.brier_score,
                "nll": rep.nll,
                "num_valid_pixels": rep.num_valid_pixels,
                "per_class": rep.per_class,
            }

        in_m = _eval_full_tiles(in_test_tiles)
        out_m = _eval_full_tiles(out_test_tiles)

        return SparkGeospatialSummary(
            spark_version=str(spark.version),
            master=str(spark.sparkContext.master),
            total_valid_pixels=total_valid,
            partition_count=part_count,
            sql_class_stats=sql_stats,
            spark_psi_by_feature=psi_out,
            mllib_rf_in_domain=in_m,
            mllib_rf_out_domain=out_m,
            etl_seconds=etl_seconds,
            mllib_train_seconds=mllib_train_sec,
            note="Executed cleanly on Apache Spark local mode using Spark SQL + MLlib RandomForest over masked Sentinel-2 spectral/index features.",
        )
    finally:
        spark.stop()
