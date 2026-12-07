/**
 * ORBINEX LandWatch — Monitoring Workflow, Explicit Lifecycle & Async Job Orchestrator
 *
 * Implements the 12-step Resolution-Aware workflow:
 * 1. Check real satellite catalog availability (never fabricate acquisitions)
 * 2. Distinguish genuine new acquisitions from previously seen catalog hits
 * 3. Execute Resolution-Aware Observability Gate BEFORE queueing AI/change analysis
 * 4. Guard against missing model checkpoints or incompatible sensor bands
 * 5. Prevent duplicate jobs via idempotency keys
 * 6. Execute asynchronous co-registration + change analysis outside the HTTP response lifecycle
 * 7. Emit alerts ONLY when evidence, suitability, co-registration, and confidence pass gates
 */

import crypto from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { calculateBboxIntersection } from '@/lib/satellite/providers/small-area-evaluator';
import { searchSatelliteScenesWithDiagnostics } from '@/lib/satellite/stac-client';
import { alignRasterPair, type RasterAlignmentResult } from '@/lib/satellite/alignment';
import { getPythonBinaryForAsset, processSatelliteAsset } from '@/lib/satellite/image-processor';
import { type SatelliteErrorCode, type SatelliteScene } from '@/lib/satellite/types';
import { submitBackgroundSparkJob } from '@/lib/research/client';
import { resolveVerifiedModelAndCheckBands } from './ai-boundary';
import { classifyChangePolygonBoundaryRelation, normGridBoxToGeoJsonPolygon } from './geometry';
import { validateMonitoringDateRequest, validateStoredPropertyForMonitoring } from './monitoring-validation';
import { dispatchAlertNotifications } from './notifications';
import { evaluatePropertyObservationSuitability } from './suitability';
import {
  findActiveJobByIdempotencyKey,
  findDuplicateOpenAlertForProperty,
  getProcessingJobById,
  listAllActiveMonitoredProperties,
  listObservationsForProperty,
  recordLandWatchAudit,
  saveChangeDetection,
  saveLandWatchAlert,
  saveObservation,
  upsertProcessingJob,
  upsertProperty,
} from './store';
import { seedInitialAlertVerificationTrail } from './verification';
import {
  LANDWATCH_BOUNDARY_DISCLAIMER,
  type AlertPrioritySeverity,
  type CoRegistrationState,
  type DetectedChangeCategory,
  type LandWatchAlert,
  type LandWatchChangeDetection,
  type LandWatchObservation,
  type LandWatchProcessingJob,
  type LandWatchProperty,
  type MonitoringFailureCode,
  type MonitoringJobStage,
  type ObservationLifecycleStatus,
  type SuitabilityPolicyConfig,
} from './types';

export const LIFECYCLE_DESCRIPTIONS: Record<ObservationLifecycleStatus, string> = {
  NEW_IMAGE_AVAILABLE:
    'A genuinely newer satellite acquisition intersecting this parcel was confirmed by the upstream provider.',
  NO_NEW_IMAGE:
    'Upstream catalog was checked cleanly, but no acquisition newer than the latest recorded observation is available.',
  IMAGE_UNSUITABLE:
    'Imagery exists in the catalog, but failed the Resolution-Aware Observability Gate (pixel count, coverage, cloud, or alignment). Analysis blocked.',
  PROCESSING:
    'Resolution suitability passed; asynchronous co-registration and change analysis job is queued or running in the background.',
  ANALYSIS_COMPLETE:
    'Asynchronous co-registration and surface comparison completed cleanly with no significant change signal detected.',
  POSSIBLE_CHANGE:
    'Asynchronous analysis detected a surface reflectance/structural signal exceeding configured confidence and uncertainty thresholds. Human review required.',
  INCONCLUSIVE:
    'Processing could not verify a reliable outcome due to co-registration failure, model failure, band mismatch, or high uncertainty.',
  PROVIDER_FAILURE:
    'Upstream satellite catalog or imagery provider failed or timed out during acquisition lookup.',
};

export interface CatalogSearchOutcome {
  ok: boolean;
  scenes: SatelliteScene[];
  providerName: string;
  error?: string;
  errorCode?: SatelliteErrorCode;
  beforeScenes?: SatelliteScene[];
  afterScenes?: SatelliteScene[];
  beforeErrorCode?: SatelliteErrorCode;
  afterErrorCode?: SatelliteErrorCode;
  beforeErrorDetail?: string;
  afterErrorDetail?: string;
}

export interface LandWatchCatalogAdapter {
  searchScenes(params: {
    property: LandWatchProperty;
    sensor: string;
    maxCloudCoverPct: number;
    startDate?: string;
    endDate?: string;
    beforeDate?: string;
    afterDate?: string;
    windowDays?: number;
  }): Promise<CatalogSearchOutcome>;
}

export interface AsyncAnalysisOutput {
  ok: boolean;
  coRegistrationStatus: CoRegistrationState;
  rmsePixels: number | null;
  validOverlapPct: number | null;
  changedPct: number | null;
  changedAreaM2: number | null;
  confidence: number | null;
  uncertainty: number | null;
  beforeImageUrl: string | null;
  afterImageUrl: string | null;
  alignedBeforeUrl?: string | null;
  alignedAfterUrl?: string | null;
  heatmapUrl?: string | null;
  plainSummary?: string;
  changeBreakdown?: LandWatchObservation['changeBreakdown'];
  candidateBoxes?: Array<{
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    changeDensity?: number;
    categoryHint?: string;
  }>;
  sparkJobId: string | null;
  sparkStatus?: 'SUBMITTED' | 'FAILED' | 'SKIPPED';
  sparkError?: string | null;
  error?: string;
}

export interface LandWatchAnalysisExecutor {
  execute(params: {
    property: LandWatchProperty;
    beforeScene: SatelliteScene;
    afterScene: SatelliteScene;
    requestedModel?: string;
    onProgress?: (stage: MonitoringJobStage, stageLabel: string, progressPct: number) => Promise<void> | void;
  }): Promise<AsyncAnalysisOutput>;
}

function isProviderOutageCode(code?: SatelliteErrorCode): boolean {
  return code === 'PROVIDER_TIMEOUT' || code === 'PROVIDER_UNREACHABLE';
}

export const defaultCatalogAdapter: LandWatchCatalogAdapter = {
  async searchScenes({ property, sensor, maxCloudCoverPct, startDate, endDate, beforeDate, afterDate, windowDays }) {
    try {
      const [centerLat, centerLng] = property.metrics.center;
      const platform = sensor === 'Sentinel-1' ? 'Sentinel-1' : 'Sentinel-2';

      if (beforeDate && afterDate) {
        const win = Math.max(7, Math.min(90, windowDays ?? 45));
        const [beforeDiag, afterDiag] = await Promise.all([
          searchSatelliteScenesWithDiagnostics({
            bbox: property.metrics.bbox,
            lat: centerLat,
            lng: centerLng,
            targetDate: beforeDate,
            windowDays: win,
            maxCloudCover: platform === 'Sentinel-1' ? undefined : maxCloudCoverPct,
            platform,
            limit: 12,
          }),
          searchSatelliteScenesWithDiagnostics({
            bbox: property.metrics.bbox,
            lat: centerLat,
            lng: centerLng,
            targetDate: afterDate,
            windowDays: win,
            maxCloudCover: platform === 'Sentinel-1' ? undefined : maxCloudCoverPct,
            platform,
            limit: 12,
          }),
        ]);
        const merged = new Map<string, SatelliteScene>();
        for (const s of [...beforeDiag.scenes, ...afterDiag.scenes]) {
          merged.set(s.id, s);
        }
        const beforeFailed = beforeDiag.scenes.length === 0 && isProviderOutageCode(beforeDiag.errorCode);
        const afterFailed = afterDiag.scenes.length === 0 && isProviderOutageCode(afterDiag.errorCode);
        if (beforeFailed || afterFailed) {
          return {
            ok: false,
            scenes: Array.from(merged.values()),
            beforeScenes: beforeDiag.scenes,
            afterScenes: afterDiag.scenes,
            beforeErrorCode: beforeDiag.errorCode,
            afterErrorCode: afterDiag.errorCode,
            beforeErrorDetail: beforeDiag.errorDetail,
            afterErrorDetail: afterDiag.errorDetail,
            errorCode: beforeFailed ? beforeDiag.errorCode : afterDiag.errorCode,
            providerName: 'Element84 Earth Search STAC',
            error: beforeDiag.errorDetail || afterDiag.errorDetail || 'Satellite imagery provider timed out or was unreachable.',
          };
        }
        return {
          ok: true,
          scenes: Array.from(merged.values()),
          beforeScenes: beforeDiag.scenes,
          afterScenes: afterDiag.scenes,
          beforeErrorCode: beforeDiag.errorCode,
          afterErrorCode: afterDiag.errorCode,
          beforeErrorDetail: beforeDiag.errorDetail,
          afterErrorDetail: afterDiag.errorDetail,
          providerName: 'Element84 Earth Search STAC',
        };
      }

      const now = new Date();
      const defaultEnd = endDate || now.toISOString();
      const defaultStart =
        startDate || new Date(now.getTime() - 180 * 86_400_000).toISOString();
      const diag = await searchSatelliteScenesWithDiagnostics({
        bbox: property.metrics.bbox,
        lat: centerLat,
        lng: centerLng,
        startDate: defaultStart,
        endDate: defaultEnd,
        maxCloudCover: platform === 'Sentinel-1' ? undefined : maxCloudCoverPct,
        platform,
        limit: 12,
      });
      if (diag.scenes.length === 0 && isProviderOutageCode(diag.errorCode)) {
        return {
          ok: false,
          scenes: [],
          errorCode: diag.errorCode,
          providerName: 'Element84 Earth Search STAC',
          error: diag.errorDetail || 'Upstream STAC provider timed out or is unavailable.',
        };
      }
      return {
        ok: true,
        scenes: diag.scenes,
        errorCode: diag.errorCode,
        error: diag.errorDetail,
        providerName: 'Element84 Earth Search STAC',
      };
    } catch (err) {
      return {
        ok: false,
        scenes: [],
        errorCode: 'PROVIDER_UNREACHABLE',
        providerName: 'Element84 Earth Search STAC',
        error: err instanceof Error ? err.message : 'Catalog lookup failed',
      };
    }
  },
};

