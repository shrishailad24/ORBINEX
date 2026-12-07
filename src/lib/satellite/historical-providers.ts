/**
 * ORBINEX — Historical Satellite Imagery Providers & Comparison Helpers
 * Executes validated dual-temporal scene matching, keeps public vs. commercial VHR
 * strictly separated, subdivides large AOIs, and surfaces explicit error diagnostics.
 */

import {
  type HistoricalComparisonPair,
  type HistoricalObservationSlot,
  type SatelliteErrorCode,
  type SatellitePlatform,
  type SatelliteScene,
} from './types';
import {
  bboxToQuadCoordinates,
  searchSatelliteScenesWithDiagnostics,
  type StacSearchResultWithDiagnostics,
} from './stac-client';
import { satelliteRegistry, type NormalizedSatelliteObservation } from './providers';
import { pointToBbox, isValidDateString, validateBbox } from './security';
import { buildLargeAoiSubdivision } from './aoi';
import { calculateGeodesicArea, calculateBboxIntersection } from './providers/small-area-evaluator';

export const STANDARD_TEMPORAL_TOLERANCE_DAYS = 30;

export interface HistoricalComparisonOptions {
  windowDays?: number;
  maxCloudCover?: number;
  minCoveragePct?: number;
}

export interface StrategicLocationPreset {
  id: string;
  name: string;
  region: string;
  country: string;
  lat: number;
  lng: number;
  defaultZoom: number;
  description: string;
  suggestedBeforeDate: string;
  suggestedAfterDate: string;
}

export const STRATEGIC_PRESETS: StrategicLocationPreset[] = [
  {
    id: 'dhubri-assam',
    name: 'Dhubri Riverine Border',
    region: 'Assam',
    country: 'India',
    lat: 26.02,
    lng: 89.98,
    defaultZoom: 13,
    description: 'Brahmaputra riverine chars and rapid cross-border settlement expansion monitoring.',
    suggestedBeforeDate: '2020-01-15',
    suggestedAfterDate: '2024-01-15',
  },
  {
    id: 'bengaluru-urban',
    name: 'Bengaluru Peri-Urban Fringe',
    region: 'Karnataka',
    country: 'India',
    lat: 12.9716,
    lng: 77.5946,
    defaultZoom: 13,
    description: 'Rapid infrastructure expansion, tech corridor sprawl, and lake encroachment tracking.',
    suggestedBeforeDate: '2019-01-15',
    suggestedAfterDate: '2024-01-15',
  },
  {
    id: 'western-ghats',
    name: 'Western Ghats Forest Canopy',
    region: 'Karnataka / Kerala',
    country: 'India',
    lat: 13.50,
    lng: 75.25,
    defaultZoom: 12,
    description: 'Protected biosphere monitoring for forest-cover loss, road cutting, and clearing detection.',
    suggestedBeforeDate: '2020-02-01',
    suggestedAfterDate: '2024-02-01',
  },
  {
    id: 'prayagraj-sangam',
    name: 'Prayagraj Sangam (Maha Kumbh)',
    region: 'Uttar Pradesh',
    country: 'India',
    lat: 25.43,
    lng: 81.88,
    defaultZoom: 13,
    description: 'Riverbank morphological changes and massive temporary settlement infrastructure development.',
    suggestedBeforeDate: '2024-11-01',
    suggestedAfterDate: '2025-01-15',
  },
];

export function getGibsTileUrl(date: string): string {
  const cleanDate = date.split('T')[0];
  return `https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_SNPP_CorrectedReflectance_TrueColor/default/${cleanDate}/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpg`;
}

export function getWaybackTileUrl(date: string): string {
  const cleanDate = date.split('T')[0];
  return `https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/WMTS/1.0.0/default/default/GoogleMapsCompatible/{z}/{y}/{x}?date=${cleanDate}`;
}

