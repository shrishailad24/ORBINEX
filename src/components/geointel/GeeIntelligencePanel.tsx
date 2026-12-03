'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cloud,
  Download,
  Eye,
  Globe,
  Layers,
  Loader2,
  MapPin,
  RefreshCw,
  Satellite,
  Search,
  X,
} from 'lucide-react';
import { getDhubriPilotAoi } from '@/lib/gee/dhubri-pilot';
import { Cesium3DViewer } from './Cesium3DViewer';

export type GeeUiState = 'checking' | 'unavailable_credentials' | 'idle' | 'loading' | 'empty' | 'error' | 'ready';

export interface GeePanelStateSummary {
  state: GeeUiState;
  canRunQueries: boolean;
  bannerText: string | null;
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
    return { state: 'empty', canRunQueries: true, bannerText: 'No cloud-free Sentinel-2 scenes matched this AOI and date range.' };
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
}

export function GeeIntelligencePanel({
  isOpen,
  onClose,
  activeAoiName,
  activeBbox,
  activeCenter,
}: GeeIntelligencePanelProps) {
  const dhubriPilot = getDhubriPilotAoi(10);

  const [aoiChoice, setAoiChoice] = useState<'dhubri' | 'workspace'>('dhubri');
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

  const [selectedLayer, setSelectedLayer] = useState<'rgb' | 'ndvi' | 'ndwi' | 'dndvi' | 'dndwi'>('ndvi');
  const [layerVisible, setLayerVisible] = useState(true);
  const [show3DViewer, setShow3DViewer] = useState(true);

  const effectiveBbox = aoiChoice === 'workspace' && activeBbox ? activeBbox : dhubriPilot.bbox;
  const effectiveName = aoiChoice === 'workspace' && activeAoiName ? activeAoiName : dhubriPilot.name;
  const effectiveCenter =
    aoiChoice === 'workspace' && activeCenter
      ? activeCenter
      : {
          lat: Number(((effectiveBbox[1] + effectiveBbox[3]) / 2).toFixed(4)),
          lng: Number(((effectiveBbox[0] + effectiveBbox[2]) / 2).toFixed(4)),
        };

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
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const panelSummary = classifyGeePanelState({
    healthLoading: healthLoading || (isOpen && healthInfo === null),
    geeReady: Boolean(healthInfo?.ok),
    requestLoading,
    errorMsg,
    emptyResult,
    hasData: Boolean(searchResult || indicesResult || changeResult),
    healthMessage: healthInfo?.message,
  });

  const runSearch = async () => {
    setRequestLoading(true);
    setErrorMsg(null);
    setEmptyResult(false);
    try {
      const res = await fetch('/api/gee/imagery/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          aoiId: aoiChoice === 'dhubri' ? 'dhubri-assam' : undefined,
          bbox: effectiveBbox,
          aoiSource: aoiChoice === 'dhubri' ? dhubriPilot.source : `ORBINEX Active Workspace AOI (${effectiveName})`,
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
      const res = await fetch('/api/gee/analysis/indices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          aoiId: aoiChoice === 'dhubri' ? 'dhubri-assam' : undefined,
          bbox: effectiveBbox,
          aoiSource: aoiChoice === 'dhubri' ? dhubriPilot.source : `ORBINEX Active Workspace AOI (${effectiveName})`,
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
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'GEE NDVI/NDWI computation failed.');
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
          aoiId: aoiChoice === 'dhubri' ? 'dhubri-assam' : undefined,
          bbox: effectiveBbox,
          aoiSource: aoiChoice === 'dhubri' ? dhubriPilot.source : `ORBINEX Active Workspace AOI (${effectiveName})`,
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
      setSelectedLayer('dndvi');
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'GEE change analysis failed.');
    } finally {
      setRequestLoading(false);
    }
  };

  if (!isOpen) return null;

  const activeTileUrl =
    selectedLayer === 'rgb'
      ? indicesResult?.layers?.rgb_composite?.tile_url || changeResult?.layers?.after_rgb?.tile_url
      : selectedLayer === 'ndvi'
        ? indicesResult?.layers?.ndvi?.tile_url
        : selectedLayer === 'ndwi'
          ? indicesResult?.layers?.ndwi?.tile_url
          : selectedLayer === 'dndvi'
            ? changeResult?.layers?.dndvi?.tile_url
            : changeResult?.layers?.dndwi?.tile_url;

  return (
    <div className="fixed inset-0 z-[320] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4 font-mono">
      <div className="w-full max-w-5xl max-h-[90vh] bg-[#070D18] border border-[#00E5FF]/40 rounded-xl shadow-[0_0_60px_rgba(0,0,0,0.9)] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
          <div className="flex items-center gap-2.5">
            <Satellite className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                GOOGLE EARTH ENGINE (GEE) &amp; CESIUM 3D WORKSPACE
              </h3>
              <p className="text-[9px] text-cyan-300/80">
                Sentinel-2 SR (`COPERNICUS/S2_SR_HARMONIZED`) • NDVI (`B8,B4`) • McFeeters NDWI (`B3,B8`) • Optional Cesium 3D
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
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
          {/* Status / Credential Banner */}
          {panelSummary.bannerText && (
            <div
              className={`p-3 rounded-lg border text-[9.5px] space-y-1.5 ${
                panelSummary.state === 'unavailable_credentials'
                  ? 'bg-amber-500/10 border-amber-500/40 text-amber-200'
                  : panelSummary.state === 'error'
                    ? 'bg-red-500/10 border-red-500/40 text-red-200'
                    : 'bg-cyan-500/10 border-cyan-500/30 text-cyan-200'
              }`}
            >
              <div className="flex items-center gap-2 font-bold uppercase tracking-wider">
                {requestLoading || healthLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>
                  {panelSummary.state === 'unavailable_credentials'
                    ? 'GEE Credentials Not Configured (Fallback Preserved)'
                    : panelSummary.state.toUpperCase()}
                </span>
              </div>
              <p className="text-[9px] leading-relaxed">{panelSummary.bannerText}</p>
              {Array.isArray(healthInfo?.setup_requirements) && !healthInfo?.ok && (
                <ul className="list-disc pl-4 space-y-0.5 text-[8.5px] text-amber-100/90">
                  {healthInfo.setup_requirements.map((step: string, idx: number) => (
                    <li key={idx}>{step}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {healthInfo?.ok && (
            <div className="p-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-[9.5px] flex items-center justify-between">
              <span className="flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                <span>Authenticated GEE Project: <b>{healthInfo.config?.project_id}</b> ({healthInfo.config?.auth_mode})</span>
              </span>
              <span className="text-[8.5px] font-bold text-emerald-300">S2_SR_HARMONIZED READY</span>
            </div>
          )}

          {/* Controls Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Left Column: AOI, Dates, Actions & Layers */}
            <div className="space-y-3 p-3 rounded-lg bg-black/50 border border-white/10">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-[#00E5FF]" />
                  <span>1. Target AOI Selection</span>
                </span>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setAoiChoice('dhubri')}
                    className={`px-2 py-0.5 rounded text-[8.5px] border ${
                      aoiChoice === 'dhubri'
                        ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-white font-bold'
                        : 'bg-white/5 border-white/15 text-slate-400'
                    }`}
                  >
                    Dhubri Pilot
                  </button>
                  {activeBbox && (
                    <button
                      type="button"
                      onClick={() => setAoiChoice('workspace')}
                      className={`px-2 py-0.5 rounded text-[8.5px] border ${
                        aoiChoice === 'workspace'
                          ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-white font-bold'
                          : 'bg-white/5 border-white/15 text-slate-400'
                      }`}
                    >
                      Active Map AOI
                    </button>
                  )}
                </div>
              </div>

              <div className="p-2 rounded bg-white/[0.03] border border-white/10 text-[8.5px] text-slate-300 space-y-0.5">
                <div><b>AOI:</b> {effectiveName} ({dhubriPilot.crs})</div>
                <div><b>BBOX:</b> [{effectiveBbox.map((n) => n.toFixed(4)).join(', ')}]</div>
                <div className="text-slate-400">
                  <b>Source:</b> {aoiChoice === 'dhubri' ? dhubriPilot.source : 'Active ORBINEX Satellite Workspace AOI'}
                </div>
              </div>

              {/* Single Window Controls */}
              <div className="grid grid-cols-3 gap-2 text-[9px]">
                <label className="space-y-1">
                  <span className="text-slate-400 block">Start Date</span>
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400 block">End Date</span>
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-slate-400 flex items-center gap-1">
                    <Cloud className="w-2.5 h-2.5" /> Max Cloud %
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    value={maxCloudCover}
                    onChange={(e) => setMaxCloudCover(Number(e.target.value) || 0)}
                    className="w-full bg-black/70 border border-white/20 rounded px-1.5 py-1 text-white"
                  />
                </label>
              </div>

              {/* Before/After Windows */}
              <div className="grid grid-cols-2 gap-2 text-[8.5px] pt-1 border-t border-white/10">
                <div className="space-y-1">
                  <span className="text-cyan-300 font-bold block">Before Window</span>
                  <div className="flex gap-1">
                    <input type="date" value={beforeStartDate} onChange={(e) => setBeforeStartDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                    <input type="date" value={beforeEndDate} onChange={(e) => setBeforeEndDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                  </div>
                </div>
                <div className="space-y-1">
                  <span className="text-emerald-300 font-bold block">After Window</span>
                  <div className="flex gap-1">
                    <input type="date" value={afterStartDate} onChange={(e) => setAfterStartDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                    <input type="date" value={afterEndDate} onChange={(e) => setAfterEndDate(e.target.value)} className="w-full bg-black/70 border border-white/20 rounded px-1 py-0.5 text-white" />
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="grid grid-cols-3 gap-1.5 pt-1">
                <button
                  type="button"
                  disabled={!panelSummary.canRunQueries || requestLoading}
                  onClick={runSearch}
                  className="py-1.5 px-2 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-[9px] font-bold flex items-center justify-center gap-1 disabled:opacity-40"
                >
                  <Search className="w-3 h-3" />
                  <span>Search S2</span>
                </button>
                <button
                  type="button"
                  disabled={!panelSummary.canRunQueries || requestLoading}
                  onClick={runIndices}
                  className="py-1.5 px-2 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-200 text-[9px] font-bold flex items-center justify-center gap-1 disabled:opacity-40"
                >
                  <Layers className="w-3 h-3" />
                  <span>NDVI / NDWI</span>
                </button>
                <button
                  type="button"
                  disabled={!panelSummary.canRunQueries || requestLoading}
                  onClick={runChange}
                  className="py-1.5 px-2 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[9px] font-bold flex items-center justify-center gap-1 disabled:opacity-40"
                >
                  <Satellite className="w-3 h-3" />
                  <span>B/A Change</span>
                </button>
              </div>

              {/* Layer Selector & Visibility */}
              <div className="p-2 rounded bg-white/[0.03] border border-white/10 space-y-1.5 text-[8.5px]">
                <div className="flex items-center justify-between">
                  <span className="text-slate-300 font-bold uppercase">Analysis Layer &amp; Visibility</span>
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
                </div>
                <div className="flex flex-wrap gap-1">
                  {(['rgb', 'ndvi', 'ndwi', 'dndvi', 'dndwi'] as const).map((layerKey) => (
                    <button
                      key={layerKey}
                      type="button"
                      onClick={() => setSelectedLayer(layerKey)}
                      className={`px-2 py-0.5 rounded uppercase border ${
                        selectedLayer === layerKey
                          ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-white font-bold'
                          : 'bg-white/5 border-white/15 text-slate-400'
                      }`}
                    >
                      {layerKey}
                    </button>
                  ))}
                </div>
                {layerVisible && activeTileUrl && (
                  <div className="text-[8px] text-emerald-300 break-all">
                    Tile Layer Ready: <span className="text-slate-300">{activeTileUrl}</span>
                  </div>
                )}
              </div>

              {/* Quantitative Output & Provenance */}
              {(indicesResult?.metrics || changeResult?.comparison || searchResult?.scenes) && (
                <div className="p-2.5 rounded bg-black/70 border border-emerald-500/30 space-y-2 text-[8.5px]">
                  {indicesResult?.metrics && (
                    <div className="grid grid-cols-2 gap-2">
                      <div className="p-1.5 rounded bg-emerald-500/10 border border-emerald-500/30">
                        <div className="text-emerald-300 font-bold">NDVI Mean ({indicesResult.metrics.ndvi.bands.join(',')})</div>
                        <div className="text-white text-xs font-bold">{indicesResult.metrics.ndvi.mean}</div>
                      </div>
                      <div className="p-1.5 rounded bg-cyan-500/10 border border-cyan-500/30">
                        <div className="text-cyan-300 font-bold">NDWI Mean ({indicesResult.metrics.ndwi.bands.join(',')})</div>
                        <div className="text-white text-xs font-bold">{indicesResult.metrics.ndwi.mean}</div>
                      </div>
                    </div>
                  )}
                  {changeResult?.comparison && (
                    <div className="grid grid-cols-2 gap-2">
                      <div><b>dNDVI Mean:</b> {changeResult.comparison.dndvi_mean}</div>
                      <div><b>dNDWI Mean:</b> {changeResult.comparison.dndwi_mean}</div>
                      <div><b>Veg Loss (&lt;-0.15):</b> {changeResult.comparison.veg_loss_pct}%</div>
                      <div><b>Veg Gain (&gt;+0.15):</b> {changeResult.comparison.veg_gain_pct}%</div>
                    </div>
                  )}
                  {searchResult?.scenes && (
                    <div className="text-slate-300">
                      <b>Matched Scenes:</b> {searchResult.total_scenes} ({searchResult.provenance?.collection_id})
                    </div>
                  )}
                  {(indicesResult?.exports?.geotiff_url || changeResult?.exports?.geotiff_url) && (
                    <a
                      href={changeResult?.exports?.geotiff_url || indicesResult?.exports?.geotiff_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-cyan-300 hover:underline"
                    >
                      <Download className="w-3 h-3" />
                      <span>Download Computed GeoTIFF Export</span>
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Right Column: Optional CesiumJS 3D Scene */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-[#00E5FF]" />
                  <span>2. Optional 3D Visualization Mode</span>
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
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
