# ORBINEX — Global Hardware, Compute & Network Readiness Report (Phase 0)

**Host:** Windows (`AMD64`), `D:\orbinex-render-deploy`  
**Verified Timestamp:** `2026-12-07T03:54:00+05:30`

---

## 1. Verified Compute & Storage Constraints

| Resource | Measured Value | Engineering Implication |
| :--- | :--- | :--- |
| **CPU** | Intel64 (`12` logical cores) | Sufficient for lightweight preprocessing, geospatial transforms, small CNN/MobileNet/SegFormer-B0 inference, linear probing, and Spark `local[2]` metadata pipelines. |
| **GPU / CUDA** | **`CUDA_AVAIL: False` (`DEVICE_COUNT: 0`)** | Strictly **CPU-only** (`PyTorch 2.10.0+cpu`). Full fine-tuning of 300M–600M transformers (Prithvi-EO-2.0-300M/600M, TerraMind, Whisper large-v3-turbo, IndicConformer 600M) is impractical locally. |
| **System RAM** | **`15.66 GB` Total / `2.04 GB` Currently Free** | Critical bottleneck during concurrent browser/IDE/Next.js + PySpark + Python workloads. Models exceeding `~500 MB–1 GB` memory footprint require lazy loading, unload hooks, or sequential worker execution (`no concurrent Spark + heavy Torch`). |
| **Disk `D:`** | `107.37 GB` Total / **`95.70 GB` Free** | Primary safe storage target for datasets, Parquet lakes, and model caches (`D:\orbinex-render-deploy\.cache\`). |
| **Disk `C:`** | `401.64 GB` Total / **`0.89 GB` Free** | **CRITICAL WARNING:** Do **not** download HuggingFace hubs, pip caches, or Torch checkpoints into default `%USERPROFILE%\.cache` (`C:\`). Explicitly pin `HF_HOME`, `TORCH_HOME`, and `PIP_CACHE_DIR` to `D:\orbinex-render-deploy\.cache\`. |

---

## 2. Python Runtime & Package Matrix (`.venv-geoshift`)

- **Interpreter:** Python `3.11.9` (`MSC v.1938 64 bit`)
- **Installed & Ready:** `torch 2.10.0+cpu`, `torchvision`, `timm`, `rasterio`, `pyproj`, `shapely`, `geopandas`, `pyspark 3.5.5`, `pymongo`, `scikit-learn`, `scipy`, `huggingface_hub`, `pystac_client`, `torchgeo`.
- **Missing (Not Installed):** `terratorch`, `transformers`, `cv2` (OpenCV), `psutil`, `planetary_computer`.

---

## 3. Live External Connectivity & Database Readiness

| Target Endpoint / Service | Observed Result | Readiness |
| :--- | :--- | :--- |
| `https://huggingface.co/api/models/ibm-nasa-geospatial/Prithvi-EO-2.0-300M` | **HTTP `200`** (outside DNS sandbox) | Ready for metadata inspection & user-approved weight retrieval onto `D:\`. |
| `https://earth-search.aws.element84.com/v1/collections/sentinel-2-l2a` | **HTTP `200`** | Live STAC Sentinel-2 L2A COGs accessible. |
| `https://planetarycomputer.microsoft.com/api/stac/v1/collections/esa-worldcover` | **HTTP `200`** | Live STAC ESA WorldCover accessible. |
| `https://catalogue.dataspace.copernicus.eu/stac/` | **HTTP `200`** | Live Copernicus Data Space STAC accessible. |
| **MongoDB Atlas (`cluster0.oz5oh00.mongodb.net`)** | **BLOCKED (`SSL alert number 80`)** | Live persistence currently falls back safely to `ISOLATED_LOCAL_STORE`. |
| **Apache Spark** | **Local Only (`local[2]`, OpenJDK 17)** | Validated for batch metadata/Parquet ETL; do not run concurrently with heavy Node/Vitest tasks due to RAM ceiling. |
