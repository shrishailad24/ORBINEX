# ORBINEX — Live Presentation & Demo Checklist

**Target:** Clean, confident 10-minute live demonstration + Q&A backup  
**Prepared:** 2026-12-06

---

## 1. Pre-Demo Verification (30 Minutes Before Presentation)
- [ ] Verify dev server is running cleanly: open `http://localhost:3000` (and confirm `http://localhost:3000/api/health` returns `200`).
- [ ] Have these 4 key files already open in tabs / viewer windows for instant switching (no live hunting!):
  1. **Corrected V2 PDF:** `D:\orbinex-render-deploy\reports\DHUBRI_INTELLIGENCE_REPORT_V2.pdf`
  2. **Multi-Sensor Comparison Figure:** `D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\dhubri_v2_audit\dhubri_v2_scientific_panel.png`
  3. **Independent SAR RTC Figure:** `D:\orbinex-render-deploy\.cache\geoshiftnet\lake\experiments\dhubri_v2_audit\dhubri_s1_rtc_panel.png`
  4. **Executive Presentation Summary:** `D:\orbinex-render-deploy\presentation\ORBINEX_PRESENTATION_SUMMARY.md`

---

## 2. Live Web App Walkthrough Script (`http://localhost:3000`)
1. **Show ORBINEX Globe & AOI Controls (1 min):**
   - Select **Dhubri Riverine & Border (`dhubri-assam`)** preset.
   - Point out exact WGS84 geodesic area display (`99.59 km² WGS84`) and explain how V2 eliminated the `:.2f` BBox truncation bug (`88.72 km²` -> `99.59 km²`).
2. **Run Historical Discovery & Show Provenance Separation (2 min):**
   - Point out `Sentinel-2 L2A` optical discovery vs `Sentinel-1` SAR discovery.
   - Highlight the new **Modality & Provenance Pill** in the Analysis panel (`EXPERIMENTAL · RGB PROXY` vs `VERIFIED · S2 L2A` vs `UNVERIFIED · SAR GRD`), proving the UI never hides proxy limitations or fakes 95% confidence.
3. **Present the Corrected V2 Scientific Audit & Dual-Sensor Evidence (3 min):**
   - Switch to `dhubri_v2_scientific_panel.png`: walk through **2020-02-14 vs 2024-02-10** `10 m` True Color, calibrated `ΔNDVI` (`+19.35 km²` char greening), and calibrated `ΔMNDWI` (`+5.03 km²` channel scour / `-16.11 km²` silting bar emergence).
   - Switch to `dhubri_s1_rtc_panel.png`: show how same-orbit **Sentinel-1A C-Band SAR RTC** (`γ0 dB`) independently confirms the exact same braided channel shift (`-5.84 km²` specular water, `+22.83 km²` rough sandbar gain) unaffected by 2020 haze!
   - Briefly mention the `earthsearch:boa_offset_applied` engineering discovery (catching double-subtraction of `-1000` DN).
4. **Show Corrected 6-Page PDF (`DHUBRI_INTELLIGENCE_REPORT_V2.pdf`) & Honest GeoShiftNet Benchmarks (2 min):**
   - Scroll Page 1 (`6`-dp BBox, modality badge), Page 4 (S2 Change Heatmap + S1 SAR RTC Cross-Check), Page 5 (`NDVI/MNDWI/NDBI` table, zero `VGRR/VGBR` contamination), Page 6 (`0.2358 ± 0.0055` GeoShiftNet V2.1 OOD F1 disclosure & SHA-256 digest).

---

## 3. Offline Fallback Plan (If Venue Wi-Fi Drops)
- Keep `DHUBRI_INTELLIGENCE_REPORT_V2.pdf`, `dhubri_v2_scientific_panel.png`, `dhubri_s1_rtc_panel.png`, and `dhubri_provenance_manifest_v2.json` open locally — all raster products, charts, and SHA-256 verified outputs are cached locally on disk (`D:\orbinex-render-deploy\`).
- `http://localhost:3000` runs locally from `D:\orbinex-render-deploy`; local health, UI panels, and Phase 18 / V2 dashboard routes work without external internet.
