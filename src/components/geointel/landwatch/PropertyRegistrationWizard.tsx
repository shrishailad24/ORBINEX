'use client';

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  FileText,
  FileUp,
  Layers,
  MapPin,
  Redo2,
  ShieldCheck,
  Undo2,
} from 'lucide-react';
import {
  buildSquareParcelFromAreaM2,
  validateAndComputePropertyBoundary,
  validateUploadedBoundaryFile,
} from '@/lib/landwatch/geometry';
import {
  LANDWATCH_BOUNDARY_DISCLAIMER,
  LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER,
  type AreaUnit,
  type DocumentCategory,
  type IntendedChangeType,
  type LandWatchProperty,
  type MonitoringCadence,
  type MonitoringFocusCategory,
  type PropertyType,
} from '@/lib/landwatch/types';

interface PropertyRegistrationWizardProps {
  activeCenter: { lat: number; lng: number };
  drawnCoords?: number[][] | null;
  drawnName?: string;
  customerEmail: string;
  onLocate?: (lat: number, lng: number, zoom?: number) => void;
  onStartDrawPolygon?: () => void;
  onRegistered: (property: LandWatchProperty) => Promise<void> | void;
  onCancel: () => void;
}

const FOCUS_OPTIONS: Array<{ id: MonitoringFocusCategory; label: string; intended: IntendedChangeType }> = [
  { id: 'possible_encroachment', label: 'Possible boundary encroachment', intended: 'structural_boundary' },
  { id: 'new_construction', label: 'New construction & rooftops', intended: 'structural_boundary' },
  { id: 'boundary_disturbance', label: 'Boundary / perimeter disturbance', intended: 'structural_boundary' },
  { id: 'land_excavation', label: 'Land excavation / grading', intended: 'earthwork_clearing' },
  { id: 'vegetation_removal', label: 'Tree / vegetation removal', intended: 'vegetation_shift' },
  { id: 'dumping_disturbance', label: 'Dumping or surface disturbance', intended: 'earthwork_clearing' },
  { id: 'other_physical_change', label: 'Other general physical land changes', intended: 'general_land_cover' },
];

