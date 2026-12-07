/**
 * ORBINEX LandWatch — Precision Property Boundary Validation & Geodesic Area Engine
 * Handles parcel-scale (down to < 10 m²) WGS-84 polygons accurately without km² rounding truncation.
 */

import { type BoundaryRelation, type GeoJsonPolygon, type PropertyGeometryMetrics } from './types';

const EARTH_RADIUS_M = 6_371_008.8;
const SQFT_PER_M2 = 10.7639104167;
const M2_PER_ACRE = 4046.8564224;
export const MAX_BOUNDARY_UPLOAD_BYTES = 512 * 1024; // 512 KB limit

export interface BoundaryValidationResult {
  valid: boolean;
  code?: 'INVALID_AOI' | 'CRS_MISMATCH' | 'UPLOAD_TOO_LARGE' | 'UNSUPPORTED_FILE_FORMAT';
  errors: string[];
  geometry?: GeoJsonPolygon;
  metrics?: PropertyGeometryMetrics;
}

function segmentsIntersect(a1: number[], a2: number[], b1: number[], b2: number[]): boolean {
  const ccw = (p1: number[], p2: number[], p3: number[]) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) > (p2[1] - p1[1]) * (p3[0] - p1[0]);
  return ccw(a1, b1, b2) !== ccw(a2, b1, b2) && ccw(a1, a2, b1) !== ccw(a1, a2, b2);
}

function hasSelfIntersection(ring: number[][]): boolean {
  const n = ring.length - 1;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) {
        return true;
      }
    }
  }
  return false;
}

function haversineMeters(lng1: number, lat1: number, lng2: number, lat2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLng = (lng2 - lng1) * rad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Exact spherical polygon area in square meters (no km² truncation).
 */
export function calculateGeodesicPolygonAreaM2(ring: number[][]): number {
  if (!Array.isArray(ring) || ring.length < 4) return 0;
  const rad = Math.PI / 180;
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    const [lng1, lat1] = ring[i];
    const [lng2, lat2] = ring[i + 1];
    total += (lng2 - lng1) * rad * (2 + Math.sin(lat1 * rad) + Math.sin(lat2 * rad));
  }
  return Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
}

export function calculatePolygonPerimeterM(ring: number[][]): number {
  let total = 0;
  for (let i = 0; i < ring.length - 1; i++) {
    total += haversineMeters(ring[i][0], ring[i][1], ring[i + 1][0], ring[i + 1][1]);
  }
  return total;
}

function bboxToRing(bbox: [number, number, number, number]): number[][] {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return [
    [minLng, minLat],
    [maxLng, minLat],
    [maxLng, maxLat],
    [minLng, maxLat],
    [minLng, minLat],
  ];
}

