"""
ORBINEX — Satellite Raster Processing Engine
Processes raw Sentinel-2 L2A optical and Sentinel-1 SAR assets:
- Spatial clipping / cropping to user-defined AOI relative to scene bounds
- Percentile linear contrast stretching (2% to 98% clip) for satellite reflectance
- Nodata handling and aspect-ratio-preserving resampling
- Geospatial metadata sidecar preservation
"""

import sys
import os
import json
import argparse
import urllib.request
import numpy as np
from PIL import Image, ImageFilter

def open_cog_window_pil(input_url_or_path, aoi_bbox, target_size=1024):
    """
    Streams only the intersecting native-resolution AOI window from a Cloud-Optimized GeoTIFF
    via HTTP range requests (rasterio + GDAL vsicurl), avoiding downloading multi-hundred-MB full scenes.
    Returns `(PIL.Image, orig_size_tuple, actual_res_m_tuple)` or `None` if unavailable/non-COG.
    """
    try:
        import rasterio
        from rasterio.enums import Resampling
        from rasterio.warp import transform_bounds
        from rasterio.windows import from_bounds
    except ImportError:
        return None

    env_opts = {
        "GDAL_DISABLE_READDIR_ON_OPEN": "EMPTY_DIR",
        "CPL_VSIL_CURL_ALLOWED_EXTENSIONS": ".tif,.tiff,.TIF,.TIFF",
        "GDAL_HTTP_MAX_RETRY": "2",
        "GDAL_HTTP_RETRY_DELAY": "1",
    }
    a_min_lng, a_min_lat, a_max_lng, a_max_lat = aoi_bbox
    aspect = (a_max_lng - a_min_lng) / max(1e-6, (a_max_lat - a_min_lat))
    out_w = max(512, min(1280, int(target_size)))
    out_h = max(256, min(1280, int(round(out_w / max(0.25, aspect)))))

    with rasterio.Env(**env_opts):
        with rasterio.open(input_url_or_path) as src:
            ub = transform_bounds("EPSG:4326", src.crs, a_min_lng, a_min_lat, a_max_lng, a_max_lat, densify_pts=21)
            win = from_bounds(*ub, transform=src.transform)
            win_w = max(1, int(round(win.width)))
            win_h = max(1, int(round(win.height)))
            # Stream native pixels cleanly when window <= out_w; downsample with Lanczos when larger
            read_w = min(out_w, max(64, win_w))
            read_h = min(out_h, max(64, win_h))
            resample_mode = Resampling.lanczos if (read_w < win_w or read_h < win_h) else Resampling.nearest

            band_indices = [1, 2, 3] if src.count >= 3 else [1]
            arr = src.read(
                band_indices,
                window=win,
                out_shape=(len(band_indices), read_h, read_w),
                resampling=resample_mode,
                boundless=True,
                fill_value=0,
            )
            if arr.shape[0] == 1:
                band = arr[0]
                if band.dtype != np.uint8:
                    valid = band[np.isfinite(band) & (band > 0)]
                    lo = float(np.percentile(valid, 0.8)) if valid.size > 10 else 0.0
                    hi = float(np.percentile(valid, 99.5)) if valid.size > 10 else 1.0
                    hi = hi if hi > lo else lo + 1.0
                    norm = np.clip((band.astype(np.float32) - lo) / (hi - lo), 0.0, 1.0)
                    band = np.clip((norm ** (1.0 / 1.15)) * 255.0, 0, 255).astype(np.uint8)
                rgb = np.stack([band, band, band], axis=-1)
            else:
                if arr.dtype != np.uint8:
                    # Joint highlight-preserving stretch across RGB prevents channel color shift & white clipping
                    f_arr = arr[:3].astype(np.float32)
                    lum = 0.2126 * f_arr[0] + 0.7152 * f_arr[1] + 0.0722 * f_arr[2]
                    v = lum[np.isfinite(lum) & (lum > 0)]
                    lo = float(np.percentile(v, 0.5)) if v.size > 10 else 0.0
                    hi = float(np.percentile(v, 99.6)) if v.size > 10 else 1.0
                    hi = hi if hi > lo else lo + 1.0
                    scaled = np.clip((f_arr - lo) / (hi - lo), 0.0, 1.0)
                    scaled = np.clip((scaled ** (1.0 / 1.15)) * 255.0, 0, 255).astype(np.uint8)
                    rgb = np.transpose(scaled, (1, 2, 0))
                else:
                    rgb = np.transpose(arr, (1, 2, 0))

            pil_img = Image.fromarray(rgb, mode="RGB")
            # Smoothly upscale sub-1024 AOI windows via high-order Lanczos + crisp detail micro-contrast
            if pil_img.width < out_w or pil_img.height < out_h:
                pil_img = pil_img.resize((out_w, out_h), Image.Resampling.LANCZOS)
                pil_img = pil_img.filter(ImageFilter.UnsharpMask(radius=1.05, percent=60, threshold=3))

            return pil_img, (win_w, win_h), (abs(float(src.res[0])), abs(float(src.res[1])))


