# ORBINEX — Dhubri Satellite Intelligence Report Accuracy Audit & Fix Record

**Audited Artifact:** `submission/ORBINEX-Intelligence-Report-Dhubri_Riverine_Border-VERIFIED.pdf` (`424,612` bytes, `6` pages, `3` distinct embedded Image XObjects: Before, After, Spectral Heatmap)  
**Target AOI:** Dhubri Riverine Border (`lat: 26.02`, `lng: 89.98`, bbox `[89.880037, 25.930169, 90.079963, 26.109831]`, geodesic footprint `398.34 km²`)  
**Scenes Verified:** `S2A_45RYJ_20200310_0_L2A` (`2020-03-10`, cloud `1.3%`) vs. `S2A_45RYJ_20240309_0_L2A` (`2024-03-09`, cloud `0%`) — `1,460` days (`4.0` years), `0` months seasonal offset

---

## 1. Root-Cause Findings Resolved

1. **Hardcoded Fake Fallback Metrics & Canned Findings Removed:**
   - **Previous Defect:** Both [route.ts](file:///c:/Users/shash/Downloads/ORBINEX-feat-satellite-foundation/ORBINEX-feat-satellite-foundation/src/app/api/satellite/report/route.ts) (`|| 11.4`, `|| 94.2`, `|| 7.2`, `|| 1.1`, `|| -1.4`, `|| 5.6`) and [SatelliteComparePanel.tsx](file:///c:/Users/shash/Downloads/ORBINEX-feat-satellite-foundation/ORBINEX-feat-satellite-foundation/src/components/geointel/SatelliteComparePanel.tsx) silently injected fabricated change statistics, fake cloud cover (`4.2%` / `6.9%`), and canned construction findings whenever `analysisReport` was missing or a real metric equaled `0`.
   - **Resolution:** Removed all fabricated numeric fallbacks (`finiteNumberOrNull` preserves legitimate zeros), wired server-side automatic execution of [analyzer.py](file:///c:/Users/shash/Downloads/ORBINEX-feat-satellite-foundation/ORBINEX-feat-satellite-foundation/src/lib/satellite/analyzer.py) inside `POST /api/satellite/report` when before/after imagery exists without pre-computed metrics, and explicitly rendered `"Unavailable"` / warning status when imagery overlap is `< 25%` or differencing cannot run.
2. **Broken Image & Heatmap Path Resolution Fixed:**
   - **Previous Defect:** In [report_generator.py](file:///c:/Users/shash/Downloads/ORBINEX-feat-satellite-foundation/ORBINEX-feat-satellite-foundation/src/lib/satellite/report_generator.py), line `target_url = path_or_url` overwrote `target_url = raw_url`, hardcoded `http://127.0.0.1:3000`, and `SatelliteComparePanel.tsx` sent unprocessed STAC thumbnail/S3 URLs rather than cropped `/api/satellite/process` URLs paired with `viewerAoiBbox` and `calculateGeodesicArea`.
   - **Resolution:** Added server-side image resolution via `resolveSatelliteInputToPath` in `route.ts`, fixed the `resolve_image` overwrite bug in `report_generator.py` (`os.environ.get("PORT", "3000")`), and updated `SatelliteComparePanel.tsx` (`handleRunAnalysis` and `handleGeneratePdfReport`) to pass cropped `viewerAoiBbox` images and WGS-84 geodesic area (`calculateGeodesicArea`).
3. **Spectral Index Labeling & ReportLab LaTeX Bug Fixed:**
   - **Previous Defect:** `report_generator.py` printed raw `$RVI$` and `$NDWI$` LaTeX tokens (unrendered in ReportLab `Paragraph`), mislabeled visible RGB proxies `(G-R)/(G+R)` and `(G-B)/(G+B)` as NIR/SWIR `RVI`/`NDWI`, and attributed `(R+G+B)/3` brightness directly to "urban sprawling / built-up expansion".
   - **Resolution:** Renamed indices accurately to **Visible Green-Red Ratio (`VGRR`)**, **Visible Green-Blue Ratio (`VGBR`)**, and **Mean Visible Brightness (`Bri`)** with explicit threshold rules and disclosure that Sentinel-2 NIR (`B8`) and SWIR (`B11/B12`) bands are **not** used on RGB preview composites (critical in riverine alluvial plains like Dhubri where exposed sandbars shift brightness without construction).
4. **Pixel Accounting & Gross-vs-Net Reconciliation Added:**
   - **Previous Defect:** No pixel counts, canvas dimensions, valid-pixel ratios, or explanation of multi-label category overlap vs. union total change were reported.
   - **Resolution:** Extended `analyzer.py` and `report_generator.py` Page 5 to output exact `canvas_width × canvas_height`, `total_valid_pixels`, `effective_pixel_area_km2`, per-category valid pixels (`+43,960` water gain / `-13,309` water loss vs. `+30,651` net shift), and union (`255,365` px = `75.96%`) vs. non-exclusive gross category sum (`350,171` pixel-labels = `104.16%`, `94,806` multi-label overlap pixels).
5. **Honest Quality Score, Platform Provenance & Full 64-Hex SHA-256 Digest:**
   - **Previous Defect:** Page 1/6 labeled heuristic `confidence_pct` (`92%` / `94.2%`) as `"Level-2A Verified"`, falsely claimed `Sentinel-1` and `GDAL/Rasterio pipeline`, and used a truncated 16-hex non-cryptographic `abs(hash(str(config)))`.
   - **Resolution:** Page 1/5/6 now clearly explain `confidence_pct` as a coverage/phenology heuristic (`78%` for `>= 50%` changed footprint, NOT ground-truth classification accuracy), report only `Sentinel-2` and `ORBINEX Python Engine (NumPy + Pillow; ReportLab PDF)`, and emit a full 64-character SHA-256 digest (`99c17e12e8447ee9e27df38020b2817992512011649facc9db08c5d17975056d`) with explicit canonical payload scope.

---

## 2. Reconciled Live Metrics for Dhubri Riverine Border

| Metric / Field | Verified Output (`S2A_45RYJ_20200310_0_L2A` → `S2A_45RYJ_20240309_0_L2A`) |
| --- | --- |
| **Geodesic Footprint (`eff_bbox`)** | `398.34 km²` (`[89.880037, 25.930169, 90.079963, 26.109831]`) |
| **Canvas / Valid Overlapping Pixels** | `640 × 575` (`368,000` canvas px; `336,173` valid px = `91.35%`; `0.001185 km²/px`) |
| **Vegetation Proxy Decrease (`VGRR`)** | `92,511 px` (`27.52%` valid, `109.62 km²`) |
| **Vegetation Proxy Increase (`VGRR`)** | `86,056 px` (`+25.60%` valid, `101.98 km²`) |
| **Water Proxy Gross Gain / Loss (`VGBR`)** | `+43,960 px` (`+13.08%`, `52.10 km²`) / `-13,309 px` (`-3.96%`, `15.77 km²`) |
| **Water Proxy Net Shift (`VGBR`)** | `+9.12%` (`+36.33 km²`) |
| **Brightness / Bare-Surface Shift (`Bri`)** | `114,335 px` (`+34.01%`, `135.48 km²`) |
| **Union Changed Footprint** | `255,365 unique px` (`75.96%` valid, `302.58 km²`) |
| **Gross Category Sum / Multi-Label Overlap** | `350,171` pixel-labels (`104.16%`); `94,806` overlapping pixels reconciled |
| **Heuristic Coverage/Phenology Score** | `78%` (`>= 50%` change threshold heuristic; not field accuracy) |
| **PDF Output & Integrity** | `424,612 bytes`, `6 pages`, `3 embedded images`, SHA-256 `99c17e12e8447ee9e27df38020b2817992512011649facc9db08c5d17975056d` |
