# ORBINEX LandWatch — Beginner-Friendly User Guide

LandWatch lets anyone monitor land changes from space without needing remote-sensing, GIS, or AI background.

---

## Main Workspace Dashboard
When you sign in, the top overview bar shows everything at a glance:
- **Start New Monitoring:** Jumps straight to selecting a location.
- **Saved Areas:** Total active and archived monitored parcels.
- **Recent Analyses:** Count of runs plus the latest simple verdict (`PRELIMINARY` or `INCONCLUSIVE`).
- **Satellite Availability & Processing:** Live catalog readiness and active background status.
- **Where Data Is Saved:** Explicitly shows **`MongoDB Atlas Cloud`** when connected or **`Local Storage Only`** when MongoDB Atlas is offline.

---

## The 5-Step Guided Flow

### Step 1 — Choose an Area (*Selected Area*)
- Search by place name or latitude/longitude (for example, `13.2107, 77.6762`), draw on the map, or upload a GeoJSON boundary.
- Save the location with a clear name. Very tiny areas (such as `100 sq ft` backyard plots) are blocked automatically because public `10 m` Sentinel-2 pixels are larger than the plot.

### Step 2 — Select Images (*Before & After Dates*)
- Pick any two dates manually or click a recommended pair (**Last 12 Months**, **6-Month Pair**, or **Devanahalli Demo (8 yr)**).
- Click **Check Image Availability** to preview real cloud percentages and thumbnails for both passes before running analysis.

### Step 3 — What Do You Want to Monitor?
Choose from 7 plain-English categories:
1. **General environmental monitoring**
2. **Vegetation changes** *(optical Sentinel-2 only)*
3. **Water body changes**
4. **Urban expansion**
5. **Construction and buildings**
6. **Flood impact**
7. **Land-cover & soil clearing**

### Step 4 — Review Before Analysis
Check your **Selected Area**, **Date Pair**, **Monitoring Goal**, **Image Check**, and typical runtime (`~25–60s` when downloading live satellite imagery), then click **Start Analysis**. Duplicate active requests are automatically suppressed.

### Step 5 — View & Understand Results
- **Clear Verdict Badge:**
  - **`CONFIRMED`**: Reserved only for independently ground-truthed observations.
  - **`PRELIMINARY`**: Automated satellite evidence suggests a pattern worth checking visually.
  - **`INCONCLUSIVE`**: Time gaps, clouds, image alignment, or visible-band limits prevent a reliable conclusion.
- **6-Question Summary:** Answers *What changed?*, *Where?*, *Area affected?*, *Supporting evidence?*, *How reliable is it?* (with explicit reminder that reliability score is NOT ground-truth accuracy), and *Known limitations*.
- **Interactive Comparison:** Switch between **Swipe Compare**, **Side by Side**, and **Change Overlay** with adjustable opacity, plus **Download PDF Report** and **Audit JSON**.
- **Advanced Details:** Expandable drawer for technical Image Alignment (`RMSE px`), Observation History, and the 5-stage **PySpark `3.5.5` Local Lake Sync** indicator (`Waiting` -> `Submitted` -> `Processing` -> `Completed` -> `Failed`).
