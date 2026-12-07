'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  Eye,
  FileText,
  Globe,
  Layers,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  Satellite,
  Search,
  Send,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { getDhubriPilotAoi } from '@/lib/gee/dhubri-pilot';
import { calculateGeodesicArea } from '@/lib/satellite/providers/small-area-evaluator';
import type { SharedAoi } from '@/lib/gee/aoi-manager';
import { Cesium3DViewer } from './Cesium3DViewer';
import { GeoShiftResearchModal } from './GeoShiftResearchModal';

export type GeeUiState = 'checking' | 'unavailable_credentials' | 'idle' | 'loading' | 'empty' | 'error' | 'ready';

export interface GeePanelStateSummary {
  state: GeeUiState;
  canRunQueries: boolean;
  bannerText: string | null;
}

export const STUDIO_LAYER_CATALOG = [
  { id: 'google_3d', label: 'Google 3D', purpose: 'Geographical context', legend: 'Photorealistic 3D / CARTO Fallback' },
  { id: 'sentinel-2', label: 'Sentinel-2', purpose: 'Optical satellite observations (10m)', legend: 'B4/B3/B2 SR Composite' },
  { id: 'sentinel-1', label: 'Sentinel-1', purpose: 'Radar observations (10m SAR)', legend: 'VV Backscatter (-25..0 dB)' },
  { id: 'landsat', label: 'Landsat', purpose: 'Historical satellite observations (30m)', legend: 'C2 L2 SR_B4/B3/B2' },
  { id: 'ndvi', label: 'NDVI', purpose: 'Vegetation ((NIR-RED)/(NIR+RED))', legend: '#8b4513 → #22c55e → #065f46' },
  { id: 'ndwi', label: 'NDWI', purpose: 'Water (McFeeters (G-NIR)/(G+NIR))', legend: '#a16207 → #38bdf8 → #1d4ed8' },
  { id: 'mndwi', label: 'MNDWI', purpose: 'Modified Water Index (Xu (G-SWIR1))', legend: '#92400e → #06b6d4 → #1e3a8a' },
  { id: 'vegetation_change', label: 'Vegetation change', purpose: 'Vegetation dynamics (dNDVI)', legend: '#dc2626 Loss ↔ #16a34a Gain' },
  { id: 'water_change', label: 'Water change', purpose: 'Water extent dynamics (dMNDWI)', legend: '#d97706 Retreat ↔ #0284c7 Gain' },
  { id: 'built_up_candidate', label: 'Built-up', purpose: 'Bare / built-up candidate threshold', legend: '#f59e0b Candidate Mask' },
  { id: 'change_heatmap', label: 'Change heatmap', purpose: 'Detected surface changes', legend: '#0f172a → #f59e0b → #ef4444' },
  { id: 'aoi_boundary', label: 'AOI boundary', purpose: 'Selected study region (EPSG:4326)', legend: '#00E5FF Polygon' },
] as const;

export interface StudioLayerSources {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  indicesResult?: any | null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  changeResult?: any | null;
}

export function resolveStudioLayerTileUrl(layerId: string, sources: StudioLayerSources): string | null {
  const { indicesResult, changeResult } = sources;
  if (layerId === 'sentinel-2') {
    return (
      indicesResult?.layers?.rgb_composite?.tile_url ||
      (changeResult?.provider === 'sentinel-2' || !changeResult?.provider
        ? changeResult?.layers?.after_rgb?.tile_url
        : null) ||
      null
    );
  }
  if (layerId === 'sentinel-1') {
    return (
      indicesResult?.layers?.sentinel1_sar?.tile_url ||
      changeResult?.layers?.after_sar?.tile_url ||
      null
    );
  }
  if (layerId === 'landsat') {
    return (
      indicesResult?.layers?.landsat_composite?.tile_url ||
      indicesResult?.layers?.landsat?.tile_url ||
      (changeResult?.provider === 'landsat' ? changeResult?.layers?.after_rgb?.tile_url : null) ||
      null
    );
  }
  if (layerId === 'ndvi') return indicesResult?.layers?.ndvi?.tile_url || null;
  if (layerId === 'ndwi') return indicesResult?.layers?.ndwi?.tile_url || null;
  if (layerId === 'mndwi') return indicesResult?.layers?.mndwi?.tile_url || null;
  if (layerId === 'vegetation_change') return changeResult?.layers?.vegetation_change?.tile_url || null;
  if (layerId === 'water_change') return changeResult?.layers?.water_change?.tile_url || null;
  if (layerId === 'built_up_candidate') return indicesResult?.layers?.built_up_candidate?.tile_url || null;
  if (layerId === 'change_heatmap') return changeResult?.layers?.change_heatmap?.tile_url || null;
  return null;
}

