'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  Calendar,
  CheckCircle2,
  Compass,
  Download,
  Eye,
  FileText,
  FileUp,
  History,
  Layers,
  LayoutDashboard,
  Lock,
  MapPin,
  Play,
  Plus,
  RefreshCw,
  Satellite,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  DocumentCategory,
  LandWatchAlert,
  LandWatchAuditLog,
  LandWatchDocument,
  LandWatchNotification,
  LandWatchObservation,
  LandWatchProcessingJob,
  LandWatchProperty,
  MonitoringCadence,
  PublicCustomerProfile,
} from '@/lib/landwatch/types';
import {
  describeMonitoringObservationIssue,
  landwatchFetchJson,
  MONITORING_STAGE_ORDER,
} from '@/lib/landwatch/client-fetch';
import { validateMonitoringDateRequest } from '@/lib/landwatch/monitoring-validation';
import { LANDWATCH_ALERT_LEGAL_NOTICE, LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER } from '@/lib/landwatch/types';
import { PropertyRegistrationWizard } from './PropertyRegistrationWizard';
import { AlertDetailsPanel } from './AlertDetailsPanel';

export type LandWatchNavSection =
  | 'overview'
  | 'properties'
  | 'register'
  | 'property_details'
  | 'live_protection'
  | 'alerts'
  | 'alert_details'
  | 'history'
  | 'evidence'
  | 'documents'
  | 'notifications'
  | 'settings';

export interface DashboardSummaryCounts {
  activePropertyCount: number;
  activelyMonitoredCount?: number;
  archivedPropertyCount: number;
  unresolvedAlertCount?: number;
  possibleChangeAlerts: number;
  changesDetectedCount?: number;
  recentObservationCount: number;
  documentsCount?: number;
  unreadNotificationCount?: number;
  lastSatelliteObservationAt?: string | null;
  nextScheduledCheckAt?: string | null;
}

interface PersonalProtectionWorkspaceProps {
  section: LandWatchNavSection;
  onChangeSection: (s: LandWatchNavSection) => void;
  customer: PublicCustomerProfile;
  summary: DashboardSummaryCounts | null;
  properties: LandWatchProperty[];
  archivedProperties: LandWatchProperty[];
  selectedProperty: LandWatchProperty | null;
  onSelectProperty: (propertyId: string) => void;
  observations: LandWatchObservation[];
  jobs?: LandWatchProcessingJob[];
  alerts: Array<LandWatchAlert & { propertyName?: string }>;
  documents: LandWatchDocument[];
  notifications: LandWatchNotification[];
  auditLogs: LandWatchAuditLog[];
  activeCenter: { lat: number; lng: number };
  drawnCoords?: number[][] | null;
  drawnName?: string;
  onLocate?: (lat: number, lng: number, zoom?: number) => void;
  onStartDrawPolygon?: () => void;
  onRefreshAll: () => Promise<void>;
  onDownloadPdf: (property: LandWatchProperty, obsId?: string | null) => Promise<void>;
  onDownloadJson: (property: LandWatchProperty, obsId?: string | null) => Promise<void>;
  onQuickCompareProperty: (propertyId: string) => void;
  renderEvidenceSlot: () => React.ReactNode;
}

function renderMiniPolygon(ring?: number[][]) {
  if (!ring || ring.length < 3) return null;
  const minLng = Math.min(...ring.map((p) => p[0]));
  const maxLng = Math.max(...ring.map((p) => p[0]));
  const minLat = Math.min(...ring.map((p) => p[1]));
  const maxLat = Math.max(...ring.map((p) => p[1]));
  const sx = Math.max(1e-7, maxLng - minLng);
  const sy = Math.max(1e-7, maxLat - minLat);
  const pts = ring
    .map(([lng, lat]) => `${(6 + ((lng - minLng) / sx) * 48).toFixed(1)},${(38 - ((lat - minLat) / sy) * 32).toFixed(1)}`)
    .join(' ');
  return (
    <svg viewBox="0 0 60 44" className="w-14 h-11 rounded bg-black/60 border border-white/10 shrink-0">
      <polygon points={pts} fill="rgba(0,229,255,0.22)" stroke="#00E5FF" strokeWidth="1.5" />
    </svg>
  );
}

