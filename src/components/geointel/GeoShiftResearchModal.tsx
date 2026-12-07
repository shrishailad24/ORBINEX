'use client';

import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Brain,
  Database,
  FileText,
  FlaskConical,
  Layers,
  Loader2,
  Server,
  ShieldAlert,
  X,
} from 'lucide-react';

interface GeoShiftResearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeAoiName?: string;
  activeAreaKm2?: number;
}

type ResearchTab = 'overview' | 'spark' | 'datasets' | 'experiments' | 'validation' | 'change_evidence';

export function GeoShiftResearchModal({
  isOpen,
  onClose,
  activeAoiName = 'Dhubri Riverine Border (Approx. Pilot)',
  activeAreaKm2 = 398.34,
}: GeoShiftResearchModalProps) {
  const [tab, setTab] = useState<ResearchTab>('overview');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [health, setHealth] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [datasetsInfo, setDatasetsInfo] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [experiments, setExperiments] = useState<any[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [selectedExp, setSelectedExp] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [changePreview, setChangePreview] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [driftPreview, setDriftPreview] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [evidenceItems, setEvidenceItems] = useState<any[]>([]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [sparkHealth, setSparkHealth] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [sparkStatus, setSparkStatus] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [sparkGeoResult, setSparkGeoResult] = useState<any | null>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [multimodalData, setMultimodalData] = useState<any | null>(null);

  const [newExpTitle, setNewExpTitle] = useState('GeoShiftNet CORAL + Dual-Gate Smoke Run');
  const [evSummary, setEvSummary] = useState('Synthetic canopy clearing observation along char perimeter');
  const [evCategory, setEvCategory] = useState('vegetation_loss');

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    fetch('/api/research/health')
      .then((r) => r.json())
      .then((d) => {
        if (!cancelled) setHealth(d);
      })
      .catch(() => {
        if (!cancelled) setHealth({ ok: false, error: 'Failed to reach /api/research/health.' });
      });

    fetch('/api/research/datasets')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.ok) setDatasetsInfo(d);
      })
      .catch(() => {});

    fetch('/api/research/experiments')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.ok && Array.isArray(d.experiments)) {
          setExperiments(d.experiments);
          if (d.experiments[0]) setSelectedExp(d.experiments[0]);
        }
      })
      .catch(() => {});

    fetch('/api/research/evidence')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.ok && Array.isArray(d.evidence)) setEvidenceItems(d.evidence);
      })
      .catch(() => {});

    fetch('/api/research/spark/health')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d) setSparkHealth(d);
      })
      .catch(() => {});

    fetch('/api/research/spark/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.ok) setSparkStatus(d);
      })
      .catch(() => {});

    fetch('/api/research/geoshift/results')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.ok && d.result) setSparkGeoResult(d.result);
      })
      .catch(() => {});

    fetch('/api/research/multimodal')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!cancelled && d?.ok) setMultimodalData(d);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  const handleLaunchSmokeExperiment = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const createRes = await fetch('/api/research/experiments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: newExpTitle, seed: 42, epochs: 6 }),
      });
      const created = await createRes.json();
      if (!createRes.ok || !created.ok) {
        setErrorMsg(created.error || `HTTP ${createRes.status}: Authentication required.`);
        return;
      }
      const expId = created.experiment.experimentId;
      const trainRes = await fetch(`/api/research/experiments/${encodeURIComponent(expId)}/train`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeLimitedLabels: false, includeSensitivity: false }),
      });
      const trained = await trainRes.json();
      if (!trainRes.ok || !trained.ok) {
        setErrorMsg(trained.error || trained.experiment?.error || `Training failed (HTTP ${trainRes.status}).`);
        return;
      }
      setSelectedExp(trained.experiment);
      setExperiments((prev) => [trained.experiment, ...prev.filter((e) => e.experimentId !== expId)]);
      setTab('experiments');
    } catch {
      setErrorMsg('Failed to launch research experiment.');
    } finally {
      setLoading(false);
    }
  };

  const handleRunDriftAndChange = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [drRes, chRes] = await Promise.all([
        fetch('/api/research/drift/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ seed: 42 }) }),
        fetch('/api/research/change/analyze', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ areaKm2: activeAreaKm2, seed: 42 }) }),
      ]);
      const dr = await drRes.json();
      const ch = await chRes.json();
      if (!drRes.ok || !chRes.ok) {
        setErrorMsg(dr.error || ch.error || `HTTP ${drRes.status}/${chRes.status}`);
        return;
      }
      setDriftPreview(dr);
      setChangePreview(ch);
    } catch {
      setErrorMsg('Failed to execute drift/change analysis.');
    } finally {
      setLoading(false);
    }
  };

  const handleAddSyntheticEvidence = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/research/evidence', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lat: 26.02,
          lng: 89.98,
          category: evCategory,
          summary: evSummary,
          source: 'ORBINEX Synthetic Research Demo',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || `HTTP ${res.status}`);
        return;
      }
      setEvidenceItems((prev) => [data.evidence, ...prev]);
    } catch {
      setErrorMsg('Failed to submit evidence record.');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitSparkPipeline = async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetch('/api/research/spark/jobs/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ seeds: [42], epochs: 6, includeMllibBaseline: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setErrorMsg(data.error || `HTTP ${res.status}: Authentication required.`);
        return;
      }
      const stRes = await fetch('/api/research/spark/status');
      if (stRes.ok) setSparkStatus(await stRes.json());
    } catch {
      setErrorMsg('Failed to submit Spark+GeoShiftNet job.');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  const activeResults = selectedExp?.results || null;
  const valGate = activeResults?.validation_gate || null;

  return (
    <div className="fixed inset-0 z-[340] flex items-center justify-center bg-black/85 backdrop-blur-sm p-4 font-mono">
      <div className="w-full max-w-5xl max-h-[90vh] bg-[#070D18] border border-[#00E5FF]/40 rounded-xl shadow-[0_0_60px_rgba(0,0,0,0.9)] flex flex-col overflow-hidden">
        <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
          <div className="flex items-center gap-2">
            <Brain className="w-4 h-4 text-[#00E5FF]" />
            <div>
              <h3 className="text-xs font-bold text-white uppercase tracking-wider">
                GEOSHIFTNET RESEARCH LAB — UNCERTAINTY-AWARE DOMAIN ADAPTATION
              </h3>
              <p className="text-[9px] text-cyan-300/80">
                AOI: {activeAoiName} ({activeAreaKm2} km²) · Research Hypothesis H1–H6 · Fail-Closed Auth
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-7 h-7 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 pt-2 border-b border-white/10 flex flex-wrap gap-1.5 text-[9px] bg-black/30">
          {(
            [
              { id: 'overview', label: 'Overview & Gates', icon: Activity },
              { id: 'spark', label: 'Spark Big Data', icon: Server },
              { id: 'datasets', label: 'Dataset Explorer', icon: Database },
              { id: 'experiments', label: 'Baselines & Ablations', icon: FlaskConical },
              { id: 'validation', label: 'Validation & Drift', icon: ShieldAlert },
              { id: 'change_evidence', label: 'Transitions & Evidence', icon: Layers },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`px-2.5 py-1.5 rounded-t border-b-2 flex items-center gap-1.5 transition-all ${
                  tab === t.id
                    ? 'border-[#00E5FF] text-[#00E5FF] bg-[#00E5FF]/10 font-bold'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <Icon className="w-3 h-3" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </div>

        <div className="p-4 overflow-y-auto space-y-3 text-[10px]">
          {errorMsg && (
            <div className="p-2.5 rounded bg-red-500/10 border border-red-500/40 text-red-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {health && !health.auth_configured && (
            <div className="p-2.5 rounded bg-amber-500/10 border border-amber-500/40 text-amber-200 text-[9px]">
              <b>Fail-Closed Security Active:</b> `ORBINEX_AUTH_SECRET` is not set. Protected `/api/research/*` routes reject unauthenticated calls (`401`). Client role headers (`x-orbinex-role`) are ignored.
            </div>
          )}

          {tab === 'overview' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <div className="p-2.5 rounded bg-black/50 border border-white/10">
                  <div className="text-slate-400 text-[8.5px]">Research Worker</div>
                  <div className="text-white font-bold mt-0.5">
                    {health?.ok ? `Isolated .venv (${health.runtime?.device?.toUpperCase() || 'CPU'})` : 'Not Provisioned (503 Fallback)'}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-black/50 border border-white/10">
                  <div className="text-slate-400 text-[8.5px]">Validation Status Gate</div>
                  <div className="text-amber-300 font-bold mt-0.5">
                    {valGate?.status || 'LIVE_DATA_NOT_VERIFIED'}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-black/50 border border-white/10">
                  <div className="text-slate-400 text-[8.5px]">Prithvi-EO-2.0 Status</div>
                  <div className="text-slate-200 font-bold mt-0.5">
                    {health?.prithvi_status?.status || 'BLOCKED_MISSING_CHECKPOINT_AND_GPU'}
                  </div>
                </div>
              </div>

              <div className="p-3 rounded bg-black/40 border border-white/10 space-y-2">
                <div className="font-bold text-white uppercase text-[9.5px]">Launch Bounded Smoke Benchmark (Requires Authenticated Analyst)</div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newExpTitle}
                    onChange={(e) => setNewExpTitle(e.target.value)}
                    className="flex-1 bg-black/70 border border-white/20 rounded px-2 py-1 text-white"
                  />
                  <button
                    type="button"
                    onClick={handleLaunchSmokeExperiment}
                    disabled={loading}
                    className="px-3 py-1 rounded bg-[#00E5FF]/20 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/50 text-[#00E5FF] font-bold flex items-center gap-1"
                  >
                    {loading && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>Run Benchmark</span>
                  </button>
                </div>
                <p className="text-[8.5px] text-slate-400">
                  Compares Random Forest, XGBoost, LightGBM, U-Net, Temporal Transformer, and GeoShiftNet ablations across geographic block &amp; shifted target fixtures. Outputs are explicitly labelled `synthetic_test_fixture` and never claimed as 95% real-world accuracy.
                </p>
              </div>
            </div>
          )}

          {tab === 'spark' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <div className="p-2 rounded bg-black/50 border border-white/10">
                  <div className="text-slate-400 text-[8.5px]">Apache Spark / PyArrow</div>
                  <div className="text-white font-bold mt-0.5">
                    {sparkHealth?.spark?.available
                      ? `Spark ${sparkHealth.spark.pyspark_version} · Arrow ${sparkHealth.spark.pyarrow_version || 'N/A'}`
                      : 'Unavailable'}
                  </div>
                </div>
                <div className="p-2 rounded bg-black/50 border border-white/10">
                  <div className="text-slate-400 text-[8.5px]">Parquet Lake Backend</div>
                  <div className="text-cyan-300 font-bold mt-0.5">
                    {sparkHealth?.spark?.parquet_write_backend || 'local_parquet'}
                  </div>
                </div>
                <div className="p-2 rounded bg-black/50 border border-white/10">
                  <div className="text-slate-400 text-[8.5px]">Spark Jobs (Active / Total)</div>
                  <div className="text-white font-bold mt-0.5">
                    {sparkStatus ? `${sparkStatus.activeJobCount} active / ${sparkStatus.totalJobsCount} total` : 'Auth required'}
                  </div>
                </div>
                <div className="p-2 rounded bg-black/50 border border-white/10">
                  <div className="text-slate-400 text-[8.5px]">Parquet Manifests Ready</div>
                  <div className="text-emerald-300 font-bold mt-0.5">
                    {sparkHealth?.lake_artifacts?.tileManifestParquet ? 'Scene + Tile Parquet Ready' : 'Not Ingested Yet'}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between p-2.5 rounded bg-black/40 border border-white/10">
                <div className="text-[9px] text-slate-300">
                  Executes Spark STAC/cache ingestion -&gt; Parquet manifests -&gt; Spark SQL -&gt; PyTorch GeoShiftNet -&gt; Dual-Gate + Geodesic Transition Analysis in background.
                </div>
                <button
                  type="button"
                  onClick={handleSubmitSparkPipeline}
                  disabled={loading}
                  className="px-3 py-1 rounded bg-[#00E5FF]/20 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/50 text-[#00E5FF] font-bold shrink-0 ml-2"
                >
                  Submit Spark Job
                </button>
              </div>

              {sparkStatus?.jobs?.length > 0 && (
                <div className="p-2.5 rounded bg-black/40 border border-white/10 space-y-1">
                  <div className="font-bold text-white text-[9px]">Persisted Spark Execution Jobs</div>
                  {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                  {sparkStatus.jobs.slice(0, 5).map((j: any) => (
                    <div key={j.jobId} className="flex justify-between text-[8.5px] border-b border-white/5 py-1">
                      <span className="text-slate-200 font-bold">{j.jobId} ({j.currentStep})</span>
                      <span className="text-cyan-300">{j.status} · {j.telemetry ? `${j.telemetry.total_duration_seconds}s · RSS ${j.telemetry.peak_driver_rss_mb} MB` : 'queued'}</span>
                    </div>
                  ))}
                </div>
              )}

              {sparkGeoResult?.sql_analytics?.region_tile_summary && (
                <div className="p-2.5 rounded bg-black/40 border border-white/10 space-y-1.5">
                  <div className="font-bold text-white text-[9px]">Spark SQL Tile Manifest &amp; Reliability Summary</div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[8.5px]">
                      <thead>
                        <tr className="border-b border-white/15 text-cyan-300">
                          <th className="py-1 pr-2">Region</th>
                          <th className="py-1 pr-2">Year</th>
                          <th className="py-1 pr-2">Tiles (Valid/Total)</th>
                          <th className="py-1 pr-2">Valid Frac</th>
                          <th className="py-1">Mean NDVI</th>
                        </tr>
                      </thead>
                      <tbody>
                        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                        {sparkGeoResult.sql_analytics.region_tile_summary.map((r: any) => (
                          <tr key={`${r.region_id}-${r.year}`} className="border-b border-white/5 text-slate-200">
                            <td className="py-1 pr-2 font-bold">{r.region_id}</td>
                            <td className="py-1 pr-2">{r.year}</td>
                            <td className="py-1 pr-2">{r.valid_tiles}/{r.total_tiles}</td>
                            <td className="py-1 pr-2">{r.mean_valid_fraction}</td>
                            <td className="py-1">{r.mean_ndvi}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {sparkGeoResult.primary_outputs?.change_analysis_2020_to_2021 && (
                    <div className="text-[8.5px] text-amber-200 pt-1">
                      Dhubri Geodesic Area: <b>{sparkGeoResult.primary_outputs.geodesic_dhubri_area_km2} km²</b> · Accepted Pair Overlap: <b>{sparkGeoResult.primary_outputs.change_analysis_2020_to_2021.accepted_overlap_pct}%</b> · Changed (Accepted): <b>{sparkGeoResult.primary_outputs.change_analysis_2020_to_2021.changed_accepted_km2} km²</b>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'datasets' && (
            <div className="space-y-2.5">
              <div className="text-slate-300 font-bold flex items-center justify-between">
                <span>Unified 38-Dataset Catalogue &amp; Genuine Multi-Modal Status</span>
                {multimodalData?.manifest?.state_counts && (
                  <span className="text-[8.5px] font-mono text-emerald-300">
                    Ready: {multimodalData.manifest.state_counts.READY_FOR_TRAINING || 0} · Validated: {multimodalData.manifest.state_counts.VALIDATED || 0} · Blocked: {multimodalData.manifest.state_counts.BLOCKED_OR_GATED || 0}
                  </span>
                )}
              </div>
              {multimodalData?.manifest?.datasets ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-80 overflow-y-auto pr-1">
                  {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                  {multimodalData.manifest.datasets.map((ds: any) => (
                    <div key={ds.dataset_id} className="p-2 rounded bg-black/50 border border-white/10 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-white truncate">{ds.dataset_name}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[7.5px] font-bold shrink-0 ${
                            ds.acquisition_state === 'READY_FOR_TRAINING' || ds.acquisition_state === 'VALIDATED'
                              ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                              : ds.acquisition_state === 'BLOCKED_OR_GATED'
                                ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40'
                                : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                          }`}
                        >
                          {ds.acquisition_state}
                        </span>
                      </div>
                      <div className="text-[8px] text-slate-400">
                        {ds.pipeline} · {ds.native_resolution_m} · Samples: <b>{ds.samples_count}</b>
                      </div>
                      {ds.blocker_reason && (
                        <div className="text-[7.5px] text-rose-300/90 truncate" title={ds.blocker_reason}>
                          Blocker: {ds.blocker_reason}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              ) : datasetsInfo?.catalogDatasets ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                  {datasetsInfo.catalogDatasets.map((ds: any) => (
                    <div key={ds.id} className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="font-bold text-white">{ds.name}</div>
                      <div className="text-[8.5px] text-slate-400">
                        {ds.provider} · {ds.nativeResolution} · {ds.license}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded bg-black/40 border border-white/10 text-slate-400">
                  Run multi-dataset acquisition or authenticate to inspect dataset manifests and SHA-256 checksums.
                </div>
              )}
            </div>
          )}

          {tab === 'experiments' && (
            <div className="space-y-2">
              <div className="text-slate-300 font-bold">Baseline &amp; GeoShiftNet Ablation Comparison ({experiments.length} Saved)</div>
              {activeResults?.models ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-[8.5px]">
                    <thead>
                      <tr className="border-b border-white/15 text-cyan-300">
                        <th className="py-1 pr-2">Model</th>
                        <th className="py-1 pr-2">In-Domain F1</th>
                        <th className="py-1 pr-2">Out-Domain F1</th>
                        <th className="py-1 pr-2">Selective F1</th>
                        <th className="py-1 pr-2">Coverage</th>
                        <th className="py-1">ECE</th>
                      </tr>
                    </thead>
                    <tbody>
                      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                      {activeResults.models.map((m: any) => (
                        <tr key={m.model} className="border-b border-white/5 text-slate-200">
                          <td className="py-1 pr-2 font-bold">{m.model}</td>
                          <td className="py-1 pr-2">{m.in_domain_macro_f1}</td>
                          <td className="py-1 pr-2">{m.out_domain_macro_f1}</td>
                          <td className="py-1 pr-2">{m.out_domain_selective_macro_f1 ?? '—'}</td>
                          <td className="py-1 pr-2">{m.out_domain_coverage_rate ?? '1.0'}</td>
                          <td className="py-1">{m.out_domain_ece}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="p-3 rounded bg-black/40 border border-white/10 text-slate-400">
                  No completed single-dataset smoke experiment selected. Launch a benchmark from Overview when authenticated.
                </div>
              )}

              {multimodalData?.multimodalExperiments && (
                <div className="p-2.5 rounded bg-black/50 border border-cyan-500/30 space-y-2">
                  <div className="flex items-center justify-between text-[9px] font-bold text-cyan-300">
                    <span>Multi-Dataset &amp; Multi-Modal Ablation Benchmark ({multimodalData.multimodalExperiments.experiment_id})</span>
                    <span>Duration: {multimodalData.multimodalExperiments.total_duration_seconds}s</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[8px]">
                      <thead>
                        <tr className="border-b border-white/15 text-slate-300">
                          <th className="py-1 pr-2">Dataset / Task</th>
                          <th className="py-1 pr-2">Strategy B (Dataset-Specific)</th>
                          <th className="py-1 pr-2">Strategy C (Shared Multi-Task)</th>
                          <th className="py-1">Strategy D (Pretrain+FT)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                        {Object.keys(multimodalData.multimodalExperiments.strategy_b_dataset_specific || {}).map((k: string) => {
                          const sb = multimodalData.multimodalExperiments.strategy_b_dataset_specific[k]?.test_metrics || {};
                          const sc = multimodalData.multimodalExperiments.strategy_c_shared_multitask?.test_metrics?.[k] || {};
                          const sd = multimodalData.multimodalExperiments.strategy_d_pretrain_finetune?.task_finetuning?.[k]?.test_metrics || {};
                          const fmt = (m: any) =>
                            m.f1_dice != null
                              ? `F1=${m.f1_dice} IoU=${m.iou}`
                              : m.micro_f1 != null
                                ? `mF1=${m.micro_f1} mAP=${m.mean_ap}`
                                : m.macro_f1 != null
                                  ? `OA=${m.overall_accuracy} F1=${m.macro_f1}`
                                  : '—';
                          return (
                            <tr key={k} className="border-b border-white/5 text-slate-200">
                              <td className="py-1 pr-2 font-bold">{k}</td>
                              <td className="py-1 pr-2">{fmt(sb)}</td>
                              <td className="py-1 pr-2">{fmt(sc)}</td>
                              <td className="py-1">{Object.keys(sd).length ? fmt(sd) : '—'}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {multimodalData.multimodalExperiments.strategy_d_pretrain_finetune?.bengaluru_to_dhubri_lulc_ablation && (
                    <div className="text-[8px] text-emerald-300 pt-1">
                      Bengaluru-&gt;Dhubri OOD Ablation — Scratch F1: <b>{multimodalData.multimodalExperiments.strategy_d_pretrain_finetune.bengaluru_to_dhubri_lulc_ablation.scratch_s2_only?.ood_macro_f1}</b> · Pretrained S2 F1: <b>{multimodalData.multimodalExperiments.strategy_d_pretrain_finetune.bengaluru_to_dhubri_lulc_ablation.pretrained_backbone_s2_only?.ood_macro_f1}</b> · Pretrained + DEM/GSW F1: <b>{multimodalData.multimodalExperiments.strategy_d_pretrain_finetune.bengaluru_to_dhubri_lulc_ablation.pretrained_backbone_plus_dem_gsw?.ood_macro_f1}</b>
                    </div>
                  )}
                </div>
              )}

              {multimodalData?.v2Mission && (
                <div className="p-2.5 rounded bg-black/60 border border-emerald-500/35 space-y-2">
                  <div className="flex items-center justify-between text-[9px] font-bold text-emerald-300">
                    <span>GeoShiftNet V2 — 95% Target Research Mission ({multimodalData.v2Mission.mission_id})</span>
                    <span>
                      Duration: {multimodalData.v2Mission.total_duration_seconds}s · Params:{' '}
                      {multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed?.per_seed?.[0]?.param_count?.toLocaleString() || 'N/A'} (
                      {multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed?.per_seed?.[0]?.model_size_mb || 'N/A'} MB)
                    </span>
                  </div>
                  {multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed && (
                    <div className="p-2 rounded bg-black/50 border border-white/10 text-[8.5px] space-y-1">
                      <div className="text-white font-bold">
                        Bengaluru -&gt; Dhubri 3-Seed Winner ({multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.selected_via_val_only})
                      </div>
                      <div className="text-cyan-200">
                        In-Domain OA: <b>{(multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.in_oa_mean * 100).toFixed(2)}%</b> (F1{' '}
                        {multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.in_macro_f1_mean}) · OOD Dhubri OA:{' '}
                        <b>{(multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.ood_oa_mean * 100).toFixed(2)}%</b> · OOD Macro-F1:{' '}
                        <b>{multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.ood_macro_f1_mean}</b> ±{' '}
                        {multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.ood_macro_f1_std} · OOD ECE:{' '}
                        <b>{multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.ood_ece_mean}</b>
                      </div>
                      <div className="text-[8px] text-amber-300">
                        Status vs 95% Target:{' '}
                        <b>
                          {multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.in_oa_mean >= 0.95 &&
                          multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.ood_oa_mean >= 0.95
                            ? 'TARGET_ACHIEVED'
                            : multimodalData.v2Mission.bengaluru_dhubri_v2_multiseed.ood_macro_f1_mean > 0.1679
                              ? 'IMPROVED (BELOW_95%_TARGET)'
                              : 'BELOW_TARGET'}
                        </b>
                      </div>
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-[8px]">
                      <thead>
                        <tr className="border-b border-white/15 text-slate-300">
                          <th className="py-1 pr-2">V2 Benchmark / Ablation</th>
                          <th className="py-1 pr-2">In-OA / Val</th>
                          <th className="py-1 pr-2">OOD Metric</th>
                          <th className="py-1 pr-2">ECE / Latency</th>
                          <th className="py-1">Mission Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                        {(multimodalData.v2Mission.bengaluru_dhubri_ablations || []).map((ab: any) => {
                          const f1 = ab.ood_dhubri?.macro_f1 ?? 0;
                          const oa = ab.ood_dhubri?.oa ?? 0;
                          const st =
                            oa >= 0.95 ? 'TARGET_ACHIEVED' : f1 > 0.1679 ? 'IMPROVED' : f1 < 0.15 ? 'NEGATIVE_TRANSFER' : 'BELOW_TARGET';
                          return (
                            <tr key={ab.name} className="border-b border-white/5 text-slate-200">
                              <td className="py-1 pr-2 font-bold">{ab.name}</td>
                              <td className="py-1 pr-2">{ab.in_domain?.oa} / {ab.in_domain?.macro_f1}</td>
                              <td className="py-1 pr-2">OA={oa} F1={f1}</td>
                              <td className="py-1 pr-2">{ab.ood_dhubri?.ece} / {ab.infer_ms_per_tile}ms</td>
                              <td className="py-1 text-amber-300 font-bold">{st}</td>
                            </tr>
                          );
                        })}
                        {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                        {Object.entries(multimodalData.v2Mission.v2_cross_dataset_benchmarks || {}).map(([k, val]: [string, any]) => {
                          const tm = val?.test_metrics || {};
                          const scoreStr =
                            tm.f1_dice != null
                              ? `F1=${tm.f1_dice} IoU=${tm.iou}`
                              : tm.mean_ap != null
                                ? `mAP=${tm.mean_ap} mF1=${tm.micro_f1}`
                                : `OA=${tm.overall_accuracy} F1=${tm.macro_f1}`;
                          return (
                            <tr key={`v2-${k}`} className="border-b border-white/5 text-cyan-100">
                              <td className="py-1 pr-2 font-bold">V2_{k}</td>
                              <td className="py-1 pr-2">{val?.train_seconds}s · {val?.model_size_mb}MB</td>
                              <td className="py-1 pr-2">{scoreStr}</td>
                              <td className="py-1 pr-2">{val?.infer_ms_per_sample}ms/img</td>
                              <td className="py-1 text-cyan-300 font-bold">EVALUATED_OOD</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'validation' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold text-white">Validation Gates &amp; Distribution Shift</span>
                <button
                  type="button"
                  onClick={handleRunDriftAndChange}
                  disabled={loading}
                  className="px-2.5 py-1 rounded bg-white/5 border border-white/15 text-cyan-200 text-[8.5px]"
                >
                  Probe Drift &amp; Transition Engine
                </button>
              </div>
              {valGate && (
                <div className="p-2.5 rounded bg-black/50 border border-amber-500/30 space-y-1 text-[8.5px]">
                  <div className="font-bold text-amber-300">Gate Outcome: {valGate.status}</div>
                  {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
                  {(valGate.reasons || []).map((r: any, idx: number) => (
                    <div key={`reason-${idx}`} className="text-slate-300">• {String(r)}</div>
                  ))}
                </div>
              )}
              {driftPreview?.drift && (
                <div className="p-2.5 rounded bg-black/50 border border-white/10 text-[8.5px] space-y-1">
                  <div><b>Shift Severity:</b> {driftPreview.drift.severity} (PSI max: {driftPreview.drift.psi_max}, MMD: {driftPreview.drift.mmd_score})</div>
                  <div><b>AOA Out-of-Domain:</b> {driftPreview.drift.aoa_out_of_domain_pct}%</div>
                  <div className="text-slate-400">{driftPreview.drift.suggested_action}</div>
                </div>
              )}
            </div>
          )}

          {tab === 'change_evidence' && (
            <div className="space-y-3">
              {changePreview?.change && (
                <div className="p-2.5 rounded bg-black/50 border border-white/10 text-[8.5px] space-y-1">
                  <div className="font-bold text-cyan-300">Uncertainty-Aware Transition Summary ({changePreview.source_type})</div>
                  <div>Valid Overlap: <b>{changePreview.change.valid_overlap_pct}%</b> · Accepted (Gate 1 &amp; 2): <b>{changePreview.change.accepted_overlap_pct}%</b> · Changed Area: <b>{changePreview.change.changed_accepted_km2} km²</b></div>
                  <div className="text-slate-400">{changePreview.change.limitations}</div>
                </div>
              )}

              <div className="p-2.5 rounded bg-black/40 border border-white/10 space-y-2">
                <div className="font-bold text-white flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[#00E5FF]" />
                  <span>Geospatial Evidence Registry (Ethics-Guarded, Human Review Mandatory)</span>
                </div>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={evCategory}
                    onChange={(e) => setEvCategory(e.target.value)}
                    className="w-36 bg-black/70 border border-white/20 rounded px-2 py-1 text-white"
                    placeholder="Category"
                  />
                  <input
                    type="text"
                    value={evSummary}
                    onChange={(e) => setEvSummary(e.target.value)}
                    className="flex-1 bg-black/70 border border-white/20 rounded px-2 py-1 text-white"
                    placeholder="Observation description"
                  />
                  <button
                    type="button"
                    onClick={handleAddSyntheticEvidence}
                    disabled={loading}
                    className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/40 text-emerald-200 font-bold"
                  >
                    Log Evidence
                  </button>
                </div>
                <div className="space-y-1 max-h-40 overflow-y-auto">
                  {evidenceItems.map((ev) => (
                    <div key={ev.evidenceId} className="p-1.5 rounded bg-black/60 border border-white/10 text-[8.5px]">
                      <div className="flex justify-between font-bold">
                        <span className="text-white">{ev.evidenceId} · {ev.category}</span>
                        <span className="text-amber-300">{ev.status}</span>
                      </div>
                      <div className="text-slate-300">{ev.summary}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