export function classifyGeePanelState(params: {
  healthLoading: boolean;
  geeReady: boolean;
  requestLoading: boolean;
  errorMsg: string | null;
  emptyResult: boolean;
  hasData: boolean;
  healthMessage?: string | null;
}): GeePanelStateSummary {
  if (params.healthLoading) {
    return { state: 'checking', canRunQueries: false, bannerText: 'Checking Google Earth Engine readiness...' };
  }
  if (!params.geeReady) {
    return {
      state: 'unavailable_credentials',
      canRunQueries: false,
      bannerText:
        params.healthMessage ||
        'Google Earth Engine credentials (GEE_PROJECT_ID + service account / interactive auth) are not configured. Existing ORBINEX Sentinel-2 STAC comparison remains active.',
    };
  }
  if (params.requestLoading) {
    return { state: 'loading', canRunQueries: true, bannerText: 'Executing Earth Engine query...' };
  }
  if (params.errorMsg) {
    return { state: 'error', canRunQueries: true, bannerText: params.errorMsg };
  }
  if (params.emptyResult) {
    return { state: 'empty', canRunQueries: true, bannerText: 'No valid observations matched this AOI and date range.' };
  }
  if (params.hasData) {
    return { state: 'ready', canRunQueries: true, bannerText: null };
  }
  return { state: 'idle', canRunQueries: true, bannerText: null };
}

interface GeeIntelligencePanelProps {
  isOpen: boolean;
  onClose: () => void;
  activeAoiName?: string;
  activeBbox?: [number, number, number, number];
  activeCenter?: { lat: number; lng: number };
  onApplySharedAoi?: (aoi: { name: string; bbox: [number, number, number, number]; areaKm2: number }) => void;
  onProject2DLayer?: (tileUrl: string, opacity: number) => void;
}