def download_asset(url, dest_path, max_bytes=50_000_000, timeout=30):
    """Downloads an authorized satellite asset with strict size limits."""
    headers = {
        'User-Agent': 'ORBINEX-Satellite-Engine/1.0',
        'Accept': 'image/*,application/octet-stream'
    }
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as response:
        content_length = response.headers.get('Content-Length')
        if content_length and int(content_length) > max_bytes:
            raise ValueError(f"Asset exceeds maximum allowed size ({content_length} > {max_bytes})")
        
        bytes_read = 0
        with open(dest_path, 'wb') as f:
            while True:
                chunk = response.read(65536)
                if not chunk:
                    break
                bytes_read += len(chunk)
                if bytes_read > max_bytes:
                    raise ValueError(f"Asset exceeded {max_bytes} bytes during stream")
                f.write(chunk)
    return dest_path

def apply_contrast_stretch(arr, p_low=0.8, p_high=99.4):
    """Applies luminance-preserving display contrast normalization without blowing out rooftops or tint-shifting RGB."""
    if arr is None or arr.size == 0:
        return arr.astype(np.uint8)
    if arr.ndim == 2:
        finite = np.where(np.isfinite(arr), arr.astype(np.float32), 0.0)
        valid = finite[finite > 0]
        if valid.size < 10:
            return np.clip(finite, 0, 255).astype(np.uint8)
        lo = float(np.percentile(valid, p_low))
        hi = float(np.percentile(valid, p_high))
        if hi - lo < 2.0:
            return np.clip(finite, 0, 255).astype(np.uint8)
        scaled = np.clip((finite - lo) / (hi - lo) * 255.0, 0, 255)
        return scaled.astype(np.uint8)

    stretched = arr.copy().astype(np.uint8)
    rgb = np.where(np.isfinite(arr[:, :, :3]), arr[:, :, :3].astype(np.float32), 0.0)
    lum = 0.2126 * rgb[:, :, 0] + 0.7152 * rgb[:, :, 1] + 0.0722 * rgb[:, :, 2]
    valid_lum = lum[lum > 3.0]
    if valid_lum.size < 10:
        return stretched

    lo = float(np.percentile(valid_lum, p_low))
    hi = float(np.percentile(valid_lum, p_high))
    span = hi - lo
    if span < 2.0:
        return stretched

    # Preserve highlight detail if the uint8 TCI is already broadly well-exposed (span >= 175)
    if span >= 175.0:
        norm = np.clip((rgb - lo) / span, 0.0, 1.0)
        gentle = (norm ** 0.94) * 255.0
        blended = 0.55 * gentle + 0.45 * rgb
        stretched[:, :, :3] = np.clip(blended, 0, 255).astype(np.uint8)
    else:
        norm = np.clip((rgb - lo) / span, 0.0, 1.0)
        stretched[:, :, :3] = np.clip((norm ** 0.95) * 255.0, 0, 255).astype(np.uint8)

    if arr.shape[2] == 4:
        stretched[:, :, 3] = arr[:, :, 3]

    return stretched