function selectBestOverlappingPair(
  beforeCandidates: SatelliteScene[],
  afterCandidates: SatelliteScene[],
  focalLat: number,
  focalLng: number,
  targetBeforeDate?: string,
  targetAfterDate?: string,
  aoiBbox?: [number, number, number, number]
): [SatelliteScene | null, SatelliteScene | null] {
  if (!beforeCandidates.length && !afterCandidates.length) return [null, null];
  if (!beforeCandidates.length) return [null, afterCandidates[0]];
  if (!afterCandidates.length) return [beforeCandidates[0], null];

  const beforeTargetTime = targetBeforeDate ? Date.parse(targetBeforeDate) : null;
  const afterTargetTime = targetAfterDate ? Date.parse(targetAfterDate) : null;

  let bestScore = -Infinity;
  let bestPair: [SatelliteScene, SatelliteScene] = [beforeCandidates[0], afterCandidates[0]];

  for (const b of beforeCandidates) {
    const bBox = b.bbox;
    const bContains = bBox ? (focalLng >= bBox[0] && focalLng <= bBox[2] && focalLat >= bBox[1] && focalLat <= bBox[3]) : false;
    const deltaDaysB = beforeTargetTime && b.datetime ? Math.abs(Date.parse(b.datetime) - beforeTargetTime) / 86400000 : 0;
    const aoiCoverB = aoiBbox ? calculateBboxIntersection(aoiBbox, bBox) / 100 : 1.0;

    for (const a of afterCandidates) {
      const isIdentical = (b.id && a.id && b.id === a.id) || (b.thumbnailUrl && a.thumbnailUrl && b.thumbnailUrl === a.thumbnailUrl);
      const aBox = a.bbox;
      const aContains = aBox ? (focalLng >= aBox[0] && focalLng <= aBox[2] && focalLat >= aBox[1] && focalLat <= aBox[3]) : false;
      const deltaDaysA = afterTargetTime && a.datetime ? Math.abs(Date.parse(a.datetime) - afterTargetTime) / 86400000 : 0;
      const aoiCoverA = aoiBbox ? calculateBboxIntersection(aoiBbox, aBox) / 100 : 1.0;

      let overlapArea = 0;
      let iou = 0;
      if (bBox && aBox) {
        const minX = Math.max(bBox[0], aBox[0]);
        const minY = Math.max(bBox[1], aBox[1]);
        const maxX = Math.min(bBox[2], aBox[2]);
        const maxY = Math.min(bBox[3], aBox[3]);
        if (maxX > minX && maxY > minY) {
          const inter = (maxX - minX) * (maxY - minY);
          const areaB = (bBox[2] - bBox[0]) * (bBox[3] - bBox[1]);
          const areaA = (aBox[2] - aBox[0]) * (aBox[3] - aBox[1]);
          const union = areaB + areaA - inter;
          iou = union > 0 ? inter / union : 0;
          overlapArea = inter;
        }
      }

      let score = 0;
      if (bContains) score += 600;
      if (aContains) score += 600;
      score += iou * 400;
      if (overlapArea > 0) score += 150;

      if (aoiCoverB >= 0.85) score += 1500;
      else if (aoiCoverB < 0.65) score -= (1.0 - aoiCoverB) * 4000;

      if (aoiCoverA >= 0.85) score += 1500;
      else if (aoiCoverA < 0.65) score -= (1.0 - aoiCoverA) * 4000;

      score -= deltaDaysB * 8;
      score -= deltaDaysA * 8;

      if (isIdentical) score -= 50000;

      if (typeof b.cloudCover === 'number') score -= b.cloudCover * 1.5;
      if (typeof a.cloudCover === 'number') score -= a.cloudCover * 1.5;

      if (score > bestScore) {
        bestScore = score;
        bestPair = [b, a];
      }
    }
  }

  return bestPair;
}

function getRecoveryHint(code?: SatelliteErrorCode): string {
  switch (code) {
    case 'PROVIDER_TIMEOUT':
    case 'PROVIDER_UNREACHABLE':
      return 'Retry search or switch STAC provider.';
    case 'CLOUD_THRESHOLD_EXCEEDED':
      return 'Increase Max Cloud Cover slider or switch to cloud-penetrating Sentinel-1 SAR.';
    case 'AOI_NOT_COVERED':
      return 'Adjust AOI boundaries or expand temporal window to gather adjacent passes.';
    case 'COMMERCIAL_CREDENTIALS_MISSING':
      return 'Configure vendor API credentials in server environment or select public Sentinel-2 / Landsat.';
    case 'INVALID_DATE_RANGE':
      return 'Ensure Comparison Date is chronologically later than Historical Date.';
    case 'NO_SCENES_IN_TEMPORAL_WINDOW':
    default:
      return 'Expand search window (e.g. ±30d or ±60d) or select another sensor.';
  }
}