export function validateAndComputePropertyBoundary(input: {
  geojson?: unknown;
  coordinates?: number[][];
  bbox?: number[];
  crs?: string;
}): BoundaryValidationResult {
  if (input.crs) {
    const normCrs = input.crs.trim().toUpperCase();
    if (normCrs !== 'EPSG:4326' && normCrs !== 'CRS84' && normCrs !== 'OGC:CRS84' && !normCrs.endsWith(':CRS84')) {
      return {
        valid: false,
        code: 'CRS_MISMATCH',
        errors: [`Unsupported CRS "${input.crs}". Property boundaries require WGS-84 (EPSG:4326 / CRS84).`],
      };
    }
  }

  let ring: number[][] | null = null;

  if (input.geojson && typeof input.geojson === 'object') {
    const gj = input.geojson as {
      type?: string;
      crs?: { properties?: { name?: string } };
      features?: Array<{ geometry?: { type?: string; coordinates?: unknown } }>;
      geometry?: { type?: string; coordinates?: unknown };
      coordinates?: unknown;
    };

    if (gj.crs?.properties?.name) {
      const gjCrs = String(gj.crs.properties.name).toUpperCase();
      if (!gjCrs.includes('4326') && !gjCrs.includes('CRS84')) {
        return {
          valid: false,
          code: 'CRS_MISMATCH',
          errors: [`GeoJSON CRS "${gj.crs.properties.name}" is not EPSG:4326 / CRS84.`],
        };
      }
    }

    let geom: { type?: string; coordinates?: unknown } | undefined = gj;
    if (gj.type === 'FeatureCollection') {
      if (!Array.isArray(gj.features) || gj.features.length === 0) {
        return { valid: false, code: 'INVALID_AOI', errors: ['GeoJSON FeatureCollection contains no features.'] };
      }
      geom = gj.features[0]?.geometry;
    } else if (gj.type === 'Feature') {
      geom = gj.geometry;
    }

    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: [`Unsupported GeoJSON geometry type "${geom?.type || 'unknown'}". Expected Polygon or MultiPolygon.`],
      };
    }

    const coords = geom.coordinates as unknown[] | undefined;
    ring = (geom.type === 'Polygon' ? coords?.[0] : (coords?.[0] as unknown[] | undefined)?.[0]) as number[][] | null;
  } else if (Array.isArray(input.coordinates) && input.coordinates.length > 0) {
    ring = input.coordinates.map((pt) => [...pt]);
  } else if (Array.isArray(input.bbox)) {
    if (input.bbox.length !== 4 || input.bbox.some((v) => !Number.isFinite(Number(v)))) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: ['Bounding box must contain 4 finite numbers: [minLng, minLat, maxLng, maxLat].'],
      };
    }
    const [minLng, minLat, maxLng, maxLat] = input.bbox.map(Number) as [number, number, number, number];
    if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90 || minLng >= maxLng || minLat >= maxLat) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: ['Bounding box coordinates are invalid or inverted.'],
      };
    }
    ring = bboxToRing([minLng, minLat, maxLng, maxLat]);
  }

  if (!Array.isArray(ring) || ring.length < 3) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['Property boundary polygon must contain at least 3 coordinate vertices.'],
    };
  }

  const cleanRing: number[][] = [];
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) {
      return { valid: false, code: 'INVALID_AOI', errors: ['Invalid vertex coordinate in property boundary.'] };
    }
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: [`Coordinate [${pt[0]}, ${pt[1]}] is outside WGS-84 bounds.`],
      };
    }
    const normPt: [number, number] = [Number(lng.toFixed(7)), Number(lat.toFixed(7))];
    const prev = cleanRing[cleanRing.length - 1];
    if (!prev || prev[0] !== normPt[0] || prev[1] !== normPt[1]) {
      cleanRing.push(normPt);
    }
  }

  const first = cleanRing[0];
  const last = cleanRing[cleanRing.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    cleanRing.push([first[0], first[1]]);
  }

  if (cleanRing.length < 4) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['Closed boundary ring must contain at least 3 distinct vertices (4 points including closure).'],
    };
  }

  if (hasSelfIntersection(cleanRing)) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['Boundary polygon contains self-intersecting ("bowtie") edges.'],
    };
  }

  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of cleanRing) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  if (minLng >= maxLng || minLat >= maxLat) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['Property polygon is degenerate / collinear with zero interior area.'],
    };
  }

  const areaM2 = calculateGeodesicPolygonAreaM2(cleanRing);
  if (!Number.isFinite(areaM2) || areaM2 < 1.0) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['Property polygon area must be at least 1.0 m².'],
    };
  }

  const perimeterM = calculatePolygonPerimeterM(cleanRing);
  const avgLat = (minLat + maxLat) / 2;
  const widthMeters = Math.max(0.1, haversineMeters(minLng, avgLat, maxLng, avgLat));
  const heightMeters = Math.max(0.1, haversineMeters((minLng + maxLng) / 2, minLat, (minLng + maxLng) / 2, maxLat));
  const majorDim = Math.max(widthMeters, heightMeters);
  const minorDim = Math.max(0.01, Math.min(widthMeters, heightMeters));

  return {
    valid: true,
    errors: [],
    geometry: {
      type: 'Polygon',
      coordinates: [cleanRing],
    },
    metrics: {
      bbox: [minLng, minLat, maxLng, maxLat],
      center: [Number(((minLat + maxLat) / 2).toFixed(7)), Number(((minLng + maxLng) / 2).toFixed(7))],
      areaM2: Number(areaM2.toFixed(2)),
      areaSqFt: Number((areaM2 * SQFT_PER_M2).toFixed(2)),
      areaAcres: Number((areaM2 / M2_PER_ACRE).toFixed(6)),
      areaKm2: Number((areaM2 / 1_000_000).toFixed(8)),
      perimeterM: Number(perimeterM.toFixed(2)),
      widthMeters: Number(widthMeters.toFixed(2)),
      heightMeters: Number(heightMeters.toFixed(2)),
      aspectRatio: Number((majorDim / minorDim).toFixed(2)),
      vertexCount: cleanRing.length - 1,
      crs: 'EPSG:4326',
    },
  };
}