function buildCogProcessUrl(scene: SatelliteScene, bbox: [number, number, number, number]): string | null {
  const raw = scene.visualUrl || scene.thumbnailUrl;
  if (!raw) return null;
  const params = new URLSearchParams({
    url: raw,
    stretch: 'true',
    platform: scene.platform || 'Sentinel-2',
    width: '1024',
    sceneBbox: scene.bbox.join(','),
    aoiBbox: bbox.join(','),
    sceneId: scene.id,
    datetime: scene.datetime,
  });
  return `/api/satellite/process?${params.toString()}`;
}

async function resolveAlignedPngIfPresent(assetUrl: string | undefined, fallbackPath: string): Promise<string> {
  if (!assetUrl) return fallbackPath;
  try {
    const q = assetUrl.split('?')[1] || '';
    const fileParam = new URLSearchParams(q).get('file');
    if (fileParam) {
      await fs.access(fileParam);
      return fileParam;
    }
  } catch {
    // Fall back safely to unaligned processed raster if aligned file is missing
  }
  return fallbackPath;
}

export const defaultAnalysisExecutor: LandWatchAnalysisExecutor = {
  async execute({ property, beforeScene, afterScene, onProgress }) {
    try {
      const bbox = property.metrics.bbox;
      const beforeUrl = beforeScene.visualUrl || beforeScene.thumbnailUrl;
      const afterUrl = afterScene.visualUrl || afterScene.thumbnailUrl;
      if (!beforeUrl || !afterUrl) {
        return {
          ok: false,
          coRegistrationStatus: 'UNAVAILABLE',
          rmsePixels: null,
          validOverlapPct: null,
          changedPct: null,
          changedAreaM2: null,
          confidence: null,
          uncertainty: 1.0,
          beforeImageUrl: null,
          afterImageUrl: null,
          sparkJobId: null,
          error: 'Required raster asset URL missing on selected scene pair.',
        };
      }

      // 1. Pre-cache COG/AOI windows cleanly (using .venv-geoshift rasterio for COGs)
      await onProgress?.('retrieving_imagery', 'Downloading and cropping Before/After satellite imagery', 28);
      const [beforeProcessed, afterProcessed] = await Promise.all([
        processSatelliteAsset({
          inputUrl: beforeUrl,
          sceneBbox: beforeScene.bbox,
          aoiBbox: bbox,
          stretch: true,
          platform: beforeScene.platform,
          targetWidth: 1024,
          sceneId: beforeScene.id,
          datetime: beforeScene.datetime,
        }),
        processSatelliteAsset({
          inputUrl: afterUrl,
          sceneBbox: afterScene.bbox,
          aoiBbox: bbox,
          stretch: true,
          platform: afterScene.platform,
          targetWidth: 1024,
          sceneId: afterScene.id,
          datetime: afterScene.datetime,
        }),
      ]);

      // 2. Co-register before/after pair via phase correlation
      await onProgress?.('preparing_images', 'Co-registering imagery and verifying sub-pixel alignment', 48);
      const alignment: RasterAlignmentResult = await alignRasterPair({
        beforePath: beforeProcessed.cachePath,
        afterPath: afterProcessed.cachePath,
        aoiBbox: bbox,
        beforeBbox: beforeScene.bbox,
        afterBbox: afterScene.bbox,
        beforeSensor: beforeScene.platform,
        afterSensor: afterScene.platform,
      });

      const coRegState = alignment.quality_status;
      const rmsePixels = alignment.metrics?.rmse_pixels ?? null;
      const validOverlapPct = alignment.metrics?.valid_pixel_overlap_pct ?? null;

      if (coRegState === 'FAILED' || coRegState === 'POOR') {
        return {
          ok: false,
          coRegistrationStatus: coRegState,
          rmsePixels,
          validOverlapPct,
          changedPct: null,
          changedAreaM2: null,
          confidence: 0.15,
          uncertainty: 0.85,
          beforeImageUrl: buildCogProcessUrl(beforeScene, bbox),
          afterImageUrl: buildCogProcessUrl(afterScene, bbox),
          sparkJobId: null,
          error: alignment.suitability_summary || `Co-registration failed (${coRegState}).`,
        };
      }

      // 3. Execute paired radiometric / SAR analyzer on aligned/cropped assets
      await onProgress?.('running_analysis', 'Running multi-temporal change detection analysis', 68);
      const scriptPath = path.join(process.cwd(), 'src', 'lib', 'satellite', 'analyzer.py');
      const alignedCacheDir = path.join(process.cwd(), '.cache', 'satellite-aligned');
      const tmpDir = path.join(os.tmpdir(), 'orbinex_landwatch');
      await Promise.all([
        fs.mkdir(alignedCacheDir, { recursive: true }),
        fs.mkdir(tmpDir, { recursive: true }),
      ]);
      const runHash = crypto
        .createHash('sha256')
        .update(`${property.propertyId}:${beforeScene.id}:${afterScene.id}`)
        .digest('hex')
        .slice(0, 12);
      const outJson = path.join(tmpDir, `lw_${runHash}.json`);
      const outHeat = path.join(alignedCacheDir, `lw_heatmap_${runHash}.png`);
      const sensorFamily =
        afterScene.modality === 'sar' || beforeScene.modality === 'sar' || property.monitoringConfig.preferredSensor === 'Sentinel-1'
          ? 'SAR'
          : 'OPTICAL';

      const [analyzerBeforePath, analyzerAfterPath] = await Promise.all([
        resolveAlignedPngIfPresent(alignment.alignedBeforeUrl, beforeProcessed.cachePath),
        resolveAlignedPngIfPresent(alignment.alignedAfterUrl, afterProcessed.cachePath),
      ]);

      await new Promise<void>((resolve, reject) => {
        const proc = spawn(getPythonBinaryForAsset(analyzerBeforePath), [
          scriptPath,
          '--before',
          analyzerBeforePath,
          '--after',
          analyzerAfterPath,
          '--output-json',
          outJson,
          '--output-heatmap',
          outHeat,
          '--area-km2',
          String(Math.max(0.0001, property.metrics.areaKm2)),
          '--before-date',
          beforeScene.datetime,
          '--after-date',
          afterScene.datetime,
          '--sensor-family',
          sensorFamily,
        ]);
        let stderr = '';
        proc.stderr.on('data', (d) => {
          stderr += d.toString();
        });
        proc.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(`Analyzer failed (${code}): ${stderr}`));
        });
        proc.on('error', reject);
      });

      await onProgress?.('calculating_area', 'Calculating affected area and generating change mask', 82);
      const rawAnalysis = JSON.parse(await fs.readFile(outJson, 'utf-8')) as {
        total_change_pct?: number;
        confidence_score?: number;
        confidence_pct?: number;
        summary?: string;
        findings?: string[];
        limitations?: string;
        candidate_change_boxes?: Array<{
          x0: number;
          y0: number;
          x1: number;
          y1: number;
          changeDensity?: number;
          categoryHint?: string;
        }>;
        methodology?: { mode?: string };
        metrics?: {
          vegetation_loss_pct?: number;
          vegetation_gain_pct?: number;
          water_shift_pct?: number;
          builtup_disturbance_pct?: number;
        };
      };
      const changedPct = typeof rawAnalysis.total_change_pct === 'number' ? rawAnalysis.total_change_pct : 0;
      const changedAreaM2 = Number(((changedPct / 100) * property.metrics.areaM2).toFixed(2));
      const analyzerConf =
        typeof rawAnalysis.confidence_pct === 'number' && Number.isFinite(rawAnalysis.confidence_pct)
          ? rawAnalysis.confidence_pct / 100
          : undefined;
      const alignFallbackConf =
        alignment.metrics && alignment.metrics.correlation_confidence > 0
          ? alignment.metrics.correlation_confidence
          : coRegState === 'GOOD'
            ? Math.max(0.75, 0.92 - (rmsePixels ?? 0.25) * 0.2)
            : coRegState === 'ACCEPTABLE'
              ? 0.65
              : 0.35;
      const resolvedConf =
        typeof rawAnalysis.confidence_score === 'number'
          ? rawAnalysis.confidence_score
          : analyzerConf ?? alignFallbackConf;
      const confidence = Number(Math.max(0.1, Math.min(0.95, resolvedConf)).toFixed(3));
      const uncertainty = Number((1 - confidence).toFixed(3));

      // Optionally queue a Spark provenance ledger run and record status honestly
      let sparkJobId: string | null = null;
      let sparkStatus: 'SUBMITTED' | 'FAILED' | 'SKIPPED' = 'SKIPPED';
      let sparkError: string | null = null;
      try {
        const sparkRes = await submitBackgroundSparkJob('spark_ingest', {
          propertyId: property.propertyId,
          beforeSceneId: beforeScene.id,
          afterSceneId: afterScene.id,
        });
        if (sparkRes.ok && sparkRes.jobId) {
          sparkJobId = sparkRes.jobId;
          sparkStatus = 'SUBMITTED';
        } else {
          sparkStatus = 'FAILED';
          sparkError = sparkRes.ok ? 'Spark background job did not return a job ID.' : (sparkRes.error || 'Spark background job failed.');
        }
      } catch (sparkExc) {
        sparkStatus = 'FAILED';
        sparkError = sparkExc instanceof Error ? sparkExc.message : 'Spark job submission failed.';
      }

      const plainSummary =
        changedPct >= 2.0
          ? `Potential ${sensorFamily === 'SAR' ? 'radar backscatter shift' : 'surface reflectance change'} detected across ${changedPct.toFixed(1)}% (~${changedAreaM2.toLocaleString()} m²) between ${beforeScene.datetime.slice(0, 10)} and ${afterScene.datetime.slice(0, 10)}. Verify visually before taking action.`
          : `Surface remained largely stable (${changedPct.toFixed(1)}% minor variation) between ${beforeScene.datetime.slice(0, 10)} and ${afterScene.datetime.slice(0, 10)}.`;

      return {
        ok: true,
        coRegistrationStatus: coRegState,
        rmsePixels,
        validOverlapPct,
        changedPct,
        changedAreaM2,
        confidence,
        uncertainty,
        beforeImageUrl: alignment.alignedBeforeUrl || buildCogProcessUrl(beforeScene, bbox),
        afterImageUrl: alignment.alignedAfterUrl || buildCogProcessUrl(afterScene, bbox),
        alignedBeforeUrl: alignment.alignedBeforeUrl || null,
        alignedAfterUrl: alignment.alignedAfterUrl || null,
        heatmapUrl: `/api/satellite/asset?file=${encodeURIComponent(outHeat)}`,
        plainSummary,
        changeBreakdown: {
          vegetationLossPct: rawAnalysis.metrics?.vegetation_loss_pct ?? 0,
          vegetationGainPct: rawAnalysis.metrics?.vegetation_gain_pct ?? 0,
          waterShiftPct: rawAnalysis.metrics?.water_shift_pct ?? 0,
          builtupDisturbancePct: rawAnalysis.metrics?.builtup_disturbance_pct ?? 0,
          findings: rawAnalysis.findings || [],
          limitations: rawAnalysis.limitations,
          methodologyMode: rawAnalysis.methodology?.mode,
        },
        candidateBoxes: Array.isArray(rawAnalysis.candidate_change_boxes) ? rawAnalysis.candidate_change_boxes : [],
        sparkJobId,
        sparkStatus,
        sparkError,
      };
    } catch (err) {
      return {
        ok: false,
        coRegistrationStatus: 'FAILED',
        rmsePixels: null,
        validOverlapPct: null,
        changedPct: null,
        changedAreaM2: null,
        confidence: null,
        uncertainty: 1.0,
        beforeImageUrl: buildCogProcessUrl(beforeScene, property.metrics.bbox),
        afterImageUrl: buildCogProcessUrl(afterScene, property.metrics.bbox),
        sparkJobId: null,
        error: err instanceof Error ? err.message : 'Asynchronous analysis execution failed.',
      };
    }
  },
};

