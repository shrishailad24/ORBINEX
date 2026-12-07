# Phase 2 Reproducible Environment Report — Isolated `.venv-geoshift`

**Platform:** Windows (AMD64), `12` logical CPUs  
**CUDA / GPU:** Not available (`cuda_available: false`, `device: "cpu"`)  
**Python Version:** `Python 3.11.9 (tags/v3.11.9:de54cf5, Apr  2 2024, 10:12:12) [MSC v.1938 64 bit (AMD64)]`  
**Isolated Virtualenv Path:** `D:\orbinex-render-deploy\.venv-geoshift`  
**Source Path Hook:** `D:\orbinex-render-deploy\.venv-geoshift\Lib\site-packages\geoshiftnet_src.pth` -> `D:\orbinex-render-deploy\src`

---

## 1. Root Cause of Earlier Global Environment Failure

Global system Python (`Python 3.11.9`) has `numpy==2.2.6` alongside `scikit-learn==1.3.2` (compiled against NumPy 1.x C headers), producing:
`ValueError: numpy.dtype size changed, may indicate binary incompatibility. Expected 96 from C header, got 88 from PyObject`
and lacks `rasterio` and `geopandas`. To preserve the existing ORBINEX Node/Python production container (`Dockerfile`), global Python was left unmodified and all GeoShiftNet scientific workloads are strictly isolated inside `.venv-geoshift`.

---

## 2. Verified Package Versions (Observed Inside `.venv-geoshift`)

Locked in [requirements-geoshift-lock.txt](file:///D:/orbinex-render-deploy/requirements-geoshift-lock.txt) and constrained in [requirements-geoshift.txt](file:///D:/orbinex-render-deploy/requirements-geoshift.txt):

| Category | Packages Verified |
|---|---|
| **Core Array / SciPy** | `numpy==2.2.6`, `scipy==1.16.3`, `pandas==2.3.3` |
| **Classical ML** | `scikit-learn==1.7.2`, `xgboost==3.2.0`, `lightgbm==4.7.0`, `joblib==1.6.0` |
| **Deep Learning (CPU)** | `torch==2.10.0` (`2.10.0+cpu`), `torchvision==0.25.0` |
| **Geospatial & STAC** | `rasterio==1.4.4`, `geopandas==1.1.4`, `shapely==2.1.2`, `pyproj==3.7.2`, `pyogrio==0.13.0`, `xarray==2026.9.0`, `pystac==1.13.0`, `pystac-client==0.9.1`, `earthengine-api==1.7.55` |
| **Testing & Utils** | `pytest==9.2.0`, `PyYAML==6.0.4`, `pillow==13.0.0`, `matplotlib==3.10.9` |

---

## 3. Reproducible Installation Commands (Windows PowerShell)

```powershell
cd D:\orbinex-render-deploy
python -m venv .venv-geoshift
.\.venv-geoshift\Scripts\python.exe -m pip install --upgrade pip
.\.venv-geoshift\Scripts\python.exe -m pip install -r requirements-geoshift.txt
# Exact pinned lock installation:
# .\.venv-geoshift\Scripts\python.exe -m pip install -r requirements-geoshift-lock.txt
Set-Content -Path .\.venv-geoshift\Lib\site-packages\geoshiftnet_src.pth -Value "D:\orbinex-render-deploy\src"
```

---

## 4. Direct Import & Test Verification

Executed without external `PYTHONPATH`:
```powershell
.\.venv-geoshift\Scripts\python.exe -c "import geoshiftnet, geoshiftnet.config, geoshiftnet.data, geoshiftnet.evaluation, geoshiftnet.models, geoshiftnet.training, geoshiftnet.drift, geoshiftnet.change, geoshiftnet.experiments, geoshiftnet.evidence, geoshiftnet.reports, geoshiftnet.api.worker; print('DIRECT_VENV_IMPORT_OK')"
```
- **Direct import status:** `DIRECT_VENV_IMPORT_OK`
- **Python pytest status:** `.\.venv-geoshift\Scripts\pytest.exe -p no:cacheprovider -v src/geoshiftnet/tests/` -> **`12 passed in 40.82s`** (0 failed, 0 skipped).