export function PropertyRegistrationWizard({
  activeCenter,
  drawnCoords,
  drawnName,
  customerEmail,
  onLocate,
  onStartDrawPolygon,
  onRegistered,
  onCancel,
}: PropertyRegistrationWizardProps) {
  const [step, setStep] = useState<number>(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Step 1: Property info
  const [name, setName] = useState(drawnName ? `${drawnName}` : '');
  const [propertyType, setPropertyType] = useState<PropertyType>('residential_plot');
  const [country, setCountry] = useState('India');
  const [stateName, setStateName] = useState('');
  const [district, setDistrict] = useState('');
  const [cityVillage, setCityVillage] = useState('');
  const [address, setAddress] = useState('');
  const [surveyNumber, setSurveyNumber] = useState('');
  const [declaredArea, setDeclaredArea] = useState('');
  const [declaredAreaUnit, setDeclaredAreaUnit] = useState<AreaUnit>('sqft');

  // Step 2 & 3: Boundary selection with Undo / Redo vertex editor
  const initialRing = useMemo(() => {
    if (drawnCoords && drawnCoords.length >= 3) return drawnCoords.map((p) => [p[0], p[1]]);
    const sq = buildSquareParcelFromAreaM2(activeCenter.lat || 13.02, activeCenter.lng || 77.64, 5000);
    return sq.coordinates[0];
  }, [activeCenter.lat, activeCenter.lng, drawnCoords]);

  const [ringHistory, setRingHistory] = useState<number[][][]>([initialRing]);
  const [historyIdx, setHistoryIdx] = useState<number>(0);
  const [provenance, setProvenance] = useState<LandWatchProperty['boundaryProvenance']>(
    drawnCoords && drawnCoords.length >= 3 ? 'drawn_polygon' : 'drawn_rectangle',
  );
  const [uploadedFile, setUploadedFile] = useState<{
    filename: string;
    rawText?: string;
    kmzBase64?: string;
  } | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<Array<{ name: string; context?: string; lat: number; lng: number }>>([]);
  const [searching, setSearching] = useState(false);
  const [manualLat, setManualLat] = useState(String((activeCenter.lat || 13.02).toFixed(5)));
  const [manualLng, setManualLng] = useState(String((activeCenter.lng || 77.64).toFixed(5)));

  const currentRing = ringHistory[historyIdx] || initialRing;

  const pushRing = (nextRing: number[][], nextProv: LandWatchProperty['boundaryProvenance']) => {
    const sliced = ringHistory.slice(0, historyIdx + 1);
    setRingHistory([...sliced, nextRing]);
    setHistoryIdx(sliced.length);
    setProvenance(nextProv);
    setUploadedFile(null);
  };

  const validation = useMemo(
    () => validateAndComputePropertyBoundary({ coordinates: currentRing, crs: 'EPSG:4326' }),
    [currentRing],
  );

  // Step 4: Optional documents queue (uploaded immediately once property is created)
  const [queuedDoc, setQueuedDoc] = useState<{ file: File; category: DocumentCategory; notes: string } | null>(null);

  // Step 5: Monitoring preferences
  const [focusList, setFocusList] = useState<MonitoringFocusCategory[]>([
    'possible_encroachment',
    'new_construction',
    'boundary_disturbance',
  ]);
  const [sensor, setSensor] = useState<'Sentinel-2' | 'Sentinel-1' | 'Commercial-VHR'>('Sentinel-2');
  const [cadence, setCadence] = useState<MonitoringCadence>('weekly');
  const [maxCloud, setMaxCloud] = useState<number>(20);
  const [minConfidence, setMinConfidence] = useState<number>(0.7);

  // Step 6: Notification preferences & consent
  const [consentGranted, setConsentGranted] = useState(false);
  const [inApp, setInApp] = useState(true);
  const [emailEnabled, setEmailEnabled] = useState(true);
  const [emailAddress, setEmailAddress] = useState(customerEmail);
  const [pushFcm, setPushFcm] = useState(false);
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [phoneE164, setPhoneE164] = useState('');
  const [whatsappEnabled, setWhatsappEnabled] = useState(false);
  const [whatsappE164, setWhatsappE164] = useState('');

  const handleGeosearch = async () => {
    const q = searchQuery.trim();
    if (!q) return;
    const coordMatch = q.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (coordMatch) {
      const lat = Number(coordMatch[1]);
      const lng = Number(coordMatch[2]);
      if (lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
        setManualLat(lat.toFixed(5));
        setManualLng(lng.toFixed(5));
        const sq = buildSquareParcelFromAreaM2(lat, lng, 5000);
        pushRing(sq.coordinates[0], 'drawn_rectangle');
        onLocate?.(lat, lng, 16);
        setSearchHits([]);
        return;
      }
    }
    setSearching(true);
    try {
      const res = await fetch(`/api/geosearch?q=${encodeURIComponent(q)}`);
      const data = await res.json();
      if (Array.isArray(data.results) && data.results.length > 0) {
        setSearchHits(data.results.slice(0, 5));
        const first = data.results[0];
        setManualLat(Number(first.lat).toFixed(5));
        setManualLng(Number(first.lng).toFixed(5));
        const sq = buildSquareParcelFromAreaM2(Number(first.lat), Number(first.lng), 5000);
        pushRing(sq.coordinates[0], 'drawn_rectangle');
        onLocate?.(Number(first.lat), Number(first.lng), 15);
      } else {
        setError(`No results for "${q}". Try entering latitude,longitude like "13.2107, 77.6762".`);
      }
    } catch {
      setError('Location search failed. Enter latitude and longitude manually.');
    } finally {
      setSearching(false);
    }
  };

  const applyPresetSquare = (areaM2: number) => {
    const lat = Number(manualLat) || activeCenter.lat || 13.02;
    const lng = Number(manualLng) || activeCenter.lng || 77.64;
    const sq = buildSquareParcelFromAreaM2(lat, lng, areaM2);
    pushRing(sq.coordinates[0], 'drawn_rectangle');
    onLocate?.(lat, lng, 16);
  };

  const handleBoundaryUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const lower = file.name.toLowerCase();
    if (lower.endsWith('.kmz')) {
      const buf = new Uint8Array(await file.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
      setUploadedFile({ filename: file.name, kmzBase64: btoa(bin) });
      setProvenance('kmz_upload');
      return;
    }
    const rawText = await file.text();
    const res = validateUploadedBoundaryFile({
      filename: file.name,
      mimeType: file.type,
      rawText,
      byteSize: file.size,
    });
    if (!res.valid || !res.geometry) {
      setError(res.errors.join(' '));
      return;
    }
    pushRing(res.geometry.coordinates[0], lower.endsWith('.kml') ? 'kml_upload' : 'geojson_upload');
    setUploadedFile({ filename: file.name, rawText });
    if (res.metrics) {
      setManualLat(String(res.metrics.center[0]));
      setManualLng(String(res.metrics.center[1]));
      onLocate?.(res.metrics.center[0], res.metrics.center[1], 16);
    }
  };

  const updateVertex = (idx: number, coordIdx: 0 | 1, valStr: string) => {
    const num = Number(valStr);
    if (!Number.isFinite(num)) return;
    const next = currentRing.map((pt, i) => {
      if (i === idx) return coordIdx === 0 ? [num, pt[1]] : [pt[0], num];
      if (idx === 0 && i === currentRing.length - 1) return coordIdx === 0 ? [num, pt[1]] : [pt[0], num];
      return [...pt];
    });
    pushRing(next, 'drawn_polygon');
  };

  const toggleFocus = (id: MonitoringFocusCategory) => {
    setFocusList((prev) => (prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]));
  };

  const handleSubmit = async () => {
    if (!name.trim() || name.trim().length < 2) {
      setError('Property name must be at least 2 characters.');
      setStep(1);
      return;
    }
    if (!uploadedFile?.kmzBase64 && (!validation.valid || !validation.geometry)) {
      setError(validation.errors.join(' ') || 'Property boundary polygon is invalid.');
      setStep(3);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const primaryIntended = FOCUS_OPTIONS.find((f) => focusList.includes(f.id))?.intended || 'structural_boundary';
      const payload: Record<string, unknown> = {
        name: name.trim(),
        propertyType,
        locationDetails: {
          country,
          state: stateName,
          district,
          cityVillage,
          address,
          surveyNumber,
          declaredArea: declaredArea ? Number(declaredArea) : null,
          declaredAreaUnit,
        },
        boundaryProvenance: provenance,
        boundaryFilename: uploadedFile?.filename,
        monitoringFocus: focusList,
        monitoringConfig: {
          enabled: true,
          preferredSensor: sensor,
          cadence,
          maxCloudCoverPct: maxCloud,
          intendedChangeType: primaryIntended,
          alertMinConfidence: minConfidence,
          emailAlertsEnabled: emailEnabled,
        },
        notificationPreferences: {
          consentGranted,
          inApp,
          email: emailEnabled,
          emailAddress: emailAddress || customerEmail,
          pushFcm: pushFcm && consentGranted,
          sms: smsEnabled && consentGranted,
          phoneE164: phoneE164 || null,
          whatsapp: whatsappEnabled && consentGranted,
          whatsappE164: whatsappE164 || null,
        },
      };

      if (uploadedFile?.kmzBase64) {
        payload.kmzBase64 = uploadedFile.kmzBase64;
      } else if (uploadedFile?.rawText) {
        payload.rawBoundaryText = uploadedFile.rawText;
      } else {
        payload.coordinates = currentRing;
      }

      const res = await fetch('/api/properties', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.errors?.join(' ') || data.error || 'Could not register property.');
      }

      const created = data.property as LandWatchProperty;

      if (queuedDoc) {
        const fd = new FormData();
        fd.append('file', queuedDoc.file);
        fd.append('category', queuedDoc.category);
        fd.append('notes', queuedDoc.notes || 'Uploaded during property registration');
        await fetch(`/api/properties/${created.propertyId}/documents`, { method: 'POST', body: fd });
      }

      await onRegistered(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Property registration failed.');
    } finally {
      setBusy(false);
    }
  };

  const stepTitles = [
    '1. Property Info',
    '2. Location & Boundary',
    '3. Geometry Validation',
    '4. Documents',
    '5. Monitoring Rules',
    '6. Notifications',
    '7. Review & Activate',
  ];

  return (
    <div className="p-4 rounded-xl bg-[#070E1A] border border-cyan-500/30 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#00E5FF]" />
            <span>Register Protected Property — Guided Setup</span>
          </h3>
          <p className="text-[11px] text-slate-400">
            Save your exact AOI polygon, optional records, monitoring focus, and alert consent.
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          className="px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-slate-300 text-[11px]"
        >
          Back to Properties
        </button>
      </div>

      {/* Stepper Ribbon */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1.5">
        {stepTitles.map((title, idx) => {
          const n = idx + 1;
          const active = step === n;
          const done = step > n;
          return (
            <button
              key={title}
              type="button"
              onClick={() => setStep(n)}
              className={`px-2 py-1.5 rounded text-left text-[10.5px] border transition-colors ${
                active
                  ? 'bg-[#00E5FF]/15 border-[#00E5FF] text-[#00E5FF] font-bold'
                  : done
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-black/40 border-white/10 text-slate-400 hover:border-white/25'
              }`}
            >
              {title}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="p-2.5 rounded bg-rose-950/60 border border-rose-500/40 text-rose-200 text-xs flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* STEP 1 — Property information */}
      {step === 1 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="text-[11px] text-slate-300 block mb-1">Property Name *</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g., My Farm — Devanahalli / Plot #42"
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-300 block mb-1">Property Type</label>
            <select
              value={propertyType}
              onChange={(e) => setPropertyType(e.target.value as PropertyType)}
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            >
              <option value="residential_plot">Residential Plot</option>
              <option value="agricultural">Agricultural Land</option>
              <option value="commercial">Commercial Property</option>
              <option value="vacant_land">Vacant Land</option>
              <option value="forest">Forest / Plantation</option>
              <option value="other">Other</option>
            </select>
          </div>
          <div>
            <label className="text-[11px] text-slate-300 block mb-1">Country</label>
            <input
              type="text"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-300 block mb-1">State / Province</label>
            <input
              type="text"
              value={stateName}
              onChange={(e) => setStateName(e.target.value)}
              placeholder="e.g., Karnataka"
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-300 block mb-1">District</label>
            <input
              type="text"
              value={district}
              onChange={(e) => setDistrict(e.target.value)}
              placeholder="e.g., Bengaluru Urban"
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-300 block mb-1">City or Village</label>
            <input
              type="text"
              value={cityVillage}
              onChange={(e) => setCityVillage(e.target.value)}
              placeholder="e.g., NR Colony / Devanahalli"
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2">
            <label className="text-[11px] text-slate-300 block mb-1">Street Address / Landmark</label>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Full parcel address or landmark description"
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            />
          </div>
          <div>
            <label className="text-[11px] text-slate-300 block mb-1">Survey / Khata / Parcel Number (Optional)</label>
            <input
              type="text"
              value={surveyNumber}
              onChange={(e) => setSurveyNumber(e.target.value)}
              placeholder="e.g., Sy. No. 114/2B"
              className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-slate-300 block mb-1">Approximate Area</label>
              <input
                type="number"
                value={declaredArea}
                onChange={(e) => setDeclaredArea(e.target.value)}
                placeholder="e.g., 5000"
                className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
              />
            </div>
            <div>
              <label className="text-[11px] text-slate-300 block mb-1">Unit</label>
              <select
                value={declaredAreaUnit}
                onChange={(e) => setDeclaredAreaUnit(e.target.value as AreaUnit)}
                className="w-full px-3 py-2 rounded bg-black/50 border border-white/15 text-white focus:border-[#00E5FF] focus:outline-none"
              >
                <option value="sqft">sq ft</option>
                <option value="m2">m²</option>
                <option value="acres">acres</option>
                <option value="hectares">hectares</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* STEP 2 — Location & Boundary selection */}
      {step === 2 && (
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3 rounded bg-black/40 border border-white/10 space-y-2">
              <div className="font-semibold text-cyan-300 flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5" />
                <span>Search Place or Enter Coordinates</span>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleGeosearch();
                  }}
                  placeholder="Address or lat,lng (e.g., 13.2107, 77.6762)"
                  className="flex-1 px-2.5 py-1.5 rounded bg-black/60 border border-white/15 text-white"
                />
                <button
                  type="button"
                  disabled={searching}
                  onClick={() => void handleGeosearch()}
                  className="px-3 py-1.5 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-semibold"
                >
                  {searching ? '...' : 'Locate'}
                </button>
              </div>
              {searchHits.length > 0 && (
                <div className="max-h-28 overflow-y-auto rounded bg-black/70 border border-white/10 divide-y divide-white/5">
                  {searchHits.map((h, i) => (
                    <button
                      key={`${h.name}_${i}`}
                      type="button"
                      onClick={() => {
                        setManualLat(h.lat.toFixed(5));
                        setManualLng(h.lng.toFixed(5));
                        const sq = buildSquareParcelFromAreaM2(h.lat, h.lng, 5000);
                        pushRing(sq.coordinates[0], 'drawn_rectangle');
                        onLocate?.(h.lat, h.lng, 16);
                        setSearchHits([]);
                      }}
                      className="w-full px-2.5 py-1.5 text-left hover:bg-white/5"
                    >
                      <div className="text-white font-medium truncate">{h.name}</div>
                      <div className="text-[10px] text-slate-400">
                        {h.lat.toFixed(5)}, {h.lng.toFixed(5)} — {h.context}
                      </div>
                    </button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="text-[10px] text-slate-400">Latitude</label>
                  <input
                    type="text"
                    value={manualLat}
                    onChange={(e) => setManualLat(e.target.value)}
                    className="w-full px-2 py-1 rounded bg-black/60 border border-white/15 text-white font-mono text-[11px]"
                  />
                </div>
                <div>
                  <label className="text-[10px] text-slate-400">Longitude</label>
                  <input
                    type="text"
                    value={manualLng}
                    onChange={(e) => setManualLng(e.target.value)}
                    className="w-full px-2 py-1 rounded bg-black/60 border border-white/15 text-white font-mono text-[11px]"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => applyPresetSquare(2500)}
                  className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-[10.5px] text-slate-200"
                >
                  Draw Rectangle (~2,500 m²)
                </button>
                <button
                  type="button"
                  onClick={() => applyPresetSquare(4046.86)}
                  className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-[10.5px] text-slate-200"
                >
                  1 Acre Plot
                </button>
                <button
                  type="button"
                  onClick={() => applyPresetSquare(25000)}
                  className="px-2 py-1 rounded bg-white/5 hover:bg-white/10 border border-white/15 text-[10.5px] text-slate-200"
                >
                  Farm Parcel (2.5 ha)
                </button>
                {onStartDrawPolygon && (
                  <button
                    type="button"
                    onClick={() => {
                      onStartDrawPolygon();
                    }}
                    className="px-2 py-1 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 text-[10.5px] flex items-center gap-1"
                  >
                    <Compass className="w-3 h-3" />
                    <span>Draw on Map</span>
                  </button>
                )}
              </div>
            </div>

            <div className="p-3 rounded bg-black/40 border border-white/10 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-cyan-300 flex items-center gap-1.5">
                  <Layers className="w-3.5 h-3.5" />
                  <span>Upload GIS File &amp; Edit Vertices</span>
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={historyIdx <= 0}
                    onClick={() => setHistoryIdx((i) => Math.max(0, i - 1))}
                    className="px-1.5 py-0.5 rounded bg-white/5 disabled:opacity-30 border border-white/15 text-slate-200 flex items-center gap-1 text-[10px]"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>Undo</span>
                  </button>
                  <button
                    type="button"
                    disabled={historyIdx >= ringHistory.length - 1}
                    onClick={() => setHistoryIdx((i) => Math.min(ringHistory.length - 1, i + 1))}
                    className="px-1.5 py-0.5 rounded bg-white/5 disabled:opacity-30 border border-white/15 text-slate-200 flex items-center gap-1 text-[10px]"
                  >
                    <Redo2 className="w-3 h-3" />
                    <span>Redo</span>
                  </button>
                </div>
              </div>
              <label className="w-full py-1.5 px-3 rounded bg-white/5 hover:bg-white/10 border border-dashed border-cyan-500/40 text-slate-200 flex items-center justify-center gap-2 cursor-pointer text-[11px]">
                <FileUp className="w-3.5 h-3.5 text-[#00E5FF]" />
                <span>{uploadedFile ? `Loaded: ${uploadedFile.filename}` : 'Upload GeoJSON (.geojson/.json), KML (.kml), or KMZ (.kmz)'}</span>
                <input type="file" accept=".geojson,.json,.kml,.kmz" onChange={(e) => void handleBoundaryUpload(e)} className="hidden" />
              </label>
              <div className="max-h-32 overflow-y-auto space-y-1 text-[10.5px]">
                {currentRing.slice(0, Math.max(0, currentRing.length - 1)).map((pt, idx) => (
                  <div key={idx} className="grid grid-cols-3 gap-1 items-center">
                    <span className="text-slate-400 font-mono">Vertex #{idx + 1}</span>
                    <input
                      type="number"
                      step="0.0001"
                      value={pt[0]}
                      onChange={(e) => updateVertex(idx, 0, e.target.value)}
                      className="px-1.5 py-0.5 rounded bg-black/60 border border-white/10 text-white font-mono"
                    />
                    <input
                      type="number"
                      step="0.0001"
                      value={pt[1]}
                      onChange={(e) => updateVertex(idx, 1, e.target.value)}
                      className="px-1.5 py-0.5 rounded bg-black/60 border border-white/10 text-white font-mono"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>
          <p className="text-[10.5px] text-amber-300/90">
            Note: Searching an address sets a map reference point only — confirm or draw the actual property boundary polygon before registering.
          </p>
        </div>
      )}

      {/* STEP 3 — Geometry validation */}
      {step === 3 && (
        <div className="p-3 rounded bg-black/40 border border-white/10 space-y-2 text-xs">
          <div className="flex items-center justify-between">
            <span className="font-bold text-white">Geodesic Property Boundary Validation (EPSG:4326)</span>
            <span
              className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                validation.valid || uploadedFile?.kmzBase64
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                  : 'bg-rose-500/15 border-rose-500/40 text-rose-300'
              }`}
            >
              {uploadedFile?.kmzBase64 ? 'KMZ QUEUED FOR SERVER PARSE' : validation.valid ? 'VALID POLYGON GEOMETRY' : 'INVALID GEOMETRY'}
            </span>
          </div>
          {!validation.valid && !uploadedFile?.kmzBase64 ? (
            <div className="text-rose-300 text-[11px]">{validation.errors.join(' ')}</div>
          ) : validation.metrics ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Calculated Area</div>
                <div className="text-white font-bold">{validation.metrics.areaM2.toLocaleString()} m²</div>
                <div className="text-[10px] text-slate-400">{validation.metrics.areaAcres} acres</div>
              </div>
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Perimeter</div>
                <div className="text-white font-bold">{validation.metrics.perimeterM.toLocaleString()} m</div>
              </div>
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Centroid (WGS-84)</div>
                <div className="text-white font-mono text-[10.5px]">
                  {validation.metrics.center[0].toFixed(5)}, {validation.metrics.center[1].toFixed(5)}
                </div>
              </div>
              <div className="p-2 rounded bg-white/5 border border-white/10">
                <div className="text-slate-400">Vertices &amp; CRS</div>
                <div className="text-white font-bold">{validation.metrics.vertexCount} pts • {validation.metrics.crs}</div>
              </div>
            </div>
          ) : null}
          <p className="text-[10.5px] text-slate-400">{LANDWATCH_BOUNDARY_DISCLAIMER}</p>
        </div>
      )}

      {/* STEP 4 — Optional documents */}
      {step === 4 && (
        <div className="p-3 rounded bg-black/40 border border-white/10 space-y-2 text-xs">
          <div className="font-semibold text-white flex items-center gap-1.5">
            <FileText className="w-4 h-4 text-[#00E5FF]" />
            <span>Optional Property &amp; Survey Records (Private Vault)</span>
          </div>
          <p className="text-[11px] text-amber-300/90">{LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER}</p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <select
              value={queuedDoc?.category || 'ownership_document'}
              onChange={(e) => {
                if (queuedDoc) setQueuedDoc({ ...queuedDoc, category: e.target.value as DocumentCategory });
              }}
              className="px-2.5 py-1.5 rounded bg-black/60 border border-white/15 text-white"
            >
              <option value="ownership_document">Ownership Document</option>
              <option value="survey_sketch">Survey Sketch</option>
              <option value="land_record">Land Record (RTC / Extract)</option>
              <option value="registration_document">Registration Deed</option>
              <option value="other_evidence">Other Supporting Record</option>
            </select>
            <input
              type="file"
              accept=".pdf,.png,.jpg,.jpeg,.webp,.txt"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) setQueuedDoc({ file: f, category: queuedDoc?.category || 'ownership_document', notes: '' });
              }}
              className="text-[11px] text-slate-200 file:mr-2 file:py-1 file:px-2.5 file:rounded file:border-0 file:bg-cyan-500/20 file:text-cyan-200"
            />
          </div>
          {queuedDoc && (
            <div className="text-[11px] text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>Attached: {queuedDoc.file.name} ({Math.round(queuedDoc.file.size / 1024)} KB) — encrypted AES-256-GCM on upload.</span>
            </div>
          )}
        </div>
      )}

      {/* STEP 5 — Monitoring preferences */}
      {step === 5 && (
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {FOCUS_OPTIONS.map((opt) => {
              const checked = focusList.includes(opt.id);
              return (
                <label
                  key={opt.id}
                  className={`flex items-center gap-2 p-2 rounded border cursor-pointer ${
                    checked ? 'bg-cyan-500/10 border-cyan-500/40 text-white' : 'bg-black/40 border-white/10 text-slate-300'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleFocus(opt.id)}
                    className="accent-[#00E5FF]"
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div>
              <label className="text-[10.5px] text-slate-400">Satellite Sensor</label>
              <select
                value={sensor}
                onChange={(e) => setSensor(e.target.value as 'Sentinel-2' | 'Sentinel-1' | 'Commercial-VHR')}
                className="w-full px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white"
              >
                <option value="Sentinel-2">Sentinel-2 (10m Optical)</option>
                <option value="Sentinel-1">Sentinel-1 (SAR All-Weather)</option>
                <option value="Commercial-VHR">Commercial VHR (Sub-meter Policy)</option>
              </select>
            </div>
            <div>
              <label className="text-[10.5px] text-slate-400">Check Cadence</label>
              <select
                value={cadence}
                onChange={(e) => setCadence(e.target.value as MonitoringCadence)}
                className="w-full px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white"
              >
                <option value="weekly">Weekly Sweep</option>
                <option value="on_new_pass">On New Satellite Pass</option>
                <option value="daily">Daily Availability Check</option>
              </select>
            </div>
            <div>
              <label className="text-[10.5px] text-slate-400">Max Cloud Cover (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                value={maxCloud}
                onChange={(e) => setMaxCloud(Number(e.target.value))}
                className="w-full px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white"
              />
            </div>
            <div>
              <label className="text-[10.5px] text-slate-400">Alert Sensitivity (0.1-0.95)</label>
              <input
                type="number"
                step="0.05"
                min={0.1}
                max={0.95}
                value={minConfidence}
                onChange={(e) => setMinConfidence(Number(e.target.value))}
                className="w-full px-2 py-1.5 rounded bg-black/60 border border-white/15 text-white"
              />
            </div>
          </div>
        </div>
      )}

      {/* STEP 6 — Notification preferences */}
      {step === 6 && (
        <div className="space-y-2.5 text-xs">
          <label className="flex items-start gap-2 p-2.5 rounded bg-cyan-500/10 border border-cyan-500/30 cursor-pointer">
            <input
              type="checkbox"
              checked={consentGranted}
              onChange={(e) => setConsentGranted(e.target.checked)}
              className="mt-0.5 accent-[#00E5FF]"
            />
            <span className="text-slate-200">
              <strong>Notification Consent:</strong> I authorize ORBINEX LandWatch to dispatch property-change screening alerts via enabled external channels below. Unconfigured providers remain queued locally.
            </span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label className="flex items-center gap-2 p-2 rounded bg-black/40 border border-white/10">
              <input type="checkbox" checked={inApp} onChange={(e) => setInApp(e.target.checked)} className="accent-[#00E5FF]" />
              <span className="text-white">In-App Security Alerts (Always Active)</span>
            </label>
            <div className="p-2 rounded bg-black/40 border border-white/10 space-y-1">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={emailEnabled} onChange={(e) => setEmailEnabled(e.target.checked)} className="accent-[#00E5FF]" />
                <span className="text-white">Email Evidence Alerts</span>
              </label>
              {emailEnabled && (
                <input
                  type="email"
                  value={emailAddress}
                  onChange={(e) => setEmailAddress(e.target.value)}
                  className="w-full px-2 py-1 rounded bg-black/60 border border-white/10 text-[11px] text-white"
                />
              )}
            </div>
            <label className="flex items-center gap-2 p-2 rounded bg-black/40 border border-white/10">
              <input
                type="checkbox"
                disabled={!consentGranted}
                checked={pushFcm && consentGranted}
                onChange={(e) => setPushFcm(e.target.checked)}
                className="accent-[#00E5FF]"
              />
              <span className={consentGranted ? 'text-white' : 'text-slate-500'}>Firebase Push Notification (requires consent &amp; FCM config)</span>
            </label>
            <div className="p-2 rounded bg-black/40 border border-white/10 space-y-1">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={!consentGranted}
                  checked={smsEnabled && consentGranted}
                  onChange={(e) => setSmsEnabled(e.target.checked)}
                  className="accent-[#00E5FF]"
                />
                <span className={consentGranted ? 'text-white' : 'text-slate-500'}>SMS Alerts (requires consent)</span>
              </label>
              {smsEnabled && consentGranted && (
                <input
                  type="tel"
                  value={phoneE164}
                  onChange={(e) => setPhoneE164(e.target.value)}
                  placeholder="+9198XXXXXXXX"
                  className="w-full px-2 py-1 rounded bg-black/60 border border-white/10 text-[11px] text-white"
                />
              )}
            </div>
            <div className="p-2 rounded bg-black/40 border border-white/10 space-y-1 sm:col-span-2">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  disabled={!consentGranted}
                  checked={whatsappEnabled && consentGranted}
                  onChange={(e) => setWhatsappEnabled(e.target.checked)}
                  className="accent-[#00E5FF]"
                />
                <span className={consentGranted ? 'text-white' : 'text-slate-500'}>WhatsApp Business Alerts (when configured &amp; approved)</span>
              </label>
              {whatsappEnabled && consentGranted && (
                <input
                  type="tel"
                  value={whatsappE164}
                  onChange={(e) => setWhatsappE164(e.target.value)}
                  placeholder="WhatsApp number with country code (+91...)"
                  className="w-full px-2 py-1 rounded bg-black/60 border border-white/10 text-[11px] text-white"
                />
              )}
            </div>
          </div>
        </div>
      )}

      {/* STEP 7 — Review & Activate */}
      {step === 7 && (
        <div className="p-3 rounded bg-black/40 border border-white/10 space-y-2 text-xs">
          <div className="font-bold text-white">Review Property Protection Profile</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] text-slate-300">
            <div><strong>Property:</strong> {name || '(Unnamed)'} ({propertyType.replace(/_/g, ' ')})</div>
            <div><strong>Survey / Address:</strong> {surveyNumber || 'N/A'} — {cityVillage || address || `${manualLat}, ${manualLng}`}</div>
            <div><strong>Boundary Area:</strong> {validation.metrics ? `${validation.metrics.areaM2.toLocaleString()} m² (${validation.metrics.areaAcres} ac)` : uploadedFile?.filename || 'Pending'}</div>
            <div><strong>Monitoring:</strong> {sensor} • {cadence} • Max {maxCloud}% cloud</div>
            <div><strong>Focus Categories:</strong> {focusList.map((f) => f.replace(/_/g, ' ')).join(', ')}</div>
            <div><strong>Notifications:</strong> In-App{emailEnabled ? ', Email' : ''}{pushFcm && consentGranted ? ', Push' : ''}{smsEnabled && consentGranted ? ', SMS' : ''}{whatsappEnabled && consentGranted ? ', WhatsApp' : ''}</div>
          </div>
          <p className="text-[10.5px] text-slate-400">
            Monitoring checks run periodically based on satellite revisit frequency, weather/clouds, and sensor resolution — not continuous live video.
          </p>
        </div>
      )}

      {/* Footer Nav */}
      <div className="flex items-center justify-between pt-2 border-t border-white/10">
        <button
          type="button"
          disabled={step <= 1}
          onClick={() => setStep((s) => Math.max(1, s - 1))}
          className="px-3 py-1.5 rounded bg-white/5 disabled:opacity-40 border border-white/15 text-slate-200 text-xs"
        >
          Previous
        </button>
        {step < 7 ? (
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(7, s + 1))}
            className="px-4 py-1.5 rounded bg-[#00E5FF] hover:bg-cyan-300 text-black font-bold text-xs"
          >
            Next Step
          </button>
        ) : (
          <button
            type="button"
            disabled={busy || (!validation.valid && !uploadedFile?.kmzBase64)}
            onClick={() => void handleSubmit()}
            className="px-4 py-1.5 rounded bg-emerald-400 hover:bg-emerald-300 disabled:opacity-40 text-black font-bold text-xs flex items-center gap-1.5"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{busy ? 'Activating...' : 'Activate Land Protection'}</span>
          </button>
        )}
      </div>
    </div>
  );
}
