import { STRATEGIC_PRESETS } from '@/lib/satellite/historical-providers';
import { calculateGeodesicArea } from '@/lib/satellite/providers/small-area-evaluator';

export interface GeeGeoJsonPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export interface DhubriPilotAoiConfig {
  id: string;
  name: string;
  region: string;
  country: string;
  crs: 'EPSG:4326';
  source: string;
  verified: false;
  isApproximate: true;
  boundaryNote: string;
  center: { lat: number; lng: number };
  radiusKm: number;
  bbox: [number, number, number, number];
  geojson: GeeGeoJsonPolygon;
  areaKm2: number;
  defaultBeforeWindow: { start: string; end: string };
  defaultAfterWindow: { start: string; end: string };
}

export function bboxToPolygonGeoJson(bbox: [number, number, number, number]): GeeGeoJsonPolygon {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return {
    type: 'Polygon',
    coordinates: [
      [
        [minLng, minLat],
        [maxLng, minLat],
        [maxLng, maxLat],
        [minLng, maxLat],
        [minLng, minLat],
      ],
    ],
  };
}

/**
 * Returns the configurable Dhubri Pilot AOI grounded strictly in the existing
 * `dhubri-assam` preset in `src/lib/satellite/historical-providers.ts`.
 */
export function getDhubriPilotAoi(radiusKm = 10): DhubriPilotAoiConfig {
  const preset = STRATEGIC_PRESETS.find((p) => p.id === 'dhubri-assam');
  if (!preset) {
    throw new Error('Verified Dhubri preset (dhubri-assam) not found in repository presets');
  }

  const clampedRadiusKm = Math.max(1, Math.min(25, Number(radiusKm) || 10));
  const dLat = clampedRadiusKm / 111.32;
  const dLng = clampedRadiusKm / (111.32 * Math.cos((preset.lat * Math.PI) / 180));

  const bbox: [number, number, number, number] = [
    Number((preset.lng - dLng).toFixed(6)),
    Number((preset.lat - dLat).toFixed(6)),
    Number((preset.lng + dLng).toFixed(6)),
    Number((preset.lat + dLat).toFixed(6)),
  ];

  const geodesic = calculateGeodesicArea(bbox);

  return {
    id: preset.id,
    name: preset.name,
    region: preset.region,
    country: preset.country,
    crs: 'EPSG:4326',
    source: 'ORBINEX Repository Preset: dhubri-assam (src/lib/satellite/historical-providers.ts)',
    verified: false,
    isApproximate: true,
    boundaryNote:
      'Approximate 10 km buffer pilot AOI around preset coordinates (lat 26.02, lng 89.98); requires authoritative administrative/border confirmation before official reporting.',
    center: { lat: preset.lat, lng: preset.lng },
    radiusKm: clampedRadiusKm,
    bbox,
    geojson: bboxToPolygonGeoJson(bbox),
    areaKm2: Number(geodesic.areaKm2.toFixed(2)),
    defaultBeforeWindow: { start: '2020-01-01', end: '2020-04-01' },
    defaultAfterWindow: { start: '2024-01-01', end: '2024-04-01' },
  };
}
