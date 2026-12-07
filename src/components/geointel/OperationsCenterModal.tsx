'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Cpu,
  Database,
  Lock,
  Radio,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  AlertRule,
  GovernanceAuditEntry,
  IntelligenceAlert,
  OrbinexRole,
  getOperationalSnapshot,
} from '@/lib/geointel/operations';

type OpsSnapshot = Awaited<ReturnType<typeof getOperationalSnapshot>>;

interface AnalysisReportLike {
  total_change_pct?: number;
  metrics?: {
    vegetation_loss_pct?: number;
    builtup_disturbance_pct?: number;
    water_shift_pct?: number;
  };
}

interface SpecialistAiLike {
  specialists?: {
    forest?: { metrics?: { canopy_loss_pct?: number } };
    building?: { metrics?: { new_construction_pct?: number } };
    water?: { metrics?: { water_inundation_pct?: number } };
  };
}

interface AlignmentResultLike {
  metrics?: { rmse_pixels: number };
}

interface OperationsCenterModalProps {
  isOpen: boolean;
  onClose: () => void;
  aoiName: string;
  aoiBbox: [number, number, number, number];
  analysisReport?: AnalysisReportLike | null;
  specialistAiResult?: SpecialistAiLike | null;
  alignmentResult?: AlignmentResultLike | null;
}

type OpsTab = 'analytics' | 'alerts' | 'infra' | 'models' | 'governance';