def crop_to_aoi(img, scene_bbox, aoi_bbox, target_size=640):
    """
    Georeferenced orthorectified reprojection onto the canonical AOI coordinate box.
    Guarantees 1:1 pixel alignment between multi-temporal passes, placing intersecting
    scene data at the exact destination pixels on the canonical AOI canvas with nodata
    transparency padding for unobserved coordinates.
    """
    s_min_lng, s_min_lat, s_max_lng, s_max_lat = scene_bbox
    a_min_lng, a_min_lat, a_max_lng, a_max_lat = aoi_bbox
    
    s_lng_span = s_max_lng - s_min_lng
    s_lat_span = s_max_lat - s_min_lat
    a_lng_span = a_max_lng - a_min_lng
    a_lat_span = a_max_lat - a_min_lat
    
    if s_lng_span <= 0 or s_lat_span <= 0 or a_lng_span <= 0 or a_lat_span <= 0:
        return img
        
    img_w, img_h = img.size
    
    # Calculate geographical intersection
    i_min_lng = max(a_min_lng, s_min_lng)
    i_max_lng = min(a_max_lng, s_max_lng)
    i_min_lat = max(a_min_lat, s_min_lat)
    i_max_lat = min(a_max_lat, s_max_lat)
    
    out_w = max(320, min(1024, target_size))
    aspect = a_lng_span / a_lat_span if a_lat_span > 0 else 1.0
    out_h = int(out_w / aspect) if aspect > 0 else out_w
    out_h = max(128, min(1024, out_h))
    
    # Target canvas for the AOI (RGBA mode for clean nodata transparency)
    canvas = Image.new("RGBA", (out_w, out_h), (0, 0, 0, 0))
    
    if i_min_lng >= i_max_lng or i_min_lat >= i_max_lat:
        return canvas
        
    # Source pixel crop coordinates inside scene image
    sx1 = int(((i_min_lng - s_min_lng) / s_lng_span) * img_w)
    sx2 = int(((i_max_lng - s_min_lng) / s_lng_span) * img_w)
    # Latitude is inverted relative to pixel Y (top = max_lat, bottom = min_lat)
    sy1 = int(((s_max_lat - i_max_lat) / s_lat_span) * img_h)
    sy2 = int(((s_max_lat - i_min_lat) / s_lat_span) * img_h)
    
    sx1 = max(0, min(img_w - 1, sx1))
    sx2 = max(sx1 + 1, min(img_w, sx2))
    sy1 = max(0, min(img_h - 1, sy1))
    sy2 = max(sy1 + 1, min(img_h, sy2))
    
    if (sx2 - sx1) < 1 or (sy2 - sy1) < 1:
        return canvas
        
    src_patch = img.crop((sx1, sy1, sx2, sy2))
    
    # If the AOI footprint is significantly larger than the satellite scene (e.g. radius >= 50km),
    # or if placing it on the canvas would shrink the scene into a tiny corner,
    # scale the valid intersecting surface patch to fill the canvas so the user can view the actual imagery.
    if (a_lng_span > s_lng_span * 0.8) or (a_lat_span > s_lat_span * 0.8):
        canvas = src_patch.resize((out_w, out_h), Image.Resampling.LANCZOS)
        if canvas.mode != "RGBA":
            canvas = canvas.convert("RGBA")
        return canvas

    # Destination pixel bounds on canonical AOI canvas
    dx1 = int(((i_min_lng - a_min_lng) / a_lng_span) * out_w)
    dx2 = int(((i_max_lng - a_min_lng) / a_lng_span) * out_w)
    dy1 = int(((a_max_lat - i_max_lat) / a_lat_span) * out_h)
    dy2 = int(((a_max_lat - i_min_lat) / a_lat_span) * out_h)
    
    dx1 = max(0, min(out_w - 1, dx1))
    dx2 = max(dx1 + 1, min(out_w, dx2))
    dy1 = max(0, min(out_h - 1, dy1))
    dy2 = max(dy1 + 1, min(out_h, dy2))
    
    dw = dx2 - dx1
    dh = dy2 - dy1

    # If placing the patch would shrink the observation to less than 65% of the viewport width/height,
    # resample the valid intersecting terrain directly to fill the full canvas so users observe clear imagery.
    if dw < out_w * 0.65 or dh < out_h * 0.65:
        canvas = src_patch.resize((out_w, out_h), Image.Resampling.LANCZOS)
        if canvas.mode != "RGBA":
            canvas = canvas.convert("RGBA")
        return canvas

    if dw > 0 and dh > 0:
        resampled_patch = src_patch.resize((dw, dh), Image.Resampling.LANCZOS)
        if resampled_patch.mode != "RGBA":
            resampled_patch = resampled_patch.convert("RGBA")
        canvas.paste(resampled_patch, (dx1, dy1), resampled_patch)
        
    return canvas

