'use client';

import React, { useState } from 'react';
import { Compass, MapPin, Mountain, Sprout, Waves } from 'lucide-react';

export interface GeoGuessChallengeClient {
  siteId: string;
  mysteryTitle: string;
  difficulty: 'Beginner' | 'Intermediate' | 'Expert';
  utmZoneBand: string;
  geodesicAreaKm2: number;
  afterDate: string;
  imageUrl: string;
  terrainClues: {
    elevationRangeM: [number, number];
    meanSlopeDeg: number;
    meanNdvi: number;
    surfaceWaterPct: number;
  };
  datasetSource: string;
  license: string;
}

interface GeoGuessResult {
  score: number;
  maxScore: number;
  distanceKm: number;
  countryMatch: boolean;
  actualLat: number;
  actualLng: number;
  actualCountry: string;
  actualCity: string;
  actualContinent: string;
  actualBiome: string;
  explanation: string;
}

function latLngToPct(lat: number, lng: number): [number, number] {
  return [((lng + 180) / 360) * 100, ((90 - lat) / 180) * 100];
}

export function GeoGuessGame({
  challenges,
  countriesList,
  playerId,
  displayName,
  onScored,
}: {
  challenges: GeoGuessChallengeClient[];
  countriesList: string[];
  playerId: string;
  displayName: string;
  onScored: (res: Record<string, unknown>) => void;
}) {
  const [selectedId, setSelectedId] = useState(challenges[0]?.siteId || '');
  const [guessLat, setGuessLat] = useState<number>(20);
  const [guessLng, setGuessLng] = useState<number>(10);
  const [hasPinned, setHasPinned] = useState(false);
  const [guessedCountry, setGuessedCountry] = useState('');
  const [revealCluesCount, setRevealCluesCount] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GeoGuessResult | null>(null);

  const challenge = challenges.find((c) => c.siteId === selectedId) || challenges[0];
  if (!challenge) return <div className="p-4 text-slate-400">No GeoGuess scenes available.</div>;

  const handleSelectScene = (siteId: string) => {
    setSelectedId(siteId);
    setHasPinned(false);
    setGuessedCountry('');
    setRevealCluesCount(1);
    setResult(null);
    setError(null);
  };

  const handleMapClick = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const yPct = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    setGuessLng(Number((xPct * 360 - 180).toFixed(3)));
    setGuessLat(Number((90 - yPct * 180).toFixed(3)));
    setHasPinned(true);
    setError(null);
  };

  const handleSubmit = async () => {
    if (!hasPinned) {
      setError('Click anywhere on the World Coordinate Map to drop your location pin first.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/geogames/score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameId: 'geoguess',
          playerId,
          displayName,
          siteId: challenge.siteId,
          guessLat,
          guessLng,
          guessedCountry,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Failed to score location guess.');
      setResult(data.result);
      onScored(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Submission error.');
    } finally {
      setSubmitting(false);
    }
  };

  const [gxPct, gyPct] = latLngToPct(guessLat, guessLng);
  const actualPct = result ? latLngToPct(result.actualLat, result.actualLng) : null;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white/[0.03] border border-white/10 rounded-lg p-3">
        <div>
          <h3 className="text-sm font-bold text-white">GeoGuess AI — Global Location Challenge</h3>
          <p className="text-[11px] text-slate-400">
            Analyze real Sentinel-2 optical texture plus GLO-30 topography clues and drop your pin on the equirectangular globe.
          </p>
        </div>
        <select
          aria-label="Select Mystery Satellite Scene"
          value={challenge.siteId}
          onChange={(e) => handleSelectScene(e.target.value)}
          className="px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-xs text-white"
        >
          {challenges.map((c) => (
            <option key={c.siteId} value={c.siteId}>{c.mysteryTitle}</option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left: Mystery EO Image + Verified Physical Clues */}
        <div className="lg:col-span-5 space-y-3">
          <div className="relative w-full aspect-square max-h-[300px] mx-auto rounded-lg overflow-hidden border border-cyan-500/35 bg-black">
            <img src={challenge.imageUrl} alt={challenge.mysteryTitle} className="w-full h-full object-cover" />
            <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/75 border border-white/15 text-[10px] text-cyan-200">
              Captured {challenge.afterDate} • {challenge.geodesicAreaKm2} km²
            </div>
          </div>

          <div className="p-3 rounded-lg bg-white/[0.03] border border-white/10 space-y-2 text-[11px]">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-white flex items-center gap-1">
                <Compass className="w-3.5 h-3.5 text-cyan-400" /> Geospatial Clues ({revealCluesCount}/3)
              </span>
              {revealCluesCount < 3 && (
                <button
                  type="button"
                  onClick={() => setRevealCluesCount((c) => Math.min(3, c + 1))}
                  className="px-2 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/35 text-cyan-200 text-[10px]"
                >
                  Reveal Next Clue
                </button>
              )}
            </div>
            <div className="space-y-1.5 text-slate-300 text-[10.5px]">
              <div className="flex items-center gap-1.5">
                <Mountain className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                <span>
                  Copernicus GLO-30 Elevation: <strong>{challenge.terrainClues.elevationRangeM[0]}–{challenge.terrainClues.elevationRangeM[1]} m</strong> (Mean slope {challenge.terrainClues.meanSlopeDeg}°)
                </span>
              </div>
              {revealCluesCount >= 2 && (
                <div className="flex items-center gap-1.5">
                  <Sprout className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                  <span>
                    Measured Sentinel-2 Mean NDVI: <strong>{challenge.terrainClues.meanNdvi}</strong>
                  </span>
                </div>
              )}
              {revealCluesCount >= 3 && (
                <div className="flex items-center gap-1.5">
                  <Waves className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                  <span>
                    Surface Water Cover (MNDWI): <strong>{challenge.terrainClues.surfaceWaterPct}%</strong> • UTM Band: {challenge.utmZoneBand}
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right: World Coordinate Map + Guess Form */}
        <div className="lg:col-span-7 space-y-3">
          <div className="p-2.5 rounded-lg bg-[#050C17] border border-white/15 space-y-2">
            <div className="flex items-center justify-between text-[10.5px] text-slate-300">
              <span>Click Global Map to drop coordinate guess</span>
              <span className="font-mono text-cyan-300">
                {hasPinned ? `Pin: ${guessLat.toFixed(2)}°, ${guessLng.toFixed(2)}°` : 'No pin placed yet'}
              </span>
            </div>

            <svg
              viewBox="0 0 100 50"
              onClick={handleMapClick}
              aria-label="Global equirectangular guess map"
              className="w-full h-auto rounded border border-white/10 bg-[#081526] cursor-crosshair"
            >
              {/* Equator & Prime Meridian graticule */}
              <line x1="0" y1="25" x2="100" y2="25" stroke="rgba(255,255,255,0.12)" strokeWidth="0.2" />
              <line x1="50" y1="0" x2="50" y2="50" stroke="rgba(255,255,255,0.12)" strokeWidth="0.2" />
              {/* Schematic Continental Polygons for Visual Orientation (WGS84 Equirectangular) */}
              <polygon points="8,7 27,7 29,21 20,24 12,18" fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.4)" strokeWidth="0.25" />
              <polygon points="27,25 36,27 33,42 26,38" fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.4)" strokeWidth="0.25" />
              <polygon points="46,7 58,7 59,16 46,16" fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.4)" strokeWidth="0.25" />
              <polygon points="45,17 59,17 61,34 49,36 44,24" fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.4)" strokeWidth="0.25" />
              <polygon points="59,7 90,7 91,26 68,28 58,20" fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.4)" strokeWidth="0.25" />
              <polygon points="79,30 92,30 91,41 79,40" fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.4)" strokeWidth="0.25" />

              {actualPct && hasPinned && (
                <line
                  x1={gxPct}
                  y1={gyPct * 0.5}
                  x2={actualPct[0]}
                  y2={actualPct[1] * 0.5}
                  stroke="#facc15"
                  strokeDasharray="1,0.8"
                  strokeWidth="0.4"
                />
              )}
              {hasPinned && (
                <circle cx={gxPct} cy={gyPct * 0.5} r="1.2" fill="#22d3ee" stroke="#000" strokeWidth="0.3" />
              )}
              {actualPct && (
                <circle cx={actualPct[0]} cy={actualPct[1] * 0.5} r="1.4" fill="#10b981" stroke="#fff" strokeWidth="0.3" />
              )}
            </svg>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <div>
                <label className="block text-[10px] text-slate-400 mb-0.5">Optional Country Bonus (+500 pts)</label>
                <select
                  value={guessedCountry}
                  onChange={(e) => setGuessedCountry(e.target.value)}
                  aria-label="Guess country"
                  className="w-full px-2 py-1.5 rounded bg-black/70 border border-white/15 text-xs text-white"
                >
                  <option value="">-- Select Country --</option>
                  {countriesList.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
              </div>
              <div className="flex items-end">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleSubmit}
                  className="w-full py-1.5 rounded-lg bg-[#00E5FF] hover:bg-[#33ecff] text-slate-950 font-bold text-xs flex items-center justify-center gap-1"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  {submitting ? 'Calculating Haversine Distance...' : 'Submit Location Guess'}
                </button>
              </div>
            </div>
          </div>

          {error && <div className="p-2 rounded bg-rose-950/40 border border-rose-500/40 text-rose-200 text-xs">{error}</div>}

          {result && (
            <div className="p-3 rounded-lg bg-emerald-950/25 border border-emerald-500/35 space-y-1.5 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="font-bold text-emerald-300">
                  Score: {result.score} / {result.maxScore}
                </span>
                <span className="font-mono text-amber-200">
                  Error Distance: {result.distanceKm.toLocaleString()} km
                </span>
              </div>
              <div className="text-white font-semibold">
                Actual Location: {result.actualCity}, {result.actualCountry} ({result.actualContinent}) — {result.actualLat.toFixed(3)}°, {result.actualLng.toFixed(3)}°
              </div>
              <p className="text-slate-300 text-[10.5px] leading-relaxed">{result.explanation}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
