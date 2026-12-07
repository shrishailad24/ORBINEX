/**
 * ORBINEX — AOI Geometry Validation, Geodesic Area & Large-AOI Tiling
 * Pure isomorphic TypeScript usable in both client UI and backend STAC APIs.
 */

import { calculateGeodesicArea, calculateBboxIntersection } from './providers/small-area-evaluator';
import { type AoiSubdivisionSummary, type AoiTileCell, type SatelliteScene } from './types';

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export interface StoredAoiRecord {
  aoiId: string;
  name: string;
  geometry: GeoJsonPolygon;
  bbox: [number, number, number, number];
  crs: 'EPSG:4326';
  areaKm2: number;
  center: [number, number]; // [lat, lng]
  createdAt: string;
  userId: string;
  provenance: 'drawn_polygon' | 'drawn_rectangle' | 'bbox_input' | 'geojson_upload' | 'preset' | 'coordinate_buffer';
}

export interface AoiValidationResult {
  valid: boolean;
  code?: 'INVALID_AOI' | 'CRS_MISMATCH';
  errors: string[];
  normalizedGeometry?: GeoJsonPolygon;
  bbox?: [number, number, number, number];
  center?: [number, number]; // [lat, lng]
  areaKm2?: number;
  crs: 'EPSG:4326';
}

const EARTH_RADIUS_M = 6_371_008.8;
export const LARGE_AOI_SUBDIVISION_THRESHOLD_KM2 = 2_500;

function bboxToPolygon(bbox: [number, number, number, number]): GeoJsonPolygon {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return {
    type: 'Polygon',
    coordinates: [[
      [minLng, minLat],
      [maxLng, minLat],
      [maxLng, maxLat],
      [minLng, maxLat],
      [minLng, minLat],
    ]],
  };
}