export function PersonalProtectionWorkspace({
  section,
  onChangeSection,
  customer,
  summary,
  properties,
  archivedProperties,
  selectedProperty,
  onSelectProperty,
  observations,
  jobs = [],
  alerts,
  documents,
  notifications,
  auditLogs,
  activeCenter,
  drawnCoords,
  drawnName,
  onLocate,
  onStartDrawPolygon,
  onRefreshAll,
  onDownloadPdf,
  onDownloadJson,
  onQuickCompareProperty,
  renderEvidenceSlot,
}: PersonalProtectionWorkspaceProps) {
  const [selectedAlertId, setSelectedAlertId] = useState<string | null>(alerts[0]?.alertId || null);
  const [propQuery, setPropQuery] = useState('');
  const [propSort, setPropSort] = useState<'recent' | 'area' | 'alerts'>('recent');
  const [propStatusFilter, setPropStatusFilter] = useState<'all' | 'monitored' | 'paused'>('all');

  const [alertFilter, setAlertFilter] = useState<'ALL' | 'OPEN' | 'RESOLVED' | 'FALSE_ALARM'>('ALL');
  const [sweepBusy, setSweepBusy] = useState(false);
  const [actionMsg, setActionMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // Quick manual compare dates inside Property Details / Land History
  const [histBeforeDate, setHistBeforeDate] = useState('2024-01-15');
  const [histAfterDate, setHistAfterDate] = useState('2025-02-01');
  const [checkWindowDays, setCheckWindowDays] = useState<number>(45);
  const [checkSensor, setCheckSensor] = useState<'Sentinel-2' | 'Sentinel-1'>(
    selectedProperty?.monitoringConfig.preferredSensor === 'Sentinel-1' ? 'Sentinel-1' : 'Sentinel-2',
  );
  const [checkBusy, setCheckBusy] = useState(false);
  const [checkErrorBanner, setCheckErrorBanner] = useState<{
    code: string;
    title: string;
    message: string;
    remediation: string;
    retryable: boolean;
  } | null>(null);
  const [viewerMode, setViewerMode] = useState<'swipe' | 'side_by_side'>('swipe');
  const [swipeSplitPct, setSwipeSplitPct] = useState<number>(50);
  const [showHeatmapOverlay, setShowHeatmapOverlay] = useState<boolean>(true);
  const [showBoundaryOverlay, setShowBoundaryOverlay] = useState<boolean>(true);

  useEffect(() => {
    if (!selectedProperty) return;
    setCheckSensor(selectedProperty.monitoringConfig.preferredSensor === 'Sentinel-1' ? 'Sentinel-1' : 'Sentinel-2');
    setCheckErrorBanner(null);
  }, [selectedProperty?.propertyId]);

  // Document upload form inside Property Documents section
  const [docPropId, setDocPropId] = useState<string>(selectedProperty?.propertyId || properties[0]?.propertyId || '');
  const [docCategory, setDocCategory] = useState<DocumentCategory>('ownership_document');
  const [docNotes, setDocNotes] = useState('');
  const [docBusy, setDocBusy] = useState(false);

  // Settings form state bound to selectedProperty
  const [cfgCadence, setCfgCadence] = useState<MonitoringCadence>(selectedProperty?.monitoringConfig.cadence || 'weekly');
  const [cfgEnabled, setCfgEnabled] = useState<boolean>(selectedProperty?.monitoringConfig.enabled ?? true);
  const [cfgMinConf, setCfgMinConf] = useState<number>(selectedProperty?.monitoringConfig.alertMinConfidence ?? 0.7);
  const [cfgMaxCloud, setCfgMaxCloud] = useState<number>(selectedProperty?.monitoringConfig.maxCloudCoverPct ?? 20);
  const [cfgConsent, setCfgConsent] = useState<boolean>(Boolean(selectedProperty?.notificationPreferences?.consentGranted));
  const [cfgEmail, setCfgEmail] = useState<boolean>(selectedProperty?.notificationPreferences?.email ?? true);
  const [cfgSms, setCfgSms] = useState<boolean>(Boolean(selectedProperty?.notificationPreferences?.sms));
  const [cfgPhone, setCfgPhone] = useState<string>(selectedProperty?.notificationPreferences?.phoneE164 || '');
  const [cfgWhatsapp, setCfgWhatsapp] = useState<boolean>(Boolean(selectedProperty?.notificationPreferences?.whatsapp));
  const [cfgWaPhone, setCfgWaPhone] = useState<string>(selectedProperty?.notificationPreferences?.whatsappE164 || '');
  const [cfgPush, setCfgPush] = useState<boolean>(Boolean(selectedProperty?.notificationPreferences?.pushFcm));
  const [settingsBusy, setSettingsBusy] = useState(false);

  const openAlerts = useMemo(
    () => alerts.filter((a) => a.verificationStatus !== 'RESOLVED' && a.verificationStatus !== 'FALSE_ALARM'),
    [alerts],
  );

  const filteredProperties = useMemo(() => {
    const q = propQuery.trim().toLowerCase();
    let list = properties.filter((p) => {
      if (propStatusFilter === 'monitored' && !p.monitoringConfig.enabled) return false;
      if (propStatusFilter === 'paused' && p.monitoringConfig.enabled) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.locationDetails?.cityVillage || '').toLowerCase().includes(q) ||
        (p.locationDetails?.surveyNumber || '').toLowerCase().includes(q)
      );
    });
    if (propSort === 'area') list = [...list].sort((a, b) => b.metrics.areaM2 - a.metrics.areaM2);
    if (propSort === 'alerts') {
      const countOpen = (pid: string) => openAlerts.filter((a) => a.propertyId === pid).length;
      list = [...list].sort((a, b) => countOpen(b.propertyId) - countOpen(a.propertyId));
    }
    return list;
  }, [properties, propQuery, propStatusFilter, propSort, openAlerts]);

  const filteredAlerts = useMemo(() => {
    if (alertFilter === 'OPEN') return openAlerts;
    if (alertFilter === 'RESOLVED') return alerts.filter((a) => a.verificationStatus === 'RESOLVED');
    if (alertFilter === 'FALSE_ALARM') return alerts.filter((a) => a.verificationStatus === 'FALSE_ALARM');
    return alerts;
  }, [alerts, openAlerts, alertFilter]);

  const openAlertDetail = (alertId: string) => {
    setSelectedAlertId(alertId);
    onChangeSection('alert_details');
  };

  const activePropJob = useMemo(
    () =>
      selectedProperty
        ? jobs.find(
            (j) =>
              j.propertyId === selectedProperty.propertyId &&
              (j.status === 'queued' || j.status === 'running'),
          ) || null
        : null,
    [jobs, selectedProperty],
  );

  const latestPropObs = useMemo(
    () =>
      selectedProperty
        ? observations.find((o) => o.propertyId === selectedProperty.propertyId) || observations[0] || null
        : null,
    [observations, selectedProperty],
  );

  const latestPropJob = useMemo(
    () =>
      selectedProperty
        ? jobs.find((j) => j.propertyId === selectedProperty.propertyId) || null
        : null,
    [jobs, selectedProperty],
  );

  const handleRunSweep = async (forceAll: boolean) => {
    setSweepBusy(true);
    setActionMsg(null);
    const res = await landwatchFetchJson<{
      ok?: boolean;
      checkedCount?: number;
      skippedNotDueCount?: number;
      error?: string;
    }>('/api/monitor/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ forceAll }),
    });
    if (res.ok && res.data?.ok) {
      setActionMsg({
        ok: true,
        text: `Monitoring sweep executed: ${res.data.checkedCount ?? 0} checked, ${res.data.skippedNotDueCount ?? 0} not yet due.`,
      });
      await onRefreshAll();
    } else {
      setActionMsg({ ok: false, text: res.error || 'Monitoring sweep failed. Please retry.' });
    }
    setSweepBusy(false);
  };

  const handleManualPropertyCheck = async (
    prop: LandWatchProperty,
    overrides?: { sensor?: 'Sentinel-2' | 'Sentinel-1'; windowDays?: number },
  ) => {
    if (checkBusy || activePropJob) {
      setActionMsg({
        ok: false,
        text: `A monitoring check is already running for "${prop.name}". Waiting for background stages to finish.`,
      });
      return;
    }

    const sensorToUse = overrides?.sensor || checkSensor;
    const windowToUse = overrides?.windowDays || checkWindowDays;
    const dateCheck = validateMonitoringDateRequest({
      beforeDate: histBeforeDate,
      afterDate: histAfterDate,
      windowDays: windowToUse,
      preferredSensor: sensorToUse,
    });
    if (!dateCheck.valid) {
      setCheckErrorBanner({
        code: dateCheck.code || 'INVALID_DATE_RANGE',
        title: 'Invalid Date Selection',
        message: dateCheck.error || 'Please choose valid Before and After dates.',
        remediation: dateCheck.remediation || 'Set After Target Date later than Before Target Date.',
        retryable: false,
      });
      setActionMsg({ ok: false, text: dateCheck.error || 'Invalid target date selection.' });
      return;
    }

    setCheckBusy(true);
    setActionMsg(null);
    setCheckErrorBanner(null);

    const res = await landwatchFetchJson<{
      ok?: boolean;
      code?: string;
      error?: string;
      remediation?: string;
      observation?: LandWatchObservation;
      job?: LandWatchProcessingJob | null;
      deduplicatedJob?: boolean;
    }>(`/api/properties/${prop.propertyId}/monitoring`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        runCheck: true,
        preferredSensor: sensorToUse,
        beforeDate: dateCheck.params?.beforeDate,
        afterDate: dateCheck.params?.afterDate,
        windowDays: dateCheck.params?.windowDays ?? windowToUse,
      }),
    }, 55_000);

    setCheckBusy(false);

    if (!res.ok || !res.data) {
      setCheckErrorBanner({
        code: res.code || 'BACKEND_UNAVAILABLE',
        title:
          res.code === 'AUTH_FAILED'
            ? 'Authentication Required'
            : res.code === 'PROVIDER_UNAVAILABLE'
              ? 'Satellite Provider Unavailable'
              : res.code === 'INVALID_DATE_RANGE' || res.code === 'INVALID_BOUNDARY'
                ? 'Invalid Boundary or Dates'
                : 'Monitoring Check Could Not Complete',
        message: res.error || 'Unable to execute monitoring check.',
        remediation: res.remediation || 'Verify your inputs and connection, then click Retry Check.',
        retryable: res.code !== 'INVALID_DATE_RANGE' && res.code !== 'INVALID_BOUNDARY',
      });
      setActionMsg({ ok: false, text: res.error || 'Monitoring check could not be completed.' });
      await onRefreshAll();
      return;
    }

    const obs = res.data.observation;
    const issue = describeMonitoringObservationIssue(obs, res.data.job);
    if (issue) {
      setCheckErrorBanner({
        code: issue.code,
        title: issue.title,
        message: issue.message,
        remediation: issue.remediation,
        retryable: true,
      });
      setActionMsg({ ok: false, text: issue.message });
    } else if (res.data.deduplicatedJob) {
      setActionMsg({
        ok: true,
        text: `Monitoring job ${res.data.job?.jobId} is already in progress for this scene pair. Live progress updates below.`,
      });
    } else {
      setActionMsg({
        ok: true,
        text: obs?.lifecycleDescription || 'Monitoring job queued. Live stages will update automatically.',
      });
    }
    await onRefreshAll();
  };

  const handleUploadVaultDoc = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const targetPropId = docPropId || selectedProperty?.propertyId || properties[0]?.propertyId;
    if (!file || !targetPropId) return;
    setDocBusy(true);
    setActionMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('category', docCategory);
      if (docNotes) fd.append('notes', docNotes);
      const res = await fetch(`/api/properties/${targetPropId}/documents`, { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || 'Document upload failed.');
      setDocNotes('');
      setActionMsg({ ok: true, text: `Encrypted document "${data.document.filename}" stored privately.` });
      await onRefreshAll();
    } catch (err) {
      setActionMsg({ ok: false, text: err instanceof Error ? err.message : 'Upload failed.' });
    } finally {
      setDocBusy(false);
    }
  };

  const handleSaveSettings = async () => {
    if (!selectedProperty) return;
    setSettingsBusy(true);
    setActionMsg(null);
    const res = await landwatchFetchJson<{ ok?: boolean; error?: string }>(
      `/api/properties/${selectedProperty.propertyId}/monitoring`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: cfgEnabled,
          cadence: cfgCadence,
          alertMinConfidence: cfgMinConf,
          maxCloudCoverPct: cfgMaxCloud,
          notificationPreferences: {
            consentGranted: cfgConsent,
            inApp: true,
            email: cfgEmail,
            emailAddress: customer.email,
            pushFcm: cfgPush && cfgConsent,
            sms: cfgSms && cfgConsent,
            phoneE164: cfgPhone || null,
            whatsapp: cfgWhatsapp && cfgConsent,
            whatsappE164: cfgWaPhone || null,
          },
        }),
      },
    );
    if (res.ok && res.data?.ok) {
      setActionMsg({ ok: true, text: `Monitoring & notification settings saved for "${selectedProperty.name}".` });
      await onRefreshAll();
    } else {
      setActionMsg({ ok: false, text: res.error || 'Settings update failed. Please retry.' });
    }
    setSettingsBusy(false);
  };

  const handleNotificationAction = async (notificationId: string, action: 'mark_read' | 'retry') => {
    await fetch('/api/notifications', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notificationId, action }),
    });
    await onRefreshAll();
  };

  const navItems: Array<{ id: LandWatchNavSection; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-3.5 h-3.5" /> },
    { id: 'properties', label: 'My Properties', icon: <MapPin className="w-3.5 h-3.5" />, badge: properties.length },
    { id: 'register', label: 'Register Land', icon: <Plus className="w-3.5 h-3.5" /> },
    { id: 'property_details', label: 'Property Details', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
    { id: 'live_protection', label: 'Live Protection', icon: <Activity className="w-3.5 h-3.5" /> },
    { id: 'alerts', label: 'Security Alerts', icon: <ShieldAlert className="w-3.5 h-3.5" />, badge: openAlerts.length },
    { id: 'alert_details', label: 'Alert Details', icon: <AlertTriangle className="w-3.5 h-3.5" /> },
    { id: 'history', label: 'Land History', icon: <History className="w-3.5 h-3.5" /> },
    { id: 'evidence', label: 'Evidence Centre', icon: <Satellite className="w-3.5 h-3.5" /> },
    { id: 'documents', label: 'Documents', icon: <Lock className="w-3.5 h-3.5" />, badge: documents.length },
    { id: 'notifications', label: 'Notifications', icon: <Bell className="w-3.5 h-3.5" />, badge: notifications.filter((n) => !n.readAt).length },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="space-y-3">
      {/* 12-Section Navigation Strip */}
      <div className="flex flex-wrap gap-1.5 pb-2 border-b border-white/10">
        {navItems.map((item) => {
          const active = section === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onChangeSection(item.id)}
              className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border flex items-center gap-1.5 transition-colors ${
                active
                  ? 'bg-[#00E5FF]/15 border-[#00E5FF] text-[#00E5FF] font-bold'
                  : 'bg-black/40 border-white/10 text-slate-300 hover:bg-white/5'
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
              {typeof item.badge === 'number' && item.badge > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-white/10 text-[9.5px] text-white font-bold">{item.badge}</span>
              )}
            </button>
          );
        })}
      </div>

      {actionMsg && (
        <div
          className={`p-2.5 rounded border text-xs flex items-center justify-between ${
            actionMsg.ok ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-200' : 'bg-rose-950/50 border-rose-500/40 text-rose-200'
          }`}
        >
          <span>{actionMsg.text}</span>
          <button type="button" onClick={() => setActionMsg(null)} className="text-[10px] underline">
            Dismiss
          </button>
        </div>
      )}

      {/* A. OVERVIEW DASHBOARD */}
      {section === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px]">
            <div className="p-2.5 rounded-lg bg-black/50 border border-white/10">
              <div className="text-slate-400">Registered Properties</div>
              <div className="text-lg font-bold text-white mt-0.5">{summary?.activePropertyCount ?? properties.length}</div>
              <div className="text-[10px] text-slate-400">{archivedProperties.length} archived</div>
            </div>
            <div className="p-2.5 rounded-lg bg-black/50 border border-white/10">
              <div className="text-slate-400">Actively Monitored</div>
              <div className="text-lg font-bold text-emerald-300 mt-0.5">
                {summary?.activelyMonitoredCount ?? properties.filter((p) => p.monitoringConfig.enabled).length}
              </div>
              <div className="text-[10px] text-slate-400">Periodic pass checks</div>
            </div>
            <div className="p-2.5 rounded-lg bg-black/50 border border-white/10">
              <div className="text-slate-400">Unresolved Alerts</div>
              <div className="text-lg font-bold text-amber-300 mt-0.5">{summary?.unresolvedAlertCount ?? openAlerts.length}</div>
              <div className="text-[10px] text-slate-400">{alerts.length} total alerts</div>
            </div>
            <div className="p-2.5 rounded-lg bg-black/50 border border-white/10">
              <div className="text-slate-400">Changes Detected</div>
              <div className="text-lg font-bold text-cyan-300 mt-0.5">{summary?.changesDetectedCount ?? 0}</div>
              <div className="text-[10px] text-slate-400">Physical surface flags</div>
            </div>
            <div className="p-2.5 rounded-lg bg-black/50 border border-white/10">
              <div className="text-slate-400">Last Observation</div>
              <div className="text-xs font-bold text-white mt-1">
                {summary?.lastSatelliteObservationAt ? summary.lastSatelliteObservationAt.slice(0, 10) : 'Not run yet'}
              </div>
              <div className="text-[10px] text-slate-400">Depends on cloud/revisit</div>
            </div>
            <div className="p-2.5 rounded-lg bg-black/50 border border-white/10">
              <div className="text-slate-400">Next Scheduled Check</div>
              <div className="text-xs font-bold text-cyan-200 mt-1">
                {summary?.nextScheduledCheckAt ? summary.nextScheduledCheckAt.slice(0, 10) : 'Schedule ready'}
              </div>
              <div className="text-[10px] text-slate-400">STAC Sentinel-2 / SAR</div>
            </div>
          </div>

          <div className="p-3 rounded-lg bg-cyan-950/20 border border-cyan-500/25 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-bold text-white">Your Land. Your Boundary. Your Protection.</div>
              <p className="text-[11px] text-slate-300">
                Observations are periodic (not live 24/7 video) and depend on satellite revisit intervals, weather/cloud cover, and 10m GSD limits.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onChangeSection('register')}
                className="px-3 py-1.5 rounded bg-[#00E5FF] hover:bg-cyan-300 text-black font-bold text-[11px] flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Register New Property</span>
              </button>
              <button
                type="button"
                disabled={sweepBusy}
                onClick={() => void handleRunSweep(false)}
                className="px-3 py-1.5 rounded bg-white/10 hover:bg-white/15 border border-white/15 text-white text-[11px] flex items-center gap-1"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${sweepBusy ? 'animate-spin' : ''}`} />
                <span>Check Scheduled Properties</span>
              </button>
            </div>
          </div>

          {/* Open Security Alerts Preview */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-white uppercase tracking-wider">Open Security Alerts Requiring Review</h4>
              <button type="button" onClick={() => onChangeSection('alerts')} className="text-[11px] text-[#00E5FF] hover:underline">
                View All Alerts →
              </button>
            </div>
            {openAlerts.length === 0 ? (
              <div className="p-4 rounded bg-black/40 border border-white/10 text-xs text-slate-400">
                No unresolved encroachment/change alerts right now. Register a parcel or run a monitoring check to inspect recent passes.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {openAlerts.slice(0, 4).map((a) => (
                  <button
                    key={a.alertId}
                    type="button"
                    onClick={() => openAlertDetail(a.alertId)}
                    className="p-3 rounded-lg bg-black/50 hover:bg-white/5 border border-amber-500/35 text-left space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-amber-200 truncate">{a.title}</span>
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[9.5px] font-bold">
                        {a.verificationStatus || 'NEEDS_REVIEW'}
                      </span>
                    </div>
                    <div className="text-[10.5px] text-slate-300">
                      {(a.detectedCategory || 'surface change').replace(/_/g, ' ')} •{' '}
                      {a.estimatedAffectedAreaM2 ? `~${Math.round(a.estimatedAffectedAreaM2)} m²` : ''} • {(a.observationDate || a.triggeredAt).slice(0, 10)}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* B. MY PROPERTIES */}
      {section === 'properties' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[200px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
                <input
                  type="text"
                  value={propQuery}
                  onChange={(e) => setPropQuery(e.target.value)}
                  placeholder="Search properties by name, village, or survey number..."
                  className="w-full pl-8 pr-3 py-1.5 rounded bg-black/50 border border-white/15 text-xs text-white"
                />
              </div>
              <select
                value={propStatusFilter}
                onChange={(e) => setPropStatusFilter(e.target.value as 'all' | 'monitored' | 'paused')}
                className="px-2.5 py-1.5 rounded bg-black/50 border border-white/15 text-xs text-white"
              >
                <option value="all">All Status</option>
                <option value="monitored">Actively Monitored</option>
                <option value="paused">Paused</option>
              </select>
              <select
                value={propSort}
                onChange={(e) => setPropSort(e.target.value as 'recent' | 'area' | 'alerts')}
                className="px-2.5 py-1.5 rounded bg-black/50 border border-white/15 text-xs text-white"
              >
                <option value="recent">Sort: Most Recent</option>
                <option value="area">Sort: Largest Area</option>
                <option value="alerts">Sort: Most Unresolved Alerts</option>
              </select>
            </div>
            <button
              type="button"
              onClick={() => onChangeSection('register')}
              className="px-3 py-1.5 rounded bg-[#00E5FF] text-black font-bold text-xs flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Register Property</span>
            </button>
          </div>

          {filteredProperties.length === 0 ? (
            <div className="p-6 text-center rounded bg-black/40 border border-white/10 text-xs text-slate-400">
              No matching properties found. Register your first parcel to start boundary protection.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {filteredProperties.map((p) => {
                const propOpenAlerts = openAlerts.filter((a) => a.propertyId === p.propertyId).length;
                return (
                  <div key={p.propertyId} className="p-3 rounded-xl bg-black/50 border border-white/10 space-y-2.5">
                    <div className="flex items-start justify-between gap-2.5">
                      <div className="flex items-start gap-2.5 min-w-0">
                        {renderMiniPolygon(p.geometry?.coordinates?.[0])}
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white truncate">{p.name}</div>
                          <div className="text-[10.5px] text-slate-400 truncate">
                            {p.locationDetails?.cityVillage || p.locationDetails?.district || `${p.metrics.center[0].toFixed(4)}, ${p.metrics.center[1].toFixed(4)}`}
                            {p.locationDetails?.surveyNumber ? ` • Sy. ${p.locationDetails.surveyNumber}` : ''}
                          </div>
                          <div className="text-[10.5px] text-slate-300 mt-0.5">
                            {p.metrics.areaM2.toLocaleString()} m² ({p.metrics.areaAcres} ac) • {p.monitoringConfig.preferredSensor}
                          </div>
                        </div>
                      </div>
                      <div className="flex flex-col items-end gap-1 shrink-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border ${
                            p.monitoringConfig.enabled
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-slate-500/15 border-slate-500/40 text-slate-300'
                          }`}
                        >
                          {p.monitoringConfig.enabled ? 'MONITORED' : 'PAUSED'}
                        </span>
                        {propOpenAlerts > 0 && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500/20 border border-amber-500/40 text-amber-200 text-[9.5px] font-bold">
                            {propOpenAlerts} open alert(s)
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1 border-t border-white/5 text-[10.5px]">
                      <span className="text-slate-400">
                        Last pass: {p.latestAcquisitionAt ? p.latestAcquisitionAt.slice(0, 10) : 'Not checked'}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProperty(p.propertyId);
                            onChangeSection('property_details');
                          }}
                          className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-white"
                        >
                          Open
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onLocate?.(p.metrics.center[0], p.metrics.center[1], 16);
                            onQuickCompareProperty(p.propertyId);
                          }}
                          className="px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-200"
                        >
                          Compare
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProperty(p.propertyId);
                            onChangeSection('history');
                          }}
                          className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-slate-200"
                        >
                          History
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onSelectProperty(p.propertyId);
                            onChangeSection('settings');
                          }}
                          className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-slate-200"
                        >
                          Settings
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* C. REGISTER NEW PROPERTY */}
      {section === 'register' && (
        <PropertyRegistrationWizard
          activeCenter={activeCenter}
          drawnCoords={drawnCoords}
          drawnName={drawnName}
          customerEmail={customer.email}
          onLocate={onLocate}
          onStartDrawPolygon={onStartDrawPolygon}
          onRegistered={async (created) => {
            await onRefreshAll();
            onSelectProperty(created.propertyId);
            onChangeSection('property_details');
          }}
          onCancel={() => onChangeSection('properties')}
        />
      )}

      {/* D. PROPERTY DETAILS */}
      {section === 'property_details' && (
        selectedProperty ? (
          <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
              <div>
                <h3 className="text-sm font-bold text-white">{selectedProperty.name}</h3>
                <div className="text-[11px] text-slate-400">
                  {selectedProperty.propertyType?.replace(/_/g, ' ') || 'Parcel'} • Survey:{' '}
                  {selectedProperty.locationDetails?.surveyNumber || 'N/A'} • Suitability: {selectedProperty.latestSuitability || 'Pending'}
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => onQuickCompareProperty(selectedProperty.propertyId)}
                  className="px-2.5 py-1.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-semibold text-[11px]"
                >
                  Open in 5-Step Inspector
                </button>
                <button
                  type="button"
                  onClick={() => void onDownloadPdf(selectedProperty, observations[0]?.observationId)}
                  className="px-2.5 py-1.5 rounded bg-[#00E5FF] text-black font-bold text-[11px] flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>PDF Dossier</span>
                </button>
                <button
                  type="button"
                  onClick={() => void onDownloadJson(selectedProperty, observations[0]?.observationId)}
                  className="px-2.5 py-1.5 rounded bg-white/5 border border-white/15 text-slate-200 text-[11px]"
                >
                  JSON Pack
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Exact Geodesic Area</div>
                <div className="text-white font-bold">{selectedProperty.metrics.areaM2.toLocaleString()} m²</div>
                <div className="text-[10px] text-slate-400">{selectedProperty.metrics.areaSqFt.toLocaleString()} sq ft</div>
              </div>
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Boundary Perimeter</div>
                <div className="text-white font-bold">{selectedProperty.metrics.perimeterM.toLocaleString()} m</div>
              </div>
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Center Coordinates</div>
                <div className="text-white font-mono text-[10.5px]">
                  {selectedProperty.metrics.center[0].toFixed(5)}, {selectedProperty.metrics.center[1].toFixed(5)}
                </div>
              </div>
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Monitoring Cadence</div>
                <div className="text-emerald-300 font-bold">
                  {selectedProperty.monitoringConfig.enabled ? `${selectedProperty.monitoringConfig.cadence} (${selectedProperty.monitoringConfig.preferredSensor})` : 'Paused'}
                </div>
              </div>
            </div>

            {/* Monitoring Schedule Bar */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[10.5px]">
              <div className="p-2 rounded bg-black/40 border border-white/10">
                <span className="text-slate-400">Last Monitoring Check: </span>
                <span className="text-white font-semibold">
                  {selectedProperty.monitoringConfig.lastCheckedAt
                    ? selectedProperty.monitoringConfig.lastCheckedAt.slice(0, 16).replace('T', ' ')
                    : 'Not run yet'}
                </span>
              </div>
              <div className="p-2 rounded bg-black/40 border border-white/10">
                <span className="text-slate-400">Last Confirmed Pass: </span>
                <span className="text-cyan-200 font-semibold">
                  {selectedProperty.latestAcquisitionAt
                    ? selectedProperty.latestAcquisitionAt.slice(0, 10)
                    : latestPropObs?.acquisitionDate?.slice(0, 10) || 'None'}
                </span>
              </div>
              <div className="p-2 rounded bg-black/40 border border-white/10">
                <span className="text-slate-400">Next Scheduled Check: </span>
                <span className="text-emerald-300 font-semibold">
                  {selectedProperty.nextScheduledCheckAt
                    ? selectedProperty.nextScheduledCheckAt.slice(0, 10)
                    : 'Manual / Paused'}
                </span>
              </div>
            </div>

            {/* Run direct monitoring pair check */}
            <div className="p-3 rounded bg-white/5 border border-white/10 flex flex-wrap items-end gap-2.5">
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">Before Target Date</label>
                <input
                  type="date"
                  value={histBeforeDate}
                  onChange={(e) => setHistBeforeDate(e.target.value)}
                  className="px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white text-xs"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">After Target Date</label>
                <input
                  type="date"
                  value={histAfterDate}
                  onChange={(e) => setHistAfterDate(e.target.value)}
                  className="px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white text-xs"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">Search Window</label>
                <select
                  value={checkWindowDays}
                  onChange={(e) => setCheckWindowDays(Number(e.target.value))}
                  className="px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white text-xs"
                >
                  <option value={30}>±30 days</option>
                  <option value={45}>±45 days</option>
                  <option value={60}>±60 days</option>
                  <option value={90}>±90 days</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-400 block mb-0.5">Sensor</label>
                <select
                  value={checkSensor}
                  onChange={(e) => setCheckSensor(e.target.value as 'Sentinel-2' | 'Sentinel-1')}
                  className="px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white text-xs"
                >
                  <option value="Sentinel-2">Sentinel-2 Optical (10m)</option>
                  <option value="Sentinel-1">Sentinel-1 SAR (All-Weather)</option>
                </select>
              </div>
              <button
                type="button"
                disabled={checkBusy || Boolean(activePropJob)}
                onClick={() => void handleManualPropertyCheck(selectedProperty)}
                className="px-3.5 py-1.5 rounded bg-emerald-400 hover:bg-emerald-300 disabled:opacity-50 disabled:cursor-not-allowed text-black font-bold text-xs flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  {checkBusy
                    ? 'Starting Check...'
                    : activePropJob
                      ? `Monitoring Running (${activePropJob.progressPct ?? 20}%)`
                      : 'Run Satellite Monitoring Check'}
                </span>
              </button>
            </div>

            {/* Live Stage Progress Stepper */}
            {(checkBusy || activePropJob) && (() => {
              const curStage = activePropJob?.stage || 'checking_availability';
              const curPct = activePropJob?.progressPct ?? (checkBusy ? 15 : 22);
              const curLabel =
                activePropJob?.stageLabel ||
                'Checking satellite catalog availability and validating property footprint...';
              const activeIdx = MONITORING_STAGE_ORDER.findIndex((s) => s.key === curStage);
              return (
                <div
                  data-testid="landwatch-monitoring-progress"
                  className="p-3 rounded-lg bg-cyan-950/30 border border-cyan-500/40 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="flex items-center gap-2 font-bold text-[#00E5FF]">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Satellite Monitoring In Progress</span>
                      {activePropJob && (
                        <span className="font-mono text-[10px] text-cyan-200/80">({activePropJob.jobId})</span>
                      )}
                    </div>
                    <span className="font-mono font-bold text-cyan-200">{curPct}%</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-black/60 overflow-hidden border border-white/10">
                    <div
                      className="h-full bg-gradient-to-r from-[#00E5FF] to-emerald-400 transition-all duration-500"
                      style={{ width: `${Math.min(100, Math.max(8, curPct))}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-200">{curLabel}</div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[10px]">
                    {MONITORING_STAGE_ORDER.map((st, idx) => {
                      const done =
                        (activePropJob?.stagesCompleted || []).includes(st.key as never) ||
                        (activeIdx >= 0 && idx < activeIdx);
                      const isCurrent = idx === activeIdx || (!activePropJob && idx === 1);
                      return (
                        <div
                          key={st.key}
                          className={`px-2 py-1 rounded border flex items-center gap-1 ${
                            done
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                              : isCurrent
                                ? 'bg-cyan-500/20 border-cyan-400 text-cyan-100 font-semibold'
                                : 'bg-black/40 border-white/10 text-slate-400'
                          }`}
                        >
                          <span className="w-1.5 h-1.5 rounded-full shrink-0 bg-current" />
                          <span className="truncate">{st.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {/* Actionable Structured Error / Issue Card */}
            {(() => {
              const obsIssue = !activePropJob && !checkBusy ? describeMonitoringObservationIssue(latestPropObs, latestPropJob) : null;
              const banner = checkErrorBanner || (obsIssue ? { ...obsIssue, retryable: true } : null);
              if (!banner) return null;
              const isCloud = banner.code === 'CLOUD_COVER_TOO_HIGH';
              const isNoImg = banner.code === 'NO_IMAGERY_FOUND';
              return (
                <div
                  data-testid="landwatch-monitoring-error"
                  className={`p-3 rounded-lg border space-y-2 ${
                    banner.code === 'CLOUD_COVER_TOO_HIGH' || banner.code === 'NO_IMAGERY_FOUND' || banner.code === 'UNSUITABLE_RESOLUTION'
                      ? 'bg-amber-950/35 border-amber-500/40 text-amber-100'
                      : 'bg-rose-950/40 border-rose-500/45 text-rose-100'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-bold text-xs">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{banner.title}</span>
                      <span className="px-1.5 py-0.5 rounded bg-black/40 font-mono text-[9.5px]">{banner.code}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(isCloud || isNoImg) && checkSensor !== 'Sentinel-1' && (
                        <button
                          type="button"
                          onClick={() => {
                            setCheckSensor('Sentinel-1');
                            void handleManualPropertyCheck(selectedProperty, { sensor: 'Sentinel-1', windowDays: 60 });
                          }}
                          className="px-2.5 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/50 text-cyan-100 text-[10.5px] font-semibold"
                        >
                          Switch to All-Weather Sentinel-1 SAR
                        </button>
                      )}
                      {isNoImg && checkWindowDays < 90 && (
                        <button
                          type="button"
                          onClick={() => {
                            setCheckWindowDays(90);
                            void handleManualPropertyCheck(selectedProperty, { windowDays: 90 });
                          }}
                          className="px-2.5 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-100 text-[10.5px] font-semibold"
                        >
                          Expand Window (±90d)
                        </button>
                      )}
                      {banner.retryable && (
                        <button
                          type="button"
                          onClick={() => void handleManualPropertyCheck(selectedProperty)}
                          className="px-2.5 py-1 rounded bg-white/15 hover:bg-white/25 text-white text-[10.5px] font-bold flex items-center gap-1"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Retry Check</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px]">{banner.message}</p>
                  <p className="text-[10.5px] opacity-85">
                    <strong>Recommended next step:</strong> {banner.remediation}
                  </p>
                </div>
              );
            })()}

            {/* Latest Completed / Visual Satellite Result & Comparison Viewer */}
            {latestPropObs && (latestPropObs.beforeImageUrl || latestPropObs.afterImageUrl || latestPropObs.lifecycleStatus === 'ANALYSIS_COMPLETE' || latestPropObs.lifecycleStatus === 'POSSIBLE_CHANGE') && (() => {
              const beforeSrc = latestPropObs.alignedBeforeUrl || latestPropObs.beforeImageUrl;
              const afterSrc = latestPropObs.alignedAfterUrl || latestPropObs.afterImageUrl;
              const heatSrc = latestPropObs.heatmapUrl || null;
              const changedM2 = latestPropObs.changeSummary?.changedAreaM2 ?? 0;
              const changedPct = latestPropObs.changeSummary?.changedPct ?? 0;
              const changedHa = Number((changedM2 / 10_000).toFixed(4));
              const changedAcres = Number((changedM2 / 4046.8564224).toFixed(4));
              const ring = selectedProperty.geometry?.coordinates?.[0];
              const minLng = ring ? Math.min(...ring.map((p) => p[0])) : 0;
              const maxLng = ring ? Math.max(...ring.map((p) => p[0])) : 1;
              const minLat = ring ? Math.min(...ring.map((p) => p[1])) : 0;
              const maxLat = ring ? Math.max(...ring.map((p) => p[1])) : 1;
              const polyPts = ring
                ? ring
                    .map(([lng, lat]) => {
                      const x = 10 + ((lng - minLng) / Math.max(1e-7, maxLng - minLng)) * 80;
                      const y = 90 - ((lat - minLat) / Math.max(1e-7, maxLat - minLat)) * 80;
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    })
                    .join(' ')
                : '';

              return (
                <div
                  data-testid="landwatch-monitoring-result"
                  className="p-3 rounded-xl bg-white/[0.03] border border-white/15 space-y-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                            latestPropObs.lifecycleStatus === 'POSSIBLE_CHANGE'
                              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                              : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          }`}
                        >
                          {latestPropObs.lifecycleStatus === 'POSSIBLE_CHANGE'
                            ? 'POSSIBLE CHANGE DETECTED'
                            : latestPropObs.lifecycleStatus === 'ANALYSIS_COMPLETE'
                              ? 'VERIFIED — NO SIGNIFICANT CHANGE'
                              : latestPropObs.lifecycleStatus}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-200 text-[10px] font-semibold">
                          {latestPropObs.sensor} • {latestPropObs.gsdMeters ?? 10}m GSD
                        </span>
                        <span className="px-2 py-0.5 rounded bg-black/50 border border-white/10 text-slate-300 text-[10px]">
                          Alignment: {latestPropObs.coRegistrationStatus}
                          {typeof latestPropObs.qualityIndicators?.rmsePixels === 'number'
                            ? ` (RMSE ${latestPropObs.qualityIndicators.rmsePixels.toFixed(2)} px)`
                            : ''}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-200 font-medium">
                        {latestPropObs.plainSummary || latestPropObs.lifecycleDescription}
                      </div>
                    </div>

                    {latestPropObs.alertId && (
                      <button
                        type="button"
                        onClick={() => openAlertDetail(latestPropObs.alertId!)}
                        className="px-2.5 py-1 rounded bg-amber-400 hover:bg-amber-300 text-black font-bold text-[10.5px]"
                      >
                        Inspect Alert Evidence →
                      </button>
                    )}
                  </div>

                  {/* Scientific Telemetry Row */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px]">
                    <div className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="text-slate-400">Before Acquisition</div>
                      <div className="text-white font-bold">
                        {latestPropObs.previousAcquisitionDate?.slice(0, 10) || 'N/A'}
                      </div>
                      <div className="text-[9.5px] text-slate-400 truncate">{latestPropObs.beforeSceneId || '—'}</div>
                    </div>
                    <div className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="text-slate-400">After Acquisition</div>
                      <div className="text-white font-bold">
                        {latestPropObs.acquisitionDate?.slice(0, 10) || 'N/A'}
                      </div>
                      <div className="text-[9.5px] text-slate-400 truncate">
                        {latestPropObs.sceneId || '—'} • Cloud {latestPropObs.cloudCoverPct !== null ? `${latestPropObs.cloudCoverPct.toFixed(1)}%` : 'N/A'}
                      </div>
                    </div>
                    <div className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="text-slate-400">Affected Area</div>
                      <div className="text-white font-bold">
                        {changedM2.toLocaleString()} m² ({changedPct.toFixed(1)}%)
                      </div>
                      <div className="text-[9.5px] text-slate-400">
                        {changedHa} ha • {changedAcres} acres
                      </div>
                    </div>
                    <div className="p-2 rounded bg-black/50 border border-white/10">
                      <div className="text-slate-400">Confidence &amp; Tier</div>
                      <div className="text-emerald-300 font-bold">
                        {latestPropObs.confidence !== null ? `${Math.round(latestPropObs.confidence * 100)}%` : 'N/A'}
                      </div>
                      <div className="text-[9.5px] text-slate-400">
                        {latestPropObs.suitabilityDetails.reliabilityTier.replace(/_/g, ' ')}
                      </div>
                    </div>
                  </div>

                  {/* Interactive Before/After Imagery + Swipe / Side-by-Side + Change Overlay */}
                  {beforeSrc && afterSrc && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setViewerMode('swipe')}
                            className={`px-2.5 py-1 rounded border flex items-center gap-1 ${
                              viewerMode === 'swipe'
                                ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-[#00E5FF] font-bold'
                                : 'bg-black/40 border-white/15 text-slate-300'
                            }`}
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                            <span>Swipe Compare</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setViewerMode('side_by_side')}
                            className={`px-2.5 py-1 rounded border flex items-center gap-1 ${
                              viewerMode === 'side_by_side'
                                ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-[#00E5FF] font-bold'
                                : 'bg-black/40 border-white/15 text-slate-300'
                            }`}
                          >
                            <Eye className="w-3 h-3" />
                            <span>Side-by-Side</span>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-1 cursor-pointer text-slate-300">
                            <input
                              type="checkbox"
                              checked={showBoundaryOverlay}
                              onChange={(e) => setShowBoundaryOverlay(e.target.checked)}
                              className="accent-[#00E5FF]"
                            />
                            <span>Boundary Overlay</span>
                          </label>
                          {heatSrc && (
                            <label className="flex items-center gap-1 cursor-pointer text-slate-300">
                              <input
                                type="checkbox"
                                checked={showHeatmapOverlay}
                                onChange={(e) => setShowHeatmapOverlay(e.target.checked)}
                                className="accent-amber-400"
                              />
                              <Layers className="w-3 h-3 text-amber-300" />
                              <span>Change Mask</span>
                            </label>
                          )}
                        </div>
                      </div>

                      {viewerMode === 'swipe' ? (
                        <div className="space-y-1.5">
                          <div className="relative w-full h-64 sm:h-72 rounded-lg overflow-hidden border border-white/15 bg-black select-none">
                            <img
                              src={afterSrc}
                              alt="After satellite acquisition"
                              className="absolute inset-0 w-full h-full object-cover"
                            />
                            {showHeatmapOverlay && heatSrc && (
                              <img
                                src={heatSrc}
                                alt="Detected change mask overlay"
                                className="absolute inset-0 w-full h-full object-cover opacity-55 mix-blend-screen pointer-events-none"
                              />
                            )}
                            <div
                              className="absolute inset-0 overflow-hidden"
                              style={{ clipPath: `inset(0 ${100 - swipeSplitPct}% 0 0)` }}
                            >
                              <img
                                src={beforeSrc}
                                alt="Before satellite acquisition"
                                className="w-full h-full object-cover"
                              />
                            </div>
                            {showBoundaryOverlay && polyPts && (
                              <svg
                                viewBox="0 0 100 100"
                                preserveAspectRatio="none"
                                className="absolute inset-0 w-full h-full pointer-events-none"
                              >
                                <polygon
                                  points={polyPts}
                                  fill="none"
                                  stroke="#00E5FF"
                                  strokeWidth="1.2"
                                  strokeDasharray="2 1.5"
                                />
                              </svg>
                            )}
                            <div
                              className="absolute top-0 bottom-0 w-0.5 bg-[#00E5FF] shadow-[0_0_8px_#00E5FF] pointer-events-none"
                              style={{ left: `${swipeSplitPct}%` }}
                            />
                            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] text-white font-semibold">
                              BEFORE: {latestPropObs.previousAcquisitionDate?.slice(0, 10) || 'Baseline'}
                            </span>
                            <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] text-emerald-300 font-semibold">
                              AFTER: {latestPropObs.acquisitionDate?.slice(0, 10) || 'Latest'}
                            </span>
                          </div>
                          <input
                            type="range"
                            min={5}
                            max={95}
                            value={swipeSplitPct}
                            aria-label="Satellite before and after swipe slider"
                            onChange={(e) => setSwipeSplitPct(Number(e.target.value))}
                            className="w-full accent-[#00E5FF] cursor-ew-resize"
                          />
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div className="relative h-56 rounded-lg overflow-hidden border border-white/15 bg-black">
                            <img src={beforeSrc} alt="Before satellite acquisition" className="w-full h-full object-cover" />
                            {showBoundaryOverlay && polyPts && (
                              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
                                <polygon points={polyPts} fill="none" stroke="#00E5FF" strokeWidth="1.2" strokeDasharray="2 1.5" />
                              </svg>
                            )}
                            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] text-white font-semibold">
                              BEFORE ({latestPropObs.previousAcquisitionDate?.slice(0, 10) || 'Baseline'})
                            </span>
                          </div>
                          <div className="relative h-56 rounded-lg overflow-hidden border border-white/15 bg-black">
                            <img src={afterSrc} alt="After satellite acquisition" className="w-full h-full object-cover" />
                            {showHeatmapOverlay && heatSrc && (
                              <img src={heatSrc} alt="Change mask" className="absolute inset-0 w-full h-full object-cover opacity-55 mix-blend-screen pointer-events-none" />
                            )}
                            {showBoundaryOverlay && polyPts && (
                              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
                                <polygon points={polyPts} fill="none" stroke="#00E5FF" strokeWidth="1.2" strokeDasharray="2 1.5" />
                              </svg>
                            )}
                            <span className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/75 text-[10px] text-emerald-300 font-semibold">
                              AFTER ({latestPropObs.acquisitionDate?.slice(0, 10) || 'Latest'})
                            </span>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Change Breakdown & Limitations */}
                  {latestPropObs.changeBreakdown && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
                      <div className="p-2 rounded bg-black/40 border border-white/10">
                        <span className="text-slate-400">Vegetation Loss: </span>
                        <span className="text-rose-300 font-bold">{latestPropObs.changeBreakdown.vegetationLossPct ?? 0}%</span>
                      </div>
                      <div className="p-2 rounded bg-black/40 border border-white/10">
                        <span className="text-slate-400">Vegetation Gain: </span>
                        <span className="text-emerald-300 font-bold">{latestPropObs.changeBreakdown.vegetationGainPct ?? 0}%</span>
                      </div>
                      <div className="p-2 rounded bg-black/40 border border-white/10">
                        <span className="text-slate-400">Water / Moisture Shift: </span>
                        <span className="text-cyan-300 font-bold">{latestPropObs.changeBreakdown.waterShiftPct ?? 0}%</span>
                      </div>
                      <div className="p-2 rounded bg-black/40 border border-white/10">
                        <span className="text-slate-400">Built-Up / Soil Shift: </span>
                        <span className="text-amber-300 font-bold">{latestPropObs.changeBreakdown.builtupDisturbancePct ?? 0}%</span>
                      </div>
                    </div>
                  )}

                  <div className="text-[10px] text-slate-400 bg-black/30 p-2 rounded border border-white/5">
                    {latestPropObs.changeBreakdown?.limitations || latestPropObs.suitabilityDetails.limitations[0] || LANDWATCH_ALERT_LEGAL_NOTICE}
                  </div>
                </div>
              );
            })()}

            {/* Recent Property Observation History */}
            {observations.length > 0 && (
              <div className="p-2.5 rounded bg-black/40 border border-white/10 space-y-1.5 text-[10.5px]">
                <div className="font-bold text-slate-200 flex items-center justify-between">
                  <span>Recent Checks for {selectedProperty.name}</span>
                  <button
                    type="button"
                    onClick={() => onChangeSection('history')}
                    className="text-[#00E5FF] underline text-[10px]"
                  >
                    Full Timeline →
                  </button>
                </div>
                {observations.slice(0, 3).map((o) => (
                  <div key={o.observationId} className="p-1.5 rounded bg-white/5 border border-white/10 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-white">
                        {o.previousAcquisitionDate?.slice(0, 10) || '—'} → {o.acquisitionDate?.slice(0, 10) || o.createdAt.slice(0, 10)}
                      </span>{' '}
                      <span className="text-slate-400">({o.sensor})</span>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded font-bold text-[9.5px] ${
                        o.lifecycleStatus === 'POSSIBLE_CHANGE'
                          ? 'bg-amber-500/20 text-amber-300'
                          : o.lifecycleStatus === 'ANALYSIS_COMPLETE'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : 'bg-slate-700/60 text-slate-200'
                      }`}
                    >
                      {o.lifecycleStatus}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="p-6 text-center text-xs text-slate-400">Select a property from My Properties first.</div>
        )
      )}

      {/* E. LIVE PROTECTION */}
      {section === 'live_protection' && (
        <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-1.5">
                <Activity className="w-4 h-4 text-emerald-300" />
                <span>Live Protection Scheduler &amp; Satellite Availability</span>
              </h3>
              <p className="text-[11px] text-slate-400">
                Runs scheduled per-property STAC availability checks, resolution gates, and idempotent background inference.
              </p>
            </div>
            <div className="flex gap-1.5">
              <button
                type="button"
                disabled={sweepBusy}
                onClick={() => void handleRunSweep(false)}
                className="px-3 py-1.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 font-semibold text-[11px]"
              >
                Run Due Checks
              </button>
              <button
                type="button"
                disabled={sweepBusy}
                onClick={() => void handleRunSweep(true)}
                className="px-3 py-1.5 rounded bg-[#00E5FF] text-black font-bold text-[11px]"
              >
                Force Check All
              </button>
            </div>
          </div>
          <div className="space-y-1.5">
            {properties.map((p) => (
              <div key={p.propertyId} className="p-2.5 rounded bg-white/5 border border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div>
                  <span className="font-bold text-white">{p.name}</span>
                  <span className="text-slate-400 ml-2">
                    {p.monitoringConfig.preferredSensor} • {p.monitoringConfig.cadence}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-300">Last: {p.latestAcquisitionAt ? p.latestAcquisitionAt.slice(0, 10) : 'None'}</span>
                  <span className="text-cyan-300">Next: {p.nextScheduledCheckAt ? p.nextScheduledCheckAt.slice(0, 10) : 'Paused'}</span>
                  <span className="px-1.5 py-0.5 rounded bg-black/50 border border-white/10 text-[10px]">
                    {p.latestStatus || 'REGISTERED'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* F. SECURITY ALERTS */}
      {section === 'alerts' && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-1.5 text-[11px]">
              {(['ALL', 'OPEN', 'RESOLVED', 'FALSE_ALARM'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setAlertFilter(f)}
                  className={`px-2.5 py-1 rounded border ${
                    alertFilter === f ? 'bg-[#00E5FF]/15 border-[#00E5FF] text-[#00E5FF] font-bold' : 'border-white/15 text-slate-300'
                  }`}
                >
                  {f.replace('_', ' ')}
                </button>
              ))}
            </div>
            <span className="text-[10.5px] text-slate-400">
              {openAlerts.length} unresolved • Duplicate repeat detections automatically merged
            </span>
          </div>
          <div className="p-2 rounded bg-amber-950/30 border border-amber-500/25 text-[10.5px] text-amber-100">
            {LANDWATCH_ALERT_LEGAL_NOTICE}
          </div>
          {filteredAlerts.length === 0 ? (
            <div className="p-6 text-center rounded bg-black/40 border border-white/10 text-xs text-slate-400">
              No security alerts match this filter.
            </div>
          ) : (
            <div className="space-y-2">
              {filteredAlerts.map((a) => (
                <div
                  key={a.alertId}
                  className="p-3 rounded-xl bg-black/50 border border-white/10 flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[9.5px] font-bold">
                        {(a.prioritySeverity || a.severity).toUpperCase()}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 text-[9.5px] font-bold">
                        {a.verificationStatus || 'PRELIMINARY_ALERT'}
                      </span>
                      <span className="text-xs font-bold text-white">{a.title}</span>
                    </div>
                    <div className="text-[11px] text-slate-300">
                      {(a.detectedCategory || 'surface_disturbance').replace(/_/g, ' ')} •{' '}
                      {a.estimatedAffectedAreaM2 ? `~${Math.round(a.estimatedAffectedAreaM2)} m²` : 'N/A'} •{' '}
                      {a.boundaryRelation?.replace(/_/g, ' ') || 'INSIDE BOUNDARY'} • {(a.observationDate || a.triggeredAt).slice(0, 10)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => openAlertDetail(a.alertId)}
                    className="px-3 py-1.5 rounded bg-[#00E5FF] hover:bg-cyan-300 text-black font-bold text-[11px]"
                  >
                    Inspect Evidence →
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* G. ALERT DETAILS */}
      {section === 'alert_details' && (
        selectedAlertId ? (
          <AlertDetailsPanel
            alertId={selectedAlertId}
            onBack={() => onChangeSection('alerts')}
            onAlertUpdated={onRefreshAll}
            onDownloadPdf={(prop, obsId) => void onDownloadPdf(prop, obsId)}
          />
        ) : (
          <div className="p-6 text-center rounded bg-black/40 border border-white/10 text-xs text-slate-400">
            Select an alert from Security Alerts to inspect georeferenced change polygons and verify evidence.
          </div>
        )
      )}

      {/* H. LAND HISTORY */}
      {section === 'history' && (
        <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white flex items-center gap-1.5">
              <Calendar className="w-4 h-4 text-[#00E5FF]" />
              <span>Historical Timeline &amp; Immutable Monitoring Ledger</span>
            </h3>
            {selectedProperty && (
              <span className="text-[11px] text-slate-300">
                Registered: {selectedProperty.createdAt.slice(0, 10)} • Baseline Scene: {selectedProperty.baselineSceneId || 'Pending'}
              </span>
            )}
          </div>
          {observations.length === 0 && auditLogs.length === 0 ? (
            <div className="text-slate-400 text-[11px]">No observation history recorded yet for this parcel.</div>
          ) : (
            <div className="space-y-2">
              {observations.map((o) => (
                <div key={o.observationId} className="p-2.5 rounded bg-white/5 border border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div>
                    <div className="font-bold text-white">
                      Observation {o.acquisitionDate ? o.acquisitionDate.slice(0, 10) : o.createdAt.slice(0, 10)} — {o.lifecycleStatus}
                    </div>
                    <div className="text-slate-300 text-[10.5px]">{o.lifecycleDescription}</div>
                    <div className="text-slate-400 text-[10px]">
                      Scenes: {o.beforeSceneId || 'N/A'} → {o.sceneId || 'N/A'} • Quality: {o.suitabilityDetails.status}
                    </div>
                  </div>
                  {o.alertId && (
                    <button
                      type="button"
                      onClick={() => openAlertDetail(o.alertId!)}
                      className="px-2.5 py-1 rounded bg-amber-500/20 border border-amber-500/40 text-amber-200 text-[10.5px] font-bold"
                    >
                      Open Alert
                    </button>
                  )}
                </div>
              ))}
              {auditLogs.slice(0, 10).map((log) => (
                <div key={log.auditId} className="p-2 rounded bg-black/40 border border-white/5 flex items-center justify-between text-[10.5px] text-slate-300">
                  <span><strong>{log.action}</strong> ({log.resourceType})</span>
                  <span className="font-mono text-slate-400">{log.timestamp.slice(0, 19).replace('T', ' ')}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* I. EVIDENCE CENTRE */}
      {section === 'evidence' && renderEvidenceSlot()}

      {/* J. PROPERTY DOCUMENTS */}
      {section === 'documents' && (
        <div className="space-y-3 text-xs">
          <div className="p-3 rounded-xl bg-black/50 border border-white/10 space-y-2.5">
            <div className="font-bold text-white flex items-center gap-1.5">
              <Lock className="w-4 h-4 text-[#00E5FF]" />
              <span>Private Property &amp; Verification Document Vault (AES-256-GCM)</span>
            </div>
            <p className="text-[10.5px] text-amber-200">{LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER}</p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={docPropId || selectedProperty?.propertyId || properties[0]?.propertyId || ''}
                onChange={(e) => setDocPropId(e.target.value)}
                className="px-2.5 py-1.5 rounded bg-black/60 border border-white/15 text-white"
              >
                {properties.map((p) => (
                  <option key={p.propertyId} value={p.propertyId}>{p.name}</option>
                ))}
              </select>
              <select
                value={docCategory}
                onChange={(e) => setDocCategory(e.target.value as DocumentCategory)}
                className="px-2.5 py-1.5 rounded bg-black/60 border border-white/15 text-white"
              >
                <option value="ownership_document">Ownership Document</option>
                <option value="survey_sketch">Survey Sketch</option>
                <option value="land_record">Land Record</option>
                <option value="registration_document">Registration Deed</option>
                <option value="ground_photo">Ground Photo</option>
                <option value="other_evidence">Other Evidence</option>
              </select>
              <input
                type="text"
                value={docNotes}
                onChange={(e) => setDocNotes(e.target.value)}
                placeholder="Note / Survey ref..."
                className="px-2.5 py-1.5 rounded bg-black/60 border border-white/15 text-white"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-semibold cursor-pointer">
              <FileUp className="w-3.5 h-3.5" />
              <span>{docBusy ? 'Encrypting & Uploading...' : 'Upload Encrypted Document (<= 5 MB)'}</span>
              <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.txt,.json,.geojson" onChange={(e) => void handleUploadVaultDoc(e)} className="hidden" />
            </label>
          </div>

          <div className="space-y-1.5">
            {documents.length === 0 ? (
              <div className="p-4 text-center rounded bg-black/40 border border-white/10 text-slate-400">
                No documents uploaded yet. Files are encrypted at rest and never exposed on public URLs.
              </div>
            ) : (
              documents.map((d) => (
                <div key={d.documentId} className="p-2.5 rounded bg-black/50 border border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-[#00E5FF]" />
                    <div>
                      <div className="font-bold text-white">{d.filename}</div>
                      <div className="text-[10px] text-slate-400">
                        {d.category.replace(/_/g, ' ')} • {Math.round(d.sizeBytes / 1024)} KB • Encrypted: {d.encryptedAtRest ? 'AES-256-GCM' : 'No'} • {d.uploadedAt.slice(0, 10)}
                      </div>
                    </div>
                  </div>
                  <a
                    href={`/api/properties/${d.propertyId}/documents/${d.documentId}`}
                    className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 text-cyan-200 font-semibold text-[10.5px]"
                  >
                    Authenticated Download
                  </a>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* K. NOTIFICATIONS */}
      {section === 'notifications' && (
        <div className="space-y-2 text-xs">
          {notifications.length === 0 ? (
            <div className="p-6 text-center rounded bg-black/40 border border-white/10 text-slate-400">
              No alert notifications dispatched yet. Notification delivery logs show exact provider readiness (Push/Email/SMS/WhatsApp).
            </div>
          ) : (
            notifications.map((n) => (
              <div key={n.notificationId} className="p-3 rounded-lg bg-black/50 border border-white/10 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="px-1.5 py-0.5 rounded bg-white/10 text-[9.5px] font-bold text-cyan-200 uppercase">
                      {n.channel.replace('_', ' ')}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border ${
                        n.status === 'DELIVERED' || n.status === 'SENT'
                          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                          : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                      }`}
                    >
                      {n.status}
                    </span>
                    <span className="font-bold text-white">{n.title}</span>
                  </div>
                  <div className="flex gap-1.5 text-[10.5px]">
                    {!n.readAt && (
                      <button
                        type="button"
                        onClick={() => void handleNotificationAction(n.notificationId, 'mark_read')}
                        className="px-2 py-0.5 rounded bg-white/10 text-slate-200"
                      >
                        Mark Read
                      </button>
                    )}
                    {n.status === 'QUEUED_RETRY' && (
                      <button
                        type="button"
                        onClick={() => void handleNotificationAction(n.notificationId, 'retry')}
                        className="px-2 py-0.5 rounded bg-cyan-500/20 text-cyan-200"
                      >
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openAlertDetail(n.alertId)}
                      className="px-2 py-0.5 rounded bg-[#00E5FF] text-black font-bold"
                    >
                      Open Alert
                    </button>
                  </div>
                </div>
                <p className="text-[11px] text-slate-300">{n.body}</p>
                {n.errorReason && (
                  <p className="text-[10px] text-amber-300/80">
                    Provider note ({n.providerName}): {n.errorReason} (Attempts: {n.attempts})
                  </p>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* L. MONITORING SETTINGS */}
      {section === 'settings' && (
        selectedProperty ? (
          <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-3 text-xs">
            <div className="font-bold text-white flex items-center gap-1.5">
              <Settings className="w-4 h-4 text-[#00E5FF]" />
              <span>Monitoring &amp; Notification Settings — {selectedProperty.name}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              <label className="flex items-center gap-2 p-2 rounded bg-white/5 border border-white/10">
                <input type="checkbox" checked={cfgEnabled} onChange={(e) => setCfgEnabled(e.target.checked)} className="accent-[#00E5FF]" />
                <span>Enable Scheduled Checks</span>
              </label>
              <div>
                <label className="text-[10px] text-slate-400">Cadence</label>
                <select
                  value={cfgCadence}
                  onChange={(e) => setCfgCadence(e.target.value as MonitoringCadence)}
                  className="w-full px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white"
                >
                  <option value="weekly">Weekly</option>
                  <option value="on_new_pass">On New Satellite Pass</option>
                  <option value="daily">Daily Availability Check</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] text-slate-400">Max Cloud Cover (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={cfgMaxCloud}
                  onChange={(e) => setCfgMaxCloud(Number(e.target.value))}
                  className="w-full px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white"
                />
              </div>
              <div>
                <label className="text-[10px] text-slate-400">Min Alert Confidence (0.1-0.95)</label>
                <input
                  type="number"
                  step="0.05"
                  min={0.1}
                  max={0.95}
                  value={cfgMinConf}
                  onChange={(e) => setCfgMinConf(Number(e.target.value))}
                  className="w-full px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 p-2.5 rounded bg-cyan-500/10 border border-cyan-500/30">
              <input type="checkbox" checked={cfgConsent} onChange={(e) => setCfgConsent(e.target.checked)} className="accent-[#00E5FF]" />
              <span>Explicit Consent: Dispatch external alerts via Push, SMS, and WhatsApp (when configured)</span>
            </label>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <label className="flex items-center gap-2 p-2 rounded bg-white/5 border border-white/10">
                <input type="checkbox" checked={cfgEmail} onChange={(e) => setCfgEmail(e.target.checked)} className="accent-[#00E5FF]" />
                <span>Email ({customer.email})</span>
              </label>
              <label className="flex items-center gap-2 p-2 rounded bg-white/5 border border-white/10">
                <input type="checkbox" disabled={!cfgConsent} checked={cfgPush && cfgConsent} onChange={(e) => setCfgPush(e.target.checked)} className="accent-[#00E5FF]" />
                <span className={cfgConsent ? 'text-white' : 'text-slate-500'}>FCM Push Notification</span>
              </label>
              <div className="p-2 rounded bg-white/5 border border-white/10 space-y-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" disabled={!cfgConsent} checked={cfgSms && cfgConsent} onChange={(e) => setCfgSms(e.target.checked)} className="accent-[#00E5FF]" />
                  <span>SMS Alert</span>
                </label>
                {cfgSms && cfgConsent && (
                  <input
                    type="tel"
                    value={cfgPhone}
                    onChange={(e) => setCfgPhone(e.target.value)}
                    placeholder="+9198XXXXXXXX"
                    className="w-full px-2 py-1 rounded bg-black/60 border border-white/10 text-white"
                  />
                )}
              </div>
              <div className="p-2 rounded bg-white/5 border border-white/10 space-y-1">
                <label className="flex items-center gap-2">
                  <input type="checkbox" disabled={!cfgConsent} checked={cfgWhatsapp && cfgConsent} onChange={(e) => setCfgWhatsapp(e.target.checked)} className="accent-[#00E5FF]" />
                  <span>WhatsApp Business Alert</span>
                </label>
                {cfgWhatsapp && cfgConsent && (
                  <input
                    type="tel"
                    value={cfgWaPhone}
                    onChange={(e) => setCfgWaPhone(e.target.value)}
                    placeholder="+9198XXXXXXXX"
                    className="w-full px-2 py-1 rounded bg-black/60 border border-white/10 text-white"
                  />
                )}
              </div>
            </div>

            <button
              type="button"
              disabled={settingsBusy}
              onClick={() => void handleSaveSettings()}
              className="px-4 py-1.5 rounded bg-emerald-400 hover:bg-emerald-300 text-black font-bold text-xs flex items-center gap-1.5"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{settingsBusy ? 'Saving...' : 'Save Protection Settings'}</span>
            </button>
          </div>
        ) : (
          <div className="p-6 text-center text-xs text-slate-400">Select a property first to edit monitoring settings.</div>
        )
      )}
    </div>
  );
}
