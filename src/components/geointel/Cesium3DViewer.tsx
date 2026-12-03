'use client';

import { useEffect, useRef, useState } from 'react';
import { Compass, Globe, Info, Layers, Maximize2, Minimize2, RotateCcw, ShieldAlert } from 'lucide-react';

export interface CesiumViewerModeInfo {
  mode: 'google_photorealistic_3d' | 'open_globe_fallback';
  hasGoogleTilesKey: boolean;
  setupMessage: string | null;
  attributionNotice: string;
  policyNotice: string;
}

export function getCesiumViewerMode(rawKey?: string): CesiumViewerModeInfo {
  const cleanKey = (rawKey ?? '').trim();
  const hasGoogleTilesKey = cleanKey.length > 0;
  return {
    mode: hasGoogleTilesKey ? 'google_photorealistic_3d' : 'open_globe_fallback',
    hasGoogleTilesKey,
    setupMessage: hasGoogleTilesKey
      ? null
      : 'NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY is not configured. Showing open 3D globe fallback with full camera navigation & AOI overlay. Enable Google Map Tiles API and set a referrer-restricted key to stream Photorealistic 3D Tiles.',
    attributionNotice: hasGoogleTilesKey
      ? 'Map data © Google • Google Maps Platform Photorealistic 3D Tiles'
      : 'Open Basemap (CARTO / OSM) • CesiumJS WebGL Globe Fallback',
    policyNotice:
      'Visualization Only: Google Photorealistic 3D Tiles are restricted to visual exploration and must NEVER be used as input for quantitative change detection or AI model training.',
  };
}

interface Cesium3DViewerProps {
  aoiName: string;
  bbox: [number, number, number, number];
  center: { lat: number; lng: number };
  apiKeyOverride?: string;
}

declare global {
  interface Window {
    CESIUM_BASE_URL?: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Cesium?: any;
  }
}