export interface MonitoringTriggerOptions {
  property: LandWatchProperty;
  actorId: string;
  actorRole: string;
  requestedModel?: string;
  policyOverrides?: Partial<SuitabilityPolicyConfig>;
  allowConditionalScreening?: boolean;
  startDate?: string;
  endDate?: string;
  beforeDate?: string;
  afterDate?: string;
  windowDays?: number;
  allowCustomDateReanalysis?: boolean;
  catalogAdapter?: LandWatchCatalogAdapter;
  analysisExecutor?: LandWatchAnalysisExecutor;
  runInlineForTest?: boolean;
}

export interface MonitoringTriggerResult {
  httpStatus: 200 | 202 | 400 | 502 | 503;
  observation: LandWatchObservation;
  job: LandWatchProcessingJob | null;
  deduplicatedJob: boolean;
  validationError?: string;
  backgroundPromise?: Promise<unknown>;
}

const inFlightMonitoringPromises = new Map<string, Promise<MonitoringTriggerResult>>();

export async function runPropertyMonitoringCheck(opts: MonitoringTriggerOptions): Promise<MonitoringTriggerResult> {
  const { property } = opts;
  const preferredSensor = property.monitoringConfig.preferredSensor || 'Sentinel-2';

  // 0. Validate parcel polygon & date request up front before querying external catalogs
  const boundaryCheck = validateStoredPropertyForMonitoring(property);
  if (!boundaryCheck.valid) {
    const invalidSuitability = evaluatePropertyObservationSuitability({
      propertyMetrics: property.metrics,
      intendedChangeType: property.monitoringConfig.intendedChangeType,
      sceneAvailable: false,
      providerName: 'ORBINEX Validation',
      sensorName: preferredSensor,
      sensorFamily: preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
      gsdMeters: preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
      policyOverrides: opts.policyOverrides,
    });
    const invalidModel = resolveVerifiedModelAndCheckBands({
      requestedModel: opts.requestedModel,
      sensor: preferredSensor,
      sensorFamily: preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
      availableBands: [],
    });
    const obs = buildObservationSkeleton({
      property,
      lifecycleStatus: 'INCONCLUSIVE',
      suitability: invalidSuitability,
      provider: 'ORBINEX Boundary Validation',
      sensor: preferredSensor,
      gsdMeters: preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
      sceneId: null,
      beforeSceneId: null,
      acquisitionDate: null,
      previousAcquisitionDate: null,
      cloudCoverPct: null,
      aoiCoveragePct: 0,
      imageAvailability: 'UNAVAILABLE',
      coRegistrationStatus: 'NOT_RUN',
      processingStatus: 'failed',
      modelProvenance: invalidModel.provenance,
      isNewAcquisitionConfirmed: false,
      failureCode: boundaryCheck.code || 'INVALID_BOUNDARY',
      errorRemediation: boundaryCheck.remediation || null,
      errorDetail: boundaryCheck.error || 'Invalid parcel boundary.',
    });
    return {
      httpStatus: 400,
      observation: obs,
      job: null,
      deduplicatedJob: false,
      validationError: boundaryCheck.error,
    };
  }

  const dateValidation = validateMonitoringDateRequest({
    beforeDate: opts.beforeDate,
    afterDate: opts.afterDate,
    windowDays: opts.windowDays,
    preferredSensor,
  });
  if (!dateValidation.valid) {
    const invalidSuitability = evaluatePropertyObservationSuitability({
      propertyMetrics: property.metrics,
      intendedChangeType: property.monitoringConfig.intendedChangeType,
      sceneAvailable: false,
      providerName: 'ORBINEX Validation',
      sensorName: preferredSensor,
      sensorFamily: preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
      gsdMeters: preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
      policyOverrides: opts.policyOverrides,
    });
    const invalidModel = resolveVerifiedModelAndCheckBands({
      requestedModel: opts.requestedModel,
      sensor: preferredSensor,
      sensorFamily: preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
      availableBands: [],
    });
    const obs = buildObservationSkeleton({
      property,
      lifecycleStatus: 'INCONCLUSIVE',
      suitability: invalidSuitability,
      provider: 'ORBINEX Date Validation',
      sensor: preferredSensor,
      gsdMeters: preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
      sceneId: null,
      beforeSceneId: null,
      acquisitionDate: null,
      previousAcquisitionDate: null,
      cloudCoverPct: null,
      aoiCoveragePct: 0,
      imageAvailability: 'UNAVAILABLE',
      coRegistrationStatus: 'NOT_RUN',
      processingStatus: 'failed',
      modelProvenance: invalidModel.provenance,
      isNewAcquisitionConfirmed: false,
      failureCode: dateValidation.code || 'INVALID_DATE_RANGE',
      errorRemediation: dateValidation.remediation || null,
      errorDetail: dateValidation.error || 'Invalid target date range.',
    });
    return {
      httpStatus: 400,
      observation: obs,
      job: null,
      deduplicatedJob: false,
      validationError: dateValidation.error,
    };
  }

  const requestKey = `${property.propertyId}:${dateValidation.params?.beforeDate || 'auto'}:${dateValidation.params?.afterDate || 'auto'}:${preferredSensor}`;
  const inFlight = !opts.runInlineForTest ? inFlightMonitoringPromises.get(requestKey) : undefined;
  if (inFlight) {
    const shared = await inFlight;
    return { ...shared, deduplicatedJob: true };
  }

  const execPromise = runPropertyMonitoringCheckInternal({
    ...opts,
    beforeDate: dateValidation.params?.beforeDate ?? opts.beforeDate,
    afterDate: dateValidation.params?.afterDate ?? opts.afterDate,
    windowDays: dateValidation.params?.windowDays ?? opts.windowDays,
  });

  if (!opts.runInlineForTest) {
    inFlightMonitoringPromises.set(requestKey, execPromise);
    void execPromise.finally(() => {
      if (inFlightMonitoringPromises.get(requestKey) === execPromise) {
        inFlightMonitoringPromises.delete(requestKey);
      }
    });
  }

  return execPromise;
}