export function parseKmlBoundaryCoordinates(kmlText: string): number[][] | null {
  if (!kmlText || typeof kmlText !== 'string') return null;
  const match = kmlText.match(/<coordinates[^>]*>([\s\S]*?)<\/coordinates>/i);
  if (!match) return null;
  const rawTuples = match[1].trim().split(/\s+/).filter(Boolean);
  const ring: number[][] = [];
  for (const tuple of rawTuples) {
    const parts = tuple.split(',').map((p) => Number(p.trim()));
    if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
      ring.push([parts[0], parts[1]]);
    }
  }
  return ring.length >= 3 ? ring : null;
}

export function validateUploadedBoundaryFile(params: {
  filename: string;
  mimeType?: string;
  rawText: string;
  byteSize: number;
}): BoundaryValidationResult {
  if (params.byteSize > MAX_BOUNDARY_UPLOAD_BYTES) {
    return {
      valid: false,
      code: 'UPLOAD_TOO_LARGE',
      errors: [`Uploaded boundary file (${params.byteSize} bytes) exceeds 512 KB maximum.`],
    };
  }
  const lower = params.filename.toLowerCase();
  const isGeoJson = lower.endsWith('.geojson') || lower.endsWith('.json');
  const isKml = lower.endsWith('.kml');
  if (!isGeoJson && !isKml) {
    return {
      valid: false,
      code: 'UNSUPPORTED_FILE_FORMAT',
      errors: ['Supported client boundary uploads: GeoJSON (.geojson / .json) and KML (.kml). Use server upload for compressed .kmz.'],
    };
  }
  if (
    params.mimeType &&
    !/json|geo\+json|kml|xml|octet-stream|text\/plain/i.test(params.mimeType)
  ) {
    return {
      valid: false,
      code: 'UNSUPPORTED_FILE_FORMAT',
      errors: [`Unexpected MIME type "${params.mimeType}" for boundary upload.`],
    };
  }
  if (isKml) {
    const ring = parseKmlBoundaryCoordinates(params.rawText);
    if (!ring) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: ['Uploaded KML file does not contain valid <coordinates> polygon tuples.'],
      };
    }
    return validateAndComputePropertyBoundary({ coordinates: ring, crs: 'EPSG:4326' });
  }
  try {
    const parsed = JSON.parse(params.rawText);
    return validateAndComputePropertyBoundary({ geojson: parsed });
  } catch {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['Uploaded boundary file is not valid JSON / GeoJSON.'],
    };
  }
}

export function isPointInPolygonRing(lng: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-15) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distancePointToSegmentMeters(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq > 1e-15 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
  return haversineMeters(px, py, ax + t * dx, ay + t * dy);
}