export function Cesium3DViewer({ aoiName, bbox, center, apiKeyOverride }: Cesium3DViewerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const viewerRef = useRef<any>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showAoiOverlay, setShowAoiOverlay] = useState(true);

  const apiKey = apiKeyOverride ?? process.env.NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY ?? '';
  const modeInfo = getCesiumViewerMode(apiKey);

  const flyToAoi = (pitchDeg = -45) => {
    const viewer = viewerRef.current;
    const Cesium = window.Cesium;
    if (!viewer || !Cesium) return;
    const [minLng, minLat, maxLng, maxLat] = bbox;
    const spanDeg = Math.max(maxLng - minLng, maxLat - minLat, 0.05);
    const heightMeters = Math.round(spanDeg * 160_000);
    viewer.camera.flyTo({
      destination: Cesium.Cartesian3.fromDegrees(center.lng, center.lat - spanDeg * 0.35, heightMeters),
      orientation: {
        heading: Cesium.Math.toRadians(0),
        pitch: Cesium.Math.toRadians(pitchDeg),
        roll: 0,
      },
      duration: 0.9,
    });
  };

  const adjustZoom = (factor: number) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const height = viewer.camera.positionCartographic?.height || 20_000;
    if (factor > 0) {
      viewer.camera.zoomIn(height * 0.35);
    } else {
      viewer.camera.zoomOut(height * 0.45);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const loadCesiumAndInit = async () => {
      try {
        window.CESIUM_BASE_URL = '/vendor/cesium';

        if (!document.querySelector('link[data-orbinex-cesium-css="1"]')) {
          const link = document.createElement('link');
          link.rel = 'stylesheet';
          link.href = '/vendor/cesium/Widgets/widgets.css';
          link.dataset.orbinexCesiumCss = '1';
          document.head.appendChild(link);
        }

        if (!window.Cesium) {
          await new Promise<void>((resolve, reject) => {
            const existing = document.querySelector('script[data-orbinex-cesium-js="1"]') as HTMLScriptElement | null;
            if (existing && window.Cesium) {
              resolve();
              return;
            }
            const script = existing || document.createElement('script');
            script.src = '/vendor/cesium/Cesium.js';
            script.async = true;
            script.dataset.orbinexCesiumJs = '1';
            script.onload = () => resolve();
            script.onerror = () => reject(new Error('Failed to load self-hosted /vendor/cesium/Cesium.js'));
            if (!existing) document.body.appendChild(script);
          });
        }

        if (cancelled || !containerRef.current || !window.Cesium) return;
        const Cesium = window.Cesium;

        const viewer = new Cesium.Viewer(containerRef.current, {
          animation: false,
          timeline: false,
          baseLayerPicker: false,
          geocoder: false,
          homeButton: false,
          sceneModePicker: false,
          navigationHelpButton: false,
          fullscreenButton: false,
          infoBox: true,
          selectionIndicator: false,
          baseLayer: modeInfo.hasGoogleTilesKey
            ? false
            : new Cesium.ImageryLayer(
                new Cesium.UrlTemplateImageryProvider({
                  url: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
                  credit: 'CARTO Dark Matter',
                }),
              ),
        });

        viewerRef.current = viewer;
        viewer.scene.globe.show = !modeInfo.hasGoogleTilesKey;

        if (modeInfo.hasGoogleTilesKey && typeof Cesium.createGooglePhotorealistic3DTileset === 'function') {
          try {
            const tileset = await Cesium.createGooglePhotorealistic3DTileset({ key: apiKey.trim() });
            if (!cancelled) {
              viewer.scene.primitives.add(tileset);
            }
          } catch (tileErr) {
            console.warn('[ORBINEX][Cesium3D] Google Photorealistic 3D Tiles load failed, retaining globe fallback:', tileErr);
            viewer.scene.globe.show = true;
            viewer.imageryLayers.addImageryProvider(
              new Cesium.UrlTemplateImageryProvider({
                url: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
                credit: 'CARTO Dark Matter (Fallback)',
              }),
            );
          }
        }

        const [minLng, minLat, maxLng, maxLat] = bbox;
        const aoiEntity = viewer.entities.add({
          id: 'orbinex-active-aoi',
          name: `${aoiName} (EPSG:4326)`,
          polygon: {
            hierarchy: Cesium.Cartesian3.fromDegreesArray([
              minLng, minLat,
              maxLng, minLat,
              maxLng, maxLat,
              minLng, maxLat,
            ]),
            material: Cesium.Color.fromCssColorString('#00E5FF').withAlpha(0.14),
            outline: true,
            outlineColor: Cesium.Color.fromCssColorString('#00E5FF'),
            outlineWidth: 2,
          },
        });
        aoiEntity.show = showAoiOverlay;

        const spanDeg = Math.max(maxLng - minLng, maxLat - minLat, 0.05);
        viewer.camera.setView({
          destination: Cesium.Cartesian3.fromDegrees(center.lng, center.lat - spanDeg * 0.35, Math.round(spanDeg * 160_000)),
          orientation: {
            heading: Cesium.Math.toRadians(0),
            pitch: Cesium.Math.toRadians(-45),
            roll: 0,
          },
        });

        if (!cancelled) setStatus('ready');
      } catch (err: unknown) {
        if (!cancelled) {
          setStatus('error');
          setErrorMsg(err instanceof Error ? err.message : 'Unable to initialize 3D WebGL viewer');
        }
      }
    };

    loadCesiumAndInit();
    return () => {
      cancelled = true;
      if (viewerRef.current && !viewerRef.current.isDestroyed?.()) {
        viewerRef.current.destroy();
      }
      viewerRef.current = null;
    };
    // Re-initialize only when AOI coordinates or API key mode change meaningfully
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bbox[0], bbox[1], bbox[2], bbox[3], apiKey]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const entity = viewer.entities?.getById?.('orbinex-active-aoi');
    if (entity) entity.show = showAoiOverlay;
  }, [showAoiOverlay]);

  return (
    <div className="rounded-lg border border-cyan-500/30 bg-black/70 overflow-hidden space-y-2 p-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[9.5px]">
        <div className="flex items-center gap-2">
          <Globe className="w-3.5 h-3.5 text-[#00E5FF]" />
          <span className="font-bold text-white uppercase tracking-wider">CesiumJS 3D Scene</span>
          <span
            className={`px-1.5 py-0.5 rounded text-[8px] font-bold border ${
              modeInfo.hasGoogleTilesKey
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
            }`}
          >
            {modeInfo.hasGoogleTilesKey ? 'GOOGLE 3D TILES ACTIVE' : 'OPEN 3D GLOBE FALLBACK'}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => flyToAoi(-45)}
            className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[8.5px] flex items-center gap-1"
          >
            <Compass className="w-2.5 h-2.5 text-[#00E5FF]" />
            <span>3D Tilt</span>
          </button>
          <button
            type="button"
            onClick={() => flyToAoi(-89)}
            className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[8.5px] flex items-center gap-1"
          >
            <RotateCcw className="w-2.5 h-2.5 text-[#00E5FF]" />
            <span>Nadir</span>
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(1)}
            className="px-1.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[8.5px]"
            title="Zoom In"
          >
            <Maximize2 className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={() => adjustZoom(-1)}
            className="px-1.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[8.5px]"
            title="Zoom Out"
          >
            <Minimize2 className="w-2.5 h-2.5" />
          </button>
          <button
            type="button"
            onClick={() => setShowAoiOverlay((v) => !v)}
            className={`px-2 py-1 rounded border text-[8.5px] flex items-center gap-1 ${
              showAoiOverlay
                ? 'bg-cyan-500/20 border-cyan-500/50 text-cyan-200'
                : 'bg-white/5 border-white/15 text-slate-400'
            }`}
          >
            <Layers className="w-2.5 h-2.5" />
            <span>AOI</span>
          </button>
        </div>
      </div>

      {modeInfo.setupMessage && (
        <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[8.5px] flex items-start gap-2">
          <Info className="w-3.5 h-3.5 text-amber-300 shrink-0 mt-0.5" />
          <span>{modeInfo.setupMessage}</span>
        </div>
      )}

      <div className="relative h-[260px] w-full rounded border border-white/10 overflow-hidden bg-slate-950">
        <div ref={containerRef} className="w-full h-full" />
        {status === 'loading' && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 text-cyan-300 text-[10px]">
            Initializing CesiumJS 3D Scene for {aoiName}...
          </div>
        )}
        {status === 'error' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/85 p-4 text-center space-y-1">
            <span className="text-amber-300 font-bold text-[10px]">3D WebGL Viewer Unavailable</span>
            <span className="text-slate-400 text-[8.5px]">{errorMsg}</span>
            <span className="text-cyan-300/80 text-[8px]">
              Target AOI: {aoiName} [{bbox.map((n) => n.toFixed(3)).join(', ')}]
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-col gap-1 text-[8px] text-slate-400 border-t border-white/10 pt-1.5">
        <div className="flex items-center justify-between">
          <span>{modeInfo.attributionNotice}</span>
          <span>AOI: {aoiName} (EPSG:4326)</span>
        </div>
        <div className="flex items-center gap-1.5 text-amber-300/90">
          <ShieldAlert className="w-3 h-3 shrink-0" />
          <span>{modeInfo.policyNotice}</span>
        </div>
      </div>
    </div>
  );
}
