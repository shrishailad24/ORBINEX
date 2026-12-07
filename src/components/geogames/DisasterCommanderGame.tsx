'use client';

import React, { useState } from 'react';
import { AlertTriangle, CheckCircle2, HeartHandshake, Hospital, Navigation, RotateCcw, ShieldAlert, Truck } from 'lucide-react';
import type { DisasterScenario, DisasterScenarioId } from '@/lib/geogames/types';

interface DisasterResult {
  score: number;
  maxScore: number;
  validRoute: boolean;
  totalMinutes: number;
  totalDistanceKm: number;
  withinDeadline: boolean;
  rescuedClusters: string[];
  missedClusters: string[];
  hazardHits: string[];
  optimalBenchmarkMin: number;
  explanation: string;
}

export function DisasterCommanderGame({
  scenarios,
  playerId,
  displayName,
  onScored,
}: {
  scenarios: DisasterScenario[];
  playerId: string;
  displayName: string;
  onScored: (res: Record<string, unknown>) => void;
}) {
  const [selectedId, setSelectedId] = useState<DisasterScenarioId>(scenarios[0]?.scenarioId || 'dhubri_monsoon_flood');
  const scenario = scenarios.find((s) => s.scenarioId === selectedId) || scenarios[0];

  const [nodePath, setNodePath] = useState<string[]>(scenario ? [scenario.startNodeId] : []);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DisasterResult | null>(null);

  if (!scenario) return <div className="p-4 text-slate-400">No simulation scenarios available.</div>;

  const handleSelectScenario = (id: DisasterScenarioId) => {
    const next = scenarios.find((s) => s.scenarioId === id) || scenario;
    setSelectedId(id);
    setNodePath([next.startNodeId]);
    setResult(null);
    setError(null);
  };

  const currentLastId = nodePath[nodePath.length - 1];
  const connectedNeighbors = new Set<string>();
  for (const e of scenario.edges) {
    if (e.from === currentLastId) connectedNeighbors.add(e.to);
    if (e.to === currentLastId) connectedNeighbors.add(e.from);
  }

  let runningMinutes = 0;
  let runningKm = 0;
  let crossesBlocked = false;
  for (let i = 0; i < nodePath.length - 1; i++) {
    const e = scenario.edges.find(
      (ed) => (ed.from === nodePath[i] && ed.to === nodePath[i + 1]) || (ed.to === nodePath[i] && ed.from === nodePath[i + 1]),
    );
    if (e) {
      runningMinutes += e.travelMin;
      runningKm += e.distanceKm;
      if (e.hazardBlocked) crossesBlocked = true;
    }
  }

  const handleClickNode = (nodeId: string) => {
    if (nodeId === currentLastId) return;
    if (!connectedNeighbors.has(nodeId)) {
      setError(`No direct road links '${currentLastId}' to '${nodeId}'. Follow connected graph roads.`);
      return;
    }
    setNodePath((prev) => [...prev, nodeId]);
    setError(null);
  };

  const handleDispatch = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/geogames/score', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameId: 'disaster_commander',
          playerId,
          displayName,
          scenarioId: scenario.scenarioId,
          nodePath,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Dispatch evaluation failed.');
      setResult(data.result);
      onScored(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Network failure.');
    } finally {
      setSubmitting(false);
    }
  };

  const visitedSet = new Set(nodePath);
  const rescuedCount = scenario.requiredRescueNodeIds.filter((id) => visitedSet.has(id)).length;

  return (
    <div className="space-y-3">
      {/* Explicit simulation disclosure banner */}
      <div className="p-2.5 rounded-lg bg-amber-950/35 border border-amber-500/40 text-amber-200 text-[11px] flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
        <div>
          <strong>SIMULATED TRAINING EXERCISE:</strong> {scenario.simulationNotice} ({scenario.historicalBasis})
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 bg-white/[0.03] border border-white/10 rounded-lg p-3">
        <div>
          <h3 className="text-sm font-bold text-white">Disaster Commander — {scenario.title}</h3>
          <p className="text-[11px] text-slate-400">{scenario.regionLabel}</p>
        </div>
        <select
          aria-label="Select Disaster Scenario"
          value={scenario.scenarioId}
          onChange={(e) => handleSelectScenario(e.target.value as DisasterScenarioId)}
          className="px-2.5 py-1.5 rounded bg-black/70 border border-white/15 text-xs text-white"
        >
          {scenarios.map((sc) => (
            <option key={sc.scenarioId} value={sc.scenarioId}>
              [{sc.difficulty}] {sc.title}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Interactive GIS Rescue Network Over Real Imagery */}
        <div className="lg:col-span-7">
          <div className="relative w-full aspect-[4/3] rounded-lg overflow-hidden border border-cyan-500/35 bg-black">
            <img src={scenario.bgImageUrl} alt={scenario.title} className="absolute inset-0 w-full h-full object-cover opacity-55" />
            <svg viewBox="0 0 100 100" className="relative w-full h-full">
              {/* Road edges */}
              {scenario.edges.map((e, idx) => {
                const n1 = scenario.nodes.find((n) => n.id === e.from);
                const n2 = scenario.nodes.find((n) => n.id === e.to);
                if (!n1 || !n2) return null;
                const onRoute = nodePath.some(
                  (id, k) =>
                    k < nodePath.length - 1 &&
                    ((nodePath[k] === e.from && nodePath[k + 1] === e.to) || (nodePath[k] === e.to && nodePath[k + 1] === e.from)),
                );
                return (
                  <g key={`edge-${idx}`}>
                    <line
                      x1={n1.xPct}
                      y1={n1.yPct}
                      x2={n2.xPct}
                      y2={n2.yPct}
                      stroke={e.hazardBlocked ? '#f43f5e' : onRoute ? '#22d3ee' : 'rgba(226,232,240,0.45)'}
                      strokeWidth={onRoute ? '1.6' : '0.9'}
                      strokeDasharray={e.hazardBlocked ? '2,1.2' : undefined}
                    />
                    <rect
                      x={(n1.xPct + n2.xPct) / 2 - (e.hazardBlocked ? 6.2 : 3.2)}
                      y={(n1.yPct + n2.yPct) / 2 - 3.6}
                      width={e.hazardBlocked ? 12.4 : 6.4}
                      height={3.6}
                      rx={0.9}
                      fill="rgba(7, 14, 26, 0.85)"
                    />
                    <text
                      x={(n1.xPct + n2.xPct) / 2}
                      y={(n1.yPct + n2.yPct) / 2 - 0.9}
                      textAnchor="middle"
                      fill={e.hazardBlocked ? '#fda4af' : '#e2e8f0'}
                      fontSize="2.5"
                      fontWeight="bold"
                    >
                      {e.hazardBlocked ? 'BLOCKED' : `${e.travelMin}m`}
                    </text>
                  </g>
                );
              })}

              {/* Network nodes */}
              {scenario.nodes.map((node) => {
                const isCur = node.id === currentLastId;
                const isNext = connectedNeighbors.has(node.id);
                const fill =
                  node.kind === 'depot'
                    ? '#38bdf8'
                    : node.kind === 'hospital'
                      ? '#10b981'
                      : node.kind === 'stranded'
                        ? '#f59e0b'
                        : node.kind === 'shelter'
                          ? '#a855f7'
                          : '#94a3b8';
                const labelY = node.yPct < 35 ? node.yPct - 5.2 : node.yPct + 6.8;
                const rectY = labelY - 2.9;
                const boxW = Math.max(14, node.label.length * 1.48);
                return (
                  <g
                    key={node.id}
                    onClick={() => handleClickNode(node.id)}
                    className="cursor-pointer"
                  >
                    <circle
                      cx={node.xPct}
                      cy={node.yPct}
                      r={isCur ? '4.0' : '3.1'}
                      fill={fill}
                      stroke={isCur ? '#ffffff' : isNext ? '#22d3ee' : '#0f172a'}
                      strokeWidth={isCur || isNext ? '0.9' : '0.5'}
                    />
                    <rect
                      x={node.xPct - boxW / 2}
                      y={rectY}
                      width={boxW}
                      height={3.8}
                      rx={1}
                      fill="rgba(7, 14, 26, 0.88)"
                      stroke="rgba(255,255,255,0.14)"
                      strokeWidth="0.2"
                    />
                    <text
                      x={node.xPct}
                      y={labelY}
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize="2.5"
                      fontWeight="bold"
                    >
                      {node.label}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
          <div className="flex flex-wrap gap-3 text-[10px] text-slate-300 mt-2">
            <span className="flex items-center gap-1"><Truck className="w-3 h-3 text-sky-400" /> Depot</span>
            <span className="flex items-center gap-1"><HeartHandshake className="w-3 h-3 text-amber-400" /> Stranded Cluster</span>
            <span className="flex items-center gap-1"><Hospital className="w-3 h-3 text-emerald-400" /> Hospital Destination</span>
            <span className="flex items-center gap-1"><AlertTriangle className="w-3 h-3 text-rose-400" /> Red Dashed = Blocked Hazard</span>
          </div>
        </div>

        {/* Right: Mission Briefing & Controls */}
        <div className="lg:col-span-5 space-y-3">
          <div className="p-3 rounded-lg bg-white/[0.03] border border-white/10 space-y-2.5 text-[11px]">
            <div className="font-semibold text-white">Mission Objectives &amp; Dispatch Log</div>
            <div className="grid grid-cols-3 gap-1.5 text-center text-[10px]">
              <div className="p-1.5 rounded bg-black/50 border border-white/10">
                <div className="text-slate-400">Elapsed / Limit</div>
                <div className={`font-bold ${runningMinutes > scenario.timeBudgetMin ? 'text-rose-300' : 'text-cyan-200'}`}>
                  {runningMinutes} / {scenario.timeBudgetMin} min
                </div>
              </div>
              <div className="p-1.5 rounded bg-black/50 border border-white/10">
                <div className="text-slate-400">Rescued Clusters</div>
                <div className="font-bold text-amber-300">{rescuedCount} / {scenario.requiredRescueNodeIds.length}</div>
              </div>
              <div className="p-1.5 rounded bg-black/50 border border-white/10">
                <div className="text-slate-400">Distance</div>
                <div className="font-bold text-white">{runningKm.toFixed(1)} km</div>
              </div>
            </div>

            <div className="p-2 rounded bg-black/50 border border-white/10 font-mono text-[10px] text-slate-300">
              Path: {nodePath.map((id) => scenario.nodes.find((n) => n.id === id)?.label || id).join(' → ')}
            </div>

            {crossesBlocked && (
              <div className="p-2 rounded bg-rose-950/40 border border-rose-500/40 text-rose-200 text-[10px]">
                Warning: Current route enters a hazard-blocked road! Undo and pick an alternate safe bypass.
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={nodePath.length <= 1}
                onClick={() => setNodePath((prev) => prev.slice(0, -1))}
                className="px-2.5 py-1 rounded bg-white/5 border border-white/10 text-slate-300 disabled:opacity-40 flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" /> Undo Step
              </button>
              <button
                type="button"
                onClick={() => { setNodePath([scenario.startNodeId]); setResult(null); setError(null); }}
                className="px-2.5 py-1 rounded bg-white/5 border border-white/10 text-slate-300"
              >
                Reset Route
              </button>
            </div>

            {error && <div className="p-2 rounded bg-rose-950/40 border border-rose-500/40 text-rose-200">{error}</div>}

            <button
              type="button"
              disabled={submitting}
              onClick={handleDispatch}
              className="w-full py-2 rounded-lg bg-[#00E5FF] hover:bg-[#33ecff] text-slate-950 font-bold text-xs flex items-center justify-center gap-1"
            >
              <Navigation className="w-3.5 h-3.5" />
              {submitting ? 'Validating GIS Rescue Route...' : 'Dispatch Rescue Route'}
            </button>
          </div>

          {result && (
            <div className={`p-3 rounded-lg border space-y-1.5 text-[11px] ${result.validRoute ? 'bg-emerald-950/25 border-emerald-500/35' : 'bg-rose-950/25 border-rose-500/35'}`}>
              <div className="flex items-center justify-between">
                <span className={`font-bold flex items-center gap-1 ${result.validRoute ? 'text-emerald-300' : 'text-rose-300'}`}>
                  <CheckCircle2 className="w-4 h-4" /> Score: {result.score} / {result.maxScore}
                </span>
                <span className="text-slate-300 font-mono">Dijkstra Safe Opt: {result.optimalBenchmarkMin}m</span>
              </div>
              <p className="text-slate-200 text-[10.5px] leading-relaxed">{result.explanation}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