function buildSlotDiagnostics(params: {
  targetDate: string;
  scene: SatelliteScene | null;
  searchResult: StacSearchResultWithDiagnostics;
  isIdentical: boolean;
}): HistoricalObservationSlot {
  const { targetDate, scene, searchResult, isIdentical } = params;
  const hasValid = Boolean(scene && scene.thumbnailUrl && !isIdentical);
  const deltaDays = scene?.datetime
    ? Math.round(Math.abs(Date.parse(scene.datetime) - Date.parse(targetDate)) / 86400000)
    : undefined;

  let code: SatelliteErrorCode | undefined;
  let reason: string | undefined;
  if (!scene) {
    code = searchResult.errorCode || 'NO_SCENES_IN_TEMPORAL_WINDOW';
    reason = searchResult.errorDetail || 'No suitable satellite observation found in configured date window.';
  } else if (!scene.thumbnailUrl) {
    code = 'ASSET_NOT_ACCESSIBLE';
    reason = `Scene ${scene.id} metadata discovered, but quicklook/raster asset URL is inaccessible.`;
  } else if (isIdentical) {
    code = 'IDENTICAL_OBSERVATIONS';
    reason = 'Both dates resolved to identical satellite imagery. Genuine multi-temporal comparison unavailable.';
  }

  const windowTol = searchResult.searchWindowUsed.windowDays || STANDARD_TEMPORAL_TOLERANCE_DAYS;
  let temporalWarning: string | undefined;
  if (deltaDays != null && hasValid) {
    if (deltaDays > STANDARD_TEMPORAL_TOLERANCE_DAYS) {
      temporalWarning = `Actual observation is ${deltaDays}d from target date (exceeds ±${STANDARD_TEMPORAL_TOLERANCE_DAYS}-day tolerance). Nearest valid pass.`;
    } else if (deltaDays > 14) {
      temporalWarning = `Actual pass is ${deltaDays}d from target date`;
    }
  }

  return {
    targetDate,
    actualAcquisitionDate: scene?.datetime ? scene.datetime.slice(0, 10) : undefined,
    matchedScene: hasValid ? scene : null,
    tileUrl: getGibsTileUrl(targetDate),
    hasValidObservation: hasValid,
    deltaDays,
    isOutOfTolerance: deltaDays != null && deltaDays > Math.max(STANDARD_TEMPORAL_TOLERANCE_DAYS, windowTol),
    unavailabilityCode: code,
    unavailabilityReason: reason,
    recoveryAction: code ? getRecoveryHint(code) : undefined,
    retryable: searchResult.retryable,
    temporalWarning,
    lifecycleState: hasValid ? scene!.lifecycleState || 'ASSET_ACCESSIBLE' : 'DISCOVERED',
    providerDiagnostics: searchResult.providersQueried,
    searchWindowDays: searchResult.searchWindowUsed.windowDays,
  };
}

/**
 * Builds a dual-date historical satellite comparison pair for any coordinates and dates.
 */
