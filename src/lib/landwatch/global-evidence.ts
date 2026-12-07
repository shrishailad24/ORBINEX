/**
 * ORBINEX LandWatch — Global Evidence, Geodesic Area & Reliability Decision Engine (TypeScript)
 *
 * Strictly separates:
 * - OBSERVED: Measured spectral/alignment indicators
 * - PREDICTED: AI interpretation + model provenance
 * - REFERENCE: External reference layers (ESA WorldCover / Dynamic World; never raw GT)
 * - ESTIMATED: Geodesic equal-area km² & percentages
 * - UNCERTAIN: Regions failing quality, resolution, alignment, OOD, or multi-sensor agreement
 */

import { type LandWatchObservation, type LandWatchProperty } from './types';

export type ReliabilityDecisionState = 'CONFIRMED' | 'PRELIMINARY' | 'INCONCLUSIVE';

export type ValidatedCoverageTier =
  | 'LOCAL_SUPERVISED_BENGALURU'
  | 'EXPERIMENTAL_OOD_DHUBRI'
  | 'OUTSIDE_VALIDATED_COVERAGE';

export interface ValidatedCoverageStatus {
  inValidatedScope: boolean;
  coverageTier: ValidatedCoverageTier;
  notice: string;
}

export interface GlobalEvidenceScorecard {
  imageQuality: 'GOOD' | 'DEGRADED' | 'REJECTED';
  imageAlignment: 'GOOD' | 'MODERATE' | 'POOR' | 'UNAVAILABLE';
  temporalConsistency: 'CONFIRMED_PERSISTENT' | 'SEASONAL_OR_SINGLE_PAIR' | 'CONTRADICTED' | 'UNAVAILABLE';
  multisensorVerification: 'AGREED' | 'DISAGREED' | 'SINGLE_SENSOR_ONLY';
  independentValidation: 'MATCHED' | 'DISAGREEMENT' | 'UNAVAILABLE';
  modelGeographicSuitability: 'SUPPORTED' | 'MODERATE_MULTI_BIOME' | 'OUT_OF_DOMAIN_HIGH_UNCERTAINTY';
}

export interface GlobalEvidenceAssessment {
  reportVersion: string;
  generatedAt: string;
  decisionState: ReliabilityDecisionState;
  qualityGateBlocked: boolean;
  decisionRationale: string;
  validatedCoverage: ValidatedCoverageStatus;
  scorecard: GlobalEvidenceScorecard;
  globalRegionZone: {
    latitudeBand: string;
    recommendedUtmZone: string;
    geodesicAreaKm2: number;
  };
  sections: {
    OBSERVED: Record<string, unknown>;
    PREDICTED: Record<string, unknown>;
    REFERENCE: Record<string, unknown>;
    ESTIMATED: Record<string, unknown>;
    UNCERTAIN: Record<string, unknown>;
  };
  limitations: string[];
}

const WGS84_RADIUS_M = 6378137.0;

/**
 * Exact spherical/ellipsoidal excess formula over WGS84 mean authlic/equatorial radius
 * matching geodesic polygon ring area cleanly across tropical, mid-latitude, and polar coordinates.
 */
export function computeWgs84PolygonAreaKm2(ringLonLat: Array<[number, number]>): number {
  if (!Array.isArray(ringLonLat) || ringLonLat.length < 3) return 0;
  let total = 0;
  const rad = Math.PI / 180;
  for (let i = 0; i < ringLonLat.length; i++) {
    const [lon1, lat1] = ringLonLat[i];
    const [lon2, lat2] = ringLonLat[(i + 1) % ringLonLat.length];
    total += (lon2 - lon1) * rad * (2 + Math.sin(lat1 * rad) + Math.sin(lat2 * rad));
  }
  const areaM2 = Math.abs((total * WGS84_RADIUS_M * WGS84_RADIUS_M) / 2);
  return Number((areaM2 / 1_000_000).toFixed(6));
}

export function recommendGlobalUtmCrs(lat: number, lon: number): string {
  if (lat >= 84) return 'EPSG:3413 (Polar Stereographic North)';
  if (lat <= -80) return 'EPSG:3031 (Polar Stereographic South)';
  const zone = Math.max(1, Math.min(60, Math.floor((lon + 180) / 6) + 1));
  return `EPSG:${(lat >= 0 ? 32600 : 32700) + zone}`;
}

export function classifyGlobalLatitudeBand(lat: number): string {
  const absLat = Math.abs(lat);
  if (absLat <= 23.44) return 'Tropical / Equatorial Belt';
  if (absLat <= 35) return 'Subtropical / Arid-Semiarid Belt';
  if (absLat <= 55) return 'Temperate Mid-Latitude Belt';
  return 'Boreal / High-Latitude Alpine-Polar Belt';
}

