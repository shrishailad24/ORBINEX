# GeoShiftNet + ORBINEX — Dataset Preprocessing & Common Geospatial Methodology

**Source Implementations:** [`src/geoshiftnet/multimodal/common_geo.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/multimodal/common_geo.py), [`src/geoshiftnet/multimodal/adapters.py`](file:///D:/orbinex-render-deploy/src/geoshiftnet/multimodal/adapters.py)

---

## 1. Resolution Preservation & Adapter-Per-Dataset Contracts

Instead of coercing heterogeneous sensors (`0.3m` VHR Maxar vs `10m` Sentinel-2 vs `30m` DEM/GSW) into a destructive global grid:

1. **Sentinel-2 + ESA WorldCover (`sentinel-2-l2a`, `esa-worldcover-10m`):** Native `10m` spatial resolution (`32×32` spatial block tiles). Spectral z-score normalization (`fit_channel_stats`) is computed strictly on Bengaluru train tiles (`72` tiles).
2. **OSCD (`oscd-sentinel2-benchmark`):** Preserves **native `10m` Sentinel-2 resolution** (`256×256` non-overlapping city chips, no arbitrary upsampling) across canonical 6-band subset `[B02, B03, B04, B08, B11, B12]` extracted from 13-band Parquet arrays.
3. **LEVIR-CD (`levir-cd-benchmark`):** Preserves **native `0.5m` `256×256` RGB building chips**.
4. **SpaceNet (`SN2_buildings` & `SN3_roads`):** Loads native GeoTIFF CRS (`EPSG:4326`) + GeoJSON polygons / LineStrings (`buffer_meters=4.0` for road network geometry), rasterizing directly at native pixel resolution *before* explicit area-averaged RGB downsampling and nearest-neighbor label downsampling (`256×256`) so narrow roads and small footprints do not vanish under bilinear label interpolation.
5. **xView2 (`xview2-disaster-damage`):** Preserves aligned `t1`/`t2` RGB pairs and ordinal masks (`0..4`) with strict `Image.Resampling.NEAREST` for damage masks (`256×256`) and disaster-slug grouping.
6. **BigEarthNet v2 (`bigearthnet-multimodal`):** Native `120×120` 10m Sentinel-2 patches normalized per channel and paired with exact `19`-bit multi-label vectors + `country`/`tile` metadata (`128×128`).
7. **SEN12MS-CR (`sen12ms-multimodal-dataset`):** Decodes channel-last `(256, 256, 2)` float32 Sentinel-1 VV/VH SAR (`clip((sar + 25) / 30, 0, 1.5)`) and channel-last `(256, 256, 13)` float16 Sentinel-2 optical (`clip(s2 / 3500, 0, 2)` across `[B02, B03, B04, B08, B11, B12]`), explicitly documenting native-to-`128×128` downsampling.
8. **Copernicus GLO-30 DEM & JRC Global Surface Water:** Streamed via GDAL `/vsicurl/` COG windowed reads (`clip_remote_cog_to_bbox`) over exact WGS-84 bounds (`Bengaluru [77.50, 12.88, 77.72, 13.08]`, `Dhubri [89.88, 25.92, 90.08, 26.12]`), preserving `NoData` masks.

## 2. Storage Safeguard
All temporary download buffers (`TMPDIR`/`TEMP`/`TMP`) and `.cache/orbinex-multimodal/` assets live on **`D:`** (`97.7 GB` free) rather than **`C:`** (`2.06 GB` free), using streaming SHA-256 checksums (`64 KB` chunks) and atomic `.tmp -> target` file replacement.