function segmentsIntersect(a1: number[], a2: number[], b1: number[], b2: number[]): boolean {
  const ccw = (p1: number[], p2: number[], p3: number[]) =>
    (p3[1] - p1[1]) * (p2[0] - p1[0]) > (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(a1, b1, b2);
  const d2 = ccw(a2, b1, b2);
  const d3 = ccw(a1, a2, b1);
  const d4 = ccw(a1, a2, b2);
  return d1 !== d2 && d3 !== d4;
}

function hasSelfIntersection(ring: number[][]): boolean {
  const n = ring.length - 1;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      // Adjacent edge (closing segment shares vertex 0 with edge 0)
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersect(ring[i], ring[i + 1], ring[j], ring[j + 1])) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Spherical polygon excess area in km² on WGS-84 mean radius sphere.
 */
export function calculateGeodesicPolygonAreaKm2(ring: number[][]): number {
  if (!Array.isArray(ring) || ring.length < 4) return 0;
  let total = 0;
  const rad = Math.PI / 180;
  for (let i = 0; i < ring.length - 1; i++) {
    const [lng1, lat1] = ring[i];
    const [lng2, lat2] = ring[i + 1];
    total += (lng2 - lng1) * rad * (2 + Math.sin(lat1 * rad) + Math.sin(lat2 * rad));
  }
  const areaM2 = Math.abs((total * EARTH_RADIUS_M * EARTH_RADIUS_M) / 2);
  return Number((areaM2 / 1_000_000).toFixed(4));
}

/**
 * Validates GeoJSON Polygon, Feature, FeatureCollection, Coordinate ring, or [minLng,minLat,maxLng,maxLat] bbox.
 */
export function validateAndNormalizeAoi(input: {
  geojson?: unknown;
  bbox?: number[];
  coordinates?: number[][];
  crs?: string;
}): AoiValidationResult {
  if (input.crs) {
    const c = input.crs.toUpperCase();
    if (c !== 'EPSG:4326' && c !== 'CRS84' && c !== 'OGC:CRS84' && !c.endsWith(':CRS84')) {
      return {
        valid: false,
        code: 'CRS_MISMATCH',
        errors: [`Unsupported AOI CRS "${input.crs}". ORBINEX requires WGS-84 geographic coordinates (EPSG:4326 / CRS84).`],
        crs: 'EPSG:4326',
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
          crs: 'EPSG:4326',
        };
      }
    }

    let geom: { type?: string; coordinates?: unknown } | undefined = gj;
    if (gj.type === 'FeatureCollection') {
      if (!Array.isArray(gj.features) || gj.features.length === 0) {
        return { valid: false, code: 'INVALID_AOI', errors: ['GeoJSON FeatureCollection contains zero features.'], crs: 'EPSG:4326' };
      }
      geom = gj.features[0]?.geometry;
    } else if (gj.type === 'Feature') {
      geom = gj.geometry;
    }

    if (!geom || (geom.type !== 'Polygon' && geom.type !== 'MultiPolygon')) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: [`Unsupported GeoJSON geometry type "${geom?.type || 'none'}". Polygon or MultiPolygon required.`],
        crs: 'EPSG:4326',
      };
    }

    const rawCoords = geom.coordinates as unknown[] | undefined;
    ring = (geom.type === 'Polygon' ? rawCoords?.[0] : (rawCoords?.[0] as unknown[] | undefined)?.[0]) as number[][] | null;
  } else if (Array.isArray(input.coordinates) && input.coordinates.length > 0) {
    ring = input.coordinates.map((pt) => [...pt]);
  } else if (Array.isArray(input.bbox)) {
    if (input.bbox.length !== 4 || input.bbox.some((n) => !Number.isFinite(Number(n)))) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: ['Bounding box must contain 4 finite numbers: [minLng, minLat, maxLng, maxLat].'],
        crs: 'EPSG:4326',
      };
    }
    const [minLng, minLat, maxLng, maxLat] = input.bbox.map(Number) as [number, number, number, number];
    if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90 || minLng >= maxLng || minLat >= maxLat) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: ['Bounding box coordinates out of valid WGS-84 range or inverted (min >= max).'],
        crs: 'EPSG:4326',
      };
    }
    ring = bboxToPolygon([minLng, minLat, maxLng, maxLat]).coordinates[0];
  }

  if (!Array.isArray(ring) || ring.length < 3) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['AOI geometry is empty or has fewer than 3 coordinate pairs.'],
      crs: 'EPSG:4326',
    };
  }

  // Validate coordinate ranges and finiteness
  const cleanRing: number[][] = [];
  for (const pt of ring) {
    if (!Array.isArray(pt) || pt.length < 2) {
      return { valid: false, code: 'INVALID_AOI', errors: ['Invalid vertex in AOI polygon.'], crs: 'EPSG:4326' };
    }
    const lng = Number(pt[0]);
    const lat = Number(pt[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || lng < -180 || lng > 180 || lat < -90 || lat > 90) {
      return {
        valid: false,
        code: 'INVALID_AOI',
        errors: [`Coordinate [${pt[0]}, ${pt[1]}] outside WGS-84 bounds [-180..180, -90..90].`],
        crs: 'EPSG:4326',
      };
    }
    cleanRing.push([lng, lat]);
  }

  // Enforce polygon closure cleanly
  const first = cleanRing[0];
  const last = cleanRing[cleanRing.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    cleanRing.push([first[0], first[1]]);
  }

  if (cleanRing.length < 4) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['Closed AOI polygon requires at least 3 distinct vertices (4 points with closure).'],
      crs: 'EPSG:4326',
    };
  }

  if (hasSelfIntersection(cleanRing)) {
    return {
      valid: false,
      code: 'INVALID_AOI',
      errors: ['AOI polygon contains self-intersecting edges ("bowtie" geometry). Draw a simple non-crossing boundary.'],
      crs: 'EPSG:4326',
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
    return { valid: false, code: 'INVALID_AOI', errors: ['AOI polygon is collinear or degenerate with zero surface area.'], crs: 'EPSG:4326' };
  }

  const bbox: [number, number, number, number] = [
    Number(minLng.toFixed(6)),
    Number(minLat.toFixed(6)),
    Number(maxLng.toFixed(6)),
    Number(maxLat.toFixed(6)),
  ];
  const areaKm2 = calculateGeodesicPolygonAreaKm2(cleanRing) || Number(calculateGeodesicArea(bbox).areaKm2.toFixed(4));
  if (areaKm2 <= 0) {
    return { valid: false, code: 'INVALID_AOI', errors: ['Computed geodesic area is zero.'], crs: 'EPSG:4326' };
  }

  const centerLat = Number(((minLat + maxLat) / 2).toFixed(6));
  const centerLng = Number(((minLng + maxLng) / 2).toFixed(6));

  return {
    valid: true,
    errors: [],
    normalizedGeometry: { type: 'Polygon', coordinates: [cleanRing] },
    bbox,
    center: [centerLat, centerLng],
    areaKm2,
    crs: 'EPSG:4326',
  };
}

/**
 * Generates deterministic sub-tiles for large AOIs (>= 2,500 km², including ~40,000 km²)
 * and tracks scene overlap coverage across every sub-tile.
 */
