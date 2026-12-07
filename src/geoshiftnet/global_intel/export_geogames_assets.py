"""Exports crisp true-color PNG scenes, spectral change masks, GeoShiftNet AI predictions, and verified
challenge metadata from real 6-continent Sentinel-2 L2A + WorldCover + GLO-30 DEM pilot chips.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List

import numpy as np
import torch
from PIL import Image

from .label_harmonization import GLOBAL_LULC_CLASSES
from .prithvi_benchmark import GlobalSpectralFusionNet, compute_physics_14ch, load_global_pilot_dataset

REPO_ROOT = Path(__file__).resolve().parents[3]
PUBLIC_SCENES_DIR = REPO_ROOT / "public" / "geogames" / "scenes"
TS_CHALLENGES_JSON = REPO_ROOT / "src" / "lib" / "geogames" / "real-eo-challenges.json"
FUSION_CKPT = REPO_ROOT / ".cache" / "global_intel" / "checkpoints" / "geoshiftnet_global_v1_fusion.pt"

SCENE_CITY_LABELS: Dict[str, Dict[str, str]] = {
    "asia_bengaluru_urban": {"city": "Bengaluru", "region": "Karnataka", "country": "India", "difficulty": "Beginner"},
    "asia_dhubri_floodplain": {"city": "Dhubri", "region": "Assam", "country": "India", "difficulty": "Intermediate"},
    "europe_munich_temperate": {"city": "Munich", "region": "Bavaria", "country": "Germany", "difficulty": "Beginner"},
    "europe_alps_snow": {"city": "Lauterbrunnen / Jungfrau", "region": "Bernese Oberland", "country": "Switzerland", "difficulty": "Expert"},
    "africa_nairobi_savanna": {"city": "Nairobi", "region": "Nairobi County", "country": "Kenya", "difficulty": "Intermediate"},
    "africa_nile_arid": {"city": "Cairo / Giza", "region": "Nile Delta Edge", "country": "Egypt", "difficulty": "Beginner"},
    "south_america_manaus_forest": {"city": "Manaus", "region": "Amazonas", "country": "Brazil", "difficulty": "Intermediate"},
    "north_america_iowa_crop": {"city": "Ames / Story County", "region": "Iowa", "country": "United States", "difficulty": "Intermediate"},
    "north_america_everglades_wetland": {"city": "Everglades Shark Valley", "region": "Florida", "country": "United States", "difficulty": "Expert"},
    "australia_perth_coastal": {"city": "Perth", "region": "Western Australia", "country": "Australia", "difficulty": "Beginner"},
}


def _s2_rgb_to_pil(s2_7ch: np.ndarray, size: int = 256) -> Image.Image:
    # S2_7ch indices: 0=B02(Blue), 1=B03(Green), 2=B04(Red)
    rgb = np.stack([s2_7ch[2], s2_7ch[1], s2_7ch[0]], axis=-1)
    lo = float(np.nanpercentile(rgb, 2))
    hi = max(lo + 0.08, float(np.nanpercentile(rgb, 98)))
    stretched = np.clip((rgb - lo) / (hi - lo), 0.0, 1.0)
    # Gentle gamma curve for realistic optical clarity
    gamma = np.power(stretched, 0.78)
    u8 = np.clip(gamma * 255.0, 0, 255).astype(np.uint8)
    img = Image.fromarray(u8, mode="RGB")
    return img.resize((size, size), Image.Resampling.BILINEAR)


def _mask_to_rgba_png(mask_hw: np.ndarray, rgba_color: tuple[int, int, int, int], size: int = 256) -> Image.Image:
    h, w = mask_hw.shape
    arr = np.zeros((h, w, 4), dtype=np.uint8)
    arr[mask_hw > 0] = rgba_color
    return Image.fromarray(arr, mode="RGBA").resize((size, size), Image.Resampling.NEAREST)


def _calc_index(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    d = a + b
    out = np.zeros_like(a, dtype=np.float32)
    ok = np.abs(d) > 1e-6
    out[ok] = (a[ok] - b[ok]) / d[ok]
    return np.clip(out, -1.0, 1.0)


def export_all_geogames_eo_assets() -> Dict[str, Any]:
    samples = load_global_pilot_dataset()
    if not samples:
        raise RuntimeError("No global pilot chips found in .cache/global_intel/pilot_chips/")

    ai_net = None
    if FUSION_CKPT.exists():
        ckpt = torch.load(FUSION_CKPT, map_location="cpu", weights_only=False)
        ai_net = GlobalSpectralFusionNet(in_ch=int(ckpt.get("in_ch", 14)), num_classes=int(ckpt.get("num_classes", 10)))
        ai_net.load_state_dict(ckpt["model_state_dict"], strict=True)
        ai_net.eval()

    PUBLIC_SCENES_DIR.mkdir(parents=True, exist_ok=True)
    TS_CHALLENGES_JSON.parent.mkdir(parents=True, exist_ok=True)

    exported: List[Dict[str, Any]] = []
    for smp in samples:
        meta = smp["meta"]
        sid = meta["site_id"]
        b_s2 = smp["before_s2"]
        a_s2 = smp["after_s2"]
        valid = smp["before_valid"] & smp["after_valid"]
        dem = smp["dem_glo30"]
        labels = smp["labels_global10"]

        # Export high-res PNG previews for UI
        _s2_rgb_to_pil(b_s2, 256).save(PUBLIC_SCENES_DIR / f"{sid}_before.png")
        _s2_rgb_to_pil(a_s2, 256).save(PUBLIC_SCENES_DIR / f"{sid}_after.png")

        # Real calibrated spectral change masks (10 m resolution)
        ndvi_b = _calc_index(b_s2[3], b_s2[2])
        ndvi_a = _calc_index(a_s2[3], a_s2[2])
        dndvi = ndvi_a - ndvi_b

        mndwi_b = _calc_index(b_s2[1], b_s2[5])
        mndwi_a = _calc_index(a_s2[1], a_s2[5])
        dmndwi = mndwi_a - mndwi_b

        ndbi_b = _calc_index(b_s2[5], b_s2[3])
        ndbi_a = _calc_index(a_s2[5], a_s2[3])
        dndbi = ndbi_a - ndbi_b

        nbr_b = _calc_index(b_s2[4], b_s2[6])
        nbr_a = _calc_index(a_s2[4], a_s2[6])
        dnbr = nbr_b - nbr_a

        veg_loss = valid & (dndvi <= -0.14) & (ndvi_b >= 0.22)
        veg_gain = valid & (dndvi >= 0.15) & (ndvi_a >= 0.25)
        water_chg = valid & (np.abs(dmndwi) >= 0.18) & ((mndwi_a > 0.05) | (mndwi_b > 0.05))
        urban_chg = valid & (dndbi >= 0.13) & (ndvi_a < 0.25) & (~water_chg)
        burn_chg = valid & (dnbr >= 0.27) & (nbr_b > 0.10) & (~water_chg)

        combined_change = veg_loss | veg_gain | water_chg | urban_chg | burn_chg
        _mask_to_rgba_png(combined_change.astype(np.uint8), (244, 63, 94, 155), 256).save(
            PUBLIC_SCENES_DIR / f"{sid}_ref_overlay.png"
        )

        # AI Model Prediction Mask via GeoShiftNet-Global-SpectralFusion-v1
        if ai_net is not None:
            with torch.no_grad():
                pb = compute_physics_14ch(b_s2, dem)
                pa = compute_physics_14ch(a_s2, dem)
                pr_b = torch.softmax(ai_net(torch.from_numpy(pb[None, ...])) / 1.25, dim=1)[0].numpy()
                pr_a = torch.softmax(ai_net(torch.from_numpy(pa[None, ...])) / 1.25, dim=1)[0].numpy()
                cls_b = np.argmax(pr_b, axis=0)
                cls_a = np.argmax(pr_a, axis=0)
                conf_a = np.max(pr_a, axis=0)
                ai_change = valid & (cls_b != cls_a) & (conf_a >= 0.35)
                ai_changed_pct = round(100.0 * float(np.sum(ai_change)) / max(1, int(np.sum(valid))), 2)
        else:
            ai_change = np.zeros_like(valid, dtype=bool)
            ai_changed_pct = 0.0

        _mask_to_rgba_png(ai_change.astype(np.uint8), (34, 211, 238, 145), 256).save(
            PUBLIC_SCENES_DIR / f"{sid}_ai_overlay.png"
        )

        # Dominant spectral category & scientific explanation
        counts = {
            "Deforestation / Vegetation Loss": int(np.sum(veg_loss)),
            "Agricultural / Greening Change": int(np.sum(veg_gain)),
            "Water-body Change": int(np.sum(water_chg)),
            "Urban Expansion / Impervious Shift": int(np.sum(urban_chg)),
            "Burned Areas": int(np.sum(burn_chg)),
        }
        dom_cat = max(counts, key=lambda k: counts[k]) if max(counts.values()) > 8 else "Low-Magnitude / Seasonal Bare-Soil Shift"

        # Terrain & biome clues for GeoGuess AI
        elev_min = round(float(np.nanmin(dem)), 1)
        elev_max = round(float(np.nanmax(dem)), 1)
        gy, gx = np.gradient(dem / 10.0)
        slope_deg = float(np.nanmean(np.degrees(np.arctan(np.hypot(gx, gy)))))
        ndvi_mean = round(float(np.nanmean(ndvi_a[valid])), 3) if np.any(valid) else 0.0
        water_pct = round(100.0 * float(np.mean(mndwi_a[valid] > 0.05)), 1) if np.any(valid) else 0.0

        # WorldCover dominant classes breakdown (for honest educational comparison)
        valid_lbls = labels[labels >= 0]
        wc_hist = {
            GLOBAL_LULC_CLASSES[int(c)]: round(100.0 * float(np.mean(valid_lbls == c)), 1)
            for c in np.unique(valid_lbls)
            if int(c) < len(GLOBAL_LULC_CLASSES)
        } if valid_lbls.size > 0 else {}

        loc_info = SCENE_CITY_LABELS.get(sid, {"city": sid, "region": meta["continent"], "country": meta["country"], "difficulty": "Intermediate"})
        changed_px = int(np.sum(combined_change))
        total_valid_px = max(1, int(np.sum(valid)))
        ref_changed_pct = round(100.0 * changed_px / total_valid_px, 2)

        exported.append({
            "siteId": sid,
            "continent": meta["continent"],
            "country": loc_info["country"],
            "region": loc_info["region"],
            "city": loc_info["city"],
            "biome": meta["biome"],
            "difficulty": loc_info["difficulty"],
            "centerLat": float(meta["center_lat"]),
            "centerLng": float(meta["center_lon"]),
            "bboxWgs84": meta["bbox_wgs84"],
            "geodesicAreaKm2": float(meta["geodesic_area_km2"]),
            "utmCrs": meta["utm_crs"],
            "beforeDate": str(meta["before_scene"]["datetime"])[:10],
            "afterDate": str(meta["after_scene"]["datetime"])[:10],
            "beforeImageUrl": f"/geogames/scenes/{sid}_before.png",
            "afterImageUrl": f"/geogames/scenes/{sid}_after.png",
            "refOverlayUrl": f"/geogames/scenes/{sid}_ref_overlay.png",
            "aiOverlayUrl": f"/geogames/scenes/{sid}_ai_overlay.png",
            "dominantCategory": dom_cat,
            "referenceChangedPct": ref_changed_pct,
            "aiPredictedChangedPct": ai_changed_pct,
            "spectralBreakdownPx": counts,
            "worldcoverClassShares": wc_hist,
            "terrainClues": {
                "elevationRangeM": [elev_min, elev_max],
                "meanSlopeDeg": round(slope_deg, 1),
                "meanNdvi": ndvi_mean,
                "surfaceWaterPct": water_pct,
            },
            "datasetSource": "Copernicus Sentinel-2 L2A (EarthSearch STAC) + ESA WorldCover 10m + Copernicus DEM GLO-30",
            "license": "Copernicus Open Access / CC-BY-4.0",
            "aiModelProvenance": "GeoShiftNet_Global_SpectralFusion_v1 (model output, NOT independent ground truth)",
            "gridWidth": int(combined_change.shape[1]),
            "gridHeight": int(combined_change.shape[0]),
            # Compact flattened bitstrings ('0'/'1') for deterministic server-side Precision/Recall/IoU scoring
            "referenceChangeMaskBits": "".join("1" if v else "0" for v in combined_change.reshape(-1)),
            "aiChangeMaskBits": "".join("1" if v else "0" for v in ai_change.reshape(-1)),
        })

    TS_CHALLENGES_JSON.write_text(json.dumps(exported, indent=2), encoding="utf-8")
    return {"exported_scenes": len(exported), "json_path": str(TS_CHALLENGES_JSON)}