export function OperationsCenterModal({
  isOpen,
  onClose,
  aoiName,
  aoiBbox,
  analysisReport,
  specialistAiResult,
  alignmentResult,
}: OperationsCenterModalProps) {
  const [tab, setTab] = useState<OpsTab>('analytics');
  const [role, setRole] = useState<OrbinexRole>('analyst');
  const [snapshot, setSnapshot] = useState<OpsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionMessage, setActionMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const fetchSnapshot = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/geointel/ops', {
        headers: { 'x-orbinex-role': role },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as OpsSnapshot;
      setSnapshot(data);
    } catch (err: unknown) {
      setActionMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load operations telemetry',
      });
    } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/geointel/ops', {
          headers: { 'x-orbinex-role': role },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as OpsSnapshot;
        if (!cancelled) setSnapshot(data);
      } catch (err: unknown) {
        if (!cancelled) {
          setActionMessage({
            type: 'err',
            text: err instanceof Error ? err.message : 'Failed to load operations telemetry',
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isOpen, role]);

  const handleAction = async (payload: Record<string, unknown>) => {
    setActionMessage(null);
    try {
      const res = await fetch('/api/geointel/ops', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-orbinex-role': role,
        },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setActionMessage({ type: 'err', text: data.error || `HTTP ${res.status}` });
      } else {
        setActionMessage({
          type: 'ok',
          text:
            payload.action === 'evaluate_alerts'
              ? `Evaluated alert rules: ${data.triggered?.length ?? 0} alert(s) triggered.`
              : payload.action === 'emit_demo_event'
                ? `Published demo telemetry event ${data.event?.id || ''} to local bus.`
                : 'Operation completed and logged to audit trail.',
        });
      }
      await fetchSnapshot();
    } catch (err: unknown) {
      setActionMessage({ type: 'err', text: err instanceof Error ? err.message : 'Request failed' });
    }
  };

  if (!isOpen) return null;

  const activeMetrics = {
    canopy_loss_pct: Number(
      specialistAiResult?.specialists?.forest?.metrics?.canopy_loss_pct ??
        analysisReport?.metrics?.vegetation_loss_pct ??
        0
    ),
    new_construction_pct: Number(
      specialistAiResult?.specialists?.building?.metrics?.new_construction_pct ??
        analysisReport?.metrics?.builtup_disturbance_pct ??
        0
    ),
    water_inundation_pct: Number(
      specialistAiResult?.specialists?.water?.metrics?.water_inundation_pct ??
        Math.max(0, Number(analysisReport?.metrics?.water_shift_pct ?? 0))
    ),
    total_change_pct: Number(analysisReport?.total_change_pct ?? 0),
  };

  const hasRealMetrics = Boolean(analysisReport || specialistAiResult);

  return (
    <div className="fixed inset-0 z-[320] flex items-center justify-center bg-black/80 backdrop-blur-md p-4 font-mono">
      <div className="w-full max-w-4xl max-h-[88vh] bg-[#070D18] border border-[#00E5FF]/40 rounded-xl shadow-[0_0_60px_rgba(0,229,255,0.2)] flex flex-col overflow-hidden text-slate-100">
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/10 bg-black/60 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Activity className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h2 className="text-xs font-bold tracking-wider uppercase text-white">
                ORBINEX Operations, Alerts & Governance Center
              </h2>
              <p className="text-[9px] text-cyan-300/80">
                Phases 9–16 Local Runtime Adapters • AOI: {aoiName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-[9px] text-slate-400 flex items-center gap-1">
              <Lock className="w-3 h-3 text-cyan-400" />
              <span>ROLE:</span>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as OrbinexRole)}
                className="bg-black/80 border border-cyan-500/40 rounded px-1.5 py-0.5 text-[9px] text-[#00E5FF] outline-none"
              >
                <option value="viewer">viewer (Read-Only)</option>
                <option value="analyst">analyst (Alerts/Events)</option>
                <option value="admin">admin (Rule Config)</option>
              </select>
            </label>

            <button
              type="button"
              onClick={fetchSnapshot}
              className="p-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300"
              title="Refresh Telemetry"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-[#00E5FF]' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className="px-4 py-2 border-b border-white/10 bg-black/40 flex flex-wrap gap-1.5 text-[10px]">
          {[
            { id: 'analytics', label: 'Analytics & GIS (12/14)', icon: BarChart3 },
            { id: 'alerts', label: 'Alerts & Rules (13)', icon: AlertTriangle },
            { id: 'infra', label: 'Storage & Stream (9/10)', icon: Database },
            { id: 'models', label: 'AI Registry (8/11)', icon: Cpu },
            { id: 'governance', label: 'Security & Audit (16)', icon: ShieldCheck },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id as OpsTab)}
                className={`px-2.5 py-1 rounded border flex items-center gap-1.5 transition-all ${
                  tab === item.id
                    ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-[#00E5FF]'
                    : 'bg-white/[0.03] border-white/10 text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3 h-3" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        {/* Status Banner */}
        {actionMessage && (
          <div
            className={`mx-4 mt-3 px-3 py-2 rounded border text-[10px] ${
              actionMessage.type === 'ok'
                ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                : 'bg-red-950/50 border-red-500/40 text-red-300'
            }`}
          >
            {actionMessage.text}
          </div>
        )}

        {/* Body */}
        <div className="p-4 overflow-y-auto space-y-4 text-xs flex-1">
          {tab === 'analytics' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
                <div className="p-3 rounded-lg bg-black/50 border border-white/10">
                  <div className="text-[9px] text-slate-400 uppercase">Active AOI Bounds</div>
                  <div className="text-[10px] text-[#00E5FF] mt-1 font-bold">
                    [{aoiBbox.map((n) => n.toFixed(3)).join(', ')}]
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-black/50 border border-white/10">
                  <div className="text-[9px] text-slate-400 uppercase">Cached Raster Assets</div>
                  <div className="text-base font-bold text-white mt-0.5">
                    {snapshot?.storage?.totalCachedFiles ?? 0}{' '}
                    <span className="text-[10px] text-slate-400">
                      ({snapshot?.storage?.totalCachedMb ?? 0} MB)
                    </span>
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-black/50 border border-white/10">
                  <div className="text-[9px] text-slate-400 uppercase">Recorded Alerts</div>
                  <div className="text-base font-bold text-amber-300 mt-0.5">
                    {snapshot?.alerts?.recent?.length ?? 0}
                  </div>
                </div>
                <div className="p-3 rounded-lg bg-black/50 border border-white/10">
                  <div className="text-[9px] text-slate-400 uppercase">Co-Registration RMSE</div>
                  <div className="text-base font-bold text-emerald-300 mt-0.5">
                    {alignmentResult?.metrics
                      ? `${alignmentResult.metrics.rmse_pixels.toFixed(2)} px`
                      : 'Not Run'}
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-lg bg-black/50 border border-cyan-500/30 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase text-cyan-300">
                    Active AOI Change Breakdown ({hasRealMetrics ? 'From Live Analysis' : 'No Analysis Run Yet'})
                  </span>
                  <span className="text-[9px] text-slate-400">
                    Dataset Feedback Records: {snapshot?.continuousLearning?.totalFeedbackRecords ?? 0}
                  </span>
                </div>
                {[
                  { label: 'Canopy Loss (Forest AI-08)', val: activeMetrics.canopy_loss_pct, color: 'bg-rose-400' },
                  { label: 'Built-Up Expansion (Building AI-10)', val: activeMetrics.new_construction_pct, color: 'bg-amber-400' },
                  { label: 'Water Inundation (Water AI-11)', val: activeMetrics.water_inundation_pct, color: 'bg-cyan-400' },
                  { label: 'Total Pixel Delta (Analyzer)', val: activeMetrics.total_change_pct, color: 'bg-emerald-400' },
                ].map((bar) => (
                  <div key={bar.label} className="space-y-1">
                    <div className="flex justify-between text-[9px]">
                      <span className="text-slate-300">{bar.label}</span>
                      <span className="text-white font-bold">{bar.val.toFixed(2)}%</span>
                    </div>
                    <div className="h-2 rounded bg-white/5 overflow-hidden">
                      <div
                        className={`h-full ${bar.color}`}
                        style={{ width: `${Math.min(100, Math.max(0, bar.val))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'alerts' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg bg-black/50 border border-cyan-500/30">
                <div className="text-[10px] text-slate-300">
                  Evaluate rules against {hasRealMetrics ? 'the active AOI analysis' : 'a clearly-labeled DEMO sample'}:
                </div>
                <div className="flex gap-2">
                  {hasRealMetrics && (
                    <button
                      type="button"
                      onClick={() =>
                        handleAction({
                          action: 'evaluate_alerts',
                          aoiName,
                          bbox: aoiBbox,
                          metrics: activeMetrics,
                          isDemo: false,
                        })
                      }
                      className="px-2.5 py-1 rounded bg-[#00E5FF]/20 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/50 text-[#00E5FF] text-[9.5px] font-bold"
                    >
                      Evaluate Live AOI Metrics
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      handleAction({
                        action: 'evaluate_alerts',
                        aoiName: `${aoiName} (DEMO)`,
                        bbox: aoiBbox,
                        metrics: {
                          canopy_loss_pct: 7.4,
                          new_construction_pct: 4.1,
                          water_inundation_pct: 2.6,
                          total_change_pct: 11.2,
                        },
                        isDemo: true,
                      })
                    }
                    className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 text-[9.5px] font-bold"
                  >
                    Trigger DEMO Alert Evaluation
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-[10px] font-bold uppercase text-slate-300">Alert Rules</div>
                {(snapshot?.alerts?.rules || []).map((rule: AlertRule) => (
                  <div
                    key={rule.id}
                    className="p-2.5 rounded bg-black/50 border border-white/10 flex flex-wrap items-center justify-between gap-2 text-[10px]"
                  >
                    <div>
                      <span className="font-bold text-white">{rule.name}</span>{' '}
                      <span className="text-slate-400">({rule.metric} ≥ {rule.threshold}%)</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[8.5px] font-bold border ${
                          rule.severity === 'CRITICAL'
                            ? 'bg-red-500/20 border-red-500/40 text-red-300'
                            : rule.severity === 'WARNING'
                              ? 'bg-amber-500/20 border-amber-500/40 text-amber-300'
                              : 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                        }`}
                      >
                        {rule.severity}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          handleAction({
                            action: 'update_rule',
                            ruleId: rule.id,
                            enabled: !rule.enabled,
                          })
                        }
                        className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[9px] text-slate-300"
                      >
                        {rule.enabled ? 'Enabled (Toggle)' : 'Disabled (Toggle)'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-2">
                <div className="text-[10px] font-bold uppercase text-slate-300">Alert History</div>
                {(snapshot?.alerts?.recent || []).length === 0 ? (
                  <div className="p-3 rounded bg-black/40 border border-white/10 text-[10px] text-slate-400">
                    No intelligence alerts recorded yet. Run analysis or trigger a DEMO evaluation above.
                  </div>
                ) : (
                  (snapshot?.alerts?.recent || []).map((a: IntelligenceAlert) => (
                    <div key={a.id} className="p-2.5 rounded bg-black/50 border border-white/10 text-[10px] space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-white">
                          [{a.severity}] {a.ruleName}
                          {a.isDemo && (
                            <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[8px]">
                              DEMO
                            </span>
                          )}
                        </span>
                        <span className="text-[8.5px] text-slate-400">{a.timestamp}</span>
                      </div>
                      <div className="text-slate-300">{a.summary}</div>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === 'infra' && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-black/50 border border-cyan-500/30 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-cyan-300 uppercase">
                    Phase 9: Storage Adapter ({snapshot?.storage?.adapterMode || 'local-filesystem-adapter'})
                  </span>
                  <span className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-300 text-[8.5px]">
                    HDFS / MongoDB / PostGIS NOT PROVISIONED
                  </span>
                </div>
                <p className="text-[10px] text-slate-400">{snapshot?.storage?.note}</p>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1 text-[10px]">
                  {Object.entries(snapshot?.storage?.partitions || {}).map(([name, info]) => (
                    <div key={name} className="p-2 rounded bg-white/[0.03] border border-white/10">
                      <div className="text-slate-400">{name}</div>
                      <div className="text-white font-bold mt-0.5">
                        {info.fileCount} files ({(info.totalBytes / (1024 * 1024)).toFixed(2)} MB)
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-3 rounded-lg bg-black/50 border border-cyan-500/30 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-cyan-300 uppercase flex items-center gap-1.5">
                    <Radio className="w-3.5 h-3.5" />
                    <span>Phase 10: Event Bus ({snapshot?.streaming?.adapterMode || 'in-memory-event-bus'})</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => handleAction({ action: 'emit_demo_event', aoiName, bbox: aoiBbox })}
                    className="px-2 py-0.5 rounded bg-[#00E5FF]/20 border border-[#00E5FF]/40 text-[#00E5FF] text-[9px] font-bold"
                  >
                    Emit Demo Event
                  </button>
                </div>
                <p className="text-[10px] text-slate-400">{snapshot?.streaming?.note}</p>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {(snapshot?.streaming?.recentEvents || []).length === 0 ? (
                    <div className="text-[10px] text-slate-500">No events in ring buffer yet.</div>
                  ) : (
                    (snapshot?.streaming?.recentEvents || []).map((evt) => (
                      <div key={evt.id} className="p-2 rounded bg-white/[0.03] border border-white/10 text-[9.5px]">
                        <div className="flex justify-between text-cyan-300">
                          <span>{evt.topic} (offset #{evt.offset})</span>
                          <span className="text-slate-400">{evt.timestamp}</span>
                        </div>
                        <div className="text-slate-300 truncate">{JSON.stringify(evt.payload)}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === 'models' && (
            <div className="space-y-2.5">
              {(snapshot?.models || []).map((m) => (
                <div key={m.id} className="p-3 rounded-lg bg-black/50 border border-white/10 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-white">{m.name}</span>
                    <span
                      className={`px-2 py-0.5 rounded text-[8.5px] font-bold border ${
                        m.status === 'OPERATIONAL_LOCAL'
                          ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                          : 'bg-red-500/20 border-red-500/40 text-red-300'
                      }`}
                    >
                      {m.status}
                    </span>
                  </div>
                  <div className="text-[9px] text-cyan-300">{m.phase} • {m.script}</div>
                  <div className="text-[10px] text-slate-400">{m.notes}</div>
                </div>
              ))}
            </div>
          )}

          {tab === 'governance' && (
            <div className="space-y-3">
              <div className="p-3 rounded-lg bg-black/50 border border-white/10 text-[10px] text-slate-300">
                RBAC enforces <code>viewer</code> (read-only), <code>analyst</code> (alert evaluation &amp; event emit),
                and <code>admin</code> (rule threshold updates). Secret-matching fields are redacted before writing to{' '}
                <code>.cache/orbinex-data/audit.jsonl</code>.
              </div>
              <div className="space-y-1.5">
                {(snapshot?.governance?.recentAudit || []).length === 0 ? (
                  <div className="text-[10px] text-slate-500">No audit entries recorded yet.</div>
                ) : (
                  (snapshot?.governance?.recentAudit || []).map((entry: GovernanceAuditEntry) => (
                    <div key={entry.id} className="p-2 rounded bg-black/50 border border-white/10 text-[9.5px] flex justify-between gap-2">
                      <div>
                        <span className={entry.outcome === 'ALLOWED' ? 'text-emerald-300' : 'text-red-300'}>
                          [{entry.outcome}]
                        </span>{' '}
                        <span className="text-white font-bold">{entry.action}</span>{' '}
                        <span className="text-slate-400">by {entry.actorRole} on {entry.resource}</span>
                      </div>
                      <span className="text-slate-500 shrink-0">{entry.timestamp}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
