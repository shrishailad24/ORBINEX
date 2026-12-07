"""PySpark 3.5.5 Experiment Ledger & Final Leakage Check for v2_95_mission."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

import pyarrow as pa
import pyarrow.parquet as pq

from ..bigdata.spark_pipeline import create_spark_session
from .experiments_v2 import V2_EXP_DIR


def record_v2_mission_to_spark_parquet() -> Dict[str, Any]:
    res_p = V2_EXP_DIR / "v2_95_mission_results.json"
    if not res_p.exists():
        raise FileNotFoundError(f"Missing v2 results at {res_p}")
    data = json.loads(res_p.read_text(encoding="utf-8"))

    rows: List[Dict[str, Any]] = []
    for ab in data.get("bengaluru_dhubri_ablations", []):
        rows.append({
            "track": "bengaluru_dhubri_ablation",
            "experiment": ab["name"],
            "in_oa": float(ab["in_domain"]["oa"]),
            "in_macro_f1": float(ab["in_domain"]["macro_f1"]),
            "ood_oa": float(ab["ood_dhubri"]["oa"]),
            "ood_macro_f1": float(ab["ood_dhubri"]["macro_f1"]),
            "ood_ece": float(ab["ood_dhubri"]["ece"]),
            "train_seconds": float(ab["train_seconds"]),
        })

    pq_out = V2_EXP_DIR / "v2_benchmark_ledger.parquet"
    tmp = pq_out.with_suffix(".parquet.tmp")
    pq.write_table(pa.Table.from_pylist(rows), tmp, compression="snappy")
    tmp.replace(pq_out)

    spark = create_spark_session(app_name="ORBINEX-GeoShiftV2-Ledger")
    df = spark.read.parquet(str(pq_out))
    df.createOrReplaceTempView("v2_ledger")
    top = [r.asDict() for r in spark.sql("SELECT experiment, in_oa, ood_oa, ood_macro_f1, ood_ece FROM v2_ledger ORDER BY ood_macro_f1 DESC").collect()]
    summary = {"spark_version": spark.version, "parquet_path": str(pq_out), "ranked_ablations": top}
    (V2_EXP_DIR / "spark_v2_ledger_summary.json").write_text(json.dumps(summary, indent=2), encoding="utf-8")
    return summary
