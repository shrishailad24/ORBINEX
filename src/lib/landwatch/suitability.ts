/**
 * ORBINEX LandWatch — Resolution-Aware Observability Engine
 *
 * Strictly gates satellite change detection before execution by checking:
 * - Property dimensions, area, and elongation against sensor Ground Sample Distance (GSD)
 * - Boundary mixed-pixel effects (never treats 1 intersecting pixel as reliable evidence)
 * - AOI scene coverage, cloud cover, quality indicators, temporal baseline, and co-registration
 * - Sensor-specific physical limitations and intended change type
 */

import {
  type CoRegistrationState,
  type IntendedChangeType,
  type PropertyGeometryMetrics,
  type ResolutionSuitabilityStatus,
  type SuitabilityAssessment,
  type SuitabilityPolicyConfig,
} from './types';

export const DEFAULT_SUITABILITY_POLICY: SuitabilityPolicyConfig = {
  // Configurable conservative thresholds (not claimed as universal physical laws):
  // Require enough non-boundary pixels that spatial extent exceeds edge mixing (>= 5x5 px equivalent).
  minReliablePixelEquivalents: 25,
  // Minimum pixel equivalents for low-confidence coarse screening (never automated structural alerts).
  minConditionalPixelEquivalents: 9,
  // Minor parcel dimension must span multiple pixels to avoid 100% mixed-pixel boundary contamination.
  minReliableWidthInPixels: 3.0,
  minConditionalWidthInPixels: 1.5,
  minReliableCoveragePct: 90,
  minConditionalCoveragePct: 50,
  maxReliableCloudPct: 20,
  maxConditionalCloudPct: 35,
  maxCoRegistrationRmsePixels: 0.5,
  minTemporalGapHours: 24,
  maxAspectRatioBeforeWarning: 6.0,
};

export interface SuitabilityEvaluationInput {
  propertyMetrics: PropertyGeometryMetrics;
  intendedChangeType?: IntendedChangeType;
  sceneAvailable: boolean;
  providerName?: string;
  sensorName?: string;
  sensorFamily?: 'OPTICAL' | 'SAR' | 'THERMAL' | 'MULTISPECTRAL';
  gsdMeters?: number;
  acquisitionDate?: string | null;
  previousAcquisitionDate?: string | null;
  cloudCoverPct?: number | null;
  aoiCoveragePct?: number;
  validPixelPct?: number;
  imagePixelDimensions?: [number, number] | null;
  coRegistrationStatus?: CoRegistrationState;
  coRegistrationRmsePixels?: number | null;
  policyOverrides?: Partial<SuitabilityPolicyConfig>;
}

/**
 * Resolves effective SuitabilityPolicyConfig by merging documented defaults with optional overrides.
 */
export function resolveSuitabilityPolicy(overrides?: Partial<SuitabilityPolicyConfig>): SuitabilityPolicyConfig {
  return {
    ...DEFAULT_SUITABILITY_POLICY,
    ...(overrides || {}),
  };
}

/**
 * Estimates intersecting grid pixels conservatively alongside pure area-equivalent pixels.
 * On a square grid of step `gsdMeters`, a parcel of width W and height H intersects up to
 * ceil(W/gsd + 1) * ceil(H/gsd + 1) grid cells even when the parcel area is << 1 pixel^2!
 */
export function estimatePixelFootprint(metrics: PropertyGeometryMetrics, gsdMeters: number): {
  pixelAreaM2: number;
  equivalentPixelCount: number;
  intersectingPixels: number;
  usefulCoverageRatio: number;
} {
  const safeGsd = Math.max(0.05, gsdMeters);
  const pixelAreaM2 = safeGsd * safeGsd;
  const equivalentPixelCount = metrics.areaM2 / pixelAreaM2;

  // Number of grid cells overlapped conservatively accounting for arbitrary sub-pixel alignment
  const colsTouched = Math.max(1, Math.min(Math.ceil(metrics.widthMeters / safeGsd) + 1, Math.ceil(metrics.widthMeters / safeGsd + 0.9999)));
  const rowsTouched = Math.max(1, Math.min(Math.ceil(metrics.heightMeters / safeGsd) + 1, Math.ceil(metrics.heightMeters / safeGsd + 0.9999)));
  const intersectingPixels = colsTouched * rowsTouched;
  const usefulCoverageRatio = Math.min(1, metrics.areaM2 / (intersectingPixels * pixelAreaM2));

  return {
    pixelAreaM2: Number(pixelAreaM2.toFixed(4)),
    equivalentPixelCount: Number(equivalentPixelCount.toFixed(4)),
    intersectingPixels,
    usefulCoverageRatio,
  };
}