export async function buildHistoricalComparison(
  lat: number,
  lng: number,
  beforeDate: string,
  afterDate: string,
  platform: 'Sentinel-2' | 'Sentinel-1' | 'Landsat' | 'NASA-GIBS' | 'Pléiades Neo' | 'SkySat' | 'WorldView' | 'WorldView-3' | 'High-Res' = 'Sentinel-2',
  radiusKm: number = 10,
  bbox?: [number, number, number, number],
  options: HistoricalComparisonOptions = {}
): Promise<HistoricalComparisonPair> {
  const cleanBefore = beforeDate.split('T')[0];
  const cleanAfter = afterDate.split('T')[0];
  const windowDays = Math.max(0, Math.min(180, options.windowDays ?? 30));
  const maxCloudCover = options.maxCloudCover ?? 35;
  const minCoveragePct = options.minCoveragePct ?? 0;

  const effectiveBbox: [number, number, number, number] =
    (bbox && validateBbox(bbox)) || pointToBbox(lat, lng, radiusKm || 10);
  const aoiAreaKm2 = Number(calculateGeodesicArea(effectiveBbox).areaKm2.toFixed(2));
  const locationLabel = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lng).toFixed(2)}°${lng >= 0 ? 'E' : 'W'}`;

  // Date Validation Gate: comparison date must be chronologically after historical date
  if (!isValidDateString(cleanBefore) || !isValidDateString(cleanAfter) || Date.parse(cleanAfter) <= Date.parse(cleanBefore)) {
    const invMsg = `Invalid temporal comparison dates: Historical (${cleanBefore}) must precede Comparison (${cleanAfter}).`;
    const slotBase = (targetDate: string): HistoricalObservationSlot => ({
      targetDate,
      matchedScene: null,
      hasValidObservation: false,
      unavailabilityCode: 'INVALID_DATE_RANGE',
      unavailabilityReason: invMsg,
      recoveryAction: getRecoveryHint('INVALID_DATE_RANGE'),
      retryable: false,
      searchWindowDays: windowDays,
    });
    return {
      locationName: locationLabel,
      center: { lat, lng },
      zoom: 13,
      before: slotBase(cleanBefore),
      after: slotBase(cleanAfter),
      spatialAlignmentStatus: 'UNAVAILABLE',
      aoiAreaKm2,
      searchConfig: { windowDays, maxCloudCover, minCoveragePct, platform },
      error: {
        code: 'INVALID_DATE_RANGE',
        message: invMsg,
        recoveryAction: getRecoveryHint('INVALID_DATE_RANGE'),
        retryable: false,
      },
    };
  }

  if (platform === 'NASA-GIBS') {
    return {
      locationName: locationLabel,
      center: { lat, lng },
      zoom: 12,
      before: {
        targetDate: cleanBefore,
        actualAcquisitionDate: cleanBefore,
        matchedScene: null,
        tileUrl: getGibsTileUrl(cleanBefore),
        hasValidObservation: true,
        lifecycleState: 'ASSET_ACCESSIBLE',
      },
      after: {
        targetDate: cleanAfter,
        actualAcquisitionDate: cleanAfter,
        matchedScene: null,
        tileUrl: getGibsTileUrl(cleanAfter),
        hasValidObservation: true,
        lifecycleState: 'ASSET_ACCESSIBLE',
      },
      spatialAlignmentStatus: 'ALIGNED',
      aoiAreaKm2,
      searchConfig: { windowDays, maxCloudCover, minCoveragePct, platform },
    };
  }

  // Commercial VHR Platforms: strictly separated from public Sentinel-2 imagery!
  if (platform === 'Pléiades Neo' || platform === 'SkySat' || platform === 'WorldView' || platform === 'WorldView-3') {
    const providerId =
      platform === 'Pléiades Neo'
        ? 'airbus-oneatlas'
        : platform === 'SkySat'
          ? 'planet-data'
          : 'maxar-ard';

    const adapter = satelliteRegistry.getAdapter(providerId);
    const status = adapter ? await adapter.getStatus() : null;

    if (!status?.isConfigured) {
      const msg = `${status?.name || platform} commercial API credentials (${status?.configuredEnvVar || 'API_KEY'}) are not configured on the server. Public imagery is never substituted into commercial VHR observations.`;
      const makeUnconfiguredSlot = (targetDate: string): HistoricalObservationSlot => ({
        targetDate,
        matchedScene: null,
        hasValidObservation: false,
        unavailabilityCode: 'COMMERCIAL_CREDENTIALS_MISSING',
        unavailabilityReason: msg,
        recoveryAction: `Set ${status?.configuredEnvVar || 'provider API credentials'} or switch Constellation / Sensor to Sentinel-2 (10m) or Landsat (30m) for live public imagery.`,
        retryable: false,
        searchWindowDays: windowDays,
      });

      return {
        locationName: locationLabel,
        center: { lat, lng },
        zoom: 15,
        before: makeUnconfiguredSlot(cleanBefore),
        after: makeUnconfiguredSlot(cleanAfter),
        spatialAlignmentStatus: 'UNAVAILABLE',
        aoiAreaKm2,
        searchConfig: { windowDays, maxCloudCover, minCoveragePct, platform },
        error: {
          code: 'COMMERCIAL_CREDENTIALS_MISSING',
          message: msg,
          recoveryAction: 'Use Commercial VHR Archive Discovery (AI-04) for quotation checks, or switch sensor to Sentinel-2 / Landsat.',
          retryable: false,
        },
      };
    }

    const [beforeRes, afterRes] = await Promise.all([
      satelliteRegistry.searchAll({
        lat,
        lng,
        bbox: effectiveBbox,
        radiusKm,
        targetDate: cleanBefore,
        maxCloudCover,
        providerFilter: [providerId],
        limit: 5,
      }),
      satelliteRegistry.searchAll({
        lat,
        lng,
        bbox: effectiveBbox,
        radiusKm,
        targetDate: cleanAfter,
        maxCloudCover,
        providerFilter: [providerId],
        limit: 5,
      }),
    ]);

    const toScene = (obs: NormalizedSatelliteObservation | null): SatelliteScene | null => {
      if (!obs || !obs.isRasterAvailable || !obs.thumbnailUrl) return null;
      return {
        id: obs.id,
        platform: (obs.satellite as SatellitePlatform) || platform,
        modality: obs.modality,
        collection: obs.productLevel,
        datetime: obs.acquisitionDate,
        cloudCover: obs.cloudCover,
        bbox: obs.bbox,
        coordinates: bboxToQuadCoordinates(obs.bbox),
        thumbnailUrl: obs.thumbnailUrl,
        visualUrl: obs.visualUrl || obs.thumbnailUrl,
        providerId: obs.providerId,
        providerName: obs.providerName,
        aoiCoveragePct: obs.aoiIntersectionPercent,
        availableBands: obs.bands,
        lifecycleState: obs.isRasterAvailable ? 'ASSET_ACCESSIBLE' : 'DISCOVERED',
        metadata: {
          resolutionMeters: obs.gsdMeters,
          instrument: obs.sensor,
        },
      };
    };

    const sBefore = toScene(beforeRes.rankedBestObservation);
    const sAfter = toScene(afterRes.rankedBestObservation);
    const isIdent = Boolean(sBefore && sAfter && sBefore.id === sAfter.id);

    const emptyDiag = (id: string, name: string, count: number): StacSearchResultWithDiagnostics => ({
      scenes: [],
      errorCode: count > 0 ? 'ASSET_NOT_ACCESSIBLE' : 'NO_SCENES_IN_TEMPORAL_WINDOW',
      errorDetail: count > 0
        ? 'Commercial archive record matched AOI, but quicklook/raster preview URL is absent or unlicensed.'
        : 'No commercial archive scene matched AOI & date filters.',
      retryable: false,
      providersQueried: [{
        providerId: id,
        providerName: name,
        endpoint: id,
        collections: [platform],
        status: 'ok',
        latencyMs: 0,
        rawFeatureCount: count,
        usableSceneCount: count,
      }],
      searchWindowUsed: { from: cleanBefore, to: cleanAfter, windowDays, expanded: false },
    });

    return {
      locationName: locationLabel,
      center: { lat, lng },
      zoom: 15,
      before: buildSlotDiagnostics({
        targetDate: cleanBefore,
        scene: sBefore,
        searchResult: emptyDiag(providerId, status.name, beforeRes.totalObservationsFound),
        isIdentical: isIdent,
      }),
      after: buildSlotDiagnostics({
        targetDate: cleanAfter,
        scene: sAfter,
        searchResult: emptyDiag(providerId, status.name, afterRes.totalObservationsFound),
        isIdentical: isIdent,
      }),
      temporalGapDays: sBefore?.datetime && sAfter?.datetime
        ? Math.round(Math.abs(Date.parse(sAfter.datetime) - Date.parse(sBefore.datetime)) / 86400000)
        : undefined,
      spatialAlignmentStatus: sBefore && sAfter && !isIdent ? 'ALIGNED' : 'UNAVAILABLE',
      aoiAreaKm2,
      searchConfig: { windowDays, maxCloudCover, minCoveragePct, platform },
    };
  }

  // Open Public STAC Search (Sentinel-2 / Sentinel-1 / Landsat / High-Res fallback)
  const searchPlatform: SatellitePlatform = platform === 'High-Res' ? 'Sentinel-2' : (platform as SatellitePlatform);
  const [beforeDiag, afterDiag] = await Promise.all([
    searchSatelliteScenesWithDiagnostics({
      lat,
      lng,
      targetDate: cleanBefore,
      windowDays,
      platform: searchPlatform,
      radiusKm,
      bbox: effectiveBbox,
      maxCloudCover: searchPlatform === 'Sentinel-1' ? undefined : maxCloudCover,
      minCoveragePct,
      limit: 50,
    }),
    searchSatelliteScenesWithDiagnostics({
      lat,
      lng,
      targetDate: cleanAfter,
      windowDays,
      platform: searchPlatform,
      radiusKm,
      bbox: effectiveBbox,
      maxCloudCover: searchPlatform === 'Sentinel-1' ? undefined : maxCloudCover,
      minCoveragePct,
      limit: 50,
    }),
  ]);

  const [beforeScene, afterScene] = selectBestOverlappingPair(
    beforeDiag.scenes,
    afterDiag.scenes,
    lat,
    lng,
    cleanBefore,
    cleanAfter,
    effectiveBbox
  );

  const isIdentical = Boolean(
    beforeScene &&
    afterScene &&
    (beforeScene.id === afterScene.id || (beforeScene.thumbnailUrl && beforeScene.thumbnailUrl === afterScene.thumbnailUrl))
  );

  const beforeSlot = buildSlotDiagnostics({
    targetDate: cleanBefore,
    scene: beforeScene,
    searchResult: beforeDiag,
    isIdentical,
  });
  const afterSlot = buildSlotDiagnostics({
    targetDate: cleanAfter,
    scene: afterScene,
    searchResult: afterDiag,
    isIdentical,
  });

  const hasValidBefore = Boolean(beforeSlot.hasValidObservation);
  const hasValidAfter = Boolean(afterSlot.hasValidObservation);

  let temporalGapDays: number | undefined;
  let temporalAnomalyWarning: string | undefined;
  if (beforeScene?.datetime && afterScene?.datetime && !isIdentical) {
    temporalGapDays = Math.round(Math.abs(Date.parse(afterScene.datetime) - Date.parse(beforeScene.datetime)) / 86400000);
    if (temporalGapDays > 1460) {
      temporalAnomalyWarning = `Extended multi-year gap (${(temporalGapDays / 365.25).toFixed(1)} years / ${temporalGapDays} days). Ecological succession and seasonal shifts apply.`;
    }
  }

  // Subdivide mega-AOIs (>= 2,500 km², e.g., 40,000 km²) and report tile coverage honestly
  const aoiSubdivision = buildLargeAoiSubdivision(effectiveBbox, beforeDiag.scenes, afterDiag.scenes);
  const alignmentStatus =
    hasValidBefore && hasValidAfter
      ? aoiSubdivision.isSubdivided && aoiSubdivision.jointCoveragePct < 85
        ? 'PARTIAL'
        : 'ALIGNED'
      : 'UNAVAILABLE';

  return {
    locationName: locationLabel,
    center: { lat, lng },
    zoom: 13,
    before: beforeSlot,
    after: afterSlot,
    temporalGapDays,
    temporalAnomalyWarning,
    spatialAlignmentStatus: alignmentStatus,
    aoiAreaKm2,
    aoiSubdivision,
    searchConfig: { windowDays, maxCloudCover, minCoveragePct, platform },
  };
}
