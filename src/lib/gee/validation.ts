import { bboxToPolygonGeoJson, type GeeGeoJsonPolygon } from './dhubri-pilot';

export const MAX_GEE_AOI_AREA_KM2 = 2500;
export const MAX_DATE_WINDOW_DAYS = 3660;
const EARTH_RADIUS_METERS = 6_371_008.8;
const DEG_TO_RAD = Math.PI / 180;
const COORD_EPS = 1e-9;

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

function extractRingsFromGeoJson(input: unknown): number[][][] | null {
  if (!input || typeof input !== 'object') return null;
  const obj = input as Record<string, unknown>;
  if (obj.type === 'Feature' && obj.geometry) {
    return extractRingsFromGeoJson(obj.geometry);
  }
  if (obj.type === 'Polygon' && Array.isArray(obj.coordinates) && obj.coordinates.length > 0) {
    if (!obj.coordinates.every((r) => Array.isArray(r))) return null;
    return obj.coordinates as number[][][];
  }
  return null;
}

function pointsEqual(a: number[], b: number[]): boolean {
  return Math.abs(a[0] - b[0]) <= COORD_EPS && Math.abs(a[1] - b[1]) <= COORD_EPS;
}

function orientation(p: number[], q: number[], r: number[]): number {
  const val = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  if (Math.abs(val) <= 1e-12) return 0;
  return val > 0 ? 1 : -1;
}

function onSegment(p: number[], q: number[], r: number[]): boolean {
  return (
    q[0] <= Math.max(p[0], r[0]) + 1e-12 &&
    q[0] >= Math.min(p[0], r[0]) - 1e-12 &&
    q[1] <= Math.max(p[1], r[1]) + 1e-12 &&
    q[1] >= Math.min(p[1], r[1]) - 1e-12
  );
}

function segmentsIntersect(p1: number[], q1: number[], p2: number[], q2: number[]): boolean {
  const o1 = orientation(p1, q1, p2);
  const o2 = orientation(p1, q1, q2);
  const o3 = orientation(p2, q2, p1);
  const o4 = orientation(p2, q2, q1);

  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment(p2, q1, q2)) return true;
  return false;
}

function ringHasSelfIntersection(closedRing: number[][]): boolean {
  const edgeCount = closedRing.length - 1;
  if (edgeCount < 3) return true;

  // Reject pinched vertices (duplicate interior vertices) and zero-length segments
  for (let i = 0; i < edgeCount; i++) {
    if (pointsEqual(closedRing[i], closedRing[i + 1])) return true;
    for (let j = i + 1; j < edgeCount; j++) {
      if (pointsEqual(closedRing[i], closedRing[j])) return true;
    }
  }

  for (let i = 0; i < edgeCount; i++) {
    const a1 = closedRing[i];
    const a2 = closedRing[i + 1];
    for (let j = i + 1; j < edgeCount; j++) {
      // Skip adjacent edges that legitimately meet at a shared vertex
      if (j === i + 1 || (i === 0 && j === edgeCount - 1)) continue;
      const b1 = closedRing[j];
      const b2 = closedRing[j + 1];
      if (segmentsIntersect(a1, a2, b1, b2)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Computes spherical geodesic surface area in km² from an EPSG:4326 polygon ring
 * (Chamberlain & Duquette spherical-excess algorithm), accounting for holes.
 */
function computeRingAreaM2(ring: number[][]): number {
  if (ring.length < 4) return 0;
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const p1 = ring[i];
    const p2 = ring[i + 1];
    const lon1 = p1[0] * DEG_TO_RAD;
    const lat1 = p1[1] * DEG_TO_RAD;
    const lon2 = p2[0] * DEG_TO_RAD;
    const lat2 = p2[1] * DEG_TO_RAD;
    total += (lon2 - lon1) * (2 + Math.sin(lat1) + Math.sin(lat2));
  }
  return Math.abs((total * EARTH_RADIUS_METERS * EARTH_RADIUS_METERS) / 2);
}

export function computeGeoJsonPolygonAreaKm2(polygon: GeeGeoJsonPolygon): number {
  if (!polygon?.coordinates?.length) return 0;
  let areaM2 = computeRingAreaM2(polygon.coordinates[0]);
  for (let i = 1; i < polygon.coordinates.length; i++) {
    areaM2 -= computeRingAreaM2(polygon.coordinates[i]);
  }
  return Math.max(0, areaM2) / 1_000_000;
}

function validateAndNormalizeRing(
  rawRing: number[][],
): ValidationResult<{ ring: number[][]; minLng: number; minLat: number; maxLng: number; maxLat: number }> {
  if (rawRing.length < 4 || rawRing.length > 500) {
    return { ok: false, error: 'AOI GeoJSON Polygon ring must contain between 4 and 500 vertices.' };
  }
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  const normalized: number[][] = [];
  for (const pt of rawRing) {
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
    normalized.push([lng, lat]);
  }
  if (!pointsEqual(normalized[0], normalized[normalized.length - 1])) {
    return {
      ok: false,
      error: 'AOI GeoJSON Polygon linear ring must be closed (first and last coordinates must match).',
    };
  }
  if (minLng >= maxLng || minLat >= maxLat) {
    return { ok: false, error: 'AOI GeoJSON Polygon has zero spatial extent.' };
  }
  if (ringHasSelfIntersection(normalized)) {
    return { ok: false, error: 'AOI GeoJSON Polygon must not self-intersect or contain duplicate vertices.' };
  }
  return { ok: true, value: { ring: normalized, minLng, minLat, maxLng, maxLat } };
}

export function validateGeeAoi(input: {
  bbox?: unknown;
  geojson?: unknown;
  source?: string;
}): ValidationResult<NormalizedAoi> {
  let bbox: [number, number, number, number] | null = null;
  let geojson: GeeGeoJsonPolygon | null = null;

  const rings = extractRingsFromGeoJson(input.geojson);
  if (rings) {
    const normalizedRings: number[][][] = [];
    const exterior = validateAndNormalizeRing(rings[0]);
    if (!exterior.ok) {
      return exterior;
    }
    normalizedRings.push(exterior.value.ring);
    for (let i = 1; i < rings.length; i++) {
      const hole = validateAndNormalizeRing(rings[i]);
      if (!hole.ok) {
        return { ok: false, error: `Invalid interior ring #${i}: ${hole.error}` };
      }
      normalizedRings.push(hole.value.ring);
    }
    bbox = [exterior.value.minLng, exterior.value.minLat, exterior.value.maxLng, exterior.value.maxLat];
    geojson = { type: 'Polygon', coordinates: normalizedRings };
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

  const rawAreaKm2 = computeGeoJsonPolygonAreaKm2(geojson);
  const areaKm2 = Number(rawAreaKm2.toFixed(2));
  if (rawAreaKm2 <= 0) {
    return { ok: false, error: 'AOI GeoJSON Polygon has zero geodesic area.' };
  }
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
