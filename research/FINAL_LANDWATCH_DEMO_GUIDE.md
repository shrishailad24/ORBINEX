# ORBINEX — Final Live LandWatch & Faculty Demo Guide

**Target URL:** **`http://localhost:3000`**  
**Demo Account (already pre-created in local store from verification):** `demo_faculty@orbinex.test` / `DemoPassword2026!` *(or register fresh cleanly in Step 1)*  
**Pre-Verified Devanahalli Parcel:** `"Devanahalli Case Study"` (`lat: 13.2107`, `lng: 77.6762`, `61.97 acres`)

---

## Exact Live Demonstration Sequence (5–7 Minutes)

1. **Open the ORBINEX Platform Dashboard (`http://localhost:3000`)**
   - Show the live geospatial workspace map and open **Satellite Intelligence Engine** on the right panel.
   - Mention briefly that ORBINEX preserves our existing multi-layer intelligence dashboard while integrating LandWatch and GeoShiftNet.
2. **Launch `LANDWATCH`**
   - Click the amber **`LANDWATCH`** button in the Satellite Intelligence Engine header.
   - Sign in with `demo_faculty@orbinex.test` (`DemoPassword2026!`), or create a fresh analyst account.
   - **Point out database transparency:** Look at the top-right status badge — if Atlas is connected it displays **`MongoDB Atlas: orbinex_dev`**; when Atlas network access is blocked it honestly displays **`Atlas Offline (Local Store)`** rather than faking cloud persistence.
3. **Demonstrate the 5-Step LandWatch Flow on `"Devanahalli Case Study"`**
   - **Step 1 — Choose Location:** Show coordinates `13.2107, 77.6762` (or `500 m` / `~250,787 m²` Devanahalli parcel). Note how micro-plots (`100 sq ft`) are blocked by our `10 m` Sentinel-2 suitability gate (`IMAGE_UNSUITABLE`).
   - **Step 2 — Select Two Satellite Dates:** Select **`2018-01-14`** (Before) and **`2026-01-17`** (After) -> click **`Check Image Availability`** -> shows live Copernicus/Element84 STAC availability (`Available`, cloud cover disclosure).
   - **Step 3 — Choose What to Monitor:** Show selectable goals (`All supported changes`, `Urban & structure expansion`, `Vegetation change`, `Water & flood-related changes`, etc.) and explain Optical vs Radar (`SAR`) separation (no fake NDVI on Sentinel-1 radar).
   - **Step 4 — Run Land Analysis:** Click to trigger or show the completed Devanahalli check (note duplicate-job suppression and asynchronous background status tracking).
   - **Step 5 — View & Explain Results (Most Important):**
     - Toggle **`Swipe Compare`**, **`Side by Side`**, and **`Change Overlay`** (adjust the **`Overlay Opacity`** slider cleanly).
     - **Explain the `INCONCLUSIVE` Badge Honestly:** Read why an 8-year (`2018 -> 2026`) visible-RGB comparison shows wide surface reflectance differences (`10%` confidence / `±90%` uncertainty) and is intentionally marked **`INCONCLUSIVE`** instead of claiming fake certainty.
     - Click **`Download PDF Report`** (shows downloadable `ORBINEX-LandWatch-Report-*.pdf`) and **`Audit JSON`**.
     - Expand **`Technical Details, Spark Provenance & Observation History`** to show co-registration `GOOD` (`100%` overlap) and `Spark Regional Lake Sync: SUBMITTED` (explaining honestly that it triggers a detached regional Parquet ingestion job).
4. **Conclude with Experimental AI Domain-Shift Results**
   - *"Ma'am, LandWatch is our operational screening workflow. Separately, our experimental research model **GeoShiftNet V2.1** achieved **76.09% Overall Accuracy** (`59.02% Macro-F1`) on the Bengaluru in-domain Sentinel-2 6-band test split, and **36.35% Overall Accuracy** (`23.14% Macro-F1`) on the Dhubri out-of-domain test split — clearly illustrating the geographic domain-shift challenge our project investigates."*
