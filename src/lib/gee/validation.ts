import { calculateGeodesicArea } from '@/lib/satellite/providers/small-area-evaluator';
import { bboxToPolygonGeoJson, type GeeGeoJsonPolygon } from './dhubri-pilot';

export const MAX_GEE_AOI_AREA_KM2 = 2500;
export const MAX_DATE_WINDOW_DAYS = 3660;

export interface NormalizedAoi {
  bbox: [number, number, number, number];
  geojson: GeeGeoJsonPolygon;
  areaKm2: number;
  crs: 'EPSG:4326';
  source: string;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseIsoDateStrict(dateStr: unknown): Date | null {
  if (typeof dateStr !== 'string' || !ISO_DATE_RE.test(dateStr.trim())) {
    return null;
  }
  const clean = dateStr.trim();
  const [y, m, d] = clean.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== m - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

export function validateDateRange(
  startDate: unknown,
  endDate: unknown,
  label = 'date range',
): ValidationResult<{ start: string; end: string; days: number }> {
  const startDt = parseIsoDateStrict(startDate);
  const endDt = parseIsoDateStrict(endDate);
  if (!startDt || !endDt) {
    return { ok: false, error: `Invalid ${label}: start and end must be valid YYYY-MM-DD dates.` };
  }
  if (startDt.getTime() > endDt.getTime()) {
    return { ok: false, error: `Invalid ${label}: startDate must be on or before endDate.` };
  }
  const diffDays = Math.round((endDt.getTime() - startDt.getTime()) / 86_400_000);
  if (diffDays > MAX_DATE_WINDOW_DAYS) {
    return { ok: false, error: `Invalid ${label}: window exceeds ${MAX_DATE_WINDOW_DAYS} days limit.` };
  }
  return {
    ok: true,
    value: {
      start: (startDate as string).trim(),
      end: (endDate as string).trim(),
      days: diffDays,
    },
  };
}

export function validateMaxCloudCover(raw: unknown, fallback = 30): ValidationResult<number> {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, value: fallback };
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) {
    return { ok: false, error: 'maxCloudCover must be a number between 0 and 100.' };
  }
  return { ok: true, value: Math.round(n * 100) / 100 };
}

function extractRingFromGeoJson(input: unknown): number[][] | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  if (obj.type === 'Feature' && obj.geometry) {
    return extractRingFromGeoJson(obj.geometry);
  }
  if (obj.type === 'Polygon' && Array.isArray(obj.coordinates) && Array.isArray(obj.coordinates[0])) {
    return obj.coordinates[0] as number[][];
  }
  return null;
}

export function validateGeeAoi(input: {
  bbox?: unknown;
  geojson?: unknown;
  source?: string;
}): ValidationResult<NormalizedAoi> {
  let bbox: [number, number, number, number] | null = null;
  let geojson: GeeGeoJsonPolygon | null = null;

  const ring = extractRingFromGeoJson(input.geojson);
  if (ring) {
    if (ring.length < 4 || ring.length > 500) {
      return { ok: false, error: 'AOI GeoJSON Polygon ring must contain between 4 and 500 vertices.' };
    }
    let minLng = Infinity;
    let minLat = Infinity;
    let maxLng = -Infinity;
    let maxLat = -Infinity;
    for (const pt of ring) {
      if (!Array.isArray(pt) || pt.length < 2) {
        return { ok: false, error: 'Invalid GeoJSON coordinate pair in AOI Polygon.' };
      }
      const lng = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90) {
        return { ok: false, error: 'AOI coordinates out of valid WGS-84 range.' };
      }
      minLng = Math.min(minLng, lng);
      minLat = Math.min(minLat, lat);
      maxLng = Math.max(maxLng, lng);
      maxLat = Math.max(maxLat, lat);
    }
    if (minLng >= maxLng || minLat >= maxLat) {
      return { ok: false, error: 'AOI GeoJSON Polygon has zero spatial extent.' };
    }
    bbox = [minLng, minLat, maxLng, maxLat];
    geojson = { type: 'Polygon', coordinates: [ring] };
  } else if (Array.isArray(input.bbox) && input.bbox.length === 4) {
    const nums = input.bbox.map(Number);
    if (nums.some((n) => !Number.isFinite(n))) {
      return { ok: false, error: 'AOI bbox values must be finite numbers.' };
    }
    const [minLng, minLat, maxLng, maxLat] = nums;
    if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90) {
      return { ok: false, error: 'AOI bbox coordinates out of WGS-84 bounds.' };
    }
    if (minLng >= maxLng || minLat >= maxLat) {
      return { ok: false, error: 'AOI bbox must satisfy minLng < maxLng and minLat < maxLat.' };
    }
    bbox = [minLng, minLat, maxLng, maxLat];
    geojson = bboxToPolygonGeoJson(bbox);
  } else {
    return { ok: false, error: 'A valid AOI (GeoJSON Polygon or 4-element WGS-84 bbox) is required.' };
  }

  const area = calculateGeodesicArea(bbox);
  const areaKm2 = Number(area.areaKm2.toFixed(2));
  if (areaKm2 > MAX_GEE_AOI_AREA_KM2) {
    return {
      ok: false,
      error: `AOI area (~${areaKm2} km²) exceeds single-request limit (${MAX_GEE_AOI_AREA_KM2} km²).`,
    };
  }

  return {
    ok: true,
    value: {
      bbox,
      geojson,
      areaKm2,
      crs: 'EPSG:4326',
      source: input.source || 'User-provided AOI geometry',
    },
  };
}