export function evaluatePropertyObservationSuitability(input: SuitabilityEvaluationInput): SuitabilityAssessment {
  const policy = resolveSuitabilityPolicy(input.policyOverrides);
  const gsdMeters = Math.max(0.05, Number(input.gsdMeters ?? 10));
  const sensorFamily = input.sensorFamily || 'OPTICAL';
  const sensorName = input.sensorName || 'Sentinel-2 L2A';
  const providerName = input.providerName || 'Element84 Earth Search STAC';
  const changeType = input.intendedChangeType || 'general_land_cover';

  const { areaM2, areaSqFt, areaAcres, widthMeters, heightMeters, aspectRatio } = input.propertyMetrics;
  const footprint = estimatePixelFootprint(input.propertyMetrics, gsdMeters);

  const aoiCoveragePct = Math.max(0, Math.min(100, Number(input.aoiCoveragePct ?? (input.sceneAvailable ? 100 : 0))));
  const validPixelPct = Math.max(0, Math.min(100, Number(input.validPixelPct ?? aoiCoveragePct)));
  const cloudCoverPct = typeof input.cloudCoverPct === 'number' && Number.isFinite(input.cloudCoverPct) ? input.cloudCoverPct : null;
  const minorDimensionM = Math.min(widthMeters, heightMeters);
  const minorWidthInPixels = minorDimensionM / gsdMeters;

  let temporalGapHours: number | null = null;
  if (input.acquisitionDate && input.previousAcquisitionDate) {
    const tAfter = Date.parse(input.acquisitionDate);
    const tBefore = Date.parse(input.previousAcquisitionDate);
    if (Number.isFinite(tAfter) && Number.isFinite(tBefore)) {
      temporalGapHours = Number(((tAfter - tBefore) / 3_600_000).toFixed(2));
    }
  }

  const assumptions = [
    `Suitability thresholds are configurable operational heuristics, not a universal physical threshold.`,
    `Reliable internal parcel monitoring assumes >= ${policy.minReliablePixelEquivalents} pixel-equivalents and minor edge >= ${policy.minReliableWidthInPixels}x GSD to suppress boundary mixed-pixel bleed.`,
    `Grid intersections where area << 1 pixel (e.g., 9.29 m² vs 100 m² Sentinel-2 pixel) are never treated as valid interior parcel evidence.`,
  ];

  const limitations: string[] = [
    'Nadir/off-nadir optical satellites observe top-of-canopy or roof planimetric reflectance and cannot verify interior occupancy or structural safety.',
    'Shadows, solar zenith angle shifts, and seasonal phenology can alter reflectance without physical construction.',
  ];
  if (sensorFamily === 'SAR') {
    limitations.push(
      'C-band SAR backscatter is subject to speckle, layover/foreshortening near tall walls, and dielectric moisture sensitivity.',
    );
  }
  if (aspectRatio > policy.maxAspectRatioBeforeWarning) {
    limitations.push(
      `Elongated parcel geometry (aspect ratio ${aspectRatio}:1) increases boundary mixed-pixel contamination along long narrow edges.`,
    );
  }

  const reasons: string[] = [];
  let status: ResolutionSuitabilityStatus = 'SUITABLE';

  // 1. Temporal / Availability check
  if (!input.sceneAvailable || !input.acquisitionDate) {
    status = 'INSUFFICIENT_TEMPORAL_COVERAGE';
    reasons.push('No valid satellite acquisition was retrieved for this monitoring window.');
  } else if (temporalGapHours !== null && temporalGapHours < policy.minTemporalGapHours) {
    status = 'INSUFFICIENT_TEMPORAL_COVERAGE';
    reasons.push(
      `Temporal separation between before and after observations (${temporalGapHours}h) is below minimum baseline (${policy.minTemporalGapHours}h).`,
    );
  }

  // 2. Spatial Resolution Gate (CRITICAL: runs before trusting any catalog match on small parcels)
  if (
    footprint.equivalentPixelCount < policy.minConditionalPixelEquivalents ||
    minorWidthInPixels < policy.minConditionalWidthInPixels
  ) {
    status = 'UNSUITABLE_FOR_PROPERTY_ANALYSIS';
    reasons.push(
      `Property area is ${areaM2.toFixed(2)} m² (${areaSqFt.toFixed(1)} sq ft), with minor dimension ${minorDimensionM.toFixed(2)} m, whereas ${sensorName} operates at ${gsdMeters} m GSD (${footprint.pixelAreaM2.toFixed(2)} m² per pixel).`,
    );
    reasons.push(
      `This yields only ${footprint.equivalentPixelCount.toFixed(3)} pixel-equivalents across the parcel (${minorWidthInPixels.toFixed(2)} px width). Even if ${footprint.intersectingPixels} grid pixel(s) touch the parcel corners, >= 90% of each coarse pixel originates outside the property.`,
    );
    limitations.push(
      `To achieve multi-pixel interior sampling for a ${Math.round(areaSqFt)} sq ft property, sub-meter VHR imagery (<= 0.5 m GSD) or local verification is required.`,
    );
  }

  // 3. Partial / Missing Spatial Coverage Gate
  if (status !== 'UNSUITABLE_FOR_PROPERTY_ANALYSIS' && status !== 'INSUFFICIENT_TEMPORAL_COVERAGE') {
    if (aoiCoveragePct < policy.minConditionalCoveragePct || validPixelPct < policy.minConditionalCoveragePct) {
      status = 'INSUFFICIENT_IMAGE_COVERAGE';
      reasons.push(
        `Valid spatial coverage over the property (${Math.min(aoiCoveragePct, validPixelPct).toFixed(1)}%) is below minimum ${policy.minConditionalCoveragePct}% requirement.`,
      );
    }
  }

  // 4. Image Quality / Clouds / Co-registration Gate
  if (
    status !== 'UNSUITABLE_FOR_PROPERTY_ANALYSIS' &&
    status !== 'INSUFFICIENT_TEMPORAL_COVERAGE' &&
    status !== 'INSUFFICIENT_IMAGE_COVERAGE'
  ) {
    if (sensorFamily === 'OPTICAL' && cloudCoverPct !== null && cloudCoverPct > policy.maxConditionalCloudPct) {
      status = 'IMAGE_QUALITY_INADEQUATE';
      reasons.push(
        `Scene cloud cover (${cloudCoverPct.toFixed(1)}%) exceeds maximum allowable threshold (${policy.maxConditionalCloudPct}%).`,
      );
    } else if (input.coRegistrationStatus === 'FAILED' || input.coRegistrationStatus === 'POOR') {
      status = 'IMAGE_QUALITY_INADEQUATE';
      reasons.push(`Raster co-registration quality is ${input.coRegistrationStatus}; edge shifts cannot be distinguished from alignment drift.`);
    } else if (
      typeof input.coRegistrationRmsePixels === 'number' &&
      Number.isFinite(input.coRegistrationRmsePixels) &&
      input.coRegistrationRmsePixels > policy.maxCoRegistrationRmsePixels
    ) {
      status = 'IMAGE_QUALITY_INADEQUATE';
      reasons.push(
        `Co-registration RMSE (${input.coRegistrationRmsePixels.toFixed(2)} px) exceeds tolerance (${policy.maxCoRegistrationRmsePixels} px).`,
      );
    }
  }

  // 5. Conditional Screening vs Full Suitability Check
  if (status === 'SUITABLE') {
    const conditionalNotes: string[] = [];

    if (
      footprint.equivalentPixelCount < policy.minReliablePixelEquivalents ||
      minorWidthInPixels < policy.minReliableWidthInPixels
    ) {
      conditionalNotes.push(
        `Moderate sampling density (${footprint.equivalentPixelCount.toFixed(1)} pixel-equivalents; minor axis ${minorWidthInPixels.toFixed(1)} px): coarse screening only, boundary precision limited.`,
      );
    }
    if (
      (changeType === 'structural_boundary' || changeType === 'roof_modification') &&
      gsdMeters >= 5
    ) {
      conditionalNotes.push(
        `Sensor GSD (${gsdMeters}m) cannot resolve fine structural wall/roof geometry for "${changeType}"; suitable only for macro clearing/surface shifts.`,
      );
    }
    if (sensorFamily === 'OPTICAL' && cloudCoverPct !== null && cloudCoverPct > policy.maxReliableCloudPct) {
      conditionalNotes.push(
        `Moderate cloud cover (${cloudCoverPct.toFixed(1)}% > ${policy.maxReliableCloudPct}%) increases atmospheric uncertainty.`,
      );
    }
    if (aoiCoveragePct < policy.minReliableCoveragePct) {
      conditionalNotes.push(
        `Partial scene intersection (${aoiCoveragePct.toFixed(1)}% < ${policy.minReliableCoveragePct}%).`,
      );
    }

    if (conditionalNotes.length > 0) {
      status = 'CONDITIONALLY_SUITABLE';
      reasons.push(...conditionalNotes);
    } else {
      reasons.push(
        `Property spans ~${Math.round(footprint.equivalentPixelCount)} pixel-equivalents at ${gsdMeters}m GSD with ${aoiCoveragePct.toFixed(1)}% AOI coverage${cloudCoverPct !== null ? ` and ${cloudCoverPct.toFixed(1)}% cloud cover` : ''}.`,
      );
    }
  }

  const canRunChangeDetection = status === 'SUITABLE' || status === 'CONDITIONALLY_SUITABLE';
  const canEmitAutomatedAlerts = status === 'SUITABLE';
  const reliabilityTier: SuitabilityAssessment['reliabilityTier'] =
    status === 'SUITABLE' ? 'HIGH' : status === 'CONDITIONALLY_SUITABLE' ? 'LOW_SCREENING_ONLY' : 'NONE';

  const summary =
    status === 'SUITABLE'
      ? `Suitable for property monitoring (~${Math.round(footprint.equivalentPixelCount)} px-eq at ${gsdMeters}m GSD).`
      : status === 'CONDITIONALLY_SUITABLE'
        ? `Conditionally suitable for coarse surface screening only (${footprint.equivalentPixelCount.toFixed(1)} px-eq); automated structural alerts suppressed.`
        : `Blocked from automated change detection (${status}): ${reasons[0] || 'Imagery does not meet property observability requirements.'}`;

  return {
    status,
    canRunChangeDetection,
    canEmitAutomatedAlerts,
    reliabilityTier,
    summary,
    reasons,
    limitations,
    assumptions,
    propertyMetrics: {
      areaM2,
      areaSqFt,
      areaAcres,
      widthMeters,
      heightMeters,
      aspectRatio,
    },
    imageryMetrics: {
      acquisitionDate: input.acquisitionDate ?? null,
      provider: providerName,
      sensor: sensorName,
      sensorFamily,
      gsdMeters,
      pixelAreaM2: footprint.pixelAreaM2,
      pixelDimensions: input.imagePixelDimensions ?? null,
      intersectingPixels: footprint.intersectingPixels,
      equivalentPixelCount: footprint.equivalentPixelCount,
      estimatedUsefulPixelCoveragePct: Number((footprint.usefulCoverageRatio * 100).toFixed(2)),
      cloudCoverPct,
      aoiCoveragePct,
      temporalGapHours,
    },
    policyUsed: policy,
  };
}
