"""Multi-dataset, multi-modal extensions for GeoShiftNet integrated with ORBINEX."""

from .ontology import (
    BENCHMARK_TASKS,
    UNIFIED_CLASS_ONTOLOGY,
    TaskSpec,
    get_task_spec,
)
from .state_machine import (
    AcquisitionState,
    DatasetManifestEntry,
    MultiDatasetRegistryStore,
)

__all__ = [
    "AcquisitionState",
    "BENCHMARK_TASKS",
    "DatasetManifestEntry",
    "MultiDatasetRegistryStore",
    "TaskSpec",
    "UNIFIED_CLASS_ONTOLOGY",
    "get_task_spec",
]
