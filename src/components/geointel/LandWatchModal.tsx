'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  AlertTriangle,
  Archive,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  Database,
  Download,
  Eye,
  FileText,
  FileUp,
  HelpCircle,
  Layers,
  Lock,
  MapPin,
  Play,
  RefreshCw,
  Satellite,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  X,
} from 'lucide-react';
import type {
  IntendedChangeType,
  LandWatchAlert,
  LandWatchAuditLog,
  LandWatchDocument,
  LandWatchNotification,
  LandWatchObservation,
  LandWatchProcessingJob,
  LandWatchProperty,
  PublicCustomerProfile,
  ResolutionSuitabilityStatus,
  ObservationLifecycleStatus,
} from '@/lib/landwatch/types';
import {
  buildGlobalEvidenceAssessment,
} from '@/lib/landwatch/global-evidence';
import { landwatchFetchJson } from '@/lib/landwatch/client-fetch';
import {
  mapFirebaseAuthError,
  resendLandWatchEmailVerification,
  signOutLandWatchFirebase,
} from '@/lib/landwatch/firebase-client';
import { LandWatchLoginPortal } from './LandWatchLoginPortal';
import {
  PersonalProtectionWorkspace,
  type DashboardSummaryCounts,
  type LandWatchNavSection,
} from './landwatch/PersonalProtectionWorkspace';

interface StorageBadge {
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
  atlasConnected: boolean;
  configured: boolean;
  database: string;
  note: string;
}

interface LandWatchModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeBbox: [number, number, number, number];
  activeCenter: { lat: number; lng: number };
  drawnCoords?: number[][] | null;
  drawnName?: string;
  onLocate?: (lat: number, lng: number, zoom?: number) => void;
  onStartDrawPolygon?: () => void;
}

interface ScenePreviewSlot {
  status: 'AVAILABLE' | 'PARTIAL' | 'CLOUD_AFFECTED' | 'UNAVAILABLE';
  label: string;
  beforeDateActual?: string;
  afterDateActual?: string;
  beforeCloud?: number | null;
  afterCloud?: number | null;
  beforeThumb?: string | null;
  afterThumb?: string | null;
  beforeSatellite?: string;
  afterSatellite?: string;
  detail: string;
}

const MONITORING_CATEGORIES: Array<{
  uiKey: string;
  id: IntendedChangeType;
  title: string;
  description: string;
  methodTag: string;
  sarSupported: boolean;
}> = [
  {
    uiKey: 'general_env',
    id: 'general_land_cover',
    title: 'General environmental monitoring',
    description: 'Screens broadly for vegetation, moisture, soil, and structural differences across your area.',
    methodTag: 'Optical multi-index proxy / Radar backscatter shift',
    sarSupported: true,
  },
  {
    uiKey: 'vegetation',
    id: 'vegetation_shift',
    title: 'Vegetation changes',
    description: 'Measures tree clearing, crop harvest, or seasonal green regrowth using optical plant bands.',
    methodTag: 'Optical vegetation ratio (Sentinel-2 only)',
    sarSupported: false,
  },
  {
    uiKey: 'water_bodies',
    id: 'water_inundation',
    title: 'Water body changes',
    description: 'Tracks pond, lake, or river expansion and drying between two satellite passes.',
    methodTag: 'Optical water proxy / Radar darkening',
    sarSupported: true,
  },
  {
    uiKey: 'urban_expansion',
    id: 'structural_boundary',
    title: 'Urban expansion',
    description: 'Highlights paved roads, concrete lots, and perimeter encroachment along urban edges.',
    methodTag: 'Optical brightness & Radar double-bounce',
    sarSupported: true,
  },
  {
    uiKey: 'construction_buildings',
    id: 'structural_boundary',
    title: 'Construction and buildings',
    description: 'Flags bright new rooftops, foundation slabs, and hard built-up structures on the site.',
    methodTag: 'Optical rooftop contrast & Radar structure shift',
    sarSupported: true,
  },
  {
    uiKey: 'flood_impact',
    id: 'water_inundation',
    title: 'Flood impact',
    description: 'Detects standing floodwater and saturated ground using all-weather radar or optical water indices.',
    methodTag: 'All-weather Radar / Optical moisture',
    sarSupported: true,
  },
  {
    uiKey: 'land_clearing',
    id: 'earthwork_clearing',
    title: 'Land-cover & soil clearing',
    description: 'Detects newly cleared soil, grading, excavation, and bare ground exposure.',
    methodTag: 'Optical soil brightness / Radar amplitude shift',
    sarSupported: true,
  },
];

function simpleResultTier(obs: LandWatchObservation): {
  tier: 'CONFIRMED' | 'PRELIMINARY' | 'INCONCLUSIVE';
  style: string;
  hint: string;
} {
  if (obs.lifecycleStatus === 'POSSIBLE_CHANGE' || obs.lifecycleStatus === 'ANALYSIS_COMPLETE') {
    return {
      tier: 'PRELIMINARY',
      style: 'bg-amber-500/15 border-amber-500/40 text-amber-300',
      hint: 'Automated screening evidence found patterns worth checking visually; independent field validation is required for confirmation.',
    };
  }
  return {
    tier: 'INCONCLUSIVE',
    style: 'bg-rose-500/15 border-rose-500/40 text-rose-300',
    hint: 'Image quality, time gap, cloud cover, or resolution limits prevent a reliable conclusion.',
  };
}

function plainAlignmentLabel(status?: LandWatchObservation['coRegistrationStatus']): string {
  switch (status) {
    case 'GOOD':
      return 'Well aligned';
    case 'ACCEPTABLE':
      return 'Usable alignment';
    case 'POOR':
      return 'Weak alignment';
    case 'FAILED':
      return 'Alignment failed';
    default:
      return 'Not aligned';
  }
}

function buildSquareBboxFromAreaM2(lat: number, lng: number, areaM2: number): number[][] {
  const sideM = Math.sqrt(areaM2);
  const halfM = sideM / 2;
  const latRad = lat * (Math.PI / 180);
  const mPerDegLat = 111_132.95 - 559.82 * Math.cos(2 * latRad);
  const mPerDegLng = 111_412.84 * Math.cos(latRad);
  const dLat = halfM / mPerDegLat;
  const dLng = halfM / mPerDegLng;
  return [
    [Number((lng - dLng).toFixed(7)), Number((lat - dLat).toFixed(7))],
    [Number((lng + dLng).toFixed(7)), Number((lat - dLat).toFixed(7))],
    [Number((lng + dLng).toFixed(7)), Number((lat + dLat).toFixed(7))],
    [Number((lng - dLng).toFixed(7)), Number((lat + dLat).toFixed(7))],
    [Number((lng - dLng).toFixed(7)), Number((lat - dLat).toFixed(7))],
  ];
}

function suitabilityBadgeStyle(status?: ResolutionSuitabilityStatus): string {
  switch (status) {
    case 'SUITABLE':
      return 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300';
    case 'CONDITIONALLY_SUITABLE':
      return 'bg-amber-500/15 border-amber-500/40 text-amber-300';
    default:
      return 'bg-rose-500/15 border-rose-500/40 text-rose-300';
  }
}

function plainSuitabilityLabel(status?: ResolutionSuitabilityStatus): string {
  switch (status) {
    case 'SUITABLE':
      return 'Ready for monitoring';
    case 'CONDITIONALLY_SUITABLE':
      return 'Coarse screening only';
    case 'UNSUITABLE_FOR_PROPERTY_ANALYSIS':
      return 'Too small for 10m pixels';
    case 'IMAGE_QUALITY_INADEQUATE':
      return 'Cloud or quality issue';
    case 'INSUFFICIENT_IMAGE_COVERAGE':
      return 'Partial image coverage';
    case 'INSUFFICIENT_TEMPORAL_COVERAGE':
      return 'Not enough time separation';
    default:
      return 'Pending check';
  }
}

function lifecycleBadgeStyle(status?: ObservationLifecycleStatus): string {
  switch (status) {
    case 'ANALYSIS_COMPLETE':
    case 'NEW_IMAGE_AVAILABLE':
      return 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300';
    case 'POSSIBLE_CHANGE':
      return 'bg-amber-500/15 border-amber-500/40 text-amber-300';
    case 'PROCESSING':
      return 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300';
    case 'NO_NEW_IMAGE':
      return 'bg-slate-700/40 border-slate-500/40 text-slate-300';
    default:
      return 'bg-rose-500/15 border-rose-500/40 text-rose-300';
  }
}

function plainLifecycleHeading(obs: LandWatchObservation): string {
  switch (obs.lifecycleStatus) {
    case 'POSSIBLE_CHANGE':
      return 'Potential surface change detected';
    case 'ANALYSIS_COMPLETE':
      return 'No significant surface difference detected';
    case 'PROCESSING':
      return 'Analysis job is running in the background';
    case 'IMAGE_UNSUITABLE':
      return 'Insufficient detail or imagery quality for reliable analysis';
    case 'INCONCLUSIVE':
      return 'Result inconclusive — visual check required';
    case 'NO_NEW_IMAGE':
      return 'No newer image found for this window';
    case 'NEW_IMAGE_AVAILABLE':
      return 'Baseline image recorded';
    case 'PROVIDER_FAILURE':
      return 'Satellite catalog temporarily unavailable';
    default:
      return obs.lifecycleStatus;
  }
}

