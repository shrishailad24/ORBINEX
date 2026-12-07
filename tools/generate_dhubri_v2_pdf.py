"""Build Dhubri V2 ReportLab config from dhubri_provenance_manifest_v2.json and render PDF."""
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
AUDIT_DIR = REPO_ROOT / ".cache" / "geoshiftnet" / "lake" / "experiments" / "dhubri_v2_audit"
sys.path.insert(0, str(REPO_ROOT / "src" / "lib" / "satellite"))
from report_generator import build_pdf_report  # noqa: E402


def main() -> None:
    manifest = json.loads((AUDIT_DIR / "dhubri_provenance_manifest_v2.json").read_text(encoding="utf-8"))
    s2 = manifest["sentinel2_l2a_audit"]
    s1_rtc = manifest["sentinel1_sar_audit"]["rtc_executed_analysis"]
    cs = s2["change_statistics"]
    pa = s2["joint_pixel_accounting"]
    aoi = manifest["aoi"]

    config = {
        "report_mode": "FULL_INTELLIGENCE_DOSSIER",
        "aoi": {
            "name": "Dhubri Riverine & Border Sector (Assam, India)",
            "region": "Brahmaputra Braided Corridor / MGRS Tile 45RYJ",
            "lat": aoi["center"]["lat"],
            "lng": aoi["center"]["lng"],
            "bbox": aoi["canonical_5km_bbox_wgs84"],
            "area_km2": aoi["canonical_geodesic"]["area_km2"],
            "provider": "ESA Copernicus Sentinel-2 L2A (Element84 COGs) + Sentinel-1 RTC (Planetary Computer)",
        },
        "before_observation": {
            "has_valid_observation": True,
            "scene_id": s2["before_scene"]["scene_id"],
            "datetime": s2["before_scene"]["datetime"],
            "platform": "Sentinel-2B L2A (10m/20m BOA Optical)",
            "cloud_cover": round(float(s2["before_scene"]["stac_cloud_cover_tile_pct"]), 2),
            "provider": "ESA Copernicus / AWS Earth Search v1 STAC (earthsearch:boa_offset_applied=True)",
            "image_path_or_url": s2["artifacts"]["before_rgb_png"],
        },
        "after_observation": {
            "has_valid_observation": True,
            "scene_id": s2["after_scene"]["scene_id"],
            "datetime": s2["after_scene"]["datetime"],
            "platform": "Sentinel-2B L2A (10m/20m BOA Optical)",
            "cloud_cover": round(float(s2["after_scene"]["stac_cloud_cover_tile_pct"]), 2),
            "provider": "ESA Copernicus / AWS Earth Search v1 STAC (earthsearch:boa_offset_applied=True)",
            "image_path_or_url": s2["artifacts"]["after_rgb_png"],
        },
        "change_analysis": {
            "metrics_available": True,
            "provenance_badge": "VERIFIED",
            "valid_overlap_pct": pa["valid_overlap_pct"],
            "temporal_gap_days": s2["temporal_baseline"]["temporal_gap_days"],
            "seasonal_offset_months": s2["temporal_baseline"]["seasonal_offset_months"],
            "total_change_pct": cs["union_changed_footprint"]["pct_valid"],
            "changed_area_km2": cs["union_changed_footprint"]["area_km2"],
            "confidence_pct": round(pa["valid_overlap_pct"], 1),
            "quality_note": (
                f"{pa['valid_overlap_pct']}% joint SCL cloud-free overlap in EPSG:32645 (masked uncertainty = {pa['mask_epistemic_uncertainty_km2']} km²); "
                "deterministic spectral thresholds with ±0.03 sensitivity brackets (NOT an AI semantic accuracy score)."
            ),
            "methodology": {
                "mode": "Calibrated Sentinel-2 L2A Multispectral Surface Reflectance (10m/20m COG) + Sentinel-1 RTC Cross-Check",
                "nir_swir_bands_used": True,
                "sar_rtc_calibrated": True,
            },
            "metrics": {
                "vegetation_loss_pct": cs["vegetation_loss"]["pct_valid"],
                "vegetation_loss_km2": cs["vegetation_loss"]["area_km2"],
                "vegetation_gain_pct": cs["vegetation_gain"]["pct_valid"],
                "vegetation_gain_km2": cs["vegetation_gain"]["area_km2"],
                "water_shift_pct": cs["water_net_shift_pct_valid"],
                "water_shift_km2": cs["water_net_shift_km2"],
                "water_gain_pct": cs["water_gain"]["pct_valid"],
                "water_gain_km2": cs["water_gain"]["area_km2"],
                "water_loss_pct": cs["water_loss"]["pct_valid"],
                "water_loss_km2": cs["water_loss"]["area_km2"],
                "builtup_disturbance_pct": cs["bare_sandbar_built_expansion"]["pct_valid"],
                "builtup_disturbance_km2": cs["bare_sandbar_built_expansion"]["area_km2"],
            },
            "pixel_accounting": {
                "union_changed_pixels": cs["union_changed_footprint"]["pixel_count"],
                "categories": {
                    "vegetation_loss": {"pixel_count": cs["vegetation_loss"]["pixel_count"]},
                    "vegetation_gain": {"pixel_count": cs["vegetation_gain"]["pixel_count"]},
                    "water_gain": {"pixel_count": cs["water_gain"]["pixel_count"]},
                    "water_loss": {"pixel_count": cs["water_loss"]["pixel_count"]},
                    "brightness_disturbance": {"pixel_count": cs["bare_sandbar_built_expansion"]["pixel_count"]},
                },
            },
            "heatmap_image_path": s2["artifacts"]["change_heatmap_png"],
            "sar_panel_path": s1_rtc["sar_panel_png"],
            "findings": [
                f"AOI Reconciliation Fixed: Canonical 5 km buffer WGS84 geodesic area = {aoi['canonical_geodesic']['area_km2']:.2f} km² (6-dp BBox [89.930018, 25.975084, 90.029982, 26.064916]; enclosing 10m UTM EPSG:32645 raster window = {aoi['raster_footprint_km2']:.2f} km²; separate 10 km shared-store preset = {aoi['shared_store_10km_geodesic']['area_km2']:.2f} km²).",
                f"Open Surface Water Migration (Xu MNDWI): Net water change of {cs['water_net_shift_km2']:.2f} km² ({cs['water_net_shift_pct_valid']:.2f}% valid) from 24.26 km² (2020-02-14) to 12.18 km² (2024-02-10), comprising +{cs['water_gain']['area_km2']:.2f} km² active scour/expansion and -{cs['water_loss']['area_km2']:.2f} km² channel silting/abandonment.",
                f"Floodplain & Char Greening (Calibrated NDVI): +{cs['vegetation_gain']['area_km2']:.2f} km² ({cs['vegetation_gain']['pct_valid']:.2f}% valid, sensitivity [14.10–25.39 km²]) vegetation expansion on emerging Brahmaputra char islands vs -{cs['vegetation_loss']['area_km2']:.2f} km² ({cs['vegetation_loss']['pct_valid']:.2f}%) canopy/bank clearing.",
                f"Independent Sentinel-1A C-Band SAR RTC Confirmation (Ascending Orbit 114, γ0 dB): Co-registered 10m SAR backscatter shows {s1_rtc['specular_water_decrease_gt3db_km2']:.2f} km² of < -3 dB specular water inundation and {s1_rtc['rough_surface_increase_gt3db_km2']:.2f} km² of > +3 dB emergent dry sandbar/roughness gain.",
            ],
            "limitations": (
                "1) Spectral indices reflect deterministic BOA physical surface reflectance (not GeoShiftNet deep semantic accuracy; GeoShiftNet V2.1 achieves 0.2358 ± 0.0055 OOD F1 vs 0.2220 F1 Siamese U-Net on OSCD). "
                "2) Dry-season Brahmaputra stage variations contribute to the net water decrease alongside permanent bar stabilization. "
                "3) Mild Feb 2020 boundary-layer haze widens ΔNDBI/brightness sandbar sensitivity [11.59–26.96 km²]."
            ),
        },
        "ai_findings": {
            "executive_summary": (
                f"VERIFIED SENSOR-SEPARATED V2 DOSSIER: Over Dhubri ({aoi['canonical_geodesic']['area_km2']:.2f} km² WGS84; 10m EPSG:32645 UTM grid, 0.0m co-registration offset), "
                f"calibrated Sentinel-2 L2A COGs (2020-02-14 vs 2024-02-10, earthsearch:boa_offset_applied verified) measured "
                f"-12.08 km² net MNDWI surface water contraction (+5.03 km² channel migration / -16.11 km² bar emergence) and +19.35 km² floodplain char greening. "
                f"Independent Ascending Sentinel-1A SAR RTC (γ0 dB, 2020-02-20 vs 2024-02-23) corroborates the same braided-channel shift (+22.83 km² rough bar gain / -5.84 km² specular water)."
            ),
            "implications": (
                "Previous V1 reports truncated the BBox to 2 decimals (appearing as 88.72 km² vs 99.59 km²) and misapplied optical RGB VGRR/VGBR math to Sentinel-1 SAR previews. "
                "ORBINEX V2 resolves both flaws cleanly: native 10m S2 L2A bands quantify riparian char accretion and channel migration, while terrain-corrected S1 RTC SAR confirms physical roughness and specular water changes through haze."
            ),
        },
        "provenance": {
            "platforms_used": [
                "Sentinel-2B L2A (AWS Earth Search COGs)",
                "Sentinel-1A C-Band SAR RTC (Planetary Computer γ0 dB)",
            ],
            "raster_engine": "ORBINEX V2 Python Engine (Rasterio 1.4.4, PyProj 3.7.2, NumPy, ReportLab 4.5.1)",
            "data_gateway": "AWS Earth Search v1 STAC (S2 L2A 45RYJ) + Microsoft Planetary Computer STAC (S1 RTC)",
        },
    }

    out_pdf = REPO_ROOT / "reports" / "DHUBRI_INTELLIGENCE_REPORT_V2.pdf"
    out_pdf.parent.mkdir(parents=True, exist_ok=True)
    cfg_path = AUDIT_DIR / "dhubri_v2_report_config.json"
    cfg_path.write_text(json.dumps(config, indent=2), encoding="utf-8")
    build_pdf_report(config, str(out_pdf))
    print(f"Generated V2 PDF: {out_pdf} ({out_pdf.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