export function assessValidatedCoverage(lat: number, lon: number): ValidatedCoverageStatus {
  const inBengaluru = lat >= 12.6 && lat <= 13.4 && lon >= 77.2 && lon <= 78.1;
  if (inBengaluru) {
    return {
      inValidatedScope: true,
      coverageTier: 'LOCAL_SUPERVISED_BENGALURU',
      notice: 'Within locally supervised Bengaluru benchmark scope (~75.2–75.7% OA in Phase 8/9 holdouts); still requires independent ground confirmation.',
    };
  }
  const inDhubriExperimental = lat >= 25.7 && lat <= 26.4 && lon >= 89.6 && lon <= 90.4;
  if (inDhubriExperimental) {
    return {
      inValidatedScope: false,
      coverageTier: 'EXPERIMENTAL_OOD_DHUBRI',
      notice: 'Experimental OOD benchmark zone (Dhubri floodplain): Phase 9 accuracy is ~56–57% OA on 2021 and ~35–37% OA on 2020; treat outputs as exploratory only.',
    };
  }
  return {
    inValidatedScope: false,
    coverageTier: 'OUTSIDE_VALIDATED_COVERAGE',
    notice: 'Outside validated geographic model coverage (model supervised only on Bengaluru, tested experimentally on Dhubri). Do not treat model confidence as accuracy.',
  };
}

