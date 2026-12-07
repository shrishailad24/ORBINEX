"""Real-time Apache Spark JVM statusTracker inspection (no synthetic progress numbers)."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List


def get_spark_status_snapshot(spark) -> Dict[str, Any]:
    """Reads actual active jobs, stages, tasks, and executors from SparkContext.statusTracker()."""
    sc = spark.sparkContext
    tracker = sc.statusTracker()

    active_job_ids = list(tracker.getActiveJobsIds())
    active_stage_ids = list(tracker.getActiveStageIds())

    jobs: List[Dict[str, Any]] = []
    for jid in active_job_ids[:25]:
        info = tracker.getJobInfo(jid)
        if info is not None:
            jobs.append(
                {
                    "job_id": int(jid),
                    "status": str(info.status),
                    "num_stages": len(info.stageIds) if info.stageIds is not None else 0,
                }
            )

    stages: List[Dict[str, Any]] = []
    active_tasks = 0
    failed_tasks = 0
    completed_tasks = 0
    for sid in active_stage_ids[:25]:
        st = tracker.getStageInfo(sid)
        if st is not None:
            active_tasks += int(st.numActiveTasks)
            failed_tasks += int(st.numFailedTasks)
            completed_tasks += int(st.numCompletedTasks)
            stages.append(
                {
                    "stage_id": int(sid),
                    "name": str(st.name),
                    "num_tasks": int(st.numTasks),
                    "active_tasks": int(st.numActiveTasks),
                    "completed_tasks": int(st.numCompletedTasks),
                    "failed_tasks": int(st.numFailedTasks),
                }
            )

    executors: List[Dict[str, Any]] = []
    try:
        j_tracker = sc._jsc.sc().statusTracker()
        for ex in j_tracker.getExecutorInfos():
            executors.append(
                {
                    "host_port": f"{ex.host()}:{ex.port()}",
                    "cache_size_bytes": int(ex.cacheSize()),
                    "max_on_heap_bytes": int(ex.maxOnHeapMemory()),
                    "used_on_heap_bytes": int(ex.usedOnHeapMemory()),
                }
            )
    except Exception:
        pass

    return {
        "application_id": str(sc.applicationId),
        "app_name": str(sc.appName),
        "master": str(sc.master),
        "spark_version": str(spark.version),
        "default_parallelism": int(sc.defaultParallelism),
        "active_job_count": len(active_job_ids),
        "active_stage_count": len(active_stage_ids),
        "active_tasks": active_tasks,
        "completed_tasks": completed_tasks,
        "failed_tasks": failed_tasks,
        "jobs": jobs,
        "stages": stages,
        "executors": executors,
        "captured_at": datetime.now(timezone.utc).isoformat(),
    }
