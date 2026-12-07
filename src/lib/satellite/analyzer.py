"""
ORBINEX — Automated Satellite Multi-Temporal Change Analyzer
Analyzes two georeferenced satellite scenes (BEFORE and AFTER) over the same AOI:
- Computes visible-band RGB spectral proxy indicators (Visible Green-Red Ratio for vegetation vigor,
  Visible Green-Blue Ratio for surface water/moisture, and Mean Visible Brightness for bare-soil/built-up disturbance)
- Note: These are visible RGB proxies derived from rendered optical composites, NOT calibrated NIR/SWIR Sentinel-2 NDVI/NDWI.
- Generates a change classification mask, pixel-level accounting, and spatial delta heatmap PNG
- Calculates real area change statistics in km² and percentage of valid overlapping pixels
- Distinguishes physical spectral changes from heuristic coverage/quality scoring
"""

import sys
import os
import json
import argparse
import urllib.request
import numpy as np
from PIL import Image

def download_or_load(path_or_url, temp_dir):
    if path_or_url.startswith("http://") or path_or_url.startswith("https://"):
        fname = f"asset_{abs(hash(path_or_url))}.tmp"
        dest = os.path.join(temp_dir, fname)
        if not os.path.exists(dest):
            headers = {'User-Agent': 'ORBINEX-Satellite-Analyzer/1.0'}
            req = urllib.request.Request(path_or_url, headers=headers)
            with urllib.request.urlopen(req, timeout=30) as resp, open(dest, 'wb') as f:
                f.write(resp.read())
        return dest
    return path_or_url