export function buildGlobalEvidenceAssessment(
  property: LandWatchProperty,
  observation: LandWatchObservation | null,
): GlobalEvidenceAssessment {
  const ring = property.geometry?.coordinates?.[0] || [];
  const [centerLat, centerLng] = property.metrics?.center || [0, 0];
  const geodesicKm2 = ring.length >= 3 ? computeWgs84GeodesicSafeKm2(ring, property.metrics?.areaKm2 ?? 0) : Number((property.metrics?.areaKm2 ?? 0).toFixed(6));
  const validatedCoverage = assessValidatedCoverage(centerLat, centerLng);

  if (!observation) {
    return {
      reportVersion: 'ORBINEX-Global-Evidence-v2',
      generatedAt: new Date().toISOString(),
      decisionState: 'INCONCLUSIVE',
      qualityGateBlocked: false,
      decisionRationale: 'No observation has been executed yet for this AOI.',
      validatedCoverage,
      scorecard: {
        imageQuality: 'REJECTED',
        imageAlignment: 'UNAVAILABLE',
        temporalConsistency: 'UNAVAILABLE',
        multisensorVerification: 'SINGLE_SENSOR_ONLY',
        independentValidation: 'UNAVAILABLE',
        modelGeographicSuitability:
          validatedCoverage.coverageTier === 'LOCAL_SUPERVISED_BENGALURU'
            ? 'SUPPORTED'
            : validatedCoverage.coverageTier === 'EXPERIMENTAL_OOD_DHUBRI'
              ? 'MODERATE_MULTI_BIOME'
              : 'OUT_OF_DOMAIN_HIGH_UNCERTAINTY',
      },
      globalRegionZone: {
        latitudeBand: classifyGlobalLatitudeBand(centerLat),
        recommendedUtmZone: recommendGlobalUtmCrs(centerLat, centerLng),
        geodesicAreaKm2: geodesicKm2,
      },
      sections: {
        OBSERVED: { geodesicAreaKm2: geodesicKm2 },
        PREDICTED: {},
        REFERENCE: { status: 'UNAVAILABLE' },
        ESTIMATED: {},
        UNCERTAIN: {
          reason: 'No satellite imagery analysis executed yet.',
          validatedCoverageNotice: validatedCoverage.notice,
        },
      },
      limitations: [
        'Run an image availability and change analysis check before relying on results.',
        validatedCoverage.notice,
      ],
    };
  }

  const validOverlap = observation.qualityIndicators?.validOverlapPct ?? observation.qualityIndicators?.aoiCoveragePct ?? 0;
  const cloudPct = observation.cloudCoverPct ?? 0;
  const rmse = observation.qualityIndicators?.rmsePixels ?? null;

  const imageQuality: GlobalEvidenceScorecard['imageQuality'] =
    validOverlap < 25 || observation.lifecycleStatus === 'IMAGE_UNSUITABLE'
      ? 'REJECTED'
      : validOverlap < 70 || cloudPct > 45
        ? 'DEGRADED'
        : 'GOOD';

  const imageAlignment: GlobalEvidenceScorecard['imageAlignment'] =
    observation.coRegistrationStatus === 'FAILED' || observation.coRegistrationStatus === 'POOR'
      ? 'POOR'
      : observation.coRegistrationStatus === 'UNAVAILABLE' || observation.coRegistrationStatus === 'NOT_RUN'
        ? 'UNAVAILABLE'
        : rmse !== null && rmse > 0.75
          ? 'MODERATE'
          : 'GOOD';

  const t1 = observation.previousAcquisitionDate ? Date.parse(observation.previousAcquisitionDate) : NaN;
  const t2 = observation.acquisitionDate ? Date.parse(observation.acquisitionDate) : NaN;
  const dateGap = Number.isFinite(t1) && Number.isFinite(t2) ? Math.round(Math.abs(t2 - t1) / 86_400_000) : null;
  const temporalConsistency: GlobalEvidenceScorecard['temporalConsistency'] =
    dateGap !== null && dateGap > 1460
      ? 'SEASONAL_OR_SINGLE_PAIR'
      : observation.beforeSceneId && observation.sceneId
        ? 'SEASONAL_OR_SINGLE_PAIR'
        : 'UNAVAILABLE';

  const gsdM = observation.gsdMeters ?? 10;
  const uncertaintyVal = observation.uncertainty ?? null;
  const geoSuitability: GlobalEvidenceScorecard['modelGeographicSuitability'] =
    (uncertaintyVal !== null && uncertaintyVal >= 0.45) ||
    observation.lifecycleStatus === 'INCONCLUSIVE' ||
    validatedCoverage.coverageTier === 'OUTSIDE_VALIDATED_COVERAGE'
      ? 'OUT_OF_DOMAIN_HIGH_UNCERTAINTY'
      : validatedCoverage.coverageTier === 'LOCAL_SUPERVISED_BENGALURU'
        ? 'SUPPORTED'
        : 'MODERATE_MULTI_BIOME';

  const qualityGateBlocked =
    imageQuality === 'REJECTED' || imageAlignment === 'POOR' || observation.lifecycleStatus === 'IMAGE_UNSUITABLE';

  let decisionState: ReliabilityDecisionState = 'PRELIMINARY';
  let decisionRationale = validatedCoverage.inValidatedScope
    ? 'Possible surface change signal passed pre-inference quality and alignment checks, but independent reference sampling is unavailable.'
    : 'Spectral/model screening completed, but parcel is outside validated geographic coverage and lacks independent reference verification.';

  if (qualityGateBlocked) {
    decisionState = 'INCONCLUSIVE';
    decisionRationale = 'Inconclusive (quality gate blocked): input imagery failed resolution suitability, valid overlap, or co-registration checks.';
  } else if (
    observation.lifecycleStatus === 'INCONCLUSIVE' ||
    (uncertaintyVal !== null && uncertaintyVal >= 0.45) ||
    observation.lifecycleStatus === 'PROVIDER_FAILURE'
  ) {
    decisionState = 'INCONCLUSIVE';
    decisionRationale =
      'Long acquisition baseline, high seasonal/OOD uncertainty, cloud contamination, or alignment uncertainty prevents a reliable finding.';
  }

  const limitations = [
    ...(observation.suitabilityDetails?.limitations || []),
    ...(gsdM > 2.5
      ? [`At ${gsdM}m GSD, individual small building footprints cannot be confirmed without VHR (<=2.5m) verification.`]
      : []),
    validatedCoverage.notice,
    'Model confidence is not ground-truth accuracy; independent reference sampling is required before formal land-use action.',
  ];

  return {
    reportVersion: 'ORBINEX-Global-Evidence-v2',
    generatedAt: new Date().toISOString(),
    decisionState,
    qualityGateBlocked,
    decisionRationale,
    validatedCoverage,
    scorecard: {
      imageQuality,
      imageAlignment,
      temporalConsistency,
      multisensorVerification: 'SINGLE_SENSOR_ONLY',
      independentValidation: 'UNAVAILABLE',
      modelGeographicSuitability: geoSuitability,
    },
    globalRegionZone: {
      latitudeBand: classifyGlobalLatitudeBand(centerLat),
      recommendedUtmZone: recommendGlobalUtmCrs(centerLat, centerLng),
      geodesicAreaKm2: geodesicKm2,
    },
    sections: {
      OBSERVED: {
        sensor: observation.sensor,
        gsdMeters: gsdM,
        beforeDate: observation.previousAcquisitionDate,
        afterDate: observation.acquisitionDate,
        validOverlapPct: validOverlap,
        cloudCoverPct: cloudPct,
        coRegistrationStatus: observation.coRegistrationStatus,
        coRegistrationRmsePx: rmse,
      },
      PREDICTED: {
        modelProvenance: observation.modelProvenance || null,
        lifecycleStatus: observation.lifecycleStatus,
        changeBreakdown: observation.changeBreakdown || null,
      },
      REFERENCE: {
        status: 'UNAVAILABLE',
        note: 'No external field survey or certified ground-truth sample linked to this parcel.',
      },
      ESTIMATED: {
        geodesicAoiAreaKm2: geodesicKm2,
        changedAreaM2: observation.changeSummary?.changedAreaM2 ?? 0,
        changedPct: observation.changeSummary?.changedPct ?? 0,
        vegetationLossPct: observation.changeBreakdown?.vegetationLossPct ?? 0,
        waterShiftPct: observation.changeBreakdown?.waterShiftPct ?? 0,
        builtupDisturbancePct: observation.changeBreakdown?.builtupDisturbancePct ?? 0,
      },
      UNCERTAIN: {
        uncertaintyScore: uncertaintyVal,
        confidenceScoreNotAccuracy: observation.confidence,
        notes: observation.plainSummary || 'Confirm visually and across multiple dates.',
      },
    },
    limitations: Array.from(new Set(limitations)),
  };
}

function computeWgs84GeodesicSafeKm2(ring: number[][], fallbackKm2: number): number {
  const pairs: Array<[number, number]> = ring
    .filter((pt) => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
    .map((pt) => [Number(pt[0]), Number(pt[1])]);
  const km2 = computeWgs84PolygonAreaKm2(pairs);
  return km2 > 0 ? km2 : fallbackKm2;
}
