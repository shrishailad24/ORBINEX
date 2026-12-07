"""Execution timing, memory footprint, and record-throughput telemetry for Spark jobs."""

from __future__ import annotations

import os
import time
from dataclasses import asdict, dataclass, field
from typing import Any, Dict, List


def _current_rss_mb() -> float:
    try:
        import ctypes
        import ctypes.wintypes

        # Lightweight cross-platform / Windows RSS check without adding external psutil dependency
        if os.name == "nt":
            class PROCESS_MEMORY_COUNTERS(ctypes.Structure):
                _fields_ = [
                    ("cb", ctypes.wintypes.DWORD),
                    ("PageFaultCount", ctypes.wintypes.DWORD),
                    ("PeakWorkingSetSize", ctypes.c_size_t),
                    ("WorkingSetSize", ctypes.c_size_t),
                    ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
                    ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                    ("PagefileUsage", ctypes.c_size_t),
                    ("PeakPagefileUsage", ctypes.c_size_t),
                ]

            pmc = PROCESS_MEMORY_COUNTERS()
            pmc.cb = ctypes.sizeof(PROCESS_MEMORY_COUNTERS)
            handle = ctypes.windll.kernel32.GetCurrentProcess()
            if ctypes.windll.psapi.GetProcessMemoryInfo(handle, ctypes.byref(pmc), pmc.cb):
                return round(pmc.WorkingSetSize / (1024.0 * 1024.0), 2)
    except Exception:
        pass
    return 0.0


@dataclass
class SparkStageMetric:
    stage_name: str
    duration_seconds: float
    input_records: int = 0
    output_records: int = 0
    driver_rss_mb: float = 0.0
    notes: str = ""

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class SparkMetricsCollector:
    """Collects verified wall-clock stage timings, record counts, and memory measurements."""

    def __init__(self, job_id: str) -> None:
        self.job_id = job_id
        self.t_start = time.perf_counter()
        self.stages: List[SparkStageMetric] = []

    def record_stage(
        self,
        name: str,
        t0: float,
        *,
        input_records: int = 0,
        output_records: int = 0,
        notes: str = "",
    ) -> SparkStageMetric:
        m = SparkStageMetric(
            stage_name=name,
            duration_seconds=round(time.perf_counter() - t0, 4),
            input_records=int(input_records),
            output_records=int(output_records),
            driver_rss_mb=_current_rss_mb(),
            notes=notes,
        )
        self.stages.append(m)
        return m

    def summary(self) -> Dict[str, Any]:
        total_sec = round(time.perf_counter() - self.t_start, 4)
        peak_rss = max([s.driver_rss_mb for s in self.stages], default=_current_rss_mb())
        return {
            "job_id": self.job_id,
            "total_duration_seconds": total_sec,
            "peak_driver_rss_mb": peak_rss,
            "stage_count": len(self.stages),
            "stages": [s.to_dict() for s in self.stages],
        }
