'use client';

import React, { useState } from 'react';
import { CheckCircle2, Eye, Layers, RotateCcw, SlidersHorizontal, Sparkles, Trash2 } from 'lucide-react';

export interface GeoDetectChallengeClient {
  siteId: string;
  title: string;
  continent: string;
  country: string;
  biome: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Expert';
  geodesicAreaKm2: number;
  utmCrs: string;
  beforeDate: string;
  afterDate: string;
  beforeImageUrl: string;
  afterImageUrl: string;
  aiOverlayUrl: string;
  aiPredictedChangedPct: number;
  aiModelProvenance: string;
  datasetSource: string;
  license: string;
}

interface GeoDetectScoreResponse {
  score: number;
  maxScore: number;
  precision: number;
  recall: number;
  iou: number;
  f1: number;
  categoryMatch: boolean;
  aiAgreementIoU: number;
  playerChangedPct: number;
  referenceChangedPct: number;
  aiPredictedChangedPct: number;
  dominantCategory: string;
  explanation: string;
  refOverlayUrl: string;
  aiOverlayUrl: string;
  worldcoverClassShares: Record<string, number>;
}

const CHANGE_CATEGORIES = [
  'Deforestation / Vegetation Loss',
  'Urban Expansion / Impervious Shift',
  'Water-body Change',
  'Agricultural / Greening Change',
  'Burned Areas',
  'Low-Magnitude / Seasonal Bare-Soil Shift',
];