export function GeeIntelligencePanel({
  isOpen,
  onClose,
  activeAoiName,
  activeBbox,
  activeCenter,
  onApplySharedAoi,
  onProject2DLayer,
}: GeeIntelligencePanelProps) {
  const dhubriPilot = getDhubriPilotAoi(10);

  const [savedAois, setSavedAois] = useState<SharedAoi[]>([]);
  const [selectedAoiId, setSelectedAoiId] = useState<string>('dhubri-assam');
  const [customBbox, setCustomBbox] = useState<[number, number, number, number] | null>(null);
  const [customAoiName, setCustomAoiName] = useState<string>('');
  const [geoJsonInput, setGeoJsonInput] = useState<string>('');
  const [showImportBox, setShowImportBox] = useState(false);

  const [provider, setProvider] = useState<'sentinel-2' | 'sentinel-1' | 'landsat'>('sentinel-2');
  const [orbitPass, setOrbitPass] = useState<'ANY' | 'ASCENDING' | 'DESCENDING'>('ANY');
  const [startDate, setStartDate] = useState('2024-01-01');
  const [endDate, setEndDate] = useState('2024-04-01');
  const [beforeStartDate, setBeforeStartDate] = useState(dhubriPilot.defaultBeforeWindow.start);
  const [beforeEndDate, setBeforeEndDate] = useState(dhubriPilot.defaultBeforeWindow.end);
  const [afterStartDate, setAfterStartDate] = useState(dhubriPilot.defaultAfterWindow.start);
  const [afterEndDate, setAfterEndDate] = useState(dhubriPilot.defaultAfterWindow.end);
  const [maxCloudCover, setMaxCloudCover] = useState(25);

  const [healthLoading, setHealthLoading] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [healthInfo, setHealthInfo] = useState<any | null>(null);
  const [requestLoading, setRequestLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [emptyResult, setEmptyResult] = useState(false);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [searchResult, setSearchResult] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [indicesResult, setIndicesResult] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [changeResult, setChangeResult] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [exportJob, setExportJob] = useState<any | null>(null);
  const [opsStatus, setOpsStatus] = useState<string | null>(null);

  const [activeLayerId, setActiveLayerId] = useState<string>('ndvi');
  const [layerVisible, setLayerVisible] = useState(true);
  const [layerOpacity, setLayerOpacity] = useState(0.75);
  const [show3DViewer, setShow3DViewer] = useState(true);
  const [showResearchModal, setShowResearchModal] = useState(false);

  const selectedSaved = savedAois.find((a) => a.aoiId === selectedAoiId);
  const effectiveBbox: [number, number, number, number] =
    customBbox ||
    (selectedAoiId === 'workspace' && activeBbox ? activeBbox : selectedSaved?.bbox || dhubriPilot.bbox);
  const effectiveName: string =
    customAoiName ||
    (selectedAoiId === 'workspace' && activeAoiName ? activeAoiName : selectedSaved?.name || dhubriPilot.name);
  const effectiveCenter =
    selectedAoiId === 'workspace' && activeCenter && !customBbox
      ? activeCenter
      : {
          lat: Number(((effectiveBbox[1] + effectiveBbox[3]) / 2).toFixed(4)),
          lng: Number(((effectiveBbox[0] + effectiveBbox[2]) / 2).toFixed(4)),
        };

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    fetch('/api/gee/health')
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled) setHealthInfo(data);
      })
      .catch(() => {
        if (!cancelled) setHealthInfo({ ok: false, configured: false, message: 'Failed to reach /api/gee/health.' });
      });
    fetch('/api/gee/aoi')
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && Array.isArray(data.aois)) setSavedAois(data.aois);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const fetchGeeHealth = async () => {
    setHealthLoading(true);
    try {
      const res = await fetch('/api/gee/health');
      const data = await res.json();
      setHealthInfo(data);
    } catch {
      setHealthInfo({ ok: false, configured: false, message: 'Failed to reach /api/gee/health.' });
    } finally {
      setHealthLoading(false);
    }
  };

  const panelSummary = classifyGeePanelState({
    healthLoading: healthLoading || (isOpen && healthInfo === null),
    geeReady: Boolean(healthInfo?.ok),
    requestLoading,
    errorMsg,
    emptyResult,
    hasData: Boolean(searchResult || indicesResult || changeResult),
    healthMessage: healthInfo?.message,
  });

  const getTileForLayer = (layerId: string): string | null =>
    resolveStudioLayerTileUrl(layerId, { indicesResult, changeResult });

  const activeTileUrl = getTileForLayer(activeLayerId);

  const handleSaveSharedAoi = async () => {
    setErrorMsg(null);
    const nameToSave = prompt('Name for shared AOI:', effectiveName);
    if (!nameToSave || nameToSave.trim().length < 2) return;
    try {
      const res = await fetch('/api/gee/aoi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: nameToSave.trim(),
          bbox: effectiveBbox,
          source: customBbox ? '3D Earth Explorer Selection' : 'ORBINEX Satellite Studio',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Failed to save AOI');
        return;
      }
      setSavedAois((prev) => [data.aoi, ...prev.filter((x) => x.aoiId !== data.aoi.aoiId)]);
      setSelectedAoiId(data.aoi.aoiId);
      setCustomBbox(null);
      setCustomAoiName('');
      onApplySharedAoi?.({ name: data.aoi.name, bbox: data.aoi.bbox, areaKm2: data.aoi.areaKm2 });
    } catch {
      setErrorMsg('Failed to save shared AOI.');
    }
  };

  const handleImportGeoJson = async () => {
    try {
      const parsed = JSON.parse(geoJsonInput);
      const res = await fetch('/api/gee/aoi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: parsed?.properties?.name || 'Imported GeoJSON AOI',
          geojson: parsed,
          source: 'User GeoJSON Import',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || 'Invalid GeoJSON AOI');
        return;
      }
      setSavedAois((prev) => [data.aoi, ...prev]);
      setSelectedAoiId(data.aoi.aoiId);
      setCustomBbox(null);
      setShowImportBox(false);
      setGeoJsonInput('');
      onApplySharedAoi?.({ name: data.aoi.name, bbox: data.aoi.bbox, areaKm2: data.aoi.areaKm2 });
    } catch {
      setErrorMsg('Invalid GeoJSON syntax.');
    }
  };

  const handleDeleteSelectedAoi = async () => {
    if (selectedAoiId === 'dhubri-assam' || selectedAoiId === 'workspace') return;
    if (!confirm(`Delete saved AOI "${effectiveName}"?`)) return;
    const res = await fetch(`/api/gee/aoi/${encodeURIComponent(selectedAoiId)}?confirm=true`, { method: 'DELETE' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      setErrorMsg(data.error || 'Failed to delete AOI.');
      return;
    }
    setSavedAois((prev) => prev.filter((a) => a.aoiId !== selectedAoiId));
    setSelectedAoiId('dhubri-assam');
  };

  const runSearch = async () => {
    setRequestLoading(true);
    setErrorMsg(null);
    setEmptyResult(false);
    try {
      const res = await fetch('/api/gee/imagery/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          orbitPass: provider === 'sentinel-1' && orbitPass !== 'ANY' ? orbitPass : undefined,
          bbox: effectiveBbox,
          aoiSource: selectedSaved?.source || dhubriPilot.source,
          startDate,
          endDate,
          maxCloudCover,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || data.message || `HTTP ${res.status}`);
        return;
      }
      setSearchResult(data);
      if ((data.total_scenes || 0) === 0) setEmptyResult(true);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'GEE search request failed.');
    } finally {
      setRequestLoading(false);
    }
  };

  const runIndices = async () => {
    setRequestLoading(true);
    setErrorMsg(null);
    setEmptyResult(false);
    try {
      const endpoint = provider === 'sentinel-1' ? '/api/gee/imagery/composite' : '/api/gee/analysis/indices';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          orbitPass: provider === 'sentinel-1' && orbitPass !== 'ANY' ? orbitPass : undefined,
          bbox: effectiveBbox,
          aoiSource: selectedSaved?.source || dhubriPilot.source,
          startDate,
          endDate,
          maxCloudCover,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data.code === 'NO_IMAGERY_FOUND') setEmptyResult(true);
        else setErrorMsg(data.error || data.message || `HTTP ${res.status}`);
        return;
      }
      setIndicesResult(data);
      setActiveLayerId(provider === 'sentinel-1' ? 'sentinel-1' : 'ndvi');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'GEE analysis failed.');
    } finally {
      setRequestLoading(false);
    }
  };

  const runChange = async () => {
    setRequestLoading(true);
    setErrorMsg(null);
    setEmptyResult(false);
    try {
      const res = await fetch('/api/gee/analysis/change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          orbitPass: provider === 'sentinel-1' && orbitPass !== 'ANY' ? orbitPass : undefined,
          bbox: effectiveBbox,
          aoiSource: selectedSaved?.source || dhubriPilot.source,
          beforeStartDate,
          beforeEndDate,
          afterStartDate,
          afterEndDate,
          maxCloudCover,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data.code === 'NO_IMAGERY_FOUND') setEmptyResult(true);
        else setErrorMsg(data.error || data.message || `HTTP ${res.status}`);
        return;
      }
      setChangeResult(data);
      setActiveLayerId('change_heatmap');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'GEE change analysis failed.');
    } finally {
      setRequestLoading(false);
    }
  };

  const runExportJob = async (format: 'geotiff' | 'geojson' | 'csv') => {
    setRequestLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/gee/analysis/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          format,
          bbox: effectiveBbox,
          startDate,
          endDate,
          maxCloudCover,
          geojsonPayload: changeResult?.change_vectors || {
            type: 'Feature',
            geometry: selectedSaved?.geometry || dhubriPilot.geojson,
            properties: { aoi: effectiveName, metrics: indicesResult?.metrics || null, comparison: changeResult?.comparison || null },
          },
        }),
      });
      const data = await res.json();
      setExportJob(data.job || null);
      if (!res.ok) setErrorMsg(data.job?.error || data.error || 'Export job did not complete.');
    } finally {
      setRequestLoading(false);
    }
  };

  const handleDownloadGeePdf = async () => {
    setRequestLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/gee/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider,
          aoiName: effectiveName,
          bbox: effectiveBbox,
          beforeStartDate,
          beforeEndDate,
          afterStartDate,
          afterEndDate,
          maxCloudCover,
          geeChangeResult: changeResult || undefined,
        }),
      });
      if (!res.ok) {
        setErrorMsg(`PDF export responded HTTP ${res.status}`);
        return;
      }
      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ORBINEX-GEE-Report-${effectiveName.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.URL.revokeObjectURL(url);
    } finally {
      setRequestLoading(false);
    }
  };

  const handlePublishReviewEvent = async () => {
    if (!changeResult?.comparison) return;
    if (!confirm('Human Review Check: Publish verified GEE change metrics to ORBINEX Operations Event Bus?')) return;
    const res = await fetch('/api/geointel/ops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'evaluate_alerts',
        aoiName: `${effectiveName} (GEE ${provider})`,
        bbox: effectiveBbox,
        metrics: {
          canopy_loss_pct: changeResult.comparison.veg_loss_pct || 0,
        },
        isDemo: false,
      }),
    });
    setOpsStatus(res.ok ? 'Published after analyst confirmation.' : `Publish failed (HTTP ${res.status}).`);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[320] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 font-mono">
      <div className="w-full max-w-6xl max-h-[92vh] bg-[#070D18] border border-[#00E5FF]/40 rounded-xl shadow-[0_0_60px_rgba(0,0,0,0.9)] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
          <div className="flex items-center gap-2.5">
            <Satellite className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                ORBINEX GOOGLE EARTH 3D + SATELLITE INTELLIGENCE STUDIO
              </h3>
              <p className="text-[9px] text-cyan-300/80">
                Sentinel-2 SR · Sentinel-1 SAR · Landsat C2 L2 · Shared AOI (EPSG:4326) · 12-Layer 2D/3D Sync
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowResearchModal(true)}
              className="px-2.5 py-1 rounded bg-[#00E5FF]/15 hover:bg-[#00E5FF]/25 border border-[#00E5FF]/40 text-[#00E5FF] text-[9px] font-bold"
            >
              GeoShiftNet Lab
            </button>
            <button
              type="button"
              onClick={fetchGeeHealth}
              disabled={healthLoading}
              className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[9px] flex items-center gap-1"
            >
              <RefreshCw className={`w-3 h-3 text-[#00E5FF] ${healthLoading ? 'animate-spin' : ''}`} />
              <span>Re-check GEE</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="w-7 h-7 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-4 text-xs">
          {panelSummary.bannerText && (
            <div
              className={`p-2.5 rounded-lg border text-[9px] space-y-1 ${
                panelSummary.state === 'unavailable_credentials'
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                  : panelSummary.state === 'error'
                    ? 'bg-red-500/10 border-red-500/40 text-red-200'
                    : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-200'
              }`}
            >
              <div className="flex items-center gap-2 font-bold uppercase tracking-wider">
                {requestLoading || healthLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <AlertTriangle className="w-3.5 h-3.5 shrink-0" />}
                <span>
                  {panelSummary.state === 'unavailable_credentials'
                    ? 'GEE Credentials Not Configured (STAC & 3D Fallback Active)'
                    : panelSummary.state.toUpperCase()}
                </span>
              </div>
              <p>{panelSummary.bannerText}</p>
            </div>
          )}

          {healthInfo?.ok && (
            <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-[9px] flex items-center justify-between">
              <span className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Authenticated GEE Project: <b>{healthInfo.config?.project_id}</b> ({healthInfo.config?.auth_mode})</span>
              </span>
              <span className="text-[8.5px] font-bold text-emerald-300">S2 · S1 · LANDSAT READY</span>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Left: Shared AOI Manager + Multi-Sensor Controls + Studio Output */}
            <div className="space-y-3">
              {/* Shared AOI Manager */}
              <div className="p-3 rounded-lg bg-black/50 border border-white/10 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-[#00E5FF]" />
                    <span>Shared AOI Manager (EPSG:4326)</span>
                  </span>
                  <div className="flex items-center gap-1">
                    <button type="button" onClick={handleSaveSharedAoi} className="px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/40 text-emerald-200 text-[8.5px] flex items-center gap-1">
                      <Plus className="w-2.5 h-2.5" /> Save AOI
                    </button>
                    <button type="button" onClick={() => setShowImportBox((v) => !v)} className="px-2 py-0.5 rounded bg-white/5 border border-white/15 text-slate-200 text-[8.5px] flex items-center gap-1">
                      <Upload className="w-2.5 h-2.5" /> Import GeoJSON
                    </button>
                    <a
                      href={`/api/gee/aoi/${encodeURIComponent(selectedAoiId)}?format=geojson`}
                      className="px-2 py-0.5 rounded bg-white/5 border border-white/15 text-cyan-200 text-[8.5px]"
                    >
                      Export
                    </a>
                    {selectedAoiId !== 'dhubri-assam' && selectedAoiId !== 'workspace' && (
                      <button type="button" onClick={handleDeleteSelectedAoi} className="p-1 rounded bg-red-500/15 border border-red-500/40 text-red-300" title="Delete AOI">
                        <Trash2 className="w-2.5 h-2.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex gap-2 items-center text-[9px]">
                  <select
                    value={selectedAoiId}
                    onChange={(e) => {
                      setSelectedAoiId(e.target.value);
                      setCustomBbox(null);
                      setCustomAoiName('');
                    }}
                    className="flex-1 bg-black/70 border border-white/20 rounded px-2 py-1 text-white"
                  >
                    {savedAois.map((a) => (
                      <option key={a.aoiId} value={a.aoiId}>
                        {a.name} ({a.areaKm2} km²){a.verified ? ' ✓' : ' (Unverified / Approx.)'}
                      </option>
                    ))}
                    {!savedAois.some((a) => a.aoiId === 'dhubri-assam') && (
                      <option value="dhubri-assam">{dhubriPilot.name} ({dhubriPilot.areaKm2} km²) (Approx. Pilot)</option>
                    )}
                    {activeBbox && <option value="workspace">Active Map AOI ({activeAoiName || 'Workspace'})</option>}
                  </select>
                  {onApplySharedAoi && (
                    <button
                      type="button"
                      onClick={() => onApplySharedAoi({ name: effectiveName, bbox: effectiveBbox, areaKm2: selectedSaved?.areaKm2 || dhubriPilot.areaKm2 })}
                      className="px-2 py-1 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-bold text-[8.5px]"
                    >
                      Sync to 2D Map
                    </button>
                  )}
                </div>

                {showImportBox && (
                  <div className="space-y-1.5 pt-1">
                    <textarea
                      value={geoJsonInput}
                      onChange={(e) => setGeoJsonInput(e.target.value)}
                      rows={3}
                      placeholder='{"type":"Polygon","coordinates":[[[89.88,25.93],[90.08,25.93],[90.08,26.11],[89.88,26.11],[89.88,25.93]]]}'
                      className="w-full bg-black/80 border border-white/20 rounded p-1.5 text-[8.5px] text-white"
                    />
                    <button type="button" onClick={handleImportGeoJson} className="px-2.5 py-1 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 text-[8.5px] font-bold">
                      Validate &amp; Import EPSG:4326 Polygon
                    </button>
                  </div>
                )}

                <div className="text-[8px] text-slate-400">
                  <b>Active:</b> {effectiveName} · [{effectiveBbox.map((n) => n.toFixed(4)).join(', ')}] · {selectedSaved?.source || dhubriPilot.source}
                  {(selectedAoiId === 'dhubri-assam' || selectedSaved?.verified === false) && (
                    <span className="block text-amber-300/90 mt-0.5">
                      {selectedSaved?.aoiId === 'dhubri-assam' || selectedAoiId === 'dhubri-assam'
                        ? dhubriPilot.boundaryNote
                        : 'User-defined AOI boundary is unverified.'}
                    </span>
                  )}
                </div>
              </div>

              {/* Multi-Sensor Search & Analysis */}
              <div className="p-3 rounded-lg bg-black/50 border border-white/10 space-y-2.5">
                <div className="grid grid-cols-3 gap-2 text-[9px]">
                  <label className="space-y-1">
                    <span className="text-slate-400 block">Satellite Provider</span>
                    <select
                      value={provider}
                      onChange={(e) => setProvider(e.target.value as 'sentinel-2' | 'sentinel-1' | 'landsat')}
                      className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white"
                    >
                      <option value="sentinel-2">Sentinel-2 SR (10m)</option>
                      <option value="sentinel-1">Sentinel-1 GRD (SAR)</option>
                      <option value="landsat">Landsat 8/9 C2 L2 (30m)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">Start Date</span>
                    <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-slate-400 block">End Date</span>
                    <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white" />
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-2 text-[8.5px]">
                  {provider === 'sentinel-1' ? (
                    <label className="space-y-1">
                      <span className="text-slate-400 block">SAR Orbit Pass</span>
                      <select value={orbitPass} onChange={(e) => setOrbitPass(e.target.value as 'ANY' | 'ASCENDING' | 'DESCENDING')} className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white">
                        <option value="ANY">Any Orbit</option>
                        <option value="ASCENDING">ASCENDING</option>
                        <option value="DESCENDING">DESCENDING</option>
                      </select>
                    </label>
                  ) : (
                    <label className="space-y-1">
                      <span className="text-slate-400 flex items-center gap-1"><Cloud className="w-2.5 h-2.5" /> Max Cloud %</span>
                      <input type="number" min={0} max={100} value={maxCloudCover} onChange={(e) => setMaxCloudCover(Number(e.target.value) || 0)} className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white" />
                    </label>
                  )}
                  <div className="space-y-1">
                    <span className="text-cyan-300 block">Before Window</span>
                    <div className="flex gap-1">
                      <input type="date" value={beforeStartDate} onChange={(e) => setBeforeStartDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                      <input type="date" value={beforeEndDate} onChange={(e) => setBeforeEndDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                    </div>
                  </div>
                  <div className="space-y-1">
                    <span className="text-emerald-300 block">After Window</span>
                    <div className="flex gap-1">
                      <input type="date" value={afterStartDate} onChange={(e) => setAfterStartDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                      <input type="date" value={afterEndDate} onChange={(e) => setAfterEndDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1.5">
                  <button type="button" disabled={!panelSummary.canRunQueries || requestLoading} onClick={runSearch} className="py-1.5 px-2 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-[9px] font-bold flex items-center justify-center gap-1 disabled:opacity-40">
                    <Search className="w-3 h-3" /> Search Scenes
                  </button>
                  <button type="button" disabled={!panelSummary.canRunQueries || requestLoading} onClick={runIndices} className="py-1.5 px-2 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-[9px] font-bold flex items-center justify-center gap-1 disabled:opacity-40">
                    <Layers className="w-3 h-3" /> {provider === 'sentinel-1' ? 'SAR Composite' : 'NDVI / NDWI / MNDWI'}
                  </button>
                  <button type="button" disabled={!panelSummary.canRunQueries || requestLoading} onClick={runChange} className="py-1.5 px-2 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[9px] font-bold flex items-center justify-center gap-1 disabled:opacity-40">
                    <Satellite className="w-3 h-3" /> Before/After Change
                  </button>
                </div>
              </div>

              {/* Export & Reporting Bar */}
              <div className="p-2.5 rounded-lg bg-black/50 border border-white/10 space-y-2 text-[8.5px]">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-slate-300 font-bold uppercase">Exports, Reports &amp; Ops Integration</span>
                  <div className="flex flex-wrap gap-1">
                    <button type="button" onClick={() => runExportJob('geotiff')} className="px-2 py-0.5 rounded bg-white/5 border border-white/15 text-slate-200">GeoTIFF Export</button>
                    <button type="button" onClick={() => runExportJob('geojson')} className="px-2 py-0.5 rounded bg-white/5 border border-white/15 text-slate-200">GeoJSON</button>
                    <button type="button" onClick={() => runExportJob('csv')} className="px-2 py-0.5 rounded bg-white/5 border border-white/15 text-slate-200">CSV</button>
                    <button type="button" onClick={handleDownloadGeePdf} className="px-2 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-bold flex items-center gap-1">
                      <FileText className="w-2.5 h-2.5" /> Evidence PDF
                    </button>
                    {changeResult?.comparison && (
                      <button type="button" onClick={handlePublishReviewEvent} className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-200 font-bold flex items-center gap-1">
                        <Send className="w-2.5 h-2.5" /> Review &amp; Alert
                      </button>
                    )}
                  </div>
                </div>
                {exportJob && (
                  <div className="text-cyan-200">
                    Job <b>{exportJob.jobId}</b> [{exportJob.format.toUpperCase()}]: <b>{exportJob.status}</b>
                    {exportJob.outputLocation && (
                      <a href={exportJob.outputLocation} target="_blank" rel="noopener noreferrer" className="ml-2 underline text-emerald-300 inline-flex items-center gap-1">
                        <Download className="w-2.5 h-2.5" /> Download
                      </a>
                    )}
                    {exportJob.error && <span className="ml-2 text-amber-300">{exportJob.error}</span>}
                  </div>
                )}
                {opsStatus && <div className="text-emerald-300">{opsStatus}</div>}
              </div>

              {/* Quantitative Metrics Display */}
              {(indicesResult?.metrics || changeResult?.comparison || searchResult?.scenes) && (
                <div className="p-2.5 rounded-lg bg-black/70 border border-emerald-500/30 space-y-1.5 text-[8.5px]">
                  {indicesResult?.metrics && (
                    <div className="grid grid-cols-3 gap-2">
                      <div className="p-1.5 rounded bg-emerald-500/10 border border-emerald-500/30">
                        <div className="text-emerald-300 font-bold">NDVI Mean</div>
                        <div className="text-white font-bold">{indicesResult.metrics.ndvi?.mean}</div>
                      </div>
                      <div className="p-1.5 rounded bg-cyan-500/10 border border-cyan-500/30">
                        <div className="text-cyan-300 font-bold">NDWI Mean</div>
                        <div className="text-white font-bold">{indicesResult.metrics.ndwi?.mean}</div>
                      </div>
                      <div className="p-1.5 rounded bg-blue-500/10 border border-blue-500/30">
                        <div className="text-blue-300 font-bold">MNDWI Mean</div>
                        <div className="text-white font-bold">{indicesResult.metrics.mndwi?.mean}</div>
                      </div>
                    </div>
                  )}
                  {changeResult?.comparison && (
                    <div className="grid grid-cols-2 gap-1.5 text-slate-200">
                      {changeResult.comparison.dndvi_mean != null && <div><b>dNDVI Mean:</b> {changeResult.comparison.dndvi_mean}</div>}
                      {changeResult.comparison.dmndwi_mean != null && <div><b>dMNDWI Mean:</b> {changeResult.comparison.dmndwi_mean}</div>}
                      {changeResult.comparison.dvv_mean_db != null && <div><b>SAR dVV Mean:</b> {changeResult.comparison.dvv_mean_db} dB</div>}
                      {changeResult.comparison.combined_change_pct != null && <div><b>Combined Change:</b> {changeResult.comparison.combined_change_pct}%</div>}
                      {changeResult.comparison.valid_overlap_pct != null && <div><b>Valid Overlap:</b> {changeResult.comparison.valid_overlap_pct}%</div>}
                    </div>
                  )}
                  {searchResult?.scenes && (
                    <div className="text-slate-300">
                      <b>Scenes ({searchResult.provider}):</b> {searchResult.total_scenes} ({searchResult.provenance?.collection_id})
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Right: Cesium 3D Viewer + Unified 12-Layer Manager */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-[#00E5FF]" />
                  <span>3D Earth Explorer &amp; Analytical Overlays</span>
                </span>
                <button
                  type="button"
                  onClick={() => setShow3DViewer((v) => !v)}
                  className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-300 text-[8.5px]"
                >
                  {show3DViewer ? 'Hide 3D Viewer' : 'Show 3D Viewer'}
                </button>
              </div>

              {show3DViewer && (
                <Cesium3DViewer
                  aoiName={effectiveName}
                  bbox={effectiveBbox}
                  center={effectiveCenter}
                  overlayTileUrl={activeTileUrl}
                  overlayVisible={layerVisible}
                  overlayOpacity={layerOpacity}
                  onSelectAoiBbox={(pickedBbox, label) => {
                    setCustomBbox(pickedBbox);
                    setCustomAoiName(label || '3D Earth Selection');
                    onApplySharedAoi?.({
                      name: label || '3D Earth Selection',
                      bbox: pickedBbox,
                      areaKm2: Number(calculateGeodesicArea(pickedBbox).areaKm2.toFixed(2)),
                    });
                  }}
                  onSwitchTo2D={() => {
                    onApplySharedAoi?.({
                      name: effectiveName,
                      bbox: effectiveBbox,
                      areaKm2: selectedSaved?.areaKm2 || dhubriPilot.areaKm2,
                    });
                    onClose();
                  }}
                />
              )}

              {/* Unified 12-Layer Manager */}
              <div className="p-2.5 rounded-lg bg-black/50 border border-white/10 space-y-2 text-[8.5px]">
                <div className="flex items-center justify-between">
                  <span className="text-slate-200 font-bold uppercase">Unified Studio Layer Manager (12 Layers)</span>
                  <div className="flex items-center gap-2">
                    <label className="flex items-center gap-1 text-slate-400">
                      <span>Opacity</span>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.05}
                        value={layerOpacity}
                        onChange={(e) => setLayerOpacity(Number(e.target.value))}
                        className="w-16 accent-[#00E5FF]"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() => setLayerVisible((v) => !v)}
                      className={`px-2 py-0.5 rounded border flex items-center gap-1 ${
                        layerVisible ? 'border-cyan-500/50 text-cyan-300 bg-cyan-500/15' : 'border-white/15 text-slate-400'
                      }`}
                    >
                      <Eye className="w-2.5 h-2.5" />
                      <span>{layerVisible ? 'Visible' : 'Hidden'}</span>
                    </button>
                    {activeTileUrl && onProject2DLayer && (
                      <button
                        type="button"
                        onClick={() => onProject2DLayer(activeTileUrl, layerOpacity)}
                        className="px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 font-bold"
                      >
                        Send to 2D Map
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-1 max-h-36 overflow-y-auto pr-1">
                  {STUDIO_LAYER_CATALOG.map((layer) => {
                    const hasTile = Boolean(getTileForLayer(layer.id)) || layer.id === 'google_3d' || layer.id === 'aoi_boundary';
                    const isSelected = activeLayerId === layer.id;
                    return (
                      <button
                        key={layer.id}
                        type="button"
                        onClick={() => setActiveLayerId(layer.id)}
                        className={`p-1.5 rounded text-left border transition-all ${
                          isSelected
                            ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-white'
                            : 'bg-white/[0.03] border-white/10 text-slate-300 hover:border-white/25'
                        }`}
                      >
                        <div className="flex items-center justify-between font-bold text-[8px]">
                          <span className="truncate">{layer.label}</span>
                          <span className={hasTile ? 'text-emerald-400' : 'text-slate-500'}>●</span>
                        </div>
                        <div className="text-[7px] text-slate-400 truncate">{layer.legend}</div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
      <GeoShiftResearchModal
        isOpen={showResearchModal}
        onClose={() => setShowResearchModal(false)}
        activeAoiName={effectiveName}
        activeAreaKm2={selectedSaved?.areaKm2 || dhubriPilot.areaKm2}
      />
    </div>
  );
}
