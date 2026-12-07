# ORBINEX Satellite Data Source Integration Report

**Verification Date:** December 4, 2026  
**Active Endpoints Tested Live Against Real Data:** Yes (AWS Element84 Earth Search v1, Microsoft Planetary Computer STAC v1, Copernicus Data Space Ecosystem STAC)

---

## 1. Configured Public Providers (`src/lib/satellite/stac-client.ts`)

| Provider ID | Name | Endpoint | Collections Supported | Auth Required | Verified Live Query |
|---|---|---|---|---|---|
| `element84-stac` | Element84 Earth Search v1 (AWS) | `https://earth-search.aws.element84.com/v1/search` | `sentinel-2-l2a`, `sentinel-1-grd`, `landsat-c2-l2` | No (Search & S2 COGs) | **200 OK** (Sentinel-2 `S2B_45RZJ_*`, Landsat-8 `LC08_L2SP_*`, Sentinel-1 `S1A_IW_GRDH_*`) |
| `planetary-computer-stac` | Microsoft Planetary Computer STAC v1 | `https://planetarycomputer.microsoft.com/api/stac/v1/search` | `sentinel-2-l2a`, `sentinel-1-grd`, `landsat-c2-l2` | No (STAC & `/api/data/v1/item/preview.png`) | **200 OK** (Sentinel-2, Landsat public true-color preview renderer) |
| `copernicus-cdse-stac` | Copernicus Data Space Ecosystem (CDSE) STAC | `https://stac.dataspace.copernicus.eu/v1/search` | `sentinel-2-l2a`, `sentinel-1-grd` | Public search; CDSE OAuth required for raster ZIP/S3 | **200 OK** (Metadata query & PB `N0500` records verified) |
| `nasa-gibs` | NASA GIBS VIIRS WMTS | `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/...` | `VIIRS_SNPP_CorrectedReflectance_TrueColor` | No | Preserved daily fallback tile template |

---

## 2. Sentinel-2 Metadata, Band Mapping & PB 05.00 Handling

* **Supported Bands:** `B02` (Blue 10m), `B03` (Green 10m), `B04` (Red 10m), `B05`/`B06`/`B07` (Red Edge 20m), `B08` (NIR 10m), `B8A` (Narrow NIR 20m), `B11`/`B12` (SWIR 20m), `SCL` (Scene Classification Layer 20m), and `visual`/`TCI`.
* **Baseline Tracking (`parseSTACFeature`):** Extracts `s2:processing_baseline` or granule tag `_N05xx_` -> populates `metadata.processingBaseline` and `metadata.pb05OffsetApplied` (`true` for baseline ≥ `05.00`, preserving dark-water `-1000 DN` offset handling without corrupting surface reflectance calibration).
* **Resolution Honesty:** Native 10m vs 20m Sentinel-2 band resolutions and 30m Landsat resolutions are preserved separately in `BandMetadata` (`cog-reader.ts`) and never misreported as uniform 10m.

---

## 3. Landsat Collection 2 Integration

* Queries `landsat-c2-l2` filtering strictly to `landsat-8` and `landsat-9` (excluding Landsat-7 Scan Line Corrector hardware failures).
* Uses Microsoft Planetary Computer public preview endpoint for true-color RGB visual composites so USGS S3 Requester-Pays `403 Forbidden` does not block public exploration.

---

## 4. Credential-Gated External Providers

* **Copernicus CDSE Direct Raster Downloads:** Catalog discovery is unauthenticated (`200 OK`); downloading raw `.SAFE` / S3 assets requires CDSE OAuth credentials.
* **Commercial VHR Vendors (`Airbus`, `Planet`, `Maxar`):** Require `AIRBUS_API_KEY`, `PLANET_API_KEY`, and `MAXAR_API_TOKEN` respectively (currently unset in `.env`).
* **Google Earth Engine (`/api/gee/*`):** Preserved fail-closed; returns `GEE_NOT_CONFIGURED` until service account credentials are mounted.