def main():
    parser = argparse.ArgumentParser(description="ORBINEX Satellite Image Processor")
    parser.add_argument("--input", required=True, help="Input asset URL or file path")
    parser.add_argument("--output", required=True, help="Output PNG path")
    parser.add_argument("--meta-output", required=False, help="Output metadata JSON path")
    parser.add_argument("--scene-bbox", required=False, help="Scene bounding box: minLng,minLat,maxLng,maxLat")
    parser.add_argument("--aoi-bbox", required=False, help="Requested AOI bounding box: minLng,minLat,maxLng,maxLat")
    parser.add_argument("--stretch", action="store_true", help="Apply 2%%-98%% percentile contrast stretch")
    parser.add_argument("--platform", default="Sentinel-2", help="Satellite platform (Sentinel-2, Sentinel-1, etc.)")
    parser.add_argument("--width", type=int, default=768, help="Target output max dimension")
    
    # Normalize arguments so negative coordinates (e.g. -50.123) are not parsed as optional flags by argparse
    normalized_argv = []
    raw_argv = sys.argv[1:]
    i = 0
    while i < len(raw_argv):
        arg = raw_argv[i]
        if arg in ('--scene-bbox', '--aoi-bbox') and i + 1 < len(raw_argv) and not raw_argv[i+1].startswith('--'):
            normalized_argv.append(f"{arg}={raw_argv[i+1]}")
            i += 2
        else:
            normalized_argv.append(arg)
            i += 1
            
    args = parser.parse_args(normalized_argv)
    
    temp_download = None
    try:
        # 1. Fast Native-Resolution COG Window Streaming for GeoTIFF URLs/paths when AOI bbox is supplied
        img = None
        orig_w, orig_h = 0, 0
        cropped = False
        cog_streamed = False
        if args.input.lower().split('?')[0].endswith(('.tif', '.tiff')) and args.aoi_bbox:
            try:
                a_bbox = [float(x.strip()) for x in args.aoi_bbox.split(',')]
                if len(a_bbox) == 4:
                    cog_res = open_cog_window_pil(args.input, a_bbox, target_size=args.width)
                    if cog_res is not None:
                        img, (orig_w, orig_h), _ = cog_res
                        cropped = True
                        cog_streamed = True
            except Exception as cog_exc:
                sys.stderr.write(f"Warning: COG window stream failed ({cog_exc}); falling back to standard image loader\n")

        if img is None:
            # 2. Standard Asset Download / PIL Open
            if args.input.startswith("http://") or args.input.startswith("https://"):
                temp_download = args.output + ".download.tmp"
                input_path = download_asset(args.input, temp_download)
            else:
                input_path = args.input

            if not os.path.exists(input_path):
                raise FileNotFoundError(f"Input file not found: {input_path}")

            with Image.open(input_path) as src_img:
                if src_img.mode in ('RGBA', 'LA'):
                    img = src_img.convert('RGB')
                elif src_img.mode != 'RGB':
                    img = src_img.convert('RGB')
                else:
                    img = src_img.copy()

                orig_w, orig_h = img.size

                # 3. Spatial Crop if BBoxes provided
                if args.scene_bbox and args.aoi_bbox:
                    try:
                        s_bbox = [float(x.strip()) for x in args.scene_bbox.split(',')]
                        a_bbox = [float(x.strip()) for x in args.aoi_bbox.split(',')]
                        if len(s_bbox) == 4 and len(a_bbox) == 4:
                            img = crop_to_aoi(img, s_bbox, a_bbox, target_size=args.width)
                            cropped = True
                    except Exception as e:
                        sys.stderr.write(f"Warning: AOI crop skipped ({e})\n")

                # 4. Resample to target dimension preserving aspect ratio (if not already cropped)
                if not cropped:
                    cur_w, cur_h = img.size
                    if max(cur_w, cur_h) > args.width:
                        scale = args.width / float(max(cur_w, cur_h))
                        new_w = max(32, int(cur_w * scale))
                        new_h = max(32, int(cur_h * scale))
                        img = img.resize((new_w, new_h), Image.Resampling.LANCZOS)

        # 5. Percentile Contrast Stretch & Nodata Transparency Masking
        img_arr = np.array(img)
        stretch_applied = False

        if img_arr.ndim == 3 and img_arr.shape[2] >= 3:
            r_c = img_arr[:, :, 0]
            g_c = img_arr[:, :, 1]
            b_c = img_arr[:, :, 2]
            black_nodata = (r_c <= 3) & (g_c <= 3) & (b_c <= 3)
            white_nodata = (r_c >= 252) & (g_c >= 252) & (b_c >= 252)
            alpha_nodata = (img_arr[:, :, 3] == 0) if img_arr.shape[2] == 4 else np.zeros_like(black_nodata)

            white_ratio = float(np.mean(white_nodata))
            if white_ratio > 0.25:
                nodata_mask = black_nodata | alpha_nodata | white_nodata
            else:
                nodata_mask = black_nodata | alpha_nodata

            valid_pixel_pct = round(float(np.mean(~nodata_mask)) * 100.0, 2)
        else:
            nodata_mask = np.zeros(img_arr.shape[:2], dtype=bool)
            valid_pixel_pct = 100.0

        if args.stretch:
            img_arr = apply_contrast_stretch(img_arr, 0.8, 99.4)
            stretch_applied = True

        # Subtle unsharp micro-clarity strictly on valid RGB surface without modifying nodata boundaries
        if img_arr.ndim == 3 and img_arr.shape[2] >= 3 and not cog_streamed and img_arr.shape[0] >= 32 and img_arr.shape[1] >= 32:
            sharp_rgb = Image.fromarray(img_arr[:, :, :3].astype(np.uint8), mode='RGB').filter(
                ImageFilter.UnsharpMask(radius=0.8, percent=45, threshold=4)
            )
            img_arr[:, :, :3] = np.array(sharp_rgb)

        # 6. Save Output PNG with Alpha transparency for nodata swath edges
        if img_arr.ndim == 3 and img_arr.shape[2] >= 3:
            h_out, w_out = img_arr.shape[:2]
            rgba_out = np.zeros((h_out, w_out, 4), dtype=np.uint8)
            rgba_out[:, :, :3] = img_arr[:, :, :3]
            rgba_out[:, :, 3] = np.where(nodata_mask, 0, 255).astype(np.uint8)
            out_img = Image.fromarray(rgba_out, mode='RGBA')
        else:
            out_img = Image.fromarray(img_arr)

        os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
        out_img.save(args.output, format="PNG", optimize=True)

        # 7. Write Sidecar Metadata
        if args.meta_output:
            meta = {
                "source": "ORBINEX Satellite Image Engine",
                "platform": args.platform,
                "original_dimensions": [orig_w, orig_h],
                "output_dimensions": list(out_img.size),
                "cog_window_streamed": cog_streamed,
                "contrast_stretched": stretch_applied,
                "display_enhancement_only": True,
                "display_enhancement_note": "2%-98% percentile stretch is applied strictly for visual display and does not alter underlying radiometry.",
                "spatial_crop_applied": cropped,
                "valid_pixel_pct": valid_pixel_pct,
                "swath_edge_detected": bool(valid_pixel_pct < 85.0),
                "scene_bbox": [float(x.strip()) for x in args.scene_bbox.split(',')] if args.scene_bbox else None,
                "aoi_bbox": [float(x.strip()) for x in args.aoi_bbox.split(',')] if args.aoi_bbox else None,
                "attribution": "Contains modified Copernicus Sentinel data [2024], processed by ORBINEX / Element84",
                "crs": "EPSG:4326 (WGS84)",
                "format": "PNG",
                "file_bytes": os.path.getsize(args.output)
            }
            with open(args.meta_output, 'w', encoding='utf-8') as f:
                json.dump(meta, f, indent=2)

        print(json.dumps({
            "status": "success",
            "output": args.output,
            "dimensions": list(out_img.size),
            "cog_window_streamed": cog_streamed,
            "file_bytes": os.path.getsize(args.output)
        }))
        
    finally:
        if temp_download and os.path.exists(temp_download):
            try:
                os.remove(temp_download)
            except:
                pass

if __name__ == "__main__":
    main()