async function runPropertyMonitoringCheckInternal(opts: MonitoringTriggerOptions): Promise<MonitoringTriggerResult> {
  const catalog = opts.catalogAdapter || defaultCatalogAdapter;
  const executor = opts.analysisExecutor || defaultAnalysisExecutor;
  const { property } = opts;
  const preferredSensor = property.monitoringConfig.preferredSensor || 'Sentinel-2';

  // 1. Check real upstream catalog
  const catalogOutcome = await catalog.searchScenes({
    property,
    sensor: preferredSensor,
    maxCloudCoverPct: property.monitoringConfig.maxCloudCoverPct,
    startDate: opts.startDate,
    endDate: opts.endDate,
    beforeDate: opts.beforeDate,
    afterDate: opts.afterDate,
    windowDays: opts.windowDays,
  });

  const existingObservations = await listObservationsForProperty(property.propertyId);

  // Guard: Provider Error
  if (!catalogOutcome.ok) {
    const suitability = evaluatePropertyObservationSuitability({
      propertyMetrics: property.metrics,
      intendedChangeType: property.monitoringConfig.intendedChangeType,
      sceneAvailable: false,
      providerName: catalogOutcome.providerName,
      sensorName: preferredSensor,
      sensorFamily: preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
      gsdMeters: preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
      policyOverrides: opts.policyOverrides,
    });
    const modelCheck = resolveVerifiedModelAndCheckBands({
      requestedModel: opts.requestedModel,
      sensor: preferredSensor,
      sensorFamily: preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
      availableBands: [],
    });

    const obs = buildObservationSkeleton({
      property,
      lifecycleStatus: 'PROVIDER_FAILURE',
      suitability,
      provider: catalogOutcome.providerName,
      sensor: preferredSensor,
      gsdMeters: preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
      sceneId: null,
      beforeSceneId: null,
      acquisitionDate: null,
      previousAcquisitionDate: null,
      cloudCoverPct: null,
      aoiCoveragePct: 0,
      imageAvailability: 'PROVIDER_ERROR',
      coRegistrationStatus: 'UNAVAILABLE',
      processingStatus: 'not_required',
      modelProvenance: modelCheck.provenance,
      isNewAcquisitionConfirmed: false,
      failureCode: 'PROVIDER_UNAVAILABLE',
      errorRemediation: 'Upstream Earth Observation STAC catalog is slow or temporarily unreachable. Wait a moment and retry.',
      errorDetail: catalogOutcome.error || 'Provider lookup failed',
    });
    await saveObservation(obs);
    await upsertProperty({
      ...property,
      latestStatus: 'PROVIDER_FAILURE',
      latestSuitability: suitability.status,
      latestObservationId: obs.observationId,
      monitoringConfig: { ...property.monitoringConfig, lastCheckedAt: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    });
    return { httpStatus: 502, observation: obs, job: null, deduplicatedJob: false };
  }

  // Sort scenes newest first by acquisition datetime, or match requested Before/After target dates cleanly
  const sortedScenes = [...catalogOutcome.scenes].sort(
    (a, b) => Date.parse(b.datetime) - Date.parse(a.datetime),
  );
  const pickClosestToDate = (scenes: SatelliteScene[], target?: string): SatelliteScene | null => {
    if (!scenes.length || !target) return null;
    const tgt = Date.parse(target);
    if (!Number.isFinite(tgt)) return null;
    return [...scenes].sort((a, b) => Math.abs(Date.parse(a.datetime) - tgt) - Math.abs(Date.parse(b.datetime) - tgt))[0] || null;
  };
  const customDateMode = Boolean(opts.beforeDate && opts.afterDate);
  const hasSeparateWindowLists =
    customDateMode && (Array.isArray(catalogOutcome.beforeScenes) || Array.isArray(catalogOutcome.afterScenes));

  const newestScene = customDateMode
    ? hasSeparateWindowLists
      ? pickClosestToDate(catalogOutcome.afterScenes || [], opts.afterDate)
      : pickClosestToDate(sortedScenes, opts.afterDate) || sortedScenes[0] || null
    : sortedScenes[0] || null;

  const baselinePool = hasSeparateWindowLists
    ? (catalogOutcome.beforeScenes || []).filter((s) => !newestScene || (s.id !== newestScene.id && Date.parse(s.datetime) < Date.parse(newestScene.datetime)))
    : sortedScenes.filter((s) => !newestScene || s.id !== newestScene.id);

  const baselineScene =
    (customDateMode ? pickClosestToDate(baselinePool, opts.beforeDate) : null) ||
    (!customDateMode && sortedScenes.length > 1 ? sortedScenes[sortedScenes.length - 1] : null);

  // Guard: In custom Before/After comparison mode, if either target date window has 0 qualifying scenes, report honestly!
  const missingCustomBefore = customDateMode && hasSeparateWindowLists && !baselineScene;
  const missingCustomAfter = customDateMode && hasSeparateWindowLists && !newestScene;

  // Guard: Empty Catalog OR No Newer Acquisition Confirmed Since Previous Recorded Scene
  const latestRecordedTs = property.latestAcquisitionAt ? Date.parse(property.latestAcquisitionAt) : 0;
  const newestTs = newestScene ? Date.parse(newestScene.datetime) : 0;
  const hasGenuineNewAcquisition =
    Boolean(newestScene) &&
    (newestScene!.id !== property.latestSceneId) &&
    (!latestRecordedTs || newestTs > latestRecordedTs);

  if (
    missingCustomBefore ||
    missingCustomAfter ||
    !newestScene ||
    (!customDateMode && !opts.allowCustomDateReanalysis && !hasGenuineNewAcquisition && existingObservations.length > 0)
  ) {
    const cloudBlocked =
      catalogOutcome.beforeErrorCode === 'CLOUD_THRESHOLD_EXCEEDED' ||
      catalogOutcome.afterErrorCode === 'CLOUD_THRESHOLD_EXCEEDED' ||
      catalogOutcome.errorCode === 'CLOUD_THRESHOLD_EXCEEDED';

    const refScene = newestScene || baselineScene;
    const gsd = refScene?.metadata.resolutionMeters || (preferredSensor === 'Commercial-VHR' ? 0.5 : 10);
    const suitability = evaluatePropertyObservationSuitability({
      propertyMetrics: property.metrics,
      intendedChangeType: property.monitoringConfig.intendedChangeType,
      sceneAvailable: false,
      providerName: catalogOutcome.providerName,
      sensorName: refScene?.platform || preferredSensor,
      sensorFamily: refScene?.modality === 'sar' ? 'SAR' : 'OPTICAL',
      gsdMeters: gsd,
      policyOverrides: opts.policyOverrides,
    });
    const modelCheck = resolveVerifiedModelAndCheckBands({
      requestedModel: opts.requestedModel,
      sensor: refScene?.platform || preferredSensor,
      sensorFamily: refScene?.modality === 'sar' ? 'SAR' : 'OPTICAL',
      availableBands: refScene?.availableBands || [],
    });

    const missingWindowLabel =
      missingCustomBefore && missingCustomAfter
        ? `both Before (${opts.beforeDate}) and After (${opts.afterDate}) windows`
        : missingCustomBefore
          ? `Before target date (${opts.beforeDate} ± ${opts.windowDays ?? 45}d)`
          : missingCustomAfter
            ? `After target date (${opts.afterDate} ± ${opts.windowDays ?? 45}d)`
            : 'selected observation window';

    const failureCode: MonitoringFailureCode = cloudBlocked ? 'CLOUD_COVER_TOO_HIGH' : 'NO_IMAGERY_FOUND';
    const errorDetail = cloudBlocked
      ? `Satellite passes exist for ${missingWindowLabel}, but all scenes exceeded your ${property.monitoringConfig.maxCloudCoverPct}% Max Cloud Cover setting.`
      : newestScene && !missingCustomBefore && !missingCustomAfter
        ? `Latest catalog scene ${newestScene.id} (${newestScene.datetime.slice(0, 10)}) was already checked; no newer pass since ${property.latestAcquisitionAt?.slice(0, 10)}.`
        : `No qualifying ${preferredSensor} acquisitions matched the parcel for ${missingWindowLabel}.`;

    const errorRemediation = cloudBlocked
      ? 'Increase Max Cloud Cover % in Settings (e.g. 35–50%), choose dry-season dates, or switch Preferred Sensor to Sentinel-1 (all-weather SAR).'
      : 'Try shifting the Before/After dates outside cloudy months, increasing Search Window Days, or switching to Sentinel-1 SAR.';

    const obs = buildObservationSkeleton({
      property,
      lifecycleStatus: 'NO_NEW_IMAGE',
      suitability,
      provider: catalogOutcome.providerName,
      sensor: refScene?.platform || preferredSensor,
      gsdMeters: gsd,
      sceneId: newestScene?.id || null,
      beforeSceneId: baselineScene?.id || null,
      acquisitionDate: newestScene?.datetime || null,
      previousAcquisitionDate: baselineScene?.datetime || null,
      cloudCoverPct: refScene?.cloudCover ?? null,
      aoiCoveragePct: refScene ? calculateBboxIntersection(property.metrics.bbox, refScene.bbox) : 0,
      imageAvailability: 'NO_NEW_ACQUISITION',
      coRegistrationStatus: 'UNAVAILABLE',
      processingStatus: 'not_required',
      modelProvenance: modelCheck.provenance,
      isNewAcquisitionConfirmed: false,
      failureCode,
      errorRemediation,
      errorDetail,
    });
    await saveObservation(obs);
    await upsertProperty({
      ...property,
      latestStatus: 'NO_NEW_IMAGE',
      latestSuitability: suitability.status,
      latestObservationId: obs.observationId,
      monitoringConfig: { ...property.monitoringConfig, lastCheckedAt: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    });
    return { httpStatus: 200, observation: obs, job: null, deduplicatedJob: false };
  }

  // 2. Run mandatory Resolution-Aware Observability Gate BEFORE queuing AI/change detection
  const gsdMeters = newestScene.metadata.resolutionMeters || (newestScene.platform === 'Sentinel-1' ? 10 : 10);
  const sensorFamily = newestScene.modality === 'sar' ? 'SAR' : 'OPTICAL';
  const aoiCoveragePct = newestScene.aoiCoveragePct ?? calculateBboxIntersection(property.metrics.bbox, newestScene.bbox);

  const suitability = evaluatePropertyObservationSuitability({
    propertyMetrics: property.metrics,
    intendedChangeType: property.monitoringConfig.intendedChangeType,
    sceneAvailable: true,
    providerName: newestScene.providerName || catalogOutcome.providerName,
    sensorName: newestScene.platform,
    sensorFamily,
    gsdMeters,
    acquisitionDate: newestScene.datetime,
    previousAcquisitionDate: baselineScene?.datetime ?? null,
    cloudCoverPct: newestScene.cloudCover,
    aoiCoveragePct,
    validPixelPct: aoiCoveragePct,
    policyOverrides: opts.policyOverrides,
  });

  // 3. Enforce AI Model & Band Compatibility Boundaries
  const modelCheck = resolveVerifiedModelAndCheckBands({
    requestedModel: opts.requestedModel,
    sensor: newestScene.platform,
    sensorFamily,
    availableBands: newestScene.availableBands || [],
  });

  const beforeImgProxy = baselineScene ? buildCogProcessUrl(baselineScene, property.metrics.bbox) : null;
  const afterImgProxy = buildCogProcessUrl(newestScene, property.metrics.bbox);

  // Stop BEFORE queuing any processing job if resolution/quality/temporal gate fails
  const canProceed =
    suitability.status === 'SUITABLE' ||
    (suitability.status === 'CONDITIONALLY_SUITABLE' && opts.allowConditionalScreening !== false);

  if (!canProceed) {
    const obs = buildObservationSkeleton({
      property,
      lifecycleStatus: 'IMAGE_UNSUITABLE',
      suitability,
      provider: newestScene.providerName || catalogOutcome.providerName,
      sensor: newestScene.platform,
      gsdMeters,
      sceneId: newestScene.id,
      beforeSceneId: baselineScene?.id || null,
      acquisitionDate: newestScene.datetime,
      previousAcquisitionDate: baselineScene?.datetime || null,
      cloudCoverPct: newestScene.cloudCover,
      aoiCoveragePct,
      imageAvailability: 'AVAILABLE',
      coRegistrationStatus: 'NOT_RUN',
      processingStatus: 'not_required',
      modelProvenance: modelCheck.provenance,
      beforeImageUrl: beforeImgProxy,
      afterImageUrl: afterImgProxy,
      isNewAcquisitionConfirmed: true,
      errorDetail: suitability.summary,
    });
    await saveObservation(obs);
    await upsertProperty({
      ...property,
      latestStatus: 'IMAGE_UNSUITABLE',
      latestSuitability: suitability.status,
      latestObservationId: obs.observationId,
      latestSceneId: newestScene.id,
      latestAcquisitionAt: newestScene.datetime,
      monitoringConfig: { ...property.monitoringConfig, lastCheckedAt: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    });
    await recordLandWatchAudit({
      actorId: opts.actorId,
      actorRole: opts.actorRole,
      tenantId: property.tenantId,
      action: 'OBSERVATION_BLOCKED_BY_RESOLUTION_GATE',
      resourceType: 'observation',
      resourceId: obs.observationId,
      statusCode: 200,
      metadata: {
        propertyId: property.propertyId,
        suitabilityStatus: suitability.status,
        gsdMeters,
        areaM2: property.metrics.areaM2,
      },
    });
    return { httpStatus: 200, observation: obs, job: null, deduplicatedJob: false };
  }

  // Also check if requested AI checkpoint is missing or incompatible with supplied bands
  if (!modelCheck.compatible) {
    const obs = buildObservationSkeleton({
      property,
      lifecycleStatus: 'INCONCLUSIVE',
      suitability,
      provider: newestScene.providerName || catalogOutcome.providerName,
      sensor: newestScene.platform,
      gsdMeters,
      sceneId: newestScene.id,
      beforeSceneId: baselineScene?.id || null,
      acquisitionDate: newestScene.datetime,
      previousAcquisitionDate: baselineScene?.datetime || null,
      cloudCoverPct: newestScene.cloudCover,
      aoiCoveragePct,
      imageAvailability: 'AVAILABLE',
      coRegistrationStatus: 'NOT_RUN',
      processingStatus: 'failed',
      modelProvenance: modelCheck.provenance,
      beforeImageUrl: beforeImgProxy,
      afterImageUrl: afterImgProxy,
      isNewAcquisitionConfirmed: true,
      errorDetail: modelCheck.provenance.provenanceNote,
    });
    await saveObservation(obs);
    return { httpStatus: 200, observation: obs, job: null, deduplicatedJob: false };
  }

  // If there is only a single scene so far (no earlier comparison baseline), record NEW_IMAGE_AVAILABLE honestly without faking change
  if (!baselineScene || baselineScene.id === newestScene.id) {
    const obs = buildObservationSkeleton({
      property,
      lifecycleStatus: 'NEW_IMAGE_AVAILABLE',
      suitability,
      provider: newestScene.providerName || catalogOutcome.providerName,
      sensor: newestScene.platform,
      gsdMeters,
      sceneId: newestScene.id,
      beforeSceneId: null,
      acquisitionDate: newestScene.datetime,
      previousAcquisitionDate: null,
      cloudCoverPct: newestScene.cloudCover,
      aoiCoveragePct,
      imageAvailability: 'AVAILABLE',
      coRegistrationStatus: 'NOT_RUN',
      processingStatus: 'not_required',
      modelProvenance: modelCheck.provenance,
      beforeImageUrl: null,
      afterImageUrl: afterImgProxy,
      isNewAcquisitionConfirmed: true,
      errorDetail: 'Baseline acquisition recorded; a subsequent pass is required for temporal comparison.',
    });
    await saveObservation(obs);
    await upsertProperty({
      ...property,
      latestStatus: 'NEW_IMAGE_AVAILABLE',
      latestSuitability: suitability.status,
      latestObservationId: obs.observationId,
      latestSceneId: newestScene.id,
      latestAcquisitionAt: newestScene.datetime,
      monitoringConfig: { ...property.monitoringConfig, lastCheckedAt: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    });
    return { httpStatus: 200, observation: obs, job: null, deduplicatedJob: false };
  }

  // 4. Deduplicate active jobs using property + before + after idempotency key
  const idempotencyKey = `${property.propertyId}:${baselineScene.id}:${newestScene.id}`;
  const existingJob = await findActiveJobByIdempotencyKey(idempotencyKey);
  if (existingJob) {
    const linkedObs =
      existingObservations.find((o) => o.observationId === existingJob.observationId) ||
      buildObservationSkeleton({
        property,
        lifecycleStatus: 'PROCESSING',
        suitability,
        provider: newestScene.providerName || catalogOutcome.providerName,
        sensor: newestScene.platform,
        gsdMeters,
        sceneId: newestScene.id,
        beforeSceneId: baselineScene.id,
        acquisitionDate: newestScene.datetime,
        previousAcquisitionDate: baselineScene.datetime,
        cloudCoverPct: newestScene.cloudCover,
        aoiCoveragePct,
        imageAvailability: 'AVAILABLE',
        coRegistrationStatus: 'NOT_RUN',
        processingStatus: existingJob.status === 'running' ? 'running' : 'queued',
        modelProvenance: modelCheck.provenance,
        beforeImageUrl: beforeImgProxy,
        afterImageUrl: afterImgProxy,
        processingJobId: existingJob.jobId,
        isNewAcquisitionConfirmed: true,
        errorDetail: 'Duplicate job suppressed; returning active job.',
      });
    return { httpStatus: 202, observation: linkedObs, job: existingJob, deduplicatedJob: true };
  }

  // 5. Create Observation (PROCESSING) + Async Job (queued) and return HTTP 202 immediately
  const jobId = `lwjob_${crypto.randomUUID().slice(0, 12)}`;
  const initialObs = buildObservationSkeleton({
    property,
    lifecycleStatus: 'PROCESSING',
    suitability,
    provider: newestScene.providerName || catalogOutcome.providerName,
    sensor: newestScene.platform,
    gsdMeters,
    sceneId: newestScene.id,
    beforeSceneId: baselineScene.id,
    acquisitionDate: newestScene.datetime,
    previousAcquisitionDate: baselineScene.datetime,
    cloudCoverPct: newestScene.cloudCover,
    aoiCoveragePct,
    imageAvailability: 'AVAILABLE',
    coRegistrationStatus: 'NOT_RUN',
    processingStatus: 'queued',
    modelProvenance: modelCheck.provenance,
    beforeImageUrl: beforeImgProxy,
    afterImageUrl: afterImgProxy,
    processingJobId: jobId,
    isNewAcquisitionConfirmed: true,
    errorDetail: null,
  });

  const job: LandWatchProcessingJob = {
    jobId,
    propertyId: property.propertyId,
    tenantId: property.tenantId,
    ownerId: property.ownerId,
    observationId: initialObs.observationId,
    idempotencyKey,
    jobType: 'landwatch_observation',
    status: 'queued',
    stage: 'checking_availability',
    stageLabel: 'Matched satellite pair; queued imagery & change analysis',
    progressPct: 15,
    stagesCompleted: ['validating_property', 'checking_availability'],
    failureCode: null,
    requestedDates: {
      beforeDate: opts.beforeDate || null,
      afterDate: opts.afterDate || null,
      windowDays: opts.windowDays ?? 45,
    },
    executionBackend: 'async_worker',
    sparkJobId: null,
    beforeSceneId: baselineScene.id,
    afterSceneId: newestScene.id,
    error: null,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
  };

  const prevLatestTs = property.latestAcquisitionAt ? Date.parse(property.latestAcquisitionAt) : 0;
  const shouldAdvanceWatermark = !customDateMode || !prevLatestTs || newestTs >= prevLatestTs;

  await saveObservation(initialObs);
  await upsertProcessingJob(job);
  await upsertProperty({
    ...property,
    latestStatus: 'PROCESSING',
    latestSuitability: suitability.status,
    latestObservationId: initialObs.observationId,
    latestSceneId: shouldAdvanceWatermark ? newestScene.id : property.latestSceneId,
    latestAcquisitionAt: shouldAdvanceWatermark ? newestScene.datetime : property.latestAcquisitionAt,
    monitoringConfig: { ...property.monitoringConfig, lastCheckedAt: new Date().toISOString() },
    updatedAt: new Date().toISOString(),
  });

  const runJob = async (): Promise<{ observation: LandWatchObservation; job: LandWatchProcessingJob }> => {
    const completedStages: MonitoringJobStage[] = ['validating_property', 'checking_availability'];
    let currentJob: LandWatchProcessingJob = {
      ...job,
      status: 'running',
      stage: 'retrieving_imagery',
      stageLabel: 'Retrieving Before & After satellite imagery',
      progressPct: 22,
      stagesCompleted: [...completedStages],
      startedAt: new Date().toISOString(),
    };
    const updateStage = async (stage: MonitoringJobStage, stageLabel: string, progressPct: number) => {
      if (currentJob.stage && !completedStages.includes(currentJob.stage) && currentJob.stage !== stage) {
        completedStages.push(currentJob.stage);
      }
      currentJob = {
        ...currentJob,
        stage,
        stageLabel,
        progressPct,
        stagesCompleted: [...completedStages],
      };
      await upsertProcessingJob(currentJob).catch(() => {});
    };

    try {
      await upsertProcessingJob(currentJob);

      const output = await executor.execute({
        property,
        beforeScene: baselineScene,
        afterScene: newestScene,
        requestedModel: opts.requestedModel,
        onProgress: updateStage,
      });

      const isUncertain =
        !output.ok ||
        output.coRegistrationStatus === 'FAILED' ||
        output.coRegistrationStatus === 'POOR' ||
        output.confidence === null ||
        output.confidence < 0.4;

      const changedPct = output.changedPct ?? 0;
      const thresholdMet =
        !isUncertain &&
        changedPct >= 2.0 &&
        (output.confidence ?? 0) >= property.monitoringConfig.alertMinConfidence;

      const finalLifecycle: ObservationLifecycleStatus = isUncertain
        ? 'INCONCLUSIVE'
        : thresholdMet
          ? 'POSSIBLE_CHANGE'
          : 'ANALYSIS_COMPLETE';

      let alertId: string | null = null;
      if (
        finalLifecycle === 'POSSIBLE_CHANGE' &&
        suitability.canEmitAutomatedAlerts &&
        (output.coRegistrationStatus === 'GOOD' || output.coRegistrationStatus === 'ACCEPTABLE')
      ) {
      const box = output.candidateBoxes?.[0] || { x0: 0.28, y0: 0.28, x1: 0.72, y1: 0.72 };
      const { polygon: affectedPolygon, areaM2: boxAreaM2 } = normGridBoxToGeoJsonPolygon(property.metrics.bbox, box);
      const { boundaryRelation, distanceFromBoundaryM } = classifyChangePolygonBoundaryRelation(
        affectedPolygon,
        property.geometry,
      );
      const estimatedAffectedAreaM2 = Number((output.changedAreaM2 ?? boxAreaM2).toFixed(2));

      const rawHint = box.categoryHint || '';
      const bd = output.changeBreakdown;
      let detectedCategory: DetectedChangeCategory = 'surface_disturbance';
      if (rawHint === 'new_construction_like' || (bd?.builtupDisturbancePct ?? 0) >= 2.0) {
        detectedCategory =
          property.monitoringConfig.intendedChangeType === 'roof_modification'
            ? 'possible_building_expansion'
            : 'new_construction_like';
      } else if (rawHint === 'vegetation_removal' || (bd?.vegetationLossPct ?? 0) >= 2.5) {
        detectedCategory = 'vegetation_removal';
      } else if (property.monitoringConfig.intendedChangeType === 'earthwork_clearing') {
        detectedCategory = 'excavation_earth_disturbance';
      } else if (property.monitoringConfig.intendedChangeType === 'structural_boundary') {
        detectedCategory = 'new_construction_like';
      } else {
        detectedCategory = 'other_land_cover_change';
      }

      const imageQualityStatus: 'GOOD' | 'DEGRADED' | 'REJECTED' =
        (output.validOverlapPct ?? 100) < 25 ? 'REJECTED' : (output.validOverlapPct ?? 100) < 70 ? 'DEGRADED' : 'GOOD';

      const detectionId = `lwdet_${crypto.randomUUID().slice(0, 12)}`;
      const nowIso = new Date().toISOString();
      const changeDetection: LandWatchChangeDetection = {
        detectionId,
        propertyId: property.propertyId,
        tenantId: property.tenantId,
        ownerId: property.ownerId,
        observationId: initialObs.observationId,
        beforeSceneId: baselineScene.id,
        afterSceneId: newestScene.id,
        beforeDate: baselineScene.datetime,
        afterDate: newestScene.datetime,
        sourceSatellite: newestScene.platform,
        sensor: newestScene.platform,
        gsdMeters,
        category: detectedCategory,
        affectedPolygon,
        estimatedAffectedAreaM2,
        distanceFromBoundaryM,
        boundaryRelation,
        modelName: modelCheck.provenance.modelName,
        modelVersion: modelCheck.provenance.modelVersion,
        modelScore: output.confidence ?? 0,
        calibratedUncertainty: output.uncertainty ?? null,
        imageQuality: imageQualityStatus,
        alignmentQuality: output.coRegistrationStatus,
        evidenceRefs: {
          beforeImageUrl: output.beforeImageUrl ?? initialObs.beforeImageUrl,
          afterImageUrl: output.afterImageUrl ?? initialObs.afterImageUrl,
          alignedBeforeUrl: output.alignedBeforeUrl ?? null,
          alignedAfterUrl: output.alignedAfterUrl ?? null,
          heatmapUrl: output.heatmapUrl ?? null,
        },
        createdAt: nowIso,
      };
      await saveChangeDetection(changeDetection);

      // Documented rule-based severity (strictly gated by alignment & boundary relation, not score alone)
      const prioritySeverity: AlertPrioritySeverity =
        output.coRegistrationStatus === 'GOOD' &&
        boundaryRelation === 'INSIDE_BOUNDARY' &&
        (changedPct >= 10 || estimatedAffectedAreaM2 >= 250)
          ? 'high'
          : boundaryRelation === 'INSIDE_BOUNDARY' || boundaryRelation === 'ON_BOUNDARY_EDGE'
            ? 'medium'
            : 'low';

      const legacySeverity: LandWatchAlert['severity'] =
        prioritySeverity === 'high' ? 'critical' : prioritySeverity === 'medium' ? 'warning' : 'info';

      const dedupSignature = `${property.propertyId}:${detectedCategory}:${boundaryRelation}`;
      const existingDup = await findDuplicateOpenAlertForProperty({
        propertyId: property.propertyId,
        tenantId: property.tenantId,
        dedupSignature,
      });

      if (existingDup) {
        alertId = existingDup.alertId;
        const mergedAlert: LandWatchAlert = {
          ...existingDup,
          observationId: initialObs.observationId,
          detectionId,
          suppressedDuplicateCount: (existingDup.suppressedDuplicateCount ?? 0) + 1,
          lastObservedAt: nowIso,
          estimatedAffectedAreaM2,
          evidenceImageRefs: {
            beforeImageUrl: changeDetection.evidenceRefs.beforeImageUrl,
            afterImageUrl: changeDetection.evidenceRefs.afterImageUrl,
            alignedBeforeUrl: changeDetection.evidenceRefs.alignedBeforeUrl ?? null,
            alignedAfterUrl: changeDetection.evidenceRefs.alignedAfterUrl ?? null,
            heatmapUrl: changeDetection.evidenceRefs.heatmapUrl ?? null,
          },
        };
        await saveLandWatchAlert(mergedAlert);
      } else {
        alertId = `lwalert_${crypto.randomUUID().slice(0, 12)}`;
        const categoryText = detectedCategory.replace(/_/g, ' ');
        const alert: LandWatchAlert = {
          alertId,
          propertyId: property.propertyId,
          tenantId: property.tenantId,
          ownerId: property.ownerId,
          observationId: initialObs.observationId,
          detectionId,
          severity: legacySeverity,
          prioritySeverity,
          verificationStatus: 'PRELIMINARY_ALERT',
          eventType: 'POSSIBLE_SURFACE_CHANGE',
          detectedCategory,
          title: `Possible encroachment / ${categoryText} detected on "${property.name}"`,
          message: `Paired ${newestScene.platform} (${gsdMeters}m GSD) analysis detected ${changedPct.toFixed(2)}% surface variation (~${estimatedAffectedAreaM2.toFixed(1)} m², ${boundaryRelation.replace(/_/g, ' ').toLowerCase()}) requiring owner verification. Physical surface signal only — never an automated legal determination.`,
          affectedPolygon,
          estimatedAffectedAreaM2,
          distanceFromBoundaryM,
          boundaryRelation,
          observationDate: newestScene.datetime,
          previousObservationDate: baselineScene.datetime,
          sourceSatellite: newestScene.platform,
          sourceSensor: sensorFamily === 'SAR' ? 'C-Band SAR' : 'Sentinel-2 Multispectral',
          sourceSceneIds: { before: baselineScene.id, after: newestScene.id },
          modelName: modelCheck.provenance.modelName,
          modelVersion: modelCheck.provenance.modelVersion,
          imageQuality: imageQualityStatus,
          alignmentQuality: output.coRegistrationStatus,
          evidenceImageRefs: {
            beforeImageUrl: changeDetection.evidenceRefs.beforeImageUrl,
            afterImageUrl: changeDetection.evidenceRefs.afterImageUrl,
            alignedBeforeUrl: changeDetection.evidenceRefs.alignedBeforeUrl ?? null,
            alignedAfterUrl: changeDetection.evidenceRefs.alignedAfterUrl ?? null,
            heatmapUrl: changeDetection.evidenceRefs.heatmapUrl ?? null,
          },
          dedupSignature,
          suppressedDuplicateCount: 0,
          lastObservedAt: nowIso,
          confidence: output.confidence ?? 0,
          uncertainty: output.uncertainty ?? 1,
          acknowledged: false,
          triggeredAt: nowIso,
        };
        await saveLandWatchAlert(alert);

        const dispatchRes = await dispatchAlertNotifications({ alert, property });
        const notifiedAny = dispatchRes.records.some((r) => r.status === 'DELIVERED' || r.status === 'SENT');
        const finalAlert: LandWatchAlert = {
          ...alert,
          verificationStatus: notifiedAny ? 'OWNER_NOTIFIED' : 'PRELIMINARY_ALERT',
          notificationDeliverySummary: dispatchRes.summary,
        };
        await saveLandWatchAlert(finalAlert);

        await seedInitialAlertVerificationTrail({
          alert: finalAlert,
          imageQuality: imageQualityStatus,
          alignmentQuality: output.coRegistrationStatus,
          notifiedOwner: notifiedAny,
        });
      }
    }

      const updatedObs: LandWatchObservation = {
        ...initialObs,
        lifecycleStatus: finalLifecycle,
        lifecycleDescription: LIFECYCLE_DESCRIPTIONS[finalLifecycle],
        coRegistrationStatus: output.coRegistrationStatus,
        processingStatus: output.ok ? 'completed' : 'failed',
        qualityIndicators: {
          ...initialObs.qualityIndicators,
          validOverlapPct: output.validOverlapPct ?? initialObs.qualityIndicators.aoiCoveragePct,
          rmsePixels: output.rmsePixels,
        },
        confidence: output.confidence,
        uncertainty: output.uncertainty,
        beforeImageUrl: output.beforeImageUrl ?? initialObs.beforeImageUrl,
        afterImageUrl: output.afterImageUrl ?? initialObs.afterImageUrl,
        alignedBeforeUrl: output.alignedBeforeUrl ?? null,
        alignedAfterUrl: output.alignedAfterUrl ?? null,
        heatmapUrl: output.heatmapUrl ?? null,
        plainSummary: output.plainSummary,
        changeBreakdown: output.changeBreakdown,
        changeSummary: output.ok
          ? {
              changedAreaM2: output.changedAreaM2,
              changedPct: output.changedPct,
              methodologyNote: `${modelCheck.provenance.modelName} (${newestScene.platform} ${gsdMeters}m GSD)`,
              legalDisclaimer: LANDWATCH_BOUNDARY_DISCLAIMER,
            }
          : null,
        sparkJobId: output.sparkJobId,
        sparkStatus: output.sparkStatus ?? null,
        sparkError: output.sparkError ?? null,
        alertId,
        failureCode: !output.ok
          ? (output.coRegistrationStatus === 'FAILED' || output.coRegistrationStatus === 'POOR'
              ? 'CO_REGISTRATION_FAILED'
              : 'AI_MODEL_FAILURE')
          : null,
        errorRemediation: !output.ok
          ? 'Verify cloud-free imagery or try slightly adjusted Before/After dates or Sentinel-1 SAR.'
          : null,
        errorDetail: output.error || null,
        updatedAt: new Date().toISOString(),
      };

      await updateStage('saving_results', 'Saving monitoring results and audit record', 92);

      const finishedJob: LandWatchProcessingJob = {
        ...currentJob,
        status: output.ok ? 'completed' : 'failed',
        stage: output.ok ? 'completed' : 'failed',
        stageLabel: output.ok ? 'Monitoring analysis completed' : (output.error || 'Analysis did not pass quality gate'),
        progressPct: 100,
        stagesCompleted: Array.from(
          new Set<MonitoringJobStage>([
            ...completedStages,
            'retrieving_imagery',
            'preparing_images',
            'running_analysis',
            'calculating_area',
            'saving_results',
            'generating_report',
          ]),
        ),
        failureCode: updatedObs.failureCode ?? null,
        sparkJobId: output.sparkJobId,
        error: output.error || null,
        finishedAt: new Date().toISOString(),
      };

      await saveObservation(updatedObs);
      await upsertProcessingJob(finishedJob);
      const cadenceMs =
        property.monitoringConfig.cadence === 'daily'
          ? 24 * 3600_000
          : property.monitoringConfig.cadence === 'on_new_pass'
            ? 3 * 24 * 3600_000
            : 7 * 24 * 3600_000;

      await upsertProperty({
        ...property,
        baselineSceneId: property.baselineSceneId || baselineScene.id,
        baselineAcquisitionDate: property.baselineAcquisitionDate || baselineScene.datetime,
        nextScheduledCheckAt: new Date(Date.now() + cadenceMs).toISOString(),
        latestStatus: finalLifecycle,
        latestSuitability: suitability.status,
        latestObservationId: updatedObs.observationId,
        latestSceneId: shouldAdvanceWatermark ? newestScene.id : property.latestSceneId,
        latestAcquisitionAt: shouldAdvanceWatermark ? newestScene.datetime : property.latestAcquisitionAt,
        updatedAt: new Date().toISOString(),
      });

      return { observation: updatedObs, job: finishedJob };
    } catch (jobErr) {
      const msg = jobErr instanceof Error ? jobErr.message : 'Monitoring job failed unexpectedly.';
      const isDbErr = /mongo|tls|ssl|database|schema|write/i.test(msg);
      const failedObs: LandWatchObservation = {
        ...initialObs,
        lifecycleStatus: 'INCONCLUSIVE',
        lifecycleDescription: LIFECYCLE_DESCRIPTIONS.INCONCLUSIVE,
        processingStatus: 'failed',
        failureCode: isDbErr ? 'DATABASE_WRITE_FAILED' : 'AI_MODEL_FAILURE',
        errorRemediation: isDbErr
          ? 'Could not persist results to database. Check MongoDB connection health and retry.'
          : 'Satellite analysis worker failed on this pass. Retry check or select another date pair.',
        errorDetail: msg,
        updatedAt: new Date().toISOString(),
      };
      const failedJob: LandWatchProcessingJob = {
        ...currentJob,
        status: 'failed',
        stage: 'failed',
        stageLabel: msg,
        progressPct: currentJob.progressPct ?? 50,
        failureCode: failedObs.failureCode ?? 'AI_MODEL_FAILURE',
        error: msg,
        finishedAt: new Date().toISOString(),
      };
      await saveObservation(failedObs).catch(() => {});
      await upsertProcessingJob(failedJob).catch(() => {});
      await upsertProperty({
        ...property,
        latestStatus: 'INCONCLUSIVE',
        latestObservationId: failedObs.observationId,
        updatedAt: new Date().toISOString(),
      }).catch(() => {});
      return { observation: failedObs, job: failedJob };
    }
  };

  if (opts.runInlineForTest) {
    const done = await runJob();
    return { httpStatus: 202, observation: done.observation, job: done.job, deduplicatedJob: false };
  }

  // Schedule strictly out-of-band so the HTTP request returns 202 without blocking on inference
  const backgroundPromise = new Promise<void>((resolve) => {
    setImmediate(() => {
      void runJob().finally(resolve);
    });
  });

  const latestJob = (await getProcessingJobById(jobId)) || job;
  return { httpStatus: 202, observation: initialObs, job: latestJob, deduplicatedJob: false, backgroundPromise };
}

function buildObservationSkeleton(params: {
  property: LandWatchProperty;
  lifecycleStatus: ObservationLifecycleStatus;
  suitability: LandWatchObservation['suitabilityDetails'];
  provider: string;
  sensor: string;
  gsdMeters: number | null;
  sceneId: string | null;
  beforeSceneId: string | null;
  acquisitionDate: string | null;
  previousAcquisitionDate: string | null;
  cloudCoverPct: number | null;
  aoiCoveragePct: number;
  imageAvailability: LandWatchObservation['imageAvailability'];
  coRegistrationStatus: CoRegistrationState;
  processingStatus: LandWatchObservation['processingStatus'];
  modelProvenance: LandWatchObservation['modelProvenance'];
  beforeImageUrl?: string | null;
  afterImageUrl?: string | null;
  processingJobId?: string | null;
  isNewAcquisitionConfirmed: boolean;
  failureCode?: MonitoringFailureCode | null;
  errorRemediation?: string | null;
  errorDetail: string | null;
}): LandWatchObservation {
  const now = new Date().toISOString();
  const heuristicScore = !params.suitability.canRunChangeDetection || params.aoiCoveragePct < 25
    ? 0
    : Math.max(
        0,
        Math.min(
          98,
          Math.round(
            95 -
              (params.cloudCoverPct !== null && params.cloudCoverPct > 10 ? Math.min(40, (params.cloudCoverPct - 10) * 1.1) : 0) -
              (params.aoiCoveragePct < 85 ? Math.min(25, (85 - params.aoiCoveragePct) * 0.6) : 0),
          ),
        ),
      );
  return {
    observationId: `lwobs_${crypto.randomUUID().slice(0, 12)}`,
    propertyId: params.property.propertyId,
    aoiId: params.property.aoiId,
    tenantId: params.property.tenantId,
    ownerId: params.property.ownerId,
    lifecycleStatus: params.lifecycleStatus,
    lifecycleDescription: LIFECYCLE_DESCRIPTIONS[params.lifecycleStatus],
    propertyAreaM2: params.property.metrics.areaM2,
    propertyAreaSqFt: params.property.metrics.areaSqFt,
    propertyAreaAcres: params.property.metrics.areaAcres,
    acquisitionDate: params.acquisitionDate,
    previousAcquisitionDate: params.previousAcquisitionDate,
    sceneId: params.sceneId,
    beforeSceneId: params.beforeSceneId,
    provider: params.provider,
    sensor: params.sensor,
    gsdMeters: params.gsdMeters,
    pixelDimensions: params.suitability.imageryMetrics.pixelDimensions,
    intersectingPixels: params.suitability.imageryMetrics.intersectingPixels,
    estimatedUsefulPixelCoveragePct: params.suitability.imageryMetrics.estimatedUsefulPixelCoveragePct,
    cloudCoverPct: params.cloudCoverPct,
    qualityIndicators: {
      aoiCoveragePct: params.aoiCoveragePct,
      rmsePixels: null,
      heuristicInputQualityScore: heuristicScore,
      heuristicInputQualityLabel: 'Heuristic Input Quality Score',
    },
    imageAvailability: params.imageAvailability,
    imageSuitability: params.suitability.status,
    suitabilityDetails: params.suitability,
    coRegistrationStatus: params.coRegistrationStatus,
    processingStatus: params.processingStatus,
    modelProvenance: params.modelProvenance,
    confidence: null,
    uncertainty: null,
    beforeImageUrl: params.beforeImageUrl ?? null,
    afterImageUrl: params.afterImageUrl ?? null,
    changeSummary: null,
    processingJobId: params.processingJobId ?? null,
    sparkJobId: null,
    alertId: null,
    isNewAcquisitionConfirmed: params.isNewAcquisitionConfirmed,
    failureCode: params.failureCode ?? null,
    errorRemediation: params.errorRemediation ?? null,
    errorDetail: params.errorDetail,
    createdAt: now,
    updatedAt: now,
  };
}

export interface ScheduledSweepResult {
  executedAt: string;
  checkedCount: number;
  skippedNotDueCount: number;
  results: Array<{
    propertyId: string;
    propertyName: string;
    httpStatus: number;
    lifecycleStatus: ObservationLifecycleStatus;
    deduplicatedJob: boolean;
    errorDetail?: string | null;
  }>;
}

export async function runScheduledMonitoringSweep(params: {
  actorId: string;
  actorRole: string;
  tenantId?: string;
  forceAll?: boolean;
  catalogAdapter?: LandWatchCatalogAdapter;
  analysisExecutor?: LandWatchAnalysisExecutor;
  runInline?: boolean;
}): Promise<ScheduledSweepResult> {
  const nowMs = Date.now();
  const candidates = await listAllActiveMonitoredProperties();
  const scoped = params.tenantId ? candidates.filter((p) => p.tenantId === params.tenantId) : candidates;
  const results: ScheduledSweepResult['results'] = [];
  let skippedNotDueCount = 0;

  for (const prop of scoped) {
    const dueAt = prop.nextScheduledCheckAt ? Date.parse(prop.nextScheduledCheckAt) : 0;
    if (!params.forceAll && Number.isFinite(dueAt) && dueAt > nowMs) {
      skippedNotDueCount++;
      continue;
    }
    const outcome = await runPropertyMonitoringCheck({
      property: prop,
      actorId: params.actorId,
      actorRole: params.actorRole,
      catalogAdapter: params.catalogAdapter,
      analysisExecutor: params.analysisExecutor,
      runInlineForTest: params.runInline,
    });
    results.push({
      propertyId: prop.propertyId,
      propertyName: prop.name,
      httpStatus: outcome.httpStatus,
      lifecycleStatus: outcome.observation.lifecycleStatus,
      deduplicatedJob: outcome.deduplicatedJob,
      errorDetail: outcome.observation.errorDetail,
    });
  }

  return {
    executedAt: new Date().toISOString(),
    checkedCount: results.length,
    skippedNotDueCount,
    results,
  };
}