export function GeoDetectGame({
  challenges,
  playerId,
  displayName,
  initialSiteId,
  onScored,
}: {
  challenges: GeoDetectChallengeClient[];
  playerId: string;
  displayName: string;
  initialSiteId?: string;
  onScored: (res: Record<string, unknown>) => void;
}) {
  const [selectedId, setSelectedId] = useState<string>(initialSiteId || challenges[0]?.siteId || '');
  const [swipePct, setSwipePct] = useState(50);
  const [showAiOverlay, setShowAiOverlay] = useState(false);
  const [showRefOverlay, setShowRefOverlay] = useState(false);
  const [activePoly, setActivePoly] = useState<Array<[number, number]>>([]);
  const [completedPolys, setCompletedPolys] = useState<Array<Array<[number, number]>>>([]);
  const [selectedCategory, setSelectedCategory] = useState(CHANGE_CATEGORIES[0]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GeoDetectScoreResponse | null>(null);

  const challenge = challenges.find((c) => c.siteId === selectedId) || challenges[0];
  if (!challenge) return <div className="p-4 text-slate-400">No GeoDetect scenes loaded.</div>;

  const handleSelectScene = (siteId: string) => {
    setSelectedId(siteId);
    setActivePoly([]);
    setCompletedPolys([]);
    setResult(null);
    setShowRefOverlay(false);
    setError(null);
  };

  const handleCanvasClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    setActivePoly((prev) => [...prev, [Number(x.toFixed(4)), Number(y.toFixed(4))]]);
    setError(null);
  };

  const handleCompletePoly = () => {
    if (activePoly.length < 3) {
      setError('Click at least 3 vertices on the satellite imagery to close a polygon.');
      return;
    }
    setCompletedPolys((prev) => [...prev, activePoly]);
    setActivePoly([]);
    setError(null);
  };

  const handleSubmit = async () => {
    const allPolys = activePoly.length >= 3 ? [...completedPolys, activePoly] : completedPolys;
    if (allPolys.length === 0) {
      setError('Draw a polygon (>= 3 clicks) over detected change before submitting.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/geogames/score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameId: 'geodetect',
          playerId,
          displayName,
          siteId: challenge.siteId,
          polygons: allPolys,
          selectedCategory,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Scoring failed.');
      setResult(data.result);
      setShowRefOverlay(true);
      onScored(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Score submission failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Scene selector */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white/[0.03] border border-white/10 rounded-lg p-3">
        <div>
          <h3 className="text-sm font-bold text-white">GeoDetect — Satellite Change Detective</h3>
          <p className="text-[11px] text-slate-400">
            Slide between Before/After Sentinel-2 imagery, outline changed surfaces, and test against measured spectral masks &amp; GeoShiftNet AI.
          </p>
        </div>
        <select
          aria-label="Select GeoDetect Region"
          value={challenge.siteId}
          onChange={(e) => handleSelectScene(e.target.value)}
          className="px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-xs text-white"
        >
          {challenges.map((c) => (
            <option key={c.siteId} value={c.siteId}>
              [{c.difficulty}] {c.title}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Interactive Satellite Swipe + Polygon Drawing Canvas */}
        <div className="lg:col-span-7 space-y-2.5">
          <div className="relative w-full aspect-square max-h-[430px] mx-auto rounded-lg overflow-hidden border border-cyan-500/35 bg-black select-none">
            <img src={challenge.afterImageUrl} alt={`After ${challenge.afterDate}`} className="absolute inset-0 w-full h-full object-cover" />
            <div className="absolute inset-0 overflow-hidden" style={{ width: `${swipePct}%` }}>
              <img
                src={challenge.beforeImageUrl}
                alt={`Before ${challenge.beforeDate}`}
                className="w-full h-full object-cover max-w-none"
                style={{ width: swipePct > 0 ? `${(100 / swipePct) * 100}%` : '100%' }}
              />
            </div>

            {showAiOverlay && (
              <img
                src={challenge.aiOverlayUrl}
                alt="GeoShiftNet AI model prediction overlay"
                className="absolute inset-0 w-full h-full object-cover pointer-events-none opacity-85"
              />
            )}
            {showRefOverlay && result && (
              <img
                src={result.refOverlayUrl}
                alt="Measured Sentinel-2 spectral change reference"
                className="absolute inset-0 w-full h-full object-cover pointer-events-none opacity-85"
              />
            )}

            {/* Divider handle */}
            <div className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 pointer-events-none" style={{ left: `${swipePct}%` }} />

            {/* Drawing SVG canvas */}
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              onClick={handleCanvasClick}
              className="absolute inset-0 w-full h-full cursor-crosshair"
              aria-label="Polygon drawing canvas over satellite imagery"
            >
              {completedPolys.map((poly, idx) => (
                <polygon
                  key={`done-${idx}`}
                  points={poly.map(([x, y]) => `${x * 100},${y * 100}`).join(' ')}
                  fill="rgba(250, 204, 21, 0.25)"
                  stroke="#facc15"
                  strokeWidth="0.9"
                />
              ))}
              {activePoly.length > 0 && (
                <>
                  <polyline
                    points={activePoly.map(([x, y]) => `${x * 100},${y * 100}`).join(' ')}
                    fill="rgba(34, 211, 238, 0.2)"
                    stroke="#22d3ee"
                    strokeWidth="0.9"
                  />
                  {activePoly.map(([x, y], idx) => (
                    <circle key={`pt-${idx}`} cx={x * 100} cy={y * 100} r="1.4" fill="#22d3ee" />
                  ))}
                </>
              )}
            </svg>

            <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-white/15 text-[10px] text-cyan-200 pointer-events-none">
              BEFORE {challenge.beforeDate}
            </div>
            <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/75 border border-white/15 text-[10px] text-emerald-200 pointer-events-none">
              AFTER {challenge.afterDate}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 px-2">
            <SlidersHorizontal className="w-3.5 h-3.5 text-cyan-400" />
            <span className="text-[11px] text-slate-300">Swipe {swipePct}%</span>
            <input
              type="range"
              min={0}
              max={100}
              value={swipePct}
              onChange={(e) => setSwipePct(Number(e.target.value))}
              aria-label="Before and After Swipe Slider"
              className="flex-1 accent-cyan-400"
            />
          </div>
        </div>

        {/* Right: Controls & Evaluation */}
        <div className="lg:col-span-5 space-y-3">
          <div className="p-3 rounded-lg bg-white/[0.03] border border-white/10 space-y-2.5 text-[11px]">
            <div className="font-semibold text-white">1. Click satellite canvas to outline change zones</div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={handleCompletePoly}
                disabled={activePoly.length < 3}
                className="px-2.5 py-1 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 disabled:opacity-40"
              >
                Finish Polygon ({activePoly.length} pts)
              </button>
              <button
                type="button"
                onClick={() => setActivePoly((prev) => prev.slice(0, -1))}
                disabled={activePoly.length === 0}
                className="px-2 py-1 rounded bg-white/5 border border-white/10 text-slate-300 disabled:opacity-40 flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" /> Undo Point
              </button>
              <button
                type="button"
                onClick={() => { setActivePoly([]); setCompletedPolys([]); setResult(null); }}
                className="px-2 py-1 rounded bg-white/5 border border-white/10 text-slate-300 flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" /> Clear ({completedPolys.length})
              </button>
            </div>

            <div className="pt-1">
              <label className="block font-semibold text-white mb-1">2. Classify primary change driver</label>
              <select
                value={selectedCategory}
                onChange={(e) => setSelectedCategory(e.target.value)}
                aria-label="Change category"
                className="w-full px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-xs text-white"
              >
                {CHANGE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div className="pt-1 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setShowAiOverlay((v) => !v)}
                className={`px-2.5 py-1 rounded border text-[11px] flex items-center gap-1 ${
                  showAiOverlay ? 'bg-cyan-500/25 border-cyan-400 text-cyan-200' : 'bg-white/5 border-white/15 text-slate-300'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                {showAiOverlay ? 'Hide GeoShiftNet AI Suggestion' : 'Show GeoShiftNet AI Suggestion'}
              </button>
              {result && (
                <button
                  type="button"
                  onClick={() => setShowRefOverlay((v) => !v)}
                  className={`px-2.5 py-1 rounded border text-[11px] flex items-center gap-1 ${
                    showRefOverlay ? 'bg-rose-500/25 border-rose-400 text-rose-200' : 'bg-white/5 border-white/15 text-slate-300'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  {showRefOverlay ? 'Hide Reference Mask' : 'Show Reference Mask'}
                </button>
              )}
            </div>

            {showAiOverlay && (
              <div className="p-2 rounded bg-cyan-950/30 border border-cyan-500/25 text-[10px] text-cyan-200">
                <strong>AI Suggestion Only:</strong> GeoShiftNet_Global_SpectralFusion_v1 flagged {challenge.aiPredictedChangedPct}% transition area. AI outputs are model predictions, not guaranteed ground truth.
              </div>
            )}

            {error && <div className="p-2 rounded bg-rose-950/40 border border-rose-500/40 text-rose-200">{error}</div>}

            <button
              type="button"
              disabled={submitting}
              onClick={handleSubmit}
              className="w-full py-2 rounded-lg bg-[#00E5FF] hover:bg-[#33ecff] text-slate-950 font-bold text-xs transition"
            >
              {submitting ? 'Scoring Spatial Precision & Recall...' : 'Submit Annotation & Score'}
            </button>
          </div>

          <div className="p-2.5 rounded bg-black/40 border border-white/10 text-[10px] text-slate-400 space-y-1">
            <div><Layers className="w-3 h-3 inline mr-1 text-cyan-400" />{challenge.datasetSource}</div>
            <div>Footprint: {challenge.geodesicAreaKm2} km² • Projection: {challenge.utmCrs} • {challenge.license}</div>
          </div>

          {result && (
            <div className="p-3 rounded-lg bg-emerald-950/25 border border-emerald-500/35 space-y-2 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-300 flex items-center gap-1">
                  <CheckCircle2 className="w-4 h-4" /> Score: {result.score} / {result.maxScore}
                </span>
                <span className={result.categoryMatch ? 'text-emerald-300 font-semibold' : 'text-amber-300'}>
                  {result.categoryMatch ? 'Driver Matched (+300)' : `Driver: ${result.dominantCategory}`}
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-center text-[10px]">
                <div className="p-1.5 rounded bg-black/40">
                  <div className="text-slate-400">Precision</div>
                  <div className="font-bold text-white">{(result.precision * 100).toFixed(1)}%</div>
                </div>
                <div className="p-1.5 rounded bg-black/40">
                  <div className="text-slate-400">Recall</div>
                  <div className="font-bold text-white">{(result.recall * 100).toFixed(1)}%</div>
                </div>
                <div className="p-1.5 rounded bg-black/40">
                  <div className="text-slate-400">IoU</div>
                  <div className="font-bold text-white">{(result.iou * 100).toFixed(1)}%</div>
                </div>
                <div className="p-1.5 rounded bg-black/40">
                  <div className="text-slate-400">F1</div>
                  <div className="font-bold text-white">{(result.f1 * 100).toFixed(1)}%</div>
                </div>
              </div>
              <p className="text-slate-300 leading-relaxed text-[10.5px]">{result.explanation}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