export function buildLargeAoiSubdivision(
  bbox: [number, number, number, number],
  beforeScenes: SatelliteScene[] = [],
  afterScenes: SatelliteScene[] = []
): AoiSubdivisionSummary {
  const totalAreaKm2 = calculateGeodesicArea(bbox).areaKm2;
  if (totalAreaKm2 < LARGE_AOI_SUBDIVISION_THRESHOLD_KM2) {
    const beforeCov = beforeScenes.some((s) => calculateBboxIntersection(bbox, s.bbox) >= 25);
    const afterCov = afterScenes.some((s) => calculateBboxIntersection(bbox, s.bbox) >= 25);
    return {
      isSubdivided: false,
      thresholdKm2: LARGE_AOI_SUBDIVISION_THRESHOLD_KM2,
      totalTiles: 1,
      beforeCoveredTiles: beforeCov ? 1 : 0,
      afterCoveredTiles: afterCov ? 1 : 0,
      jointCoveredTiles: beforeCov && afterCov ? 1 : 0,
      beforeCoveragePct: beforeCov ? 100 : 0,
      afterCoveragePct: afterCov ? 100 : 0,
      jointCoveragePct: beforeCov && afterCov ? 100 : 0,
      tiles: [
        {
          tileId: 'tile_r00_c00',
          row: 0,
          col: 0,
          bbox,
          center: [(bbox[1] + bbox[3]) / 2, (bbox[0] + bbox[2]) / 2],
          areaKm2: Number(totalAreaKm2.toFixed(2)),
          beforeCovered: beforeCov,
          afterCovered: afterCov,
          beforeSceneId: beforeScenes[0]?.id,
          afterSceneId: afterScenes[0]?.id,
        },
      ],
    };
  }

  // Choose balanced grid up to 4x4 = 16 tiles (~50km cells for a 40,000 km2 region)
  const gridDim = totalAreaKm2 >= 15_000 ? 4 : totalAreaKm2 >= 6_000 ? 3 : 2;
  const [minLng, minLat, maxLng, maxLat] = bbox;
  const lngStep = (maxLng - minLng) / gridDim;
  const latStep = (maxLat - minLat) / gridDim;

  const tiles: AoiTileCell[] = [];
  let beforeCoveredTiles = 0;
  let afterCoveredTiles = 0;
  let jointCoveredTiles = 0;

  for (let r = 0; r < gridDim; r++) {
    for (let c = 0; c < gridDim; c++) {
      const tBbox: [number, number, number, number] = [
        Number((minLng + c * lngStep).toFixed(5)),
        Number((minLat + r * latStep).toFixed(5)),
        Number((c === gridDim - 1 ? maxLng : minLng + (c + 1) * lngStep).toFixed(5)),
        Number((r === gridDim - 1 ? maxLat : minLat + (r + 1) * latStep).toFixed(5)),
      ];

      let bestB: SatelliteScene | undefined;
      let bestBCov = 0;
      for (const s of beforeScenes) {
        if (!s.thumbnailUrl) continue;
        const cov = calculateBboxIntersection(tBbox, s.bbox);
        if (cov > bestBCov) {
          bestBCov = cov;
          bestB = s;
        }
      }

      let bestA: SatelliteScene | undefined;
      let bestACov = 0;
      for (const s of afterScenes) {
        if (!s.thumbnailUrl) continue;
        const cov = calculateBboxIntersection(tBbox, s.bbox);
        if (cov > bestACov) {
          bestACov = cov;
          bestA = s;
        }
      }

      const bOk = bestBCov >= 20;
      const aOk = bestACov >= 20;
      if (bOk) beforeCoveredTiles++;
      if (aOk) afterCoveredTiles++;
      if (bOk && aOk) jointCoveredTiles++;

      tiles.push({
        tileId: `tile_r${String(r).padStart(2, '0')}_c${String(c).padStart(2, '0')}`,
        row: r,
        col: c,
        bbox: tBbox,
        center: [Number(((tBbox[1] + tBbox[3]) / 2).toFixed(5)), Number(((tBbox[0] + tBbox[2]) / 2).toFixed(5))],
        areaKm2: Number(calculateGeodesicArea(tBbox).areaKm2.toFixed(2)),
        beforeCovered: bOk,
        afterCovered: aOk,
        beforeSceneId: bOk ? bestB?.id : undefined,
        afterSceneId: aOk ? bestA?.id : undefined,
      });
    }
  }

  const totalTiles = tiles.length;
  const beforeCoveragePct = Number(((beforeCoveredTiles / totalTiles) * 100).toFixed(1));
  const afterCoveragePct = Number(((afterCoveredTiles / totalTiles) * 100).toFixed(1));
  const jointCoveragePct = Number(((jointCoveredTiles / totalTiles) * 100).toFixed(1));

  let incompleteCoverageNotice: string | undefined;
  if (jointCoveragePct < 100) {
    incompleteCoverageNotice =
      `Large AOI (~${Math.round(totalAreaKm2).toLocaleString()} km²) subdivided into ${totalTiles} deterministic tiles (${gridDim}x${gridDim}). ` +
      `Discovered STAC scenes jointly cover ${jointCoveredTiles}/${totalTiles} sub-tiles (${jointCoveragePct}%). Uncovered tiles are tracked explicitly rather than interpolated.`;
  }

  return {
    isSubdivided: true,
    thresholdKm2: LARGE_AOI_SUBDIVISION_THRESHOLD_KM2,
    totalTiles,
    beforeCoveredTiles,
    afterCoveredTiles,
    jointCoveredTiles,
    beforeCoveragePct,
    afterCoveragePct,
    jointCoveragePct,
    incompleteCoverageNotice,
    tiles,
  };
}
