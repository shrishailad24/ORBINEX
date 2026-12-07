'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileUp,
  Layers,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import type { GlobalEvidenceAssessment } from '@/lib/landwatch/global-evidence';
import {
  LANDWATCH_ALERT_LEGAL_NOTICE,
  type LandWatchAlert,
  type LandWatchChangeDetection,
  type LandWatchDocument,
  type LandWatchNotification,
  type LandWatchObservation,
  type LandWatchProperty,
  type LandWatchVerificationEvent,
  type VerificationActionType,
} from '@/lib/landwatch/types';

interface AlertDetailsResponse {
  ok: boolean;
  alert: LandWatchAlert;
  property: LandWatchProperty;
  observation: LandWatchObservation | null;
  detection: LandWatchChangeDetection | null;
  globalEvidence: GlobalEvidenceAssessment | null;
  verificationHistory: LandWatchVerificationEvent[];
  evidenceDocuments: LandWatchDocument[];
  notifications: LandWatchNotification[];
  legalNotice: string;
}

interface AlertDetailsPanelProps {
  alertId: string;
  onBack: () => void;
  onAlertUpdated?: () => void;
  onDownloadPdf?: (property: LandWatchProperty, obsId?: string | null) => void;
}

function projectRingToSvgPoints(
  ring: number[][],
  minLng: number,
  maxLng: number,
  minLat: number,
  maxLat: number,
  width = 360,
  height = 220,
  pad = 22,
): string {
  const spanX = Math.max(1e-7, maxLng - minLng);
  const spanY = Math.max(1e-7, maxLat - minLat);
  return ring
    .map(([lng, lat]) => {
      const x = pad + ((lng - minLng) / spanX) * (width - pad * 2);
      const y = height - pad - ((lat - minLat) / spanY) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

export function AlertDetailsPanel({ alertId, onBack, onAlertUpdated, onDownloadPdf }: AlertDetailsPanelProps) {
  const [detail, setDetail] = useState<AlertDetailsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'swipe' | 'side-by-side'>('side-by-side');
  const [swipePos, setSwipePos] = useState(50);
  const [showBoundaryOverlay, setShowBoundaryOverlay] = useState(true);
  const [showHeatmapOverlay, setShowHeatmapOverlay] = useState(false);
  const [heatmapOpacity, setHeatmapOpacity] = useState(75);
  const [zoom, setZoom] = useState(1);

  const [reviewNote, setReviewNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);

  const loadDetail = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/alerts/${encodeURIComponent(alertId)}`, { cache: 'no-store' });
      const data = (await res.json()) as AlertDetailsResponse & { error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not load alert details.');
      setDetail(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load alert dossier.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadDetail();
  }, [alertId]);

  const handleAction = async (
    action: Exclude<VerificationActionType, 'DETECTED' | 'QUALITY_CHECK' | 'PRELIMINARY_ALERT' | 'OWNER_NOTIFIED'>,
    attachmentIds: string[] = [],
  ) => {
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(`/api/alerts/${encodeURIComponent(alertId)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note: reviewNote || null, attachmentDocumentIds: attachmentIds }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not record verification action.');
      setReviewNote('');
      await loadDetail();
      onAlertUpdated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Action failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleUploadEvidencePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !detail?.property) return;
    setUploadingPhoto(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('category', 'ground_photo');
      fd.append('alertId', alertId);
      fd.append('notes', reviewNote || 'Owner ground verification evidence');
      const upRes = await fetch(`/api/properties/${detail.property.propertyId}/documents`, {
        method: 'POST',
        body: fd,
      });
      const upData = await upRes.json();
      if (!upRes.ok || !upData.ok) throw new Error(upData.error || 'Upload failed.');
      await handleAction('EVIDENCE_UPLOADED', [upData.document.documentId]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not upload evidence.');
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleDownloadEvidenceJson = async () => {
    if (!detail) return;
    const blob = new Blob([JSON.stringify(detail, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `landwatch_alert_${alertId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) {
    return <div className="p-6 text-center text-xs text-slate-400">Loading georeferenced alert evidence dossier...</div>;
  }

  if (!detail) {
    return (
      <div className="p-4 rounded bg-rose-950/50 border border-rose-500/40 text-xs text-rose-200 space-y-2">
        <div>{error || 'Alert not found.'}</div>
        <button type="button" onClick={onBack} className="px-3 py-1 rounded bg-white/10 text-white">
          Back to Alerts
        </button>
      </div>
    );
  }

  const { alert, property, observation, detection, globalEvidence, verificationHistory, evidenceDocuments } = detail;
  const beforeUrl = alert.evidenceImageRefs?.beforeImageUrl || observation?.beforeImageUrl;
  const afterUrl = alert.evidenceImageRefs?.afterImageUrl || observation?.afterImageUrl;
  const heatmapUrl = alert.evidenceImageRefs?.heatmapUrl || observation?.heatmapUrl;

  const propRing = property?.geometry?.coordinates?.[0] || [];
  const detRing = alert.affectedPolygon?.coordinates?.[0] || detection?.affectedPolygon?.coordinates?.[0] || [];
  const allPts = [...propRing, ...detRing];
  const minLng = allPts.length ? Math.min(...allPts.map((p) => p[0])) : 0;
  const maxLng = allPts.length ? Math.max(...allPts.map((p) => p[0])) : 1;
  const minLat = allPts.length ? Math.min(...allPts.map((p) => p[1])) : 0;
  const maxLat = allPts.length ? Math.max(...allPts.map((p) => p[1])) : 1;
  const padLng = Math.max(0.0002, (maxLng - minLng) * 0.15);
  const padLat = Math.max(0.0002, (maxLat - minLat) * 0.15);

  const propPoints = projectRingToSvgPoints(propRing, minLng - padLng, maxLng + padLng, minLat - padLat, maxLat + padLat);
  const detPoints = projectRingToSvgPoints(detRing, minLng - padLng, maxLng + padLng, minLat - padLat, maxLat + padLat);

  return (
    <div className="space-y-4">
      {/* TOP BAR */}
      <div className="p-3.5 rounded-xl bg-[#0B1628] border border-amber-500/35 flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-bold">
              {(alert.prioritySeverity || alert.severity).toUpperCase()}
            </span>
            <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 text-[10px] font-bold">
              {alert.verificationStatus || 'PRELIMINARY_ALERT'}
            </span>
            <h3 className="text-sm font-bold text-white">{alert.title}</h3>
          </div>
          <div className="text-[11px] text-slate-300 flex flex-wrap gap-3">
            <span><strong>Property:</strong> {property?.name}</span>
            <span><strong>Observation Date:</strong> {(alert.observationDate || alert.triggeredAt).slice(0, 10)}</span>
            {typeof alert.suppressedDuplicateCount === 'number' && alert.suppressedDuplicateCount > 0 && (
              <span className="text-cyan-300">Merged {alert.suppressedDuplicateCount} repeat pass(es)</span>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAction('FLAGGED_SUSPICIOUS')}
            className="px-2.5 py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[11px] font-semibold"
          >
            Mark as Reviewed
          </button>
          <button
            type="button"
            onClick={onBack}
            className="px-2.5 py-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[11px]"
          >
            Back to Alerts
          </button>
        </div>
      </div>

      {/* Legal & Scientific Notice */}
      <div className="p-2.5 rounded bg-amber-950/35 border border-amber-500/30 text-[11px] text-amber-100 flex items-start gap-2">
        <ShieldAlert className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
        <span>{LANDWATCH_ALERT_LEGAL_NOTICE}</span>
      </div>

      {error && (
        <div className="p-2.5 rounded bg-rose-950/60 border border-rose-500/40 text-xs text-rose-200">{error}</div>
      )}

      {/* SECTION A & B: Synchronized Before/After Imagery + Georeferenced Boundary & Change Polygon Map */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        <div className="lg:col-span-7 p-3 rounded-xl bg-black/50 border border-white/10 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-cyan-300 flex items-center gap-1.5">
              <Eye className="w-4 h-4" />
              <span>Section A — Before / After Satellite Evidence</span>
            </span>
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => setViewMode('side-by-side')}
                className={`px-2 py-0.5 rounded border ${viewMode === 'side-by-side' ? 'bg-cyan-500/20 border-cyan-500 text-cyan-200' : 'border-white/15 text-slate-300'}`}
              >
                Side-by-Side
              </button>
              <button
                type="button"
                onClick={() => setViewMode('swipe')}
                className={`px-2 py-0.5 rounded border ${viewMode === 'swipe' ? 'bg-cyan-500/20 border-cyan-500 text-cyan-200' : 'border-white/15 text-slate-300'}`}
              >
                Swipe Compare
              </button>
              {heatmapUrl && (
                <button
                  type="button"
                  onClick={() => setShowHeatmapOverlay((v) => !v)}
                  className={`px-2 py-0.5 rounded border ${showHeatmapOverlay ? 'bg-amber-500/20 border-amber-500 text-amber-200' : 'border-white/15 text-slate-300'}`}
                >
                  Change Mask
                </button>
              )}
              <button
                type="button"
                onClick={() => setZoom((z) => (z >= 1.8 ? 1 : Number((z + 0.4).toFixed(1))))}
                className="px-2 py-0.5 rounded border border-white/15 text-slate-200"
              >
                Zoom {zoom}x
              </button>
            </div>
          </div>

          {showHeatmapOverlay && heatmapUrl && (
            <div className="flex items-center gap-2 text-[10.5px] text-slate-300">
              <span>Overlay Opacity ({heatmapOpacity}%):</span>
              <input
                type="range"
                min={10}
                max={100}
                value={heatmapOpacity}
                onChange={(e) => setHeatmapOpacity(Number(e.target.value))}
                className="flex-1 accent-[#00E5FF]"
              />
            </div>
          )}

          {beforeUrl && afterUrl ? (
            viewMode === 'side-by-side' ? (
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded overflow-hidden border border-white/10 bg-black relative">
                  <div className="px-2 py-1 text-[10px] bg-black/80 text-slate-200 border-b border-white/10">
                    BEFORE • {(alert.previousObservationDate || '').slice(0, 10) || 'Baseline'} • {alert.sourceSatellite || 'S2'}
                  </div>
                  <div className="overflow-hidden h-52">
                    <img
                      src={beforeUrl}
                      alt="Previous valid observation"
                      style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                      className="w-full h-full object-cover transition-transform"
                    />
                  </div>
                </div>
                <div className="rounded overflow-hidden border border-white/10 bg-black relative">
                  <div className="px-2 py-1 text-[10px] bg-black/80 text-slate-200 border-b border-white/10">
                    AFTER • {(alert.observationDate || '').slice(0, 10) || 'Latest'} • {observation?.gsdMeters || 10}m GSD
                  </div>
                  <div className="overflow-hidden h-52 relative">
                    <img
                      src={afterUrl}
                      alt="Latest valid observation"
                      style={{ transform: `scale(${zoom})`, transformOrigin: 'center' }}
                      className="w-full h-full object-cover transition-transform"
                    />
                    {showHeatmapOverlay && heatmapUrl && (
                      <img
                        src={heatmapUrl}
                        alt="Detected reflectance heatmap"
                        style={{ opacity: heatmapOpacity / 100, transform: `scale(${zoom})` }}
                        className="absolute inset-0 w-full h-full object-cover pointer-events-none"
                      />
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative h-56 rounded overflow-hidden border border-white/10 bg-black">
                  <img
                    src={afterUrl}
                    alt="After observation"
                    style={{ transform: `scale(${zoom})` }}
                    className="absolute inset-0 w-full h-full object-cover"
                  />
                  {showHeatmapOverlay && heatmapUrl && (
                    <img
                      src={heatmapUrl}
                      alt="Heatmap overlay"
                      style={{ opacity: heatmapOpacity / 100, transform: `scale(${zoom})` }}
                      className="absolute inset-0 w-full h-full object-cover pointer-events-none"
                    />
                  )}
                  <div
                    className="absolute inset-0 overflow-hidden"
                    style={{ clipPath: `inset(0 ${100 - swipePos}% 0 0)` }}
                  >
                    <img
                      src={beforeUrl}
                      alt="Before observation"
                      style={{ transform: `scale(${zoom})` }}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div
                    className="absolute top-0 bottom-0 w-0.5 bg-[#00E5FF] shadow-[0_0_8px_#00E5FF]"
                    style={{ left: `${swipePos}%` }}
                  />
                  <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] text-white">
                    Before ({(alert.previousObservationDate || '').slice(0, 10)})
                  </span>
                  <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] text-white">
                    After ({(alert.observationDate || '').slice(0, 10)})
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={swipePos}
                  onChange={(e) => setSwipePos(Number(e.target.value))}
                  className="w-full accent-[#00E5FF]"
                />
              </div>
            )
          ) : (
            <div className="p-6 text-center rounded bg-black/40 border border-white/10 text-[11px] text-slate-400">
              Source scene preview images unavailable for this observation record ({alert.sourceSceneIds?.after || 'No Scene ID'}).
            </div>
          )}
        </div>

        {/* SECTION B — Interactive Georeferenced Boundary & Change Polygon Map */}
        <div className="lg:col-span-5 p-3 rounded-xl bg-black/50 border border-white/10 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-cyan-300 flex items-center gap-1.5">
              <MapPin className="w-4 h-4" />
              <span>Section B — Georeferenced Boundary &amp; Change Polygon</span>
            </span>
            <button
              type="button"
              onClick={() => setShowBoundaryOverlay((v) => !v)}
              className="px-2 py-0.5 rounded border border-white/15 text-[10px] text-slate-200"
            >
              {showBoundaryOverlay ? 'Hide Boundary' : 'Show Boundary'}
            </button>
          </div>
          <svg viewBox="0 0 360 220" className="w-full h-52 rounded bg-[#050B14] border border-white/10">
            <defs>
              <pattern id="lwGrid" width="24" height="24" patternUnits="userSpaceOnUse">
                <path d="M 24 0 L 0 0 0 24" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
              </pattern>
            </defs>
            <rect width="360" height="220" fill="url(#lwGrid)" />
            {showBoundaryOverlay && propPoints && (
              <polygon
                points={propPoints}
                fill="rgba(0, 229, 255, 0.12)"
                stroke="#00E5FF"
                strokeWidth="2"
                strokeDasharray="5,3"
              />
            )}
            {detPoints && (
              <polygon
                points={detPoints}
                fill="rgba(245, 158, 11, 0.28)"
                stroke="#F59E0B"
                strokeWidth="2"
              />
            )}
            <text x="10" y="210" fill="#94A3B8" fontSize="9" fontFamily="monospace">
              WGS84 [{minLat.toFixed(5)}..{maxLat.toFixed(5)}N, {minLng.toFixed(5)}..{maxLng.toFixed(5)}E]
            </text>
          </svg>
          <div className="flex flex-wrap items-center justify-between text-[10px] text-slate-300 gap-2">
            <div className="flex items-center gap-3">
              <span className="flex items-center gap-1">
                <span className="inline-block w-3 h-2 border border-[#00E5FF] bg-[#00E5FF]/20" />
                Registered Boundary
              </span>
              <span className="flex items-center gap-1">
                <span className="inline-block w-3 h-2 border border-amber-400 bg-amber-400/35" />
                Candidate Change ({alert.boundaryRelation?.replace(/_/g, ' ') || 'INSIDE'})
              </span>
            </div>
            <span className="font-mono">Edge Dist: {alert.distanceFromBoundaryM ?? 0} m</span>
          </div>
        </div>
      </div>

      {/* SECTION C — Detection Summary & Limitations */}
      <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-2.5 text-xs">
        <div className="font-bold text-white flex items-center gap-1.5">
          <Layers className="w-4 h-4 text-[#00E5FF]" />
          <span>Section C — Detection Summary, Provenance &amp; Uncertainty</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
          <div className="p-2 rounded bg-white/5 border border-white/10">
            <div className="text-slate-400">Detected Activity</div>
            <div className="text-white font-semibold capitalize mt-0.5">{(alert.detectedCategory || 'surface_disturbance').replace(/_/g, ' ')}</div>
          </div>
          <div className="p-2 rounded bg-white/5 border border-white/10">
            <div className="text-slate-400">Estimated Affected Area</div>
            <div className="text-white font-bold mt-0.5">{alert.estimatedAffectedAreaM2?.toLocaleString() ?? 'N/A'} m²</div>
          </div>
          <div className="p-2 rounded bg-white/5 border border-white/10">
            <div className="text-slate-400">Quality &amp; Alignment</div>
            <div className="text-white font-semibold mt-0.5">{alert.imageQuality || 'GOOD'} • {alert.alignmentQuality || observation?.coRegistrationStatus || 'GOOD'}</div>
          </div>
          <div className="p-2 rounded bg-white/5 border border-white/10">
            <div className="text-slate-400">Uncertainty &amp; Score (Not Accuracy)</div>
            <div className="text-amber-300 font-semibold mt-0.5">
              Score {(alert.confidence * 100).toFixed(0)}% / Uncertainty {(alert.uncertainty * 100).toFixed(0)}%
            </div>
          </div>
        </div>
        <p className="text-[11px] text-slate-300">{alert.message}</p>
        {globalEvidence && !globalEvidence.validatedCoverage.inValidatedScope && (
          <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-[10.5px] text-amber-200">
            <strong>Geographic Model Scope:</strong> {globalEvidence.validatedCoverage.notice}
          </div>
        )}
      </div>

      {/* SECTION D — Owner Verification Actions */}
      <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-3 text-xs">
        <div className="font-bold text-white flex items-center gap-1.5">
          <UserCheck className="w-4 h-4 text-[#00E5FF]" />
          <span>Section D — Owner Verification &amp; Evidence Actions</span>
        </div>
        <textarea
          value={reviewNote}
          onChange={(e) => setReviewNote(e.target.value)}
          rows={2}
          placeholder="Add ground observation note, planned construction explanation, or inspection details..."
          className="w-full px-3 py-2 rounded bg-black/60 border border-white/15 text-white text-xs focus:border-[#00E5FF] focus:outline-none"
        />
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAction('RECOGNIZED_CHANGE')}
            className="px-3 py-1.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 font-semibold text-[11px]"
          >
            I recognize this change
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAction('FLAGGED_SUSPICIOUS')}
            className="px-3 py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-semibold text-[11px]"
          >
            This looks suspicious
          </button>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAction('MARKED_FALSE_ALARM')}
            className="px-3 py-1.5 rounded bg-slate-500/20 hover:bg-slate-500/30 border border-slate-400/40 text-slate-200 font-semibold text-[11px]"
          >
            False alarm
          </button>
          <label className="px-3 py-1.5 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 font-semibold text-[11px] flex items-center gap-1 cursor-pointer">
            <FileUp className="w-3.5 h-3.5" />
            <span>{uploadingPhoto ? 'Uploading...' : 'Upload ground photographs'}</span>
            <input type="file" accept=".png,.jpg,.jpeg,.webp,.pdf" onChange={(e) => void handleUploadEvidencePhoto(e)} className="hidden" />
          </label>
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handleAction('EXPERT_REVIEW_REQUESTED')}
            className="px-3 py-1.5 rounded bg-indigo-500/20 hover:bg-indigo-500/30 border border-indigo-400/40 text-indigo-200 font-semibold text-[11px]"
          >
            Request expert verification
          </button>
          {property && onDownloadPdf && (
            <button
              type="button"
              onClick={() => onDownloadPdf(property, observation?.observationId)}
              className="px-3 py-1.5 rounded bg-[#00E5FF] hover:bg-cyan-300 text-black font-bold text-[11px] flex items-center gap-1"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Evidence PDF</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleDownloadEvidenceJson()}
            className="px-3 py-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[11px]"
          >
            Download JSON Pack
          </button>
        </div>

        {evidenceDocuments.length > 0 && (
          <div className="pt-1 space-y-1">
            <div className="text-[10.5px] text-slate-400">Attached Owner Evidence Files:</div>
            <div className="flex flex-wrap gap-1.5">
              {evidenceDocuments.map((doc) => (
                <a
                  key={doc.documentId}
                  href={`/api/properties/${doc.propertyId}/documents/${doc.documentId}`}
                  className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-[10.5px] text-cyan-200"
                >
                  {doc.filename} ({Math.round(doc.sizeBytes / 1024)} KB)
                </a>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* SECTION E — Immutable Audit & Verification History */}
      <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-2 text-xs">
        <div className="font-bold text-white flex items-center gap-1.5">
          <ShieldCheck className="w-4 h-4 text-emerald-300" />
          <span>Section E — Immutable Alert &amp; Verification Timeline</span>
        </div>
        {verificationHistory.length === 0 ? (
          <div className="text-[11px] text-slate-400">No verification events logged yet.</div>
        ) : (
          <div className="space-y-1.5">
            {verificationHistory.map((ev) => (
              <div
                key={ev.verificationId}
                className="p-2 rounded bg-white/5 border border-white/5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
              >
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-3.5 h-3.5 text-cyan-300 shrink-0" />
                  <div>
                    <span className="font-bold text-white">{ev.action.replace(/_/g, ' ')}</span>{' '}
                    <span className="px-1.5 py-0.5 rounded bg-white/10 text-[9.5px] text-slate-200">{ev.attributedSource}</span>
                    {ev.note && <div className="text-slate-300 text-[10.5px] mt-0.5">{ev.note}</div>}
                  </div>
                </div>
                <span className="text-[10px] text-slate-400 font-mono">{ev.createdAt.slice(0, 19).replace('T', ' ')}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