def analyze_changes(before_img, after_img, total_area_km2=100.0, before_date=None, after_date=None, sensor_family="OPTICAL"):
    # Ensure matching dimensions
    w = min(before_img.width, after_img.width)
    h = min(before_img.height, after_img.height)
    if w < 32 or h < 32:
        w = max(32, w)
        h = max(32, h)
        
    b_resized = before_img.resize((w, h), Image.Resampling.LANCZOS)
    a_resized = after_img.resize((w, h), Image.Resampling.LANCZOS)
    
    b_arr = np.array(b_resized, dtype=np.float32)
    a_arr = np.array(a_resized, dtype=np.float32)
    
    # Extract R, G, B channels and Alpha if present
    if b_arr.ndim == 2:
        b_r = b_g = b_b = b_arr
        b_alpha = np.full((h, w), 255.0, dtype=np.float32)
    elif b_arr.shape[2] >= 4:
        b_r, b_g, b_b, b_alpha = b_arr[:, :, 0], b_arr[:, :, 1], b_arr[:, :, 2], b_arr[:, :, 3]
    else:
        b_r, b_g, b_b = b_arr[:, :, 0], b_arr[:, :, 1], b_arr[:, :, 2]
        b_alpha = np.full((h, w), 255.0, dtype=np.float32)
        
    if a_arr.ndim == 2:
        a_r = a_g = a_b = a_arr
        a_alpha = np.full((h, w), 255.0, dtype=np.float32)
    elif a_arr.shape[2] >= 4:
        a_r, a_g, a_b, a_alpha = a_arr[:, :, 0], a_arr[:, :, 1], a_arr[:, :, 2], a_arr[:, :, 3]
    else:
        a_r, a_g, a_b = a_arr[:, :, 0], a_arr[:, :, 1], a_arr[:, :, 2]
        a_alpha = np.full((h, w), 255.0, dtype=np.float32)
        
    # Mask valid (non-black, non-saturated, non-transparent nodata) pixels
    b_valid = (b_alpha > 20) & ((b_r + b_g + b_b) > 15) & ((b_r + b_g + b_b) < 755)
    a_valid = (a_alpha > 20) & ((a_r + a_g + a_b) > 15) & ((a_r + a_g + a_b) < 755)
    valid_mask = b_valid & a_valid

    total_valid_pixels = int(np.sum(valid_mask))
    total_area_pixels = w * h
    valid_overlap_pct = round((float(total_valid_pixels) / float(total_area_pixels)) * 100.0, 2)

    # Check for insufficient valid pixel coverage (e.g. swath boundary or nodata void)
    if valid_overlap_pct < 25.0:
        return {
            "status": "warning",
            "metrics_available": False,
            "aoi_area_km2": round(total_area_km2, 2),
            "valid_overlap_pct": valid_overlap_pct,
            "total_change_pct": 0.0,
            "changed_area_km2": 0.0,
            "metrics": {
                "vegetation_loss_pct": 0.0,
                "vegetation_loss_km2": 0.0,
                "vegetation_gain_pct": 0.0,
                "vegetation_gain_km2": 0.0,
                "water_shift_pct": 0.0,
                "water_shift_km2": 0.0,
                "water_gain_pct": 0.0,
                "water_gain_km2": 0.0,
                "water_loss_pct": 0.0,
                "water_loss_km2": 0.0,
                "builtup_disturbance_pct": 0.0,
                "builtup_disturbance_km2": 0.0
            },
            "pixel_accounting": {
                "canvas_width": int(w),
                "canvas_height": int(h),
                "total_canvas_pixels": int(total_area_pixels),
                "total_valid_pixels": int(total_valid_pixels),
                "valid_overlap_pct": valid_overlap_pct,
                "union_changed_pixels": 0,
                "gross_category_sum_pixels": 0,
                "multi_label_overlap_pixels": 0,
            },
            "summary": f"Insufficient overlapping surface imagery ({valid_overlap_pct}% valid pixels). Observation passes intersect satellite swath boundary or cloud/nodata void.",
            "findings": [
                f"Valid surface pixel overlap is only {valid_overlap_pct}% of the requested AOI.",
                "Acquisitions contain large unobserved swath margins (nodata). Comparison requires overlapping cloud-free coverage."
            ],
            "confidence_pct": 0,
            "quality_note": "Heuristic coverage/quality score set to 0 because valid overlapping pixels fell below the 25% minimum threshold.",
            "limitations": "Analysis aborted due to insufficient valid observation overlap across satellite passes."
        }, Image.fromarray(np.zeros((h, w, 4), dtype=np.uint8), mode='RGBA')

    is_sar = str(sensor_family or "OPTICAL").strip().upper() == "SAR"

    if is_sar:
        # Strict Sentinel-1 SAR separation: NEVER apply optical green/red/blue proxies to radar amplitude!
        b_gray = (b_r + b_g + b_b) / 3.0
        a_gray = (a_r + a_g + a_b) / 3.0
        d_amp = a_gray - b_gray

        # SAR structural backscatter gain vs specular water/smoothing decrease
        urban_expansion_mask = valid_mask & (d_amp > 24.0)
        water_gain_mask = valid_mask & (d_amp < -24.0)
        water_loss_mask = np.zeros_like(valid_mask)
        veg_loss_mask = np.zeros_like(valid_mask)
        veg_gain_mask = np.zeros_like(valid_mask)
    else:
        # 1. Vegetation Index Proxy: (G - R) / (G + R + eps)
        eps = 1e-4
        b_veg = (b_g - b_r) / (b_g + b_r + eps)
        a_veg = (a_g - a_r) / (a_g + a_r + eps)
        d_veg = a_veg - b_veg

        # 2. Water / Moisture Index Proxy: (G - B) / (G + B + eps)
        b_wat = (b_g - b_b) / (b_g + b_b + eps)
        a_wat = (a_g - a_b) / (a_g + a_b + eps)
        d_wat = a_wat - b_wat

        # 3. Brightness / Built-up ground disturbance: (R + G + B) / 3
        b_bri = (b_r + b_g + b_b) / 3.0
        a_bri = (a_r + a_g + a_b) / 3.0
        d_bri = a_bri - b_bri

        # Significant change thresholds
        veg_loss_mask = valid_mask & ((d_veg < -0.06) | ((d_veg < -0.03) & (d_bri > 12)))
        veg_gain_mask = valid_mask & (d_veg > 0.07)
        water_gain_mask = valid_mask & (d_wat > 0.12) & (a_bri < 130)
        water_loss_mask = valid_mask & (d_wat < -0.12) & (b_bri < 130)
        urban_expansion_mask = valid_mask & ((d_bri > 18) | (np.abs(d_bri) > 28)) & ~veg_loss_mask

    # Calculate pixel counts and percentages
    veg_loss_count = int(np.sum(veg_loss_mask))
    veg_gain_count = int(np.sum(veg_gain_mask))
    water_gain_count = int(np.sum(water_gain_mask))
    water_loss_count = int(np.sum(water_loss_mask))
    urban_count = int(np.sum(urban_expansion_mask))

    veg_loss_pct = round((veg_loss_count / total_valid_pixels) * 100, 2)
    veg_gain_pct = round((veg_gain_count / total_valid_pixels) * 100, 2)
    water_gain_pct = round((water_gain_count / total_valid_pixels) * 100, 2)
    water_loss_pct = round((water_loss_count / total_valid_pixels) * 100, 2)
    water_change_pct = round(((water_gain_count - water_loss_count) / total_valid_pixels) * 100, 2)
    urban_pct = round((urban_count / total_valid_pixels) * 100, 2)

    union_changed_mask = veg_loss_mask | veg_gain_mask | water_gain_mask | water_loss_mask | urban_expansion_mask
    total_changed_pixels = int(np.sum(union_changed_mask))
    gross_category_sum_pixels = veg_loss_count + veg_gain_count + water_gain_count + water_loss_count + urban_count
    multi_label_overlap_pixels = int(gross_category_sum_pixels - total_changed_pixels)
    gross_changed_pct = round((float(gross_category_sum_pixels) / total_valid_pixels) * 100, 2)
    total_change_pct = round(min(100.0, (float(total_changed_pixels) / total_valid_pixels) * 100), 2)
    changed_area_km2 = round((total_change_pct / 100.0) * total_area_km2, 2)
    effective_pixel_area_km2 = round(total_area_km2 / float(total_valid_pixels), 6)

    # Check for identical passes or zero inter-temporal variance
    mean_abs_diff = float(np.mean(np.abs(a_arr[valid_mask] - b_arr[valid_mask]))) if total_valid_pixels > 0 else 0.0
    is_identical_pass = mean_abs_diff < 0.8 or total_changed_pixels == 0

    # Temporal context parsing
    temporal_gap_days = None
    seasonal_offset_months = None
    temporal_notes = []
    if before_date and after_date:
        try:
            import datetime
            b_dt = datetime.datetime.fromisoformat(before_date.split('T')[0])
            a_dt = datetime.datetime.fromisoformat(after_date.split('T')[0])
            temporal_gap_days = abs((a_dt - b_dt).days)
            b_m = b_dt.month
            a_m = a_dt.month
            seasonal_offset_months = min(abs(a_m - b_m), 12 - abs(a_m - b_m))
            
            if temporal_gap_days > 1095:
                years = round(temporal_gap_days / 365.25, 1)
                temporal_notes.append(f"Extended multi-year baseline ({years} years / {temporal_gap_days} days). Gradual ecological succession and long-term land use shifts may contribute to variance.")
            if seasonal_offset_months >= 3:
                temporal_notes.append(f"Seasonal phenological divergence ({seasonal_offset_months} months offset: Month {b_m} vs Month {a_m}). Vegetative changes may reflect cyclical monsoon/dry season flushes rather than permanent clearance.")
        except Exception:
            pass

    # Generate Heatmap RGBA Image
    gray_base = np.dot(a_arr[...,:3], [0.2989, 0.5870, 0.1140]).astype(np.uint8)
    heatmap_rgba = np.zeros((h, w, 4), dtype=np.uint8)
    heatmap_rgba[:, :, 0] = gray_base // 2
    heatmap_rgba[:, :, 1] = gray_base // 2
    heatmap_rgba[:, :, 2] = gray_base // 2
    heatmap_rgba[:, :, 3] = np.where(valid_mask, 200, 0).astype(np.uint8)

    # Color highlights:
    heatmap_rgba[veg_loss_mask] = [239, 68, 68, 240]
    heatmap_rgba[veg_gain_mask] = [34, 197, 94, 240]
    heatmap_rgba[water_gain_mask] = [6, 182, 212, 240]
    heatmap_rgba[urban_expansion_mask] = [245, 158, 11, 240]

    heatmap_img = Image.fromarray(heatmap_rgba, mode='RGBA')

    # Extract georeferenceable normalized bounding boxes [x0, y0, x1, y1] from genuine changed grid cells
    candidate_change_boxes = []
    if not is_identical_pass and total_valid_pixels > 0:
        gx, gy = 8, 8
        cw = max(1, w // gx)
        ch = max(1, h // gy)
        for ry in range(gy):
            y_start = ry * ch
            y_end = h if ry == gy - 1 else (ry + 1) * ch
            for rx in range(gx):
                x_start = rx * cw
                x_end = w if rx == gx - 1 else (rx + 1) * cw
                cell_valid = valid_mask[y_start:y_end, x_start:x_end]
                v_cnt = int(np.sum(cell_valid))
                if v_cnt < 10:
                    continue
                cell_chg = union_changed_mask[y_start:y_end, x_start:x_end]
                chg_ratio = float(np.sum(cell_chg)) / float(v_cnt)
                if chg_ratio >= 0.08:
                    urb_cnt = int(np.sum(urban_expansion_mask[y_start:y_end, x_start:x_end]))
                    veg_cnt = int(np.sum(veg_loss_mask[y_start:y_end, x_start:x_end]))
                    wat_cnt = int(np.sum(water_gain_mask[y_start:y_end, x_start:x_end]))
                    hint = (
                        "new_construction_like"
                        if urb_cnt >= max(veg_cnt, wat_cnt)
                        else ("vegetation_removal" if veg_cnt >= wat_cnt else "surface_disturbance")
                    )
                    candidate_change_boxes.append({
                        "x0": round(float(x_start) / float(w), 4),
                        "y0": round(float(y_start) / float(h), 4),
                        "x1": round(float(x_end) / float(w), 4),
                        "y1": round(float(y_end) / float(h), 4),
                        "changeDensity": round(chg_ratio, 4),
                        "categoryHint": hint,
                    })
        candidate_change_boxes.sort(key=lambda b: b["changeDensity"], reverse=True)
        candidate_change_boxes = candidate_change_boxes[:8]

    # Generate Findings Summary
    findings = []
    if is_identical_pass:
        findings.append("Both observation passes resolved to identical imagery or zero inter-temporal variance. Select distinct cloud-free target dates to measure surface change.")
        confidence_pct = 0
    else:
        if veg_loss_pct > 1.0:
            findings.append(f"Visible Green-Red proxy decrease (vegetation browning/clearing or sediment exposure) across {round(veg_loss_pct * total_area_km2 / 100, 2)} km² ({veg_loss_pct}% of valid pixels, {veg_loss_count:,} px)")
        if veg_gain_pct > 1.0:
            findings.append(f"Visible Green-Red proxy increase (vegetative greening/regrowth) across {round(veg_gain_pct * total_area_km2 / 100, 2)} km² ({veg_gain_pct}% of valid pixels, {veg_gain_count:,} px)")
        if abs(water_change_pct) > 0.8 or water_gain_pct > 0.8 or water_loss_pct > 0.8:
            shift_word = "net expansion" if water_change_pct > 0 else "net retreat"
            findings.append(
                f"Visible Green-Blue moisture/water proxy {shift_word} of {abs(water_change_pct)}% "
                f"({abs(round(water_change_pct * total_area_km2 / 100, 2))} km² net; "
                f"+{water_gain_pct}% gain [{water_gain_count:,} px] vs -{water_loss_pct}% loss [{water_loss_count:,} px])"
            )
        if urban_pct > 0.8:
            findings.append(
                f"High visible-brightness / bare-surface shift (sediment bars, excavation, built-up roofs, or solar glint) "
                f"detected across {round(urban_pct * total_area_km2 / 100, 2)} km² ({urban_pct}% of valid pixels, {urban_count:,} px)"
            )
            
        if not findings:
            findings.append("No major morphological disturbances detected between observation passes (stable surface envelope).")
        
        base_confidence = 92 if total_change_pct < 50 else 78
        if valid_overlap_pct < 80.0:
            base_confidence = int(base_confidence * (valid_overlap_pct / 100.0))
        if seasonal_offset_months and seasonal_offset_months >= 4:
            base_confidence = max(40, base_confidence - 15)
        confidence_pct = base_confidence

    if temporal_notes:
        findings.extend(temporal_notes)

    summary = "; ".join(findings[:2])
    quality_note = (
        "Heuristic Input Quality Score (0% on identical or <25% overlap passes; baseline 92 scaled for valid overlap <80% "
        "and penalized -15 pts when seasonal offset >=4 months). Represents input quality, NOT calibrated probabilities or ground-truth classification accuracy."
    )

    return {
        "status": "warning" if (is_identical_pass or valid_overlap_pct < 70) else "success",
        "metrics_available": True,
        "aoi_area_km2": round(total_area_km2, 2),
        "valid_overlap_pct": valid_overlap_pct,
        "temporal_gap_days": temporal_gap_days,
        "seasonal_offset_months": seasonal_offset_months,
        "total_change_pct": total_change_pct,
        "changed_area_km2": changed_area_km2,
        "candidate_change_boxes": candidate_change_boxes,
        "metrics": {
            "vegetation_loss_pct": veg_loss_pct,
            "vegetation_loss_km2": round(veg_loss_pct * total_area_km2 / 100, 2),
            "vegetation_gain_pct": veg_gain_pct,
            "vegetation_gain_km2": round(veg_gain_pct * total_area_km2 / 100, 2),
            "water_shift_pct": water_change_pct,
            "water_shift_km2": round(water_change_pct * total_area_km2 / 100, 2),
            "water_gain_pct": water_gain_pct,
            "water_gain_km2": round(water_gain_pct * total_area_km2 / 100, 2),
            "water_loss_pct": water_loss_pct,
            "water_loss_km2": round(water_loss_pct * total_area_km2 / 100, 2),
            "builtup_disturbance_pct": urban_pct,
            "builtup_disturbance_km2": round(urban_pct * total_area_km2 / 100, 2)
        },
        "pixel_accounting": {
            "canvas_width": int(w),
            "canvas_height": int(h),
            "total_canvas_pixels": int(total_area_pixels),
            "total_valid_pixels": int(total_valid_pixels),
            "valid_overlap_pct": valid_overlap_pct,
            "effective_pixel_area_km2": effective_pixel_area_km2,
            "union_changed_pixels": total_changed_pixels,
            "union_changed_pct": total_change_pct,
            "gross_category_sum_pixels": int(gross_category_sum_pixels),
            "gross_category_sum_pct": gross_changed_pct,
            "multi_label_overlap_pixels": multi_label_overlap_pixels,
            "categories": {
                "vegetation_loss": {
                    "pixel_count": veg_loss_count,
                    "pct_of_valid": veg_loss_pct,
                    "area_km2": round(veg_loss_pct * total_area_km2 / 100, 2),
                    "rule": "d_VGRR < -0.06 OR (d_VGRR < -0.03 AND d_Bri > 12)",
                },
                "vegetation_gain": {
                    "pixel_count": veg_gain_count,
                    "pct_of_valid": veg_gain_pct,
                    "area_km2": round(veg_gain_pct * total_area_km2 / 100, 2),
                    "rule": "d_VGRR > 0.07",
                },
                "water_gain": {
                    "pixel_count": water_gain_count,
                    "pct_of_valid": water_gain_pct,
                    "area_km2": round(water_gain_pct * total_area_km2 / 100, 2),
                    "rule": "d_VGBR > 0.12 AND a_Bri < 130",
                },
                "water_loss": {
                    "pixel_count": water_loss_count,
                    "pct_of_valid": water_loss_pct,
                    "area_km2": round(water_loss_pct * total_area_km2 / 100, 2),
                    "rule": "d_VGBR < -0.12 AND b_Bri < 130",
                },
                "brightness_disturbance": {
                    "pixel_count": urban_count,
                    "pct_of_valid": urban_pct,
                    "area_km2": round(urban_pct * total_area_km2 / 100, 2),
                    "rule": "(d_Bri > 18 OR |d_Bri| > 28) AND NOT vegetation_loss",
                },
            },
        },
        "gross_vs_net": {
            "union_changed_pct": total_change_pct,
            "union_changed_km2": changed_area_km2,
            "gross_category_sum_pct": gross_changed_pct,
            "water_gain_pct": water_gain_pct,
            "water_loss_pct": water_loss_pct,
            "net_water_shift_pct": water_change_pct,
            "overlap_reconciliation": (
                f"Union change mask covers {total_changed_pixels:,} unique valid pixels ({total_change_pct}%). "
                f"Individual non-exclusive category masks sum to {gross_category_sum_pixels:,} pixel-labels ({gross_changed_pct}%), "
                f"with {multi_label_overlap_pixels:,} pixels satisfying multiple spectral proxy rules (e.g. brightness shift overlapping water or greening)."
            ),
        },
        "methodology": {
            "mode": (
                "Sentinel-1 SAR Backscatter Amplitude Shift (Optical Indices Disabled)"
                if is_sar
                else "Visible RGB Multi-Temporal Proxy Analysis (Preview/Composite Raster)"
            ),
            "sensor_family": "SAR" if is_sar else "OPTICAL",
            "nir_swir_bands_used": False,
            "indices": (
                {
                    "sar_amplitude_increase": "Amplitude delta > +24 DN (potential new rough surface / double-bounce structure)",
                    "sar_specular_decrease": "Amplitude delta < -24 DN (potential specular surface / standing water)",
                }
                if is_sar
                else {
                    "vegetation_proxy": "Visible Green-Red Ratio (VGRR) = (G - R) / (G + R + 1e-4)",
                    "water_proxy": "Visible Green-Blue Ratio (VGBR) = (G - B) / (G + B + 1e-4)",
                    "brightness_proxy": "Mean Visible Brightness (Bri) = (R + G + B) / 3",
                }
            ),
        },
        "summary": summary,
        "findings": findings,
        "confidence_pct": confidence_pct,
        "quality_note": quality_note,
        "limitations": (
            "Computed from Sentinel-1 SAR amplitude renders; radar speckle, incidence angle, and soil moisture affect backscatter. No optical NDVI/NDWI was computed."
            if is_sar
            else "Computed from 3-band/RGBA visible optical composites using RGB ratios (VGRR/VGBR/Brightness), NOT NIR/SWIR multispectral bands (B8/B11/B12). "
            "Bright alluvial sandbars, turbidity, glint, and construction share overlapping visible reflectance signatures; field validation or full-band COG analysis is required for causal attribution."
        ),
    }, heatmap_img

def main():
    parser = argparse.ArgumentParser(description="ORBINEX Satellite Multi-Temporal Change Analyzer")
    parser.add_argument("--before", required=True, help="Before observation image path or URL")
    parser.add_argument("--after", required=True, help="After observation image path or URL")
    parser.add_argument("--output-json", required=True, help="Output JSON path for analysis metrics")
    parser.add_argument("--output-heatmap", required=False, help="Output PNG path for change heatmap")
    parser.add_argument("--area-km2", type=float, default=100.0, help="Total AOI area in km²")
    parser.add_argument("--before-date", required=False, help="Before observation acquisition date")
    parser.add_argument("--after-date", required=False, help="After observation acquisition date")
    parser.add_argument("--sensor-family", default="OPTICAL", help="Sensor family (OPTICAL or SAR)")
    args = parser.parse_args()

    temp_dir = os.path.join(os.path.dirname(os.path.abspath(args.output_json)), ".tmp_analysis")
    os.makedirs(temp_dir, exist_ok=True)

    try:
        b_path = download_or_load(args.before, temp_dir)
        a_path = download_or_load(args.after, temp_dir)

        with Image.open(b_path) as b_raw, Image.open(a_path) as a_raw:
            # Preserve RGBA if present, otherwise RGB
            b_img = b_raw.convert('RGBA') if b_raw.mode in ('RGBA', 'LA') else b_raw.convert('RGB')
            a_img = a_raw.convert('RGBA') if a_raw.mode in ('RGBA', 'LA') else a_raw.convert('RGB')
            report, heatmap = analyze_changes(b_img, a_img, args.area_km2, args.before_date, args.after_date, args.sensor_family)

            with open(args.output_json, 'w', encoding='utf-8') as f:
                json.dump(report, f, indent=2)

            if args.output_heatmap:
                os.makedirs(os.path.dirname(os.path.abspath(args.output_heatmap)), exist_ok=True)
                heatmap.save(args.output_heatmap, format='PNG')
                report["heatmap_path"] = args.output_heatmap

        print(json.dumps(report))
    finally:
        pass

if __name__ == "__main__":
    main()