export function classifyChangePolygonBoundaryRelation(
  candidatePolygon: GeoJsonPolygon,
  propertyPolygon: GeoJsonPolygon,
): { boundaryRelation: BoundaryRelation; distanceFromBoundaryM: number } {
  const cRing = candidatePolygon.coordinates?.[0] || [];
  const pRing = propertyPolygon.coordinates?.[0] || [];
  if (cRing.length < 3 || pRing.length < 4) {
    return { boundaryRelation: 'INSIDE_BOUNDARY', distanceFromBoundaryM: 0 };
  }
  let insideCount = 0;
  let minEdgeDist = Infinity;
  const pts = cRing.slice(0, Math.max(1, cRing.length - 1));
  for (const [lng, lat] of pts) {
    if (isPointInPolygonRing(lng, lat, pRing)) insideCount++;
    for (let i = 0; i < pRing.length - 1; i++) {
      const d = distancePointToSegmentMeters(lng, lat, pRing[i][0], pRing[i][1], pRing[i + 1][0], pRing[i + 1][1]);
      if (d < minEdgeDist) minEdgeDist = d;
    }
  }
  const distRounded = Number((Number.isFinite(minEdgeDist) ? minEdgeDist : 0).toFixed(2));
  if (insideCount === pts.length) {
    return {
      boundaryRelation: distRounded <= 12 ? 'ON_BOUNDARY_EDGE' : 'INSIDE_BOUNDARY',
      distanceFromBoundaryM: distRounded,
    };
  }
  if (insideCount > 0 || distRounded <= 15) {
    return { boundaryRelation: 'ON_BOUNDARY_EDGE', distanceFromBoundaryM: distRounded };
  }
  return { boundaryRelation: 'NEAR_BOUNDARY_BUFFER', distanceFromBoundaryM: distRounded };
}

export function normGridBoxToGeoJsonPolygon(
  bbox: [number, number, number, number],
  normBox: { x0: number; y0: number; x1: number; y1: number },
): { polygon: GeoJsonPolygon; areaM2: number } {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const x0 = clamp01(normBox.x0);
  const x1 = Math.max(x0 + 0.02, clamp01(normBox.x1));
  const y0 = clamp01(normBox.y0);
  const y1 = Math.max(y0 + 0.02, clamp01(normBox.y1));

  // Image coordinates have y=0 at top (maxLat), y=1 at bottom (minLat)
  const lngA = Number((minLng + x0 * (maxLng - minLng)).toFixed(7));
  const lngB = Number((minLng + Math.min(1, x1) * (maxLng - minLng)).toFixed(7));
  const latTop = Number((maxLat - y0 * (maxLat - minLat)).toFixed(7));
  const latBot = Number((maxLat - Math.min(1, y1) * (maxLat - minLat)).toFixed(7));
  const ring: number[][] = [
    [lngA, latBot],
    [lngB, latBot],
    [lngB, latTop],
    [lngA, latTop],
    [lngA, latBot],
  ];
  return {
    polygon: { type: 'Polygon', coordinates: [ring] },
    areaM2: Number(calculateGeodesicPolygonAreaM2(ring).toFixed(2)),
  };
}

/**
 * Generates an exact-area square parcel polygon centered at [lat, lng] (utility for tests/presets).
 */
export function buildSquareParcelFromAreaM2(lat: number, lng: number, areaM2: number): GeoJsonPolygon {
  const sideM = Math.sqrt(Math.max(1, areaM2));
  const halfM = sideM / 2;
  const latRad = lat * (Math.PI / 180);
  const metersPerDegLat = 111_132.95 - 559.82 * Math.cos(2 * latRad);
  const metersPerDegLng = 111_412.84 * Math.cos(latRad);
  const dLat = halfM / metersPerDegLat;
  const dLng = halfM / metersPerDegLng;
  return {
    type: 'Polygon',
    coordinates: [
      [
        [Number((lng - dLng).toFixed(7)), Number((lat - dLat).toFixed(7))],
        [Number((lng + dLng).toFixed(7)), Number((lat - dLat).toFixed(7))],
        [Number((lng + dLng).toFixed(7)), Number((lat + dLat).toFixed(7))],
        [Number((lng - dLng).toFixed(7)), Number((lat + dLat).toFixed(7))],
        [Number((lng - dLng).toFixed(7)), Number((lat - dLat).toFixed(7))],
      ],
    ],
  };
}