export function LandWatchModal({
  isOpen,
  onClose,
  activeBbox,
  activeCenter,
  drawnCoords,
  drawnName,
  onLocate,
  onStartDrawPolygon,
}: LandWatchModalProps) {
  const [customer, setCustomer] = useState<PublicCustomerProfile | null>(null);
  const [storage, setStorage] = useState<StorageBadge | null>(null);
  const [properties, setProperties] = useState<LandWatchProperty[]>([]);
  const [archivedProperties, setArchivedProperties] = useState<LandWatchProperty[]>([]);
  const [alertsCount, setAlertsCount] = useState<number>(0);
  const [portalMode, setPortalMode] = useState<'protection' | 'quick_compare'>('protection');
  const [navSection, setNavSection] = useState<LandWatchNavSection>('overview');
  const [dashboardSummary, setDashboardSummary] = useState<DashboardSummaryCounts | null>(null);
  const [alertsList, setAlertsList] = useState<LandWatchAlert[]>([]);
  const [documentsList, setDocumentsList] = useState<LandWatchDocument[]>([]);
  const [notificationsList, setNotificationsList] = useState<LandWatchNotification[]>([]);
  const [auditLogsList, setAuditLogsList] = useState<LandWatchAuditLog[]>([]);
  const [selectedPropertyId, setSelectedPropertyId] = useState<string | null>(null);
  const [observations, setObservations] = useState<LandWatchObservation[]>([]);
  const [jobs, setJobs] = useState<LandWatchProcessingJob[]>([]);
  const locationSearchRef = React.useRef<HTMLInputElement | null>(null);

  // Step 1: Location & Registration State
  const [placeQuery, setPlaceQuery] = useState('');
  const [searchingPlace, setSearchingPlace] = useState(false);
  const [placeSuggestions, setPlaceSuggestions] = useState<Array<{ name: string; context?: string; lat: number; lng: number }>>([]);
  const [customCenter, setCustomCenter] = useState<{ lat: number; lng: number } | null>(null);
  const [pendingGeoJson, setPendingGeoJson] = useState<{ filename: string; rawText: string } | null>(null);
  const [propName, setPropName] = useState('');
  const [confirmArchiveId, setConfirmArchiveId] = useState<string | null>(null);
  const [showAdvancedCreate, setShowAdvancedCreate] = useState(false);

  // Step 2 & 3: Dates, Sensor & Category
  const [beforeDate, setBeforeDate] = useState('2020-01-15');
  const [afterDate, setAfterDate] = useState('2024-01-15');
  const [maxCloudCoverPct, setMaxCloudCoverPct] = useState<number>(25);
  const [propSensor, setPropSensor] = useState<'Sentinel-2' | 'Sentinel-1' | 'Commercial-VHR'>('Sentinel-2');
  const [propChangeType, setPropChangeType] = useState<IntendedChangeType>('general_land_cover');
  const [selectedGoalUiKey, setSelectedGoalUiKey] = useState<string>('general_env');
  const [previewingScenes, setPreviewingScenes] = useState(false);
  const [scenePreview, setScenePreview] = useState<ScenePreviewSlot | null>(null);

  // Step 5: Visual Inspector & Reporting
  const [viewMode, setViewMode] = useState<'swipe' | 'side-by-side' | 'heatmap'>('swipe');
  const [swipePos, setSwipePos] = useState(50);
  const [heatmapOpacity, setHeatmapOpacity] = useState(80);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const [showHowItWorks, setShowHowItWorks] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const selectedProperty =
    properties.find((p) => p.propertyId === selectedPropertyId) ||
    archivedProperties.find((p) => p.propertyId === selectedPropertyId) ||
    null;

  // Keep Step 2/3 selectors aligned with currently selected property
  useEffect(() => {
    if (!selectedProperty) return;
    setPropSensor(selectedProperty.monitoringConfig.preferredSensor);
    setPropChangeType(selectedProperty.monitoringConfig.intendedChangeType);
    setMaxCloudCoverPct(selectedProperty.monitoringConfig.maxCloudCoverPct);
    setScenePreview(null);
  }, [selectedProperty?.propertyId]);

  const loadDashboard = useCallback(async () => {
    const res = await landwatchFetchJson<{
      ok?: boolean;
      customer?: PublicCustomerProfile | null;
      storage?: StorageBadge;
      summary?: DashboardSummaryCounts;
      properties?: LandWatchProperty[];
      archivedProperties?: LandWatchProperty[];
      alerts?: LandWatchAlert[];
      documents?: LandWatchDocument[];
      notifications?: LandWatchNotification[];
      auditLogs?: LandWatchAuditLog[];
      error?: string;
    }>('/api/customers/dashboard', { cache: 'no-store' }, 25_000);

    if (res.status === 401) {
      setCustomer(null);
      return;
    }
    if (res.ok && res.data?.ok) {
      const data = res.data;
      setCustomer(data.customer ?? null);
      setStorage(data.storage || null);
      setDashboardSummary(data.summary || null);
      setProperties(data.properties || []);
      setArchivedProperties(data.archivedProperties || []);
      setAlertsList(Array.isArray(data.alerts) ? data.alerts : []);
      setDocumentsList(Array.isArray(data.documents) ? data.documents : []);
      setNotificationsList(Array.isArray(data.notifications) ? data.notifications : []);
      setAuditLogsList(Array.isArray(data.auditLogs) ? data.auditLogs : []);
      setAlertsCount(Array.isArray(data.alerts) ? data.alerts.length : 0);
      if (!selectedPropertyId && data.properties?.[0]?.propertyId) {
        setSelectedPropertyId(data.properties[0].propertyId);
      }
      setStatusMsg((prev) => (prev?.kind === 'err' && /backend|reach|timed out|failed to fetch/i.test(prev.text) ? null : prev));
    } else {
      setStatusMsg({
        kind: 'err',
        text: res.error || 'Could not load LandWatch dashboard. Please retry.',
      });
    }
  }, [selectedPropertyId]);

  const loadPropertyDetails = useCallback(async (propId: string) => {
    const res = await landwatchFetchJson<{
      ok?: boolean;
      observations?: LandWatchObservation[];
      jobs?: LandWatchProcessingJob[];
      storage?: StorageBadge;
      error?: string;
    }>(`/api/properties/${propId}/observations`, { cache: 'no-store' }, 25_000);

    if (res.status === 401) {
      setCustomer(null);
      return;
    }
    if (res.ok && res.data?.ok) {
      setObservations(res.data.observations || []);
      setJobs(res.data.jobs || []);
      if (res.data.storage) setStorage(res.data.storage);
    } else {
      setStatusMsg({
        kind: 'err',
        text: res.error || 'Could not load property observation history.',
      });
    }
  }, []);

  useEffect(() => {
    if (isOpen) {
      void loadDashboard();
    }
  }, [isOpen, loadDashboard]);

  useEffect(() => {
    if (isOpen && selectedPropertyId) {
      void loadPropertyDetails(selectedPropertyId);
    }
  }, [isOpen, selectedPropertyId, loadPropertyDetails]);

  useEffect(() => {
    if (!isOpen || !selectedPropertyId) return;
    const runningJob = jobs.find((j) => j.status === 'queued' || j.status === 'running');
    if (!runningJob) return;
    const timer = setInterval(async () => {
      const jobRes = await landwatchFetchJson<{
        ok?: boolean;
        job?: LandWatchProcessingJob;
        observation?: LandWatchObservation | null;
      }>(`/api/properties/${selectedPropertyId}/jobs/${runningJob.jobId}`, { cache: 'no-store' }, 15_000);
      if (jobRes.ok && jobRes.data?.job) {
        const updatedJob = jobRes.data.job;
        setJobs((prev) => prev.map((j) => (j.jobId === updatedJob.jobId ? updatedJob : j)));
        if (jobRes.data.observation) {
          const updatedObs = jobRes.data.observation;
          setObservations((prev) => {
            const exists = prev.some((o) => o.observationId === updatedObs.observationId);
            return exists
              ? prev.map((o) => (o.observationId === updatedObs.observationId ? updatedObs : o))
              : [updatedObs, ...prev];
          });
        }
        if (updatedJob.status === 'completed' || updatedJob.status === 'failed' || updatedJob.status === 'cancelled') {
          await Promise.all([loadPropertyDetails(selectedPropertyId), loadDashboard()]);
        }
      } else {
        await loadPropertyDetails(selectedPropertyId);
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [isOpen, selectedPropertyId, jobs, loadPropertyDetails, loadDashboard]);

  if (!isOpen) return null;

  const handleSignOut = async () => {
    await Promise.allSettled([
      signOutLandWatchFirebase(),
      fetch('/api/customers/logout', { method: 'POST' }),
    ]);
    setCustomer(null);
    setProperties([]);
    setArchivedProperties([]);
    setObservations([]);
    setJobs([]);
    setSelectedPropertyId(null);
    setStatusMsg(null);
  };

  const handleResendVerification = async () => {
    try {
      await resendLandWatchEmailVerification();
      setStatusMsg({ kind: 'ok', text: `Verification email resent to ${customer?.email}.` });
    } catch (err) {
      setStatusMsg({ kind: 'err', text: mapFirebaseAuthError(err) });
    }
  };

  const handlePlaceSearch = async () => {
    const q = placeQuery.trim();
    if (!q) return;
    setStatusMsg(null);
    const coordMatch = q.match(/^([-+]?\d{1,2}(?:\.\d+)?)[,\s]+([-+]?\d{1,3}(?:\.\d+)?)$/);
    if (coordMatch) {
      const lat = parseFloat(coordMatch[1]);
      const lng = parseFloat(coordMatch[2]);
      if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        setCustomCenter({ lat, lng });
        setPropName((prev) => prev || `Parcel [${lat.toFixed(4)}, ${lng.toFixed(4)}]`);
        setPlaceSuggestions([]);
        onLocate?.(lat, lng, 15);
        setStatusMsg({ kind: 'ok', text: `Centered target parcel around ${lat.toFixed(4)}, ${lng.toFixed(4)}.` });
        return;
      }
    }
    setSearchingPlace(true);
    try {
      const fetchGeo = async (query: string) => {
        const res = await fetch(`/api/geosearch?q=${encodeURIComponent(query)}`);
        const data = await res.json();
        return Array.isArray(data.results) ? data.results : [];
      };

      let list = await fetchGeo(q);
      let fallbackUsed: string | null = null;

      if (list.length === 0 && q.includes(',')) {
        const cleaned = q.replace(/\b\d{5,6}\b/g, ' ').replace(/\s{2,}/g, ' ').trim();
        const parts = cleaned.split(',').map((s) => s.trim()).filter((s) => s.length >= 2);
        const candidates: string[] = [];
        // Sub-locality + City + Country (handles addresses where ward/neighborhood mismatches Nominatim hierarchy)
        if (parts.length >= 4) {
          candidates.push(`${parts[1]}, ${parts[parts.length - 3]}, ${parts[parts.length - 1]}`);
          candidates.push(`${parts[1]}, ${parts[parts.length - 3]}`);
        }
        // Progressive trailing locality fallbacks (drop building/estate name)
        for (let i = 1; i < Math.min(parts.length - 1, 4); i++) {
          candidates.push(parts.slice(i).join(', '));
        }
        const seen = new Set<string>([q.toLowerCase()]);
        for (const cand of candidates) {
          if (!cand || seen.has(cand.toLowerCase())) continue;
          seen.add(cand.toLowerCase());
          const hits = await fetchGeo(cand);
          if (hits.length > 0) {
            list = hits;
            fallbackUsed = cand;
            break;
          }
        }
      }

      setPlaceSuggestions(list.slice(0, 5));
      if (list.length === 0) {
        setStatusMsg({ kind: 'err', text: `No matching location found for "${q}". Try locality + city (e.g. "NR Colony, Bengaluru") or coordinates like "12.9388, 77.5683".` });
      } else if (fallbackUsed) {
        setStatusMsg({
          kind: 'ok',
          text: `Exact street/estate wasn't in OSM; showing closest locality matches for "${fallbackUsed}". Select it, zoom in, and Draw on Map around the exact property.`,
        });
      }
    } catch {
      setStatusMsg({ kind: 'err', text: 'Location search failed. Try entering coordinates directly.' });
    } finally {
      setSearchingPlace(false);
    }
  };

  const handleSelectInitialGeoJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const rawText = await file.text();
    setPendingGeoJson({ filename: file.name, rawText });
    if (!propName.trim()) {
      setPropName(file.name.replace(/\.(geo)?json$/i, ''));
    }
    setStatusMsg({ kind: 'ok', text: `Loaded boundary file "${file.name}". Click "Save Location as Land Area" to register.` });
    e.target.value = '';
  };

  const handleCreateProperty = async (overrideCoords?: number[][], overrideName?: string) => {
    setBusy(true);
    setStatusMsg(null);
    try {
      const nameToUse = (overrideName || propName || drawnName || 'Monitored Land Area').trim();
      const body: Record<string, unknown> = {
        name: nameToUse,
        monitoringConfig: {
          preferredSensor: propSensor,
          intendedChangeType: propChangeType,
          cadence: 'weekly',
          maxCloudCoverPct,
        },
      };
      if (overrideCoords) {
        body.coordinates = overrideCoords;
      } else if (pendingGeoJson) {
        const parsed = JSON.parse(pendingGeoJson.rawText);
        body.geojson = parsed;
      } else if (drawnCoords && drawnCoords.length >= 3) {
        body.coordinates = drawnCoords;
      } else if (customCenter) {
        body.coordinates = buildSquareBboxFromAreaM2(customCenter.lat, customCenter.lng, 250_000);
      } else {
        body.bbox = activeBbox;
      }

      const res = await fetch('/api/properties', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setStatusMsg({ kind: 'err', text: (data.errors || [data.error]).join(' ') });
        return;
      }
      setPendingGeoJson(null);
      setCustomCenter(null);
      setPropName('');
      setStatusMsg({
        kind: 'ok',
        text: `Saved "${data.property.name}" (${data.property.metrics.areaAcres} acres / ${data.property.metrics.areaM2.toLocaleString()} m²) — ${plainSuitabilityLabel(data.baselineSuitability?.status)}.`,
      });
      setSelectedPropertyId(data.property.propertyId);
      await loadDashboard();
    } catch (err) {
      setStatusMsg({ kind: 'err', text: err instanceof Error ? err.message : 'Could not save land area (check GeoJSON format).' });
    } finally {
      setBusy(false);
    }
  };

  const handleUploadGeoJsonToExisting = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedProperty) return;
    setBusy(true);
    setStatusMsg(null);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`/api/properties/${selectedProperty.propertyId}/boundary`, {
        method: 'POST',
        body: form,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setStatusMsg({ kind: 'err', text: (data.errors || [data.error]).join(' ') });
        return;
      }
      setStatusMsg({
        kind: 'ok',
        text: `Updated boundary from "${file.name}": ${data.metrics.areaAcres} acres (${data.metrics.areaM2.toLocaleString()} m²).`,
      });
      await loadDashboard();
      await loadPropertyDetails(selectedProperty.propertyId);
    } catch (err) {
      setStatusMsg({ kind: 'err', text: err instanceof Error ? err.message : 'GeoJSON upload failed' });
    } finally {
      setBusy(false);
      e.target.value = '';
    }
  };

  const handlePreviewScenes = async () => {
    if (!selectedProperty) return;
    if (Date.parse(afterDate) <= Date.parse(beforeDate)) {
      setStatusMsg({ kind: 'err', text: 'After date must be later than Before date.' });
      return;
    }
    setPreviewingScenes(true);
    setScenePreview(null);
    try {
      const [lat, lng] = selectedProperty.metrics.center;
      const params = new URLSearchParams({
        lat: String(lat),
        lng: String(lng),
        before: beforeDate,
        after: afterDate,
        platform: propSensor === 'Sentinel-1' ? 'Sentinel-1' : 'Sentinel-2',
        windowDays: '30',
        maxCloud: String(maxCloudCoverPct),
        bbox: selectedProperty.metrics.bbox.join(','),
      });
      const res = await fetch(`/api/satellite/compare?${params.toString()}`, { cache: 'no-store' });
      const data = await res.json();
      const cmp = data.comparison;
      const bOk = Boolean(cmp?.before?.hasValidObservation && cmp?.before?.matchedScene);
      const aOk = Boolean(cmp?.after?.hasValidObservation && cmp?.after?.matchedScene);

      if (bOk && aOk) {
        const maxCloudSeen = Math.max(cmp.before.matchedScene.cloudCover ?? 0, cmp.after.matchedScene.cloudCover ?? 0);
        setScenePreview({
          status: maxCloudSeen > maxCloudCoverPct ? 'CLOUD_AFFECTED' : 'AVAILABLE',
          label: maxCloudSeen > maxCloudCoverPct ? 'Cloud affected' : 'Available',
          beforeDateActual: cmp.before.matchedScene.datetime?.slice(0, 10),
          afterDateActual: cmp.after.matchedScene.datetime?.slice(0, 10),
          beforeCloud: cmp.before.matchedScene.cloudCover,
          afterCloud: cmp.after.matchedScene.cloudCover,
          beforeThumb: cmp.before.matchedScene.thumbnailUrl || cmp.before.matchedScene.processedImageUrl || null,
          afterThumb: cmp.after.matchedScene.thumbnailUrl || cmp.after.matchedScene.processedImageUrl || null,
          beforeSatellite: cmp.before.matchedScene.platform || propSensor,
          afterSatellite: cmp.after.matchedScene.platform || propSensor,
          detail: `Matched ${cmp.before.matchedScene.datetime?.slice(0, 10)} and ${cmp.after.matchedScene.datetime?.slice(0, 10)} via live satellite catalog.`,
        });
      } else if (bOk || aOk) {
        setScenePreview({
          status: 'PARTIAL',
          label: 'Partially available',
          beforeDateActual: cmp?.before?.matchedScene?.datetime?.slice(0, 10),
          afterDateActual: cmp?.after?.matchedScene?.datetime?.slice(0, 10),
          beforeCloud: cmp?.before?.matchedScene?.cloudCover,
          afterCloud: cmp?.after?.matchedScene?.cloudCover,
          beforeThumb: cmp?.before?.matchedScene?.thumbnailUrl || null,
          afterThumb: cmp?.after?.matchedScene?.thumbnailUrl || null,
          beforeSatellite: cmp?.before?.matchedScene?.platform || propSensor,
          afterSatellite: cmp?.after?.matchedScene?.platform || propSensor,
          detail: cmp?.before?.unavailabilityReason || cmp?.after?.unavailabilityReason || 'Only one date matched a suitable pass.',
        });
      } else {
        setScenePreview({
          status: 'UNAVAILABLE',
          label: 'No suitable image found',
          detail: cmp?.before?.unavailabilityReason || cmp?.after?.unavailabilityReason || 'Try wider dates, higher cloud tolerance, or Sentinel-1 SAR.',
        });
      }
    } catch {
      setScenePreview({
        status: 'UNAVAILABLE',
        label: 'Processing unavailable',
        detail: 'Could not reach upstream satellite catalog.',
      });
    } finally {
      setPreviewingScenes(false);
    }
  };

  const handleRunLandAnalysis = async () => {
    if (!selectedProperty) return;
    if (Date.parse(afterDate) <= Date.parse(beforeDate)) {
      setStatusMsg({ kind: 'err', text: 'After date must be later than Before date.' });
      return;
    }
    setBusy(true);
    setStatusMsg(null);
    try {
      const cfgRes = await landwatchFetchJson(`/api/properties/${selectedProperty.propertyId}/monitoring`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          preferredSensor: propSensor,
          intendedChangeType: propChangeType,
          maxCloudCoverPct,
          enabled: true,
        }),
      });
      if (!cfgRes.ok && cfgRes.status === 401) {
        setCustomer(null);
        setStatusMsg({ kind: 'err', text: cfgRes.error || 'Session expired. Sign in again to run monitoring.' });
        return;
      }

      const res = await landwatchFetchJson<{
        ok?: boolean;
        observation?: LandWatchObservation;
        job?: LandWatchProcessingJob;
        deduplicatedJob?: boolean;
        error?: string;
        remediation?: string;
      }>(`/api/properties/${selectedProperty.propertyId}/observations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          beforeDate,
          afterDate,
          windowDays: 30,
          allowCustomDateReanalysis: true,
          allowConditionalScreening: true,
        }),
      }, 55_000);
      const data = res.data;
      const obs: LandWatchObservation | undefined = data?.observation;
      if (obs) {
        const isWarn =
          obs.lifecycleStatus === 'IMAGE_UNSUITABLE' ||
          obs.lifecycleStatus === 'PROVIDER_FAILURE' ||
          obs.lifecycleStatus === 'NO_NEW_IMAGE' ||
          obs.lifecycleStatus === 'INCONCLUSIVE';
        setStatusMsg({
          kind: isWarn ? 'err' : 'ok',
          text: data?.deduplicatedJob
            ? `Existing analysis job (${data.job?.jobId}) is already running for this date pair.`
            : `${plainLifecycleHeading(obs)}: ${obs.errorDetail || obs.plainSummary || obs.lifecycleDescription}`,
        });
      } else if (!res.ok) {
        setStatusMsg({
          kind: 'err',
          text: res.error || data?.error || 'Unable to start land analysis check. Please retry.',
        });
      }
      await loadDashboard();
      await loadPropertyDetails(selectedProperty.propertyId);
    } catch (err) {
      setStatusMsg({
        kind: 'err',
        text: err instanceof Error && err.message !== 'Failed to fetch' ? err.message : 'Monitoring service temporarily unreachable. Retry in a moment.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleArchiveProperty = async (propId: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/properties/${propId}`, { method: 'DELETE' });
      const data = await res.json();
      if (res.ok && data.ok) {
        setConfirmArchiveId(null);
        setStatusMsg({ kind: 'ok', text: 'Property archived safely (all historical reports and observations preserved).' });
        if (selectedPropertyId === propId) setSelectedPropertyId(null);
        await loadDashboard();
      } else {
        setStatusMsg({ kind: 'err', text: data.error || 'Could not archive property.' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDownloadJsonDossier = (obs: LandWatchObservation) => {
    if (!selectedProperty) return;
    const globalEvidence = buildGlobalEvidenceAssessment(selectedProperty, obs);
    const dossier = { generatedAt: new Date().toISOString(), property: selectedProperty, observation: obs, globalEvidence, storage };
    const blob = new Blob([JSON.stringify(dossier, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `landwatch-${selectedProperty.propertyId}-${obs.observationId}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSubmitReviewerFeedback = async (
    obs: LandWatchObservation,
    verdict: 'correct_detection' | 'false_positive' | 'missed_change' | 'uncertain',
  ) => {
    if (!selectedProperty) return;
    try {
      const res = await fetch(`/api/properties/${selectedProperty.propertyId}/feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ observationId: obs.observationId, verdict }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Failed to save reviewer feedback.');
      }
      setStatusMsg({
        kind: 'ok',
        text: `Reviewer verdict recorded (${verdict.replace('_', ' ')}). Quarantined from test benchmarks.`,
      });
    } catch (err) {
      setStatusMsg({ kind: 'err', text: err instanceof Error ? err.message : 'Reviewer feedback failed.' });
    }
  };

  const handleDownloadPdfDossier = async (obs: LandWatchObservation) => {
    if (!selectedProperty) return;
    setDownloadingPdf(true);
    setStatusMsg(null);
    try {
      const res = await fetch(`/api/properties/${selectedProperty.propertyId}/report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ observationId: obs.observationId }),
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `PDF report error (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ORBINEX-LandWatch-Report-${selectedProperty.propertyId}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setStatusMsg({ kind: 'err', text: err instanceof Error ? err.message : 'PDF report download failed.' });
    } finally {
      setDownloadingPdf(false);
    }
  };

  const latestObs = observations[0] || null;
  const activeJob = jobs.find((j) => j.status === 'queued' || j.status === 'running') || null;
  const displayedBeforeImg = latestObs?.alignedBeforeUrl || latestObs?.beforeImageUrl || null;
  const displayedAfterImg = latestObs?.alignedAfterUrl || latestObs?.afterImageUrl || null;
  const effectiveCategories = MONITORING_CATEGORIES.filter((c) => propSensor !== 'Sentinel-1' || c.sarSupported);

  return (
    <div className="fixed inset-0 z-[500] bg-black/80 backdrop-blur-md flex items-center justify-center p-2 sm:p-4 font-sans">
      <div className="w-full max-w-6xl max-h-[94vh] bg-[#070D18] border border-[#00E5FF]/40 rounded-xl shadow-[0_0_60px_rgba(0,229,255,0.2)] flex flex-col overflow-hidden text-xs">
        {/* Header */}
        <div className="px-4 py-3 border-b border-white/10 bg-white/[0.02] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#00E5FF] shrink-0" />
            <div>
              <h2 className="text-sm font-bold text-white tracking-wide">
                ORBINEX LandWatch — Personal Land Protection &amp; Encroachment Monitoring
              </h2>
              <p className="text-[11px] text-slate-400">
                Your Land. Your Boundary. Your Protection. — Periodic satellite boundary monitoring, alerts &amp; verification.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {customer && (
              <div className="flex rounded bg-black/50 border border-white/15 p-0.5 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => setPortalMode('protection')}
                  className={`px-2.5 py-1 rounded ${
                    portalMode === 'protection' ? 'bg-[#00E5FF] text-black font-bold' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Protection Portal
                </button>
                <button
                  type="button"
                  onClick={() => setPortalMode('quick_compare')}
                  className={`px-2.5 py-1 rounded ${
                    portalMode === 'quick_compare' ? 'bg-[#00E5FF] text-black font-bold' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  Quick 5-Step Compare
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => setShowHowItWorks((v) => !v)}
              className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-300 text-[11px] flex items-center gap-1"
            >
              <HelpCircle className="w-3.5 h-3.5 text-[#00E5FF]" />
              <span>How it works</span>
            </button>
            {storage && (
              <span
                className={`px-2 py-0.5 rounded border text-[10px] font-medium flex items-center gap-1 ${
                  storage.atlasConnected
                    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                    : 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                }`}
                title={storage.note}
              >
                <Database className="w-3 h-3" />
                {storage.atlasConnected ? `MongoDB Atlas: ${storage.database}` : 'Atlas Offline (Local Store)'}
              </span>
            )}
            {customer && (
              <button
                type="button"
                onClick={handleSignOut}
                className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-300 text-[11px]"
              >
                Sign Out ({customer.displayName})
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close LandWatch"
              className="w-7 h-7 rounded flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Guided How It Works Strip */}
        {showHowItWorks && (
          <div className="px-4 py-2.5 bg-cyan-950/30 border-b border-cyan-500/30 grid grid-cols-1 sm:grid-cols-5 gap-2 text-[11px] text-slate-200">
            <div><strong className="text-[#00E5FF]">1. Choose Land:</strong> Search place, enter coords, draw, or upload GeoJSON.</div>
            <div><strong className="text-[#00E5FF]">2. Pick Dates:</strong> Select Before &amp; After dates and check image availability.</div>
            <div><strong className="text-[#00E5FF]">3. Pick Focus:</strong> Urban, vegetation, water, clearing, or all changes.</div>
            <div><strong className="text-[#00E5FF]">4. Run Analysis:</strong> Alignment &amp; suitability checks prevent false claims.</div>
            <div><strong className="text-[#00E5FF]">5. View Results:</strong> Swipe maps, area stats &amp; download PDF/JSON report.</div>
          </div>
        )}

        {/* Status Banner */}
        {statusMsg && (
          <div
            className={`px-4 py-2 text-[11.5px] border-b flex items-center justify-between gap-2 ${
              statusMsg.kind === 'ok'
                ? 'bg-emerald-950/50 border-emerald-500/30 text-emerald-200'
                : 'bg-rose-950/50 border-rose-500/30 text-rose-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {statusMsg.kind === 'ok' ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}
              <span>{statusMsg.text}</span>
            </div>
            <button type="button" onClick={() => setStatusMsg(null)} className="text-slate-400 hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {!customer ? (
            <LandWatchLoginPortal
              onAuthenticated={async (authenticatedProfile) => {
                setCustomer(authenticatedProfile);
                setStatusMsg({ kind: 'ok', text: `Signed in to LandWatch as ${authenticatedProfile.displayName}.` });
                await loadDashboard();
              }}
            />
          ) : (
            <div className="space-y-3">
              {portalMode === 'protection' ? (
                <PersonalProtectionWorkspace
                  section={navSection}
                  onChangeSection={setNavSection}
                  customer={customer}
                  summary={dashboardSummary}
                  properties={properties}
                  archivedProperties={archivedProperties}
                  selectedProperty={selectedProperty}
                  onSelectProperty={(pid) => setSelectedPropertyId(pid)}
                  observations={observations}
                  jobs={jobs}
                  alerts={alertsList}
                  documents={documentsList}
                  notifications={notificationsList}
                  auditLogs={auditLogsList}
                  activeCenter={activeCenter}
                  drawnCoords={drawnCoords}
                  drawnName={drawnName}
                  onLocate={onLocate}
                  onStartDrawPolygon={onStartDrawPolygon}
                  onRefreshAll={async () => {
                    await loadDashboard();
                    if (selectedPropertyId) await loadPropertyDetails(selectedPropertyId);
                  }}
                  onDownloadPdf={async (prop, obsId) => {
                    const targetObs = observations.find((o) => o.observationId === obsId) || observations[0];
                    if (targetObs) {
                      await handleDownloadPdfDossier(targetObs);
                    } else {
                      setStatusMsg({ kind: 'err', text: `Run a satellite monitoring check on "${prop.name}" before generating a PDF dossier.` });
                    }
                  }}
                  onDownloadJson={async (prop, obsId) => {
                    const res = await fetch(`/api/properties/${prop.propertyId}/report${obsId ? `?observationId=${encodeURIComponent(obsId)}` : ''}`, { cache: 'no-store' });
                    const data = await res.json();
                    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `landwatch-${prop.propertyId}-evidence.json`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  onQuickCompareProperty={(pid) => {
                    setSelectedPropertyId(pid);
                    setPortalMode('quick_compare');
                  }}
                  renderEvidenceSlot={() => (
                    <div className="space-y-3">
                      {!selectedProperty || !latestObs ? (
                        <div className="p-6 text-center rounded bg-black/40 border border-white/10 text-xs text-slate-400">
                          Select a monitored property with at least one completed observation, or switch to Quick 5-Step Compare to inspect imagery.
                        </div>
                      ) : (
                        (() => {
                          const ev = buildGlobalEvidenceAssessment(selectedProperty, latestObs);
                          return (
                            <div className="p-3.5 rounded-xl bg-black/50 border border-white/10 space-y-3 text-xs">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <h4 className="text-sm font-bold text-white">Evidence Centre — {selectedProperty.name}</h4>
                                  <p className="text-[11px] text-slate-400">{ev.decisionRationale}</p>
                                </div>
                                <div className="flex gap-1.5">
                                  <button
                                    type="button"
                                    disabled={downloadingPdf}
                                    onClick={() => void handleDownloadPdfDossier(latestObs)}
                                    className="px-3 py-1.5 rounded bg-[#00E5FF] text-black font-bold text-[11px]"
                                  >
                                    {downloadingPdf ? 'Generating...' : 'Download PDF Report'}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleDownloadJsonDossier(latestObs)}
                                    className="px-3 py-1.5 rounded bg-white/10 border border-white/15 text-white text-[11px]"
                                  >
                                    Download JSON
                                  </button>
                                </div>
                              </div>
                              {!ev.validatedCoverage.inValidatedScope && (
                                <div className="p-2 rounded bg-amber-500/10 border border-amber-500/30 text-[10.5px] text-amber-200">
                                  {ev.validatedCoverage.notice}
                                </div>
                              )}
                              {displayedBeforeImg && displayedAfterImg && (
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                  <img src={displayedBeforeImg} alt="Before observation" className="w-full h-48 object-cover rounded border border-white/10" />
                                  <img src={displayedAfterImg} alt="After observation" className="w-full h-48 object-cover rounded border border-white/10" />
                                </div>
                              )}
                            </div>
                          );
                        })()
                      )}
                    </div>
                  )}
                />
              ) : (
                <>
              {/* Plain-English Main Dashboard Strip */}
              <div className="p-3 rounded-lg bg-gradient-to-r from-[#0B1628] via-[#091322] to-[#0B1628] border border-white/10 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    {customer.photoURL ? (
                      <img src={customer.photoURL} alt={customer.displayName} className="w-8 h-8 rounded-full border border-[#00E5FF]/40 object-cover" />
                    ) : (
                      <div className="w-8 h-8 rounded-full bg-[#00E5FF]/15 border border-[#00E5FF]/40 text-[#00E5FF] flex items-center justify-center font-bold text-xs">
                        {customer.displayName.slice(0, 2).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <div className="text-xs font-bold text-white flex flex-wrap items-center gap-1.5">
                        <span>Welcome, {customer.displayName} — Land Monitoring Workspace</span>
                        <span className="px-1.5 py-0.5 rounded bg-white/5 border border-white/15 text-[9.5px] font-normal text-slate-300">
                          {customer.email}
                        </span>
                      </div>
                      <p className="text-[10.5px] text-slate-400">
                        Select an area, compare two satellite dates, and review preliminary visual evidence in plain English.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {customer.authProvider === 'firebase_password' && customer.emailVerified === false && (
                      <button
                        type="button"
                        onClick={() => void handleResendVerification()}
                        className="px-2.5 py-1.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[10.5px]"
                      >
                        Verify Email (Resend)
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => locationSearchRef.current?.focus()}
                      className="px-3 py-1.5 rounded bg-[#00E5FF] hover:bg-cyan-300 text-black font-bold text-[11px] flex items-center gap-1"
                    >
                      <Compass className="w-3.5 h-3.5" />
                      <span>Start New Monitoring</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowHowItWorks((v) => !v)}
                      className="px-2.5 py-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 text-[11px]"
                    >
                      {showHowItWorks ? 'Hide Guide' : 'Help & Guide'}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-[10.5px]">
                  <div className="p-2 rounded bg-black/40 border border-white/10">
                    <div className="text-slate-400">Saved Areas</div>
                    <div className="text-white font-bold mt-0.5">{properties.length} active • {archivedProperties.length} archived</div>
                  </div>
                  <div className="p-2 rounded bg-black/40 border border-white/10">
                    <div className="text-slate-400">Recent Analyses</div>
                    <div className="text-white font-bold mt-0.5">
                      {observations.length} {latestObs ? `(${simpleResultTier(latestObs).tier})` : ''}
                    </div>
                  </div>
                  <div className="p-2 rounded bg-black/40 border border-white/10">
                    <div className="text-slate-400">Satellite Availability</div>
                    <div className="text-cyan-300 font-semibold mt-0.5">{scenePreview ? scenePreview.label : 'Live Catalog Ready'}</div>
                  </div>
                  <div className="p-2 rounded bg-black/40 border border-white/10">
                    <div className="text-slate-400">Processing &amp; Alerts</div>
                    <div className="text-white font-semibold mt-0.5">
                      {activeJob ? activeJob.status : (latestObs ? 'Idle (last finished)' : 'Ready')} • {alertsCount} alerts
                    </div>
                  </div>
                  <div className="p-2 rounded bg-black/40 border border-white/10" title={storage?.note}>
                    <div className="text-slate-400">Where Data Is Saved</div>
                    <div className={`font-semibold mt-0.5 ${storage?.atlasConnected ? 'text-emerald-300' : 'text-amber-300'}`}>
                      {storage?.atlasConnected ? 'MongoDB Atlas Cloud' : 'Local Storage Only'}
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Left Column: Section 1 (Choose Land) + Saved Portfolio */}
              <div className="lg:col-span-4 space-y-3">
                <div className="p-3.5 rounded-lg bg-black/50 border border-white/10 space-y-2.5">
                  <div className="text-xs font-bold text-[#00E5FF] flex items-center gap-1.5">
                    <Compass className="w-4 h-4" />
                    <span>1. Choose an Area (Selected Area)</span>
                  </div>

                  {/* Place Name or Lat/Lng Search */}
                  <div className="flex gap-1.5">
                    <input
                      ref={locationSearchRef}
                      value={placeQuery}
                      onChange={(e) => setPlaceQuery(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void handlePlaceSearch())}
                      placeholder="Search place or 13.21, 77.67"
                      aria-label="Search place name or latitude longitude coordinates"
                      className="flex-1 px-2.5 py-1.5 rounded bg-black/70 border border-white/20 text-white text-xs focus:outline-none focus:border-[#00E5FF]"
                    />
                    <button
                      type="button"
                      disabled={searchingPlace}
                      onClick={() => void handlePlaceSearch()}
                      className="px-2.5 py-1.5 rounded bg-white/10 hover:bg-white/15 border border-white/20 text-white flex items-center gap-1"
                    >
                      <Search className="w-3.5 h-3.5 text-[#00E5FF]" />
                    </button>
                  </div>

                  {placeSuggestions.length > 0 && (
                    <div className="rounded border border-white/15 bg-[#0A1322] divide-y divide-white/10 max-h-32 overflow-y-auto">
                      {placeSuggestions.map((item, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => {
                            setCustomCenter({ lat: item.lat, lng: item.lng });
                            setPropName(item.name);
                            setPlaceSuggestions([]);
                            onLocate?.(item.lat, item.lng, 15);
                          }}
                          className="w-full text-left px-2.5 py-1.5 hover:bg-white/10 text-[11px] text-slate-200"
                        >
                          <div className="font-semibold text-white">{item.name}</div>
                          {item.context && <div className="text-[10px] text-slate-400">{item.context}</div>}
                        </button>
                      ))}
                    </div>
                  )}

                  <input
                    value={propName}
                    onChange={(e) => setPropName(e.target.value)}
                    placeholder={drawnName || 'Name this area (e.g. Devanahalli Plot)'}
                    className="w-full px-2.5 py-1.5 rounded bg-black/70 border border-white/20 text-white text-xs"
                  />

                  <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                    {onStartDrawPolygon && (
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onStartDrawPolygon();
                        }}
                        className="py-1.5 px-2 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 flex items-center justify-center gap-1"
                      >
                        <Layers className="w-3.5 h-3.5 text-[#00E5FF]" />
                        Draw on Map
                      </button>
                    )}
                    <label className="py-1.5 px-2 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-200 cursor-pointer flex items-center justify-center gap-1">
                      <FileUp className="w-3.5 h-3.5 text-[#00E5FF]" />
                      <span>{pendingGeoJson ? pendingGeoJson.filename.slice(0, 14) : 'Upload GeoJSON'}</span>
                      <input type="file" accept=".geojson,.json" className="hidden" onChange={handleSelectInitialGeoJson} />
                    </label>
                  </div>

                  <div className="text-[10.5px] text-slate-400">
                    Active boundary:{' '}
                    {pendingGeoJson
                      ? `GeoJSON file (${pendingGeoJson.filename})`
                      : drawnCoords && drawnCoords.length >= 3
                        ? `Drawn polygon (${drawnCoords.length} pts)`
                        : customCenter
                          ? `500m parcel @ ${customCenter.lat.toFixed(4)}, ${customCenter.lng.toFixed(4)}`
                          : `Current map area around ${activeCenter.lat.toFixed(4)}, ${activeCenter.lng.toFixed(4)}`}
                  </div>

                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCreateProperty()}
                    className="w-full py-2 px-3 rounded-lg bg-[#00E5FF]/20 hover:bg-[#00E5FF]/30 border border-[#00E5FF]/50 text-[#00E5FF] font-bold text-xs"
                  >
                    Save Location as Land Area
                  </button>

                  <button
                    type="button"
                    onClick={() => setShowAdvancedCreate((v) => !v)}
                    className="w-full text-[10.5px] text-slate-400 hover:text-slate-200 flex items-center justify-between pt-1 border-t border-white/10"
                  >
                    <span>Quick validation presets (advanced)</span>
                    {showAdvancedCreate ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </button>
                  {showAdvancedCreate && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleCreateProperty(
                            buildSquareBboxFromAreaM2(activeCenter.lat, activeCenter.lng, 9.2903),
                            '100 sq ft Micro-Plot Gate Test',
                          )
                        }
                        className="flex-1 py-1 px-1.5 rounded bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-200 text-[10px]"
                      >
                        + 100 sq ft Test
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void handleCreateProperty(
                            buildSquareBboxFromAreaM2(activeCenter.lat, activeCenter.lng, 20234),
                            '5-Acre Parcel Benchmark',
                          )
                        }
                        className="flex-1 py-1 px-1.5 rounded bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-200 text-[10px]"
                      >
                        + 5-Acre Parcel
                      </button>
                    </div>
                  )}
                </div>

                {/* Saved Areas */}
                <div className="p-3.5 rounded-lg bg-black/50 border border-white/10 space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-300 font-bold">
                    <span>Saved Land Areas ({properties.length})</span>
                    {archivedProperties.length > 0 && (
                      <span className="text-[10px] font-normal text-slate-500">{archivedProperties.length} archived</span>
                    )}
                  </div>
                  <div className="space-y-1.5 max-h-60 overflow-y-auto pr-1">
                    {properties.length === 0 ? (
                      <p className="text-[11px] text-slate-500">Save a location above to begin satellite monitoring.</p>
                    ) : (
                      properties.map((p) => (
                        <button
                          key={p.propertyId}
                          type="button"
                          onClick={() => setSelectedPropertyId(p.propertyId)}
                          className={`w-full text-left p-2.5 rounded-lg border transition-all ${
                            selectedPropertyId === p.propertyId
                              ? 'bg-[#00E5FF]/15 border-[#00E5FF]/60 text-white'
                              : 'bg-white/[0.02] border-white/10 text-slate-300 hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-semibold text-xs truncate">{p.name}</span>
                            <span className={`px-1.5 py-0.5 rounded border text-[9.5px] font-medium ${suitabilityBadgeStyle(p.latestSuitability)}`}>
                              {plainSuitabilityLabel(p.latestSuitability)}
                            </span>
                          </div>
                          <div className="text-[10.5px] text-slate-400 mt-0.5 flex items-center justify-between">
                            <span>{p.metrics.areaKm2.toFixed(3)} km² • {p.metrics.areaAcres} acres</span>
                            <span>{p.monitoringConfig.preferredSensor}</span>
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* Right Column: Steps 2, 3, 4, 5 */}
              <div className="lg:col-span-8 space-y-3">
                {!selectedProperty ? (
                  <div className="p-8 rounded-lg border border-white/10 bg-black/40 text-center text-slate-400 text-xs">
                    Select or save a land area on the left to choose dates, preview satellite images, and run monitoring analysis.
                  </div>
                ) : (
                  <>
                    {/* Selected Land Header */}
                    <div className="p-3.5 rounded-lg bg-black/50 border border-[#00E5FF]/25 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-bold text-white">{selectedProperty.name}</h3>
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${suitabilityBadgeStyle(selectedProperty.latestSuitability)}`}>
                              {plainSuitabilityLabel(selectedProperty.latestSuitability)}
                            </span>
                          </div>
                          <p className="text-[11px] text-slate-400 mt-0.5">
                            Size: <strong className="text-white">{selectedProperty.metrics.areaAcres} acres</strong> ({selectedProperty.metrics.areaM2.toLocaleString()} m² / {selectedProperty.metrics.areaSqFt.toLocaleString()} sq ft) • Center: {selectedProperty.metrics.center[0].toFixed(4)}, {selectedProperty.metrics.center[1].toFixed(4)}
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/20 text-slate-200 text-[11px] cursor-pointer flex items-center gap-1">
                            <FileUp className="w-3.5 h-3.5 text-[#00E5FF]" />
                            <span>Update GeoJSON</span>
                            <input type="file" accept=".geojson,.json" className="hidden" onChange={handleUploadGeoJsonToExisting} />
                          </label>
                          {onLocate && (
                            <button
                              type="button"
                              onClick={() => {
                                onLocate(selectedProperty.metrics.center[0], selectedProperty.metrics.center[1], 16);
                                onClose();
                              }}
                              className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/20 text-slate-200 text-[11px] flex items-center gap-1"
                            >
                              <MapPin className="w-3.5 h-3.5 text-cyan-300" />
                              View on Map
                            </button>
                          )}
                          {!selectedProperty.archived && (
                            confirmArchiveId === selectedProperty.propertyId ? (
                              <div className="flex items-center gap-1 bg-rose-950/70 border border-rose-500/40 rounded px-2 py-0.5">
                                <span className="text-[10px] text-rose-200">Archive?</span>
                                <button
                                  type="button"
                                  onClick={() => void handleArchiveProperty(selectedProperty.propertyId)}
                                  className="text-[10px] font-bold text-rose-300 underline"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmArchiveId(null)}
                                  className="text-[10px] text-slate-400"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmArchiveId(selectedProperty.propertyId)}
                                className="px-2.5 py-1 rounded bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-rose-300 text-[11px] flex items-center gap-1"
                              >
                                <Archive className="w-3.5 h-3.5" />
                                Archive
                              </button>
                            )
                          )}
                        </div>
                      </div>
                      <p className="text-[10px] text-slate-500">{selectedProperty.ownershipDisclaimer}</p>
                    </div>

                    {/* Step 2 & Step 3: Dates, Satellite Source & What to Monitor */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {/* Step 2 */}
                      <div className="p-3.5 rounded-lg bg-black/50 border border-white/10 space-y-2.5">
                        <div className="text-xs font-bold text-[#00E5FF] flex items-center gap-1.5">
                          <Calendar className="w-4 h-4" />
                          <span>2. Select Images (Before &amp; After)</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {[
                            { label: 'Last 12 Months', b: '2025-01-15', a: '2026-01-15' },
                            { label: '6-Month Pair', b: '2025-08-01', a: '2026-02-01' },
                            { label: 'Devanahalli Demo (8 yr)', b: '2018-01-14', a: '2026-01-17' },
                          ].map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => {
                                setBeforeDate(preset.b);
                                setAfterDate(preset.a);
                                setScenePreview(null);
                              }}
                              className="px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-[10px] text-cyan-200"
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[10.5px] text-slate-400 mb-1">Before Date</label>
                            <input
                              type="date"
                              value={beforeDate}
                              onChange={(e) => { setBeforeDate(e.target.value); setScenePreview(null); }}
                              className="w-full px-2 py-1 rounded bg-black/70 border border-white/20 text-white text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[10.5px] text-slate-400 mb-1">After Date</label>
                            <input
                              type="date"
                              value={afterDate}
                              onChange={(e) => { setAfterDate(e.target.value); setScenePreview(null); }}
                              className="w-full px-2 py-1 rounded bg-black/70 border border-white/20 text-white text-xs"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="block text-[10.5px] text-slate-400 mb-1">Satellite Source</label>
                            <select
                              value={propSensor}
                              onChange={(e) => {
                                const next = e.target.value as typeof propSensor;
                                setPropSensor(next);
                                setScenePreview(null);
                                if (next === 'Sentinel-1' && propChangeType === 'vegetation_shift') {
                                  setPropChangeType('general_land_cover');
                                }
                              }}
                              className="w-full px-2 py-1 rounded bg-black/70 border border-white/20 text-white text-[11px]"
                            >
                              <option value="Sentinel-2">Sentinel-2 Optical (10m)</option>
                              <option value="Sentinel-1">Sentinel-1 Radar SAR (10m)</option>
                              <option value="Commercial-VHR">Commercial VHR Policy (0.5m)</option>
                            </select>
                          </div>
                          <div>
                            <div className="flex justify-between text-[10.5px] text-slate-400 mb-1">
                              <span>Max Cloud</span>
                              <span className="text-[#00E5FF] font-semibold">{propSensor === 'Sentinel-1' ? 'N/A (Radar)' : `${maxCloudCoverPct}%`}</span>
                            </div>
                            <input
                              type="range"
                              min={5}
                              max={80}
                              step={5}
                              disabled={propSensor === 'Sentinel-1'}
                              value={maxCloudCoverPct}
                              onChange={(e) => setMaxCloudCoverPct(parseInt(e.target.value, 10))}
                              className="w-full accent-[#00E5FF] mt-1.5"
                            />
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1">
                          <button
                            type="button"
                            disabled={previewingScenes}
                            onClick={() => void handlePreviewScenes()}
                            className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 border border-white/20 text-slate-200 text-[11px] flex items-center gap-1.5"
                          >
                            <Eye className="w-3.5 h-3.5 text-[#00E5FF]" />
                            {previewingScenes ? 'Checking images...' : 'Check Image Availability'}
                          </button>
                          {scenePreview && (
                            <span
                              className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${
                                scenePreview.status === 'AVAILABLE'
                                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                                  : scenePreview.status === 'PARTIAL' || scenePreview.status === 'CLOUD_AFFECTED'
                                    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                                    : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                              }`}
                            >
                              {scenePreview.label}
                            </span>
                          )}
                        </div>
                        {scenePreview && (
                          <div className="p-2 rounded bg-white/[0.03] border border-white/10 text-[10.5px] text-slate-300 space-y-1.5">
                            <div>
                              {scenePreview.detail}
                              {scenePreview.beforeCloud != null && ` (Before cloud: ${scenePreview.beforeCloud.toFixed(0)}%, After cloud: ${(scenePreview.afterCloud ?? 0).toFixed(0)}%)`}
                            </div>
                            {(scenePreview.beforeThumb || scenePreview.afterThumb) && (
                              <div className="grid grid-cols-2 gap-1.5 pt-1">
                                <div className="p-1 rounded bg-black/50 border border-white/10">
                                  <div className="text-[9.5px] text-cyan-300 truncate">
                                    Before • {scenePreview.beforeDateActual || beforeDate}
                                  </div>
                                  {scenePreview.beforeThumb && (
                                    <img src={scenePreview.beforeThumb} alt="Before date preview" className="w-full h-14 object-cover rounded mt-0.5 bg-black" />
                                  )}
                                </div>
                                <div className="p-1 rounded bg-black/50 border border-white/10">
                                  <div className="text-[9.5px] text-[#00E5FF] truncate">
                                    After • {scenePreview.afterDateActual || afterDate}
                                  </div>
                                  {scenePreview.afterThumb && (
                                    <img src={scenePreview.afterThumb} alt="After date preview" className="w-full h-14 object-cover rounded mt-0.5 bg-black" />
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Step 3 */}
                      <div className="p-3.5 rounded-lg bg-black/50 border border-white/10 space-y-2">
                        <div className="text-xs font-bold text-[#00E5FF] flex items-center gap-1.5">
                          <SlidersHorizontal className="w-4 h-4" />
                          <span>3. What Do You Want to Monitor?</span>
                        </div>
                        <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                          {effectiveCategories.map((cat) => (
                            <button
                              key={cat.uiKey}
                              type="button"
                              onClick={() => {
                                setSelectedGoalUiKey(cat.uiKey);
                                setPropChangeType(cat.id);
                              }}
                              className={`w-full text-left p-2 rounded border transition-all ${
                                selectedGoalUiKey === cat.uiKey
                                  ? 'bg-[#00E5FF]/15 border-[#00E5FF]/60 text-white'
                                  : 'bg-white/[0.02] border-white/10 text-slate-300 hover:border-white/25'
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-semibold text-[11px]">{cat.title}</span>
                                <span className="text-[9.5px] text-cyan-300 shrink-0">{cat.methodTag.split(' / ')[0]}</span>
                              </div>
                              <p className="text-[10px] text-slate-400 mt-0.5">{cat.description}</p>
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>

                    {/* Step 4: Review Before Analysis */}
                    {!selectedProperty.archived && (
                      <div className="p-3.5 rounded-lg bg-black/60 border border-[#00E5FF]/30 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-bold text-white text-xs">4. Review Before Analysis</div>
                          <span className="text-[10px] text-slate-400">
                            Typical runtime: ~25–60s when fetching new satellite imagery
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px]">
                          <div className="p-2 rounded bg-white/[0.03] border border-white/10">
                            <div className="text-slate-400">Selected Area</div>
                            <div className="text-white font-semibold truncate">{selectedProperty.name} ({selectedProperty.metrics.areaKm2.toFixed(2)} km²)</div>
                          </div>
                          <div className="p-2 rounded bg-white/[0.03] border border-white/10">
                            <div className="text-slate-400">Date Pair</div>
                            <div className="text-white font-semibold">{beforeDate} → {afterDate}</div>
                          </div>
                          <div className="p-2 rounded bg-white/[0.03] border border-white/10">
                            <div className="text-slate-400">Monitoring Goal</div>
                            <div className="text-white font-semibold truncate">
                              {MONITORING_CATEGORIES.find((c) => c.uiKey === selectedGoalUiKey)?.title || 'General monitoring'}
                            </div>
                          </div>
                          <div className="p-2 rounded bg-white/[0.03] border border-white/10">
                            <div className="text-slate-400">Image Check</div>
                            <div className="text-cyan-300 font-semibold">
                              {scenePreview ? scenePreview.label : `${propSensor} (${plainSuitabilityLabel(selectedProperty.latestSuitability)})`}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-[11px] text-slate-300">
                            {activeJob ? (
                              <span className="text-cyan-300 flex items-center gap-1.5">
                                <RefreshCw className="w-3 h-3 animate-spin" />
                                Running background alignment &amp; change check ({activeJob.status})...
                              </span>
                            ) : (
                              <span>Press Start Analysis to align images, calculate area changes, and check confidence.</span>
                            )}
                          </div>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRunLandAnalysis()}
                            className="px-4 py-2 rounded-lg bg-[#00E5FF] hover:bg-cyan-300 text-black font-bold text-xs flex items-center gap-2 shadow-[0_0_20px_rgba(0,229,255,0.25)] disabled:opacity-50"
                          >
                            {busy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
                            <span>{busy ? 'Starting...' : 'Start Analysis'}</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Step 5: View Understandable Results */}
                    {latestObs && (
                      <div className="p-4 rounded-lg bg-black/50 border border-white/15 space-y-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="text-[10.5px] uppercase tracking-wider text-slate-400 font-semibold">
                              5. Observation Results
                            </div>
                            <h4 className="text-sm font-bold text-white flex flex-wrap items-center gap-2 mt-0.5">
                              <span>{plainLifecycleHeading(latestObs)}</span>
                              <span
                                className={`px-2 py-0.5 rounded border text-[10px] font-bold ${simpleResultTier(latestObs).style}`}
                                title={simpleResultTier(latestObs).hint}
                              >
                                {simpleResultTier(latestObs).tier}
                              </span>
                              {latestObs.lifecycleStatus !== simpleResultTier(latestObs).tier && (
                                <span className={`px-2 py-0.5 rounded border text-[10px] ${lifecycleBadgeStyle(latestObs.lifecycleStatus)}`}>
                                  {latestObs.lifecycleStatus}
                                </span>
                              )}
                            </h4>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled={downloadingPdf}
                              onClick={() => void handleDownloadPdfDossier(latestObs)}
                              className="px-2.5 py-1.5 rounded bg-[#00E5FF]/15 hover:bg-[#00E5FF]/25 border border-[#00E5FF]/40 text-[#00E5FF] text-[11px] font-semibold flex items-center gap-1.5"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span>{downloadingPdf ? 'Generating PDF...' : 'Download PDF Report'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDownloadJsonDossier(latestObs)}
                              className="px-2.5 py-1.5 rounded bg-white/5 hover:bg-white/10 border border-white/20 text-slate-200 text-[11px] flex items-center gap-1"
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>Audit JSON</span>
                            </button>
                          </div>
                        </div>

                        {/* Plain-English 6-Question Explanation Card */}
                        <div className="p-3 rounded-lg bg-white/[0.03] border border-white/10 text-xs text-slate-200 space-y-2">
                          <div className="font-semibold text-white">
                            What changed? {latestObs.plainSummary || latestObs.lifecycleDescription}
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[10.5px] text-slate-300 pt-1">
                            <div><strong className="text-cyan-300">Where:</strong> {selectedProperty.name} ({selectedProperty.metrics.center[0].toFixed(4)}, {selectedProperty.metrics.center[1].toFixed(4)})</div>
                            <div><strong className="text-cyan-300">How reliable:</strong> {simpleResultTier(latestObs).tier} — {simpleResultTier(latestObs).hint}</div>
                            <div><strong className="text-cyan-300">Supporting evidence:</strong> {latestObs.sensor} ({latestObs.beforeSceneId || '—'} → {latestObs.sceneId || '—'})</div>
                          </div>
                          {latestObs.changeBreakdown?.findings && latestObs.changeBreakdown.findings.length > 0 && (
                            <ul className="list-disc pl-4 text-[11px] text-slate-300 space-y-0.5 pt-1 border-t border-white/10">
                              {latestObs.changeBreakdown.findings.slice(0, 4).map((f, i) => (
                                <li key={i}>{f}</li>
                              ))}
                            </ul>
                          )}
                        </div>

                        {/* Key Human-Readable Metrics */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[11px]">
                          <div className="p-2.5 rounded bg-white/[0.03] border border-white/10">
                            <div className="text-slate-400">Area Affected</div>
                            <div className="text-white font-bold text-sm mt-0.5">
                              {latestObs.changeSummary?.changedPct != null
                                ? `${latestObs.changeSummary.changedPct.toFixed(1)}% (${(latestObs.changeSummary.changedAreaM2 ?? 0).toLocaleString()} m²)`
                                : 'Not measured'}
                            </div>
                          </div>
                          <div className="p-2.5 rounded bg-white/[0.03] border border-white/10" title="Model confidence is NOT ground-truth accuracy; new/unseen regions may shift model calibration.">
                            <div className="text-slate-400">Reliability Score (Not Accuracy)</div>
                            <div className="text-white font-bold text-sm mt-0.5">
                              {latestObs.confidence !== null
                                ? `${(latestObs.confidence * 100).toFixed(0)}% (±${((latestObs.uncertainty ?? 0) * 100).toFixed(0)}%)`
                                : 'Unavailable'}
                            </div>
                          </div>
                          <div className="p-2.5 rounded bg-white/[0.03] border border-white/10">
                            <div className="text-slate-400">Satellite Dates &amp; Source</div>
                            <div className="text-white font-semibold mt-0.5">
                              {latestObs.previousAcquisitionDate?.slice(0, 10) || '—'} → {latestObs.acquisitionDate?.slice(0, 10) || '—'}
                            </div>
                            <div className="text-[10px] text-slate-400">{latestObs.sensor} ({latestObs.gsdMeters ?? '—'}m pixel)</div>
                          </div>
                          <div className="p-2.5 rounded bg-white/[0.03] border border-white/10" title="Image Alignment (co-registration) checks how cleanly pixels match across both dates.">
                            <div className="text-slate-400">Image Alignment &amp; Coverage</div>
                            <div className="text-white font-bold mt-0.5">
                              {latestObs.qualityIndicators.aoiCoveragePct}% overlap • {plainAlignmentLabel(latestObs.coRegistrationStatus)}
                            </div>
                            <div className="text-[10px] text-slate-400">
                              Image readiness score: {latestObs.qualityIndicators.heuristicInputQualityScore ?? '—'}%
                            </div>
                          </div>
                        </div>

                        {/* Visual Swipe / Side-by-Side / Change Heatmap Viewer */}
                        {(displayedBeforeImg || displayedAfterImg) && (
                          <div className="p-3 rounded-lg bg-black/60 border border-white/10 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                {(['swipe', 'side-by-side', 'heatmap'] as const).map((m) => (
                                  <button
                                    key={m}
                                    type="button"
                                    disabled={m === 'heatmap' && !latestObs.heatmapUrl}
                                    onClick={() => setViewMode(m)}
                                    className={`px-2.5 py-1 rounded text-[11px] font-semibold border transition-all disabled:opacity-40 ${
                                      viewMode === m
                                        ? 'bg-[#00E5FF]/20 border-[#00E5FF] text-[#00E5FF]'
                                        : 'bg-white/5 border-white/15 text-slate-300 hover:text-white'
                                    }`}
                                  >
                                    {m === 'swipe' ? 'Swipe Compare' : m === 'side-by-side' ? 'Side by Side' : 'Change Overlay'}
                                  </button>
                                ))}
                              </div>
                              {viewMode === 'swipe' && (
                                <div className="flex items-center gap-2 text-[10.5px] text-slate-300">
                                  <span>Before / After Slider</span>
                                  <input
                                    type="range"
                                    min={0}
                                    max={100}
                                    value={swipePos}
                                    onChange={(e) => setSwipePos(parseInt(e.target.value, 10))}
                                    className="w-28 accent-[#00E5FF]"
                                  />
                                </div>
                              )}
                              {viewMode === 'heatmap' && latestObs.heatmapUrl && (
                                <div className="flex items-center gap-2 text-[10.5px] text-slate-300">
                                  <span>Overlay Opacity ({heatmapOpacity}%)</span>
                                  <input
                                    type="range"
                                    min={10}
                                    max={100}
                                    value={heatmapOpacity}
                                    onChange={(e) => setHeatmapOpacity(parseInt(e.target.value, 10))}
                                    className="w-24 accent-[#00E5FF]"
                                  />
                                </div>
                              )}
                            </div>

                            {viewMode === 'swipe' && displayedBeforeImg && displayedAfterImg ? (
                              <div className="relative w-full h-64 rounded overflow-hidden border border-white/15 bg-black">
                                <img
                                  key={`lw-after-${displayedAfterImg}`}
                                  src={displayedAfterImg}
                                  alt="After satellite pass"
                                  className="absolute inset-0 w-full h-full object-contain"
                                />
                                <div
                                  className="absolute inset-0 w-full h-full overflow-hidden"
                                  style={{ clipPath: `inset(0 ${100 - swipePos}% 0 0)` }}
                                >
                                  <img
                                    key={`lw-before-${displayedBeforeImg}`}
                                    src={displayedBeforeImg}
                                    alt="Before satellite pass"
                                    className="w-full h-full object-contain"
                                  />
                                </div>
                                <div className="absolute top-0 bottom-0 border-r-2 border-[#00E5FF] pointer-events-none" style={{ left: `${swipePos}%` }} />
                                <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/80 text-cyan-300 text-[10px] font-semibold">
                                  BEFORE ({latestObs.previousAcquisitionDate?.slice(0, 10) || '—'})
                                </div>
                                <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-black/80 text-[#00E5FF] text-[10px] font-semibold">
                                  AFTER ({latestObs.acquisitionDate?.slice(0, 10) || '—'})
                                </div>
                              </div>
                            ) : viewMode === 'heatmap' && latestObs.heatmapUrl ? (
                              <div className="space-y-2">
                                <div className="relative w-full h-64 rounded overflow-hidden border border-white/15 bg-black">
                                  {displayedAfterImg && (
                                    <img
                                      src={displayedAfterImg}
                                      alt="Base after scene"
                                      className="absolute inset-0 w-full h-full object-contain"
                                    />
                                  )}
                                  <img
                                    key={`lw-heat-${latestObs.heatmapUrl}`}
                                    src={latestObs.heatmapUrl}
                                    alt="Detected change overlay"
                                    style={{ opacity: heatmapOpacity / 100 }}
                                    className="relative w-full h-full object-contain"
                                  />
                                </div>
                                <div className="flex flex-wrap gap-3 text-[10.5px] text-slate-300">
                                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-red-500 inline-block" /> Vegetation decrease</span>
                                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-green-500 inline-block" /> Vegetation increase</span>
                                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-cyan-500 inline-block" /> Water / moisture shift</span>
                                  <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-amber-500 inline-block" /> Brightness / ground disturbance</span>
                                </div>
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                <div className="p-2 rounded bg-black/70 border border-white/10 space-y-1">
                                  <div className="text-[10.5px] text-cyan-300 font-semibold">
                                    BEFORE: {latestObs.previousAcquisitionDate?.slice(0, 10) || 'Baseline unavailable'}
                                  </div>
                                  {displayedBeforeImg ? (
                                    <img src={displayedBeforeImg} alt="Before observation" className="w-full h-44 object-contain rounded bg-black" />
                                  ) : (
                                    <div className="h-44 flex items-center justify-center text-slate-500 text-[11px]">No prior baseline image.</div>
                                  )}
                                </div>
                                <div className="p-2 rounded bg-black/70 border border-white/10 space-y-1">
                                  <div className="text-[10.5px] text-[#00E5FF] font-semibold">
                                    AFTER: {latestObs.acquisitionDate?.slice(0, 10) || 'Pending'}
                                  </div>
                                  {displayedAfterImg ? (
                                    <img src={displayedAfterImg} alt="After observation" className="w-full h-44 object-contain rounded bg-black" />
                                  ) : (
                                    <div className="h-44 flex items-center justify-center text-slate-500 text-[11px]">No image produced.</div>
                                  )}
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                        {/* Evidence Confidence & Reliability Scorecard (Separated Pillars — never single merged %) */}
                        {selectedProperty && (() => {
                          const ev = buildGlobalEvidenceAssessment(selectedProperty, latestObs);
                          return (
                            <div className="p-2.5 rounded bg-slate-900/60 border border-white/10 space-y-2 text-[10.5px]">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold text-slate-200 uppercase tracking-wider text-[10px]">
                                  Evidence Confidence &amp; Reliability Assessment
                                </span>
                                <span
                                  className={`px-2 py-0.5 rounded font-semibold text-[10px] border ${
                                    ev.decisionState === 'CONFIRMED'
                                      ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                                      : ev.decisionState === 'PRELIMINARY'
                                        ? 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40'
                                        : 'bg-amber-500/20 text-amber-200 border-amber-500/40'
                                  }`}
                                >
                                  {ev.decisionState}
                                </span>
                              </div>
                              {!ev.validatedCoverage.inValidatedScope && (
                                <div className="px-2 py-1.5 rounded bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[10px] leading-snug">
                                  <strong>Coverage notice:</strong> {ev.validatedCoverage.notice}
                                </div>
                              )}
                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 text-[10px]">
                                {(
                                  [
                                    ['Image quality', ev.scorecard.imageQuality],
                                    ['Image alignment', ev.scorecard.imageAlignment],
                                    ['Temporal check', ev.scorecard.temporalConsistency === 'SEASONAL_OR_SINGLE_PAIR' ? 'Single Pair (Needs Multi-Date)' : ev.scorecard.temporalConsistency.replace(/_/g, ' ')],
                                    ['Reference validation', ev.scorecard.independentValidation.replace(/_/g, ' ')],
                                    ['Geographic suitability', ev.scorecard.modelGeographicSuitability === 'OUT_OF_DOMAIN_HIGH_UNCERTAINTY' ? 'Out of Domain (Uncertain)' : ev.scorecard.modelGeographicSuitability.replace(/_/g, ' ')],
                                  ] as const
                                ).map(([label, val]) => (
                                  <div key={label} className="min-w-0 px-2 py-1 rounded bg-black/40 border border-white/5">
                                    <div className="text-slate-400 truncate">{label}</div>
                                    <div className="text-slate-200 font-semibold break-words leading-tight mt-0.5">{val}</div>
                                  </div>
                                ))}
                              </div>
                              <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 pt-0.5">
                                <span>
                                  Zone: {ev.globalRegionZone.latitudeBand} • {ev.globalRegionZone.recommendedUtmZone} • Equal-Area: {ev.globalRegionZone.geodesicAreaKm2} km²
                                </span>
                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="text-slate-400 mr-1">Reviewer feedback:</span>
                                  {(
                                    [
                                      ['correct_detection', 'Confirm'],
                                      ['false_positive', 'False positive'],
                                      ['missed_change', 'Missed change'],
                                      ['uncertain', 'Uncertain'],
                                    ] as const
                                  ).map(([v, label]) => (
                                    <button
                                      key={v}
                                      type="button"
                                      onClick={() => handleSubmitReviewerFeedback(latestObs, v)}
                                      className="px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 border border-white/10 text-slate-200 text-[10px]"
                                    >
                                      {label}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>
                          );
                        })()}

                        {/* Limitations Banner (Always Visible & Honest) */}
                        <div className="p-2.5 rounded bg-amber-950/25 border border-amber-500/25 text-[10.5px] text-amber-200 flex items-start gap-2">
                          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <strong>Important limitations:</strong>{' '}
                            {latestObs.changeBreakdown?.limitations || latestObs.suitabilityDetails.limitations[0]} Preliminary analytical observation — human review required before taking decisions.
                          </div>
                        </div>

                        {/* Collapsible Advanced Technical Details */}
                        <button
                          type="button"
                          onClick={() => setShowTechDetails((v) => !v)}
                          className="w-full px-3 py-1.5 rounded bg-white/[0.03] hover:bg-white/[0.06] border border-white/10 text-slate-300 text-[11px] flex items-center justify-between"
                        >
                          <span>Advanced Details (Alignment RMSE, Spark Local Pipeline &amp; History ({observations.length}))</span>
                          {showTechDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>

                        {showTechDetails && (
                          <div className="p-3 rounded bg-black/70 border border-white/10 space-y-2 text-[10.5px] font-mono text-slate-300">
                            <div>
                              <strong>Observation:</strong> {latestObs.observationId} • <strong>Alignment:</strong> {latestObs.coRegistrationStatus} ({latestObs.qualityIndicators.rmsePixels ?? '—'} px RMSE) • <strong>Region note:</strong> Model performance may change in new/unseen regions.
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-slate-400">PySpark 3.5.5 Local Lake Sync (not distributed cluster):</span>
                              {(['Waiting', 'Submitted', 'Processing', 'Completed', 'Failed'] as const).map((st) => {
                                const active =
                                  (st === 'Submitted' && latestObs.sparkStatus === 'SUBMITTED') ||
                                  (st === 'Failed' && latestObs.sparkStatus === 'FAILED') ||
                                  (st === 'Waiting' && (!latestObs.sparkStatus || latestObs.sparkStatus === 'SKIPPED'));
                                return (
                                  <span
                                    key={st}
                                    className={`px-1.5 py-0.5 rounded border text-[9.5px] ${
                                      active
                                        ? st === 'Failed'
                                          ? 'bg-rose-500/20 border-rose-500/40 text-rose-300'
                                          : 'bg-cyan-500/20 border-cyan-500/40 text-cyan-200'
                                        : 'bg-white/[0.02] border-white/10 text-slate-500'
                                    }`}
                                  >
                                    {st}
                                  </span>
                                );
                              })}
                              <span className="text-[9.5px] text-slate-500">({latestObs.sparkJobId || 'none'} — Submitted ≠ Completed)</span>
                            </div>
                            {latestObs.sparkError && (
                              <div className="text-amber-300">Spark note: {latestObs.sparkError}</div>
                            )}
                            <div>
                              <strong>Pipeline / Model:</strong> {latestObs.modelProvenance.modelName} ({latestObs.modelProvenance.modelVersion}) • Bands: [{latestObs.modelProvenance.inputBands.join(', ')}]
                            </div>
                            <div className="space-y-1 pt-1 border-t border-white/10 max-h-36 overflow-y-auto">
                              {observations.map((o) => (
                                <div key={o.observationId} className="flex items-center justify-between text-[10px]">
                                  <span>{o.acquisitionDate?.slice(0, 10) || 'No date'} — {simpleResultTier(o).tier} ({o.lifecycleStatus})</span>
                                  <span className="text-slate-500">{o.sceneId || '—'}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
            </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
