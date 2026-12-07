import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildSquareParcelFromAreaM2,
  validateAndComputePropertyBoundary,
  validateUploadedBoundaryFile,
} from './geometry';
import { evaluatePropertyObservationSuitability } from './suitability';
import { resolveVerifiedModelAndCheckBands } from './ai-boundary';
import {
  clearIsolatedStoreSync,
  getLandWatchStorageStatus,
  listAlertsForTenant,
  listJobsForProperty,
  listObservationsForProperty,
  upsertProperty,
} from './store';
import {
  runPropertyMonitoringCheck,
  type LandWatchAnalysisExecutor,
  type LandWatchCatalogAdapter,
} from './workflow';
import { LANDWATCH_BOUNDARY_DISCLAIMER, type LandWatchProperty } from './types';
import { type SatelliteScene } from '@/lib/satellite/types';

function makeScene(overrides: Partial<SatelliteScene> = {}): SatelliteScene {
  return {
    id: overrides.id || 'S2B_43PGP_20261120_0_L2A',
    platform: overrides.platform || 'Sentinel-2',
    modality: overrides.modality || 'optical',
    collection: overrides.collection || 'sentinel-2-l2a',
    datetime: overrides.datetime || '2026-11-20T05:10:00Z',
    cloudCover: overrides.cloudCover !== undefined ? overrides.cloudCover : 4.5,
    bbox: overrides.bbox || [77.5, 12.9, 77.7, 13.1],
    coordinates: [
      [77.5, 13.1],
      [77.7, 13.1],
      [77.7, 12.9],
      [77.5, 12.9],
    ],
    thumbnailUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/example/thumbnail.jpg',
    visualUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/example/TCI.tif',
    aoiCoveragePct: overrides.aoiCoveragePct !== undefined ? overrides.aoiCoveragePct : 100,
    availableBands: overrides.availableBands || ['B02', 'B03', 'B04', 'B08', 'B11', 'B12'],
    metadata: {
      resolutionMeters: overrides.metadata?.resolutionMeters ?? 10,
      crs: 'EPSG:32643',
    },
    ...overrides,
  };
}

function makeProperty(areaM2: number, idSuffix = 'test'): LandWatchProperty {
  const poly = buildSquareParcelFromAreaM2(12.9716, 77.5946, areaM2);
  const val = validateAndComputePropertyBoundary({ geojson: poly });
  if (!val.valid || !val.metrics || !val.geometry) {
    throw new Error(`Invalid test parcel for ${areaM2} m²`);
  }
  const now = new Date().toISOString();
  return {
    propertyId: `prop_${idSuffix}`,
    aoiId: `aoi_prop_${idSuffix}`,
    tenantId: 'ten_test_1',
    ownerId: 'usr_test_1',
    name: `Test Parcel ${areaM2}m2`,
    geometry: val.geometry,
    metrics: val.metrics,
    boundaryProvenance: 'drawn_polygon',
    ownershipDisclaimer: LANDWATCH_BOUNDARY_DISCLAIMER,
    monitoringConfig: {
      enabled: true,
      cadence: 'weekly',
      preferredSensor: 'Sentinel-2',
      maxCloudCoverPct: 20,
      intendedChangeType: 'structural_boundary',
      alertMinConfidence: 0.65,
      emailAlertsEnabled: true,
      lastCheckedAt: null,
    },
    archived: false,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe('ORBINEX LandWatch — Geometry, Resolution Gate & Workflow Engine', () => {
  const tmpStore = path.join(os.tmpdir(), `orbinex_lw_core_${process.pid}.json`);
  const origStoreEnv = process.env.ORBINEX_LANDWATCH_STORE_PATH;
  const origMongoEnv = process.env.MONGODB_URI;

  beforeEach(() => {
    process.env.ORBINEX_LANDWATCH_STORE_PATH = tmpStore;
    delete process.env.MONGODB_URI;
    clearIsolatedStoreSync();
  });

  afterEach(() => {
    clearIsolatedStoreSync();
    if (origStoreEnv) process.env.ORBINEX_LANDWATCH_STORE_PATH = origStoreEnv;
    else delete process.env.ORBINEX_LANDWATCH_STORE_PATH;
    if (origMongoEnv) process.env.MONGODB_URI = origMongoEnv;
    else delete process.env.MONGODB_URI;
  });

  describe('1. GeoJSON Boundary Validation & High-Precision Area Math', () => {
    it('computes accurate area in m², sq ft, and acres even for a 100 sq ft (9.29 m²) plot', () => {
      const tinyPoly = buildSquareParcelFromAreaM2(12.9716, 77.5946, 9.2903);
      const res = validateAndComputePropertyBoundary({ geojson: tinyPoly });
      expect(res.valid).toBe(true);
      expect(res.metrics).toBeDefined();
      expect(res.metrics!.areaM2).toBeGreaterThan(8.8);
      expect(res.metrics!.areaM2).toBeLessThan(9.8);
      expect(res.metrics!.areaSqFt).toBeGreaterThan(95);
      expect(res.metrics!.areaSqFt).toBeLessThan(105);
      expect(res.metrics!.areaAcres).toBeCloseTo(res.metrics!.areaM2 / 4046.8564224, 5);
    });

    it('rejects bowtie self-intersections, out-of-bounds coords, and non-WGS84 CRS', () => {
      const bowtie = validateAndComputePropertyBoundary({
        coordinates: [
          [77.5, 12.9],
          [77.6, 13.0],
          [77.6, 12.9],
          [77.5, 13.0],
          [77.5, 12.9],
        ],
      });
      expect(bowtie.valid).toBe(false);
      expect(bowtie.code).toBe('INVALID_AOI');

      const badCrs = validateAndComputePropertyBoundary({ bbox: [77.5, 12.9, 77.6, 13.0], crs: 'EPSG:32643' });
      expect(badCrs.valid).toBe(false);
      expect(badCrs.code).toBe('CRS_MISMATCH');

      const uploadOversize = validateUploadedBoundaryFile({
        filename: 'huge.geojson',
        rawText: '{}',
        byteSize: 900_000,
      });
      expect(uploadOversize.valid).toBe(false);
      expect(uploadOversize.code).toBe('UPLOAD_TOO_LARGE');

      const badExt = validateUploadedBoundaryFile({
        filename: 'parcel.exe',
        rawText: '{}',
        byteSize: 120,
      });
      expect(badExt.valid).toBe(false);
      expect(badExt.code).toBe('UNSUPPORTED_FILE_FORMAT');
    });
  });

  describe('2. Resolution-Aware Observability Engine (Mandatory 100 sq ft Gate)', () => {
    it('proves a 100 sq ft (9.29 m²) property is UNSUITABLE_FOR_PROPERTY_ANALYSIS under Sentinel-2 10m imagery', () => {
      const microProp = makeProperty(9.2903, 'micro_100sqft');
      const suitability = evaluatePropertyObservationSuitability({
        propertyMetrics: microProp.metrics,
        intendedChangeType: 'structural_boundary',
        sceneAvailable: true,
        providerName: 'Element84 Earth Search STAC',
        sensorName: 'Sentinel-2 L2A',
        sensorFamily: 'OPTICAL',
        gsdMeters: 10,
        acquisitionDate: '2026-11-20T05:10:00Z',
        previousAcquisitionDate: '2026-11-05T05:10:00Z',
        cloudCoverPct: 1.2,
        aoiCoveragePct: 100,
      });

      expect(suitability.status).toBe('UNSUITABLE_FOR_PROPERTY_ANALYSIS');
      expect(suitability.canRunChangeDetection).toBe(false);
      expect(suitability.canEmitAutomatedAlerts).toBe(false);
      expect(suitability.reliabilityTier).toBe('NONE');
      // Conservative grid overlap touches >=1 pixel corners, yet pixel-equivalents < 0.1
      expect(suitability.imageryMetrics.intersectingPixels).toBeGreaterThanOrEqual(1);
      expect(suitability.imageryMetrics.equivalentPixelCount).toBeLessThan(0.15);
      expect(suitability.reasons.join(' ')).toContain('90% of each coarse pixel originates outside');
    });

    it('covers SUITABLE, CONDITIONALLY_SUITABLE, INSUFFICIENT_IMAGE_COVERAGE, IMAGE_QUALITY_INADEQUATE, and INSUFFICIENT_TEMPORAL_COVERAGE', () => {
      const largeParcel = makeProperty(20_000, 'large_5acre'); // ~200 S2 pixels
      const mediumParcel = makeProperty(1_600, 'medium_16px'); // ~16 S2 pixels

      const ok = evaluatePropertyObservationSuitability({
        propertyMetrics: largeParcel.metrics,
        intendedChangeType: 'earthwork_clearing',
        sceneAvailable: true,
        sensorName: 'Sentinel-2 L2A',
        gsdMeters: 10,
        acquisitionDate: '2026-11-20T05:10:00Z',
        previousAcquisitionDate: '2026-11-10T05:10:00Z',
        cloudCoverPct: 5,
        aoiCoveragePct: 100,
      });
      expect(ok.status).toBe('SUITABLE');
      expect(ok.canEmitAutomatedAlerts).toBe(true);

      const conditional = evaluatePropertyObservationSuitability({
        propertyMetrics: mediumParcel.metrics,
        intendedChangeType: 'structural_boundary',
        sceneAvailable: true,
        sensorName: 'Sentinel-2 L2A',
        gsdMeters: 10,
        acquisitionDate: '2026-11-20T05:10:00Z',
        previousAcquisitionDate: '2026-11-10T05:10:00Z',
        cloudCoverPct: 12,
        aoiCoveragePct: 100,
      });
      expect(conditional.status).toBe('CONDITIONALLY_SUITABLE');
      expect(conditional.canEmitAutomatedAlerts).toBe(false);

      const partialCov = evaluatePropertyObservationSuitability({
        propertyMetrics: largeParcel.metrics,
        sceneAvailable: true,
        gsdMeters: 10,
        acquisitionDate: '2026-11-20T05:10:00Z',
        cloudCoverPct: 5,
        aoiCoveragePct: 30,
      });
      expect(partialCov.status).toBe('INSUFFICIENT_IMAGE_COVERAGE');

      const cloudy = evaluatePropertyObservationSuitability({
        propertyMetrics: largeParcel.metrics,
        sceneAvailable: true,
        gsdMeters: 10,
        acquisitionDate: '2026-11-20T05:10:00Z',
        cloudCoverPct: 72,
        aoiCoveragePct: 100,
      });
      expect(cloudy.status).toBe('IMAGE_QUALITY_INADEQUATE');

      const noScene = evaluatePropertyObservationSuitability({
        propertyMetrics: largeParcel.metrics,
        sceneAvailable: false,
        gsdMeters: 10,
      });
      expect(noScene.status).toBe('INSUFFICIENT_TEMPORAL_COVERAGE');

      // Custom configurable policy threshold overrides
      const customStrict = evaluatePropertyObservationSuitability({
        propertyMetrics: largeParcel.metrics,
        sceneAvailable: true,
        gsdMeters: 10,
        acquisitionDate: '2026-11-20T05:10:00Z',
        cloudCoverPct: 5,
        aoiCoveragePct: 100,
        policyOverrides: { minReliablePixelEquivalents: 500 },
      });
      expect(customStrict.status).toBe('CONDITIONALLY_SUITABLE');
    });
  });

  describe('3. AI Integration Boundaries & Checkpoint Honesty', () => {
    it('blocks missing checkpoints (ChangeFormer MiT-B1, SAR ResNet-34) and RGB->6band GeoShift mismatches', () => {
      const cf = resolveVerifiedModelAndCheckBands({
        requestedModel: 'ChangeFormer MiT-B1',
        sensor: 'Sentinel-2',
        sensorFamily: 'OPTICAL',
        availableBands: ['B02', 'B03', 'B04', 'B08', 'B11', 'B12'],
      });
      expect(cf.compatible).toBe(false);
      expect(cf.code).toBe('CHECKPOINT_MISSING');

      const sarResnet = resolveVerifiedModelAndCheckBands({
        requestedModel: 'SAR Siamese ResNet-34',
        sensor: 'Sentinel-1',
        sensorFamily: 'SAR',
        availableBands: ['VV', 'VH'],
      });
      expect(sarResnet.compatible).toBe(false);
      expect(sarResnet.code).toBe('CHECKPOINT_MISSING');

      const badBands = resolveVerifiedModelAndCheckBands({
        requestedModel: 'GeoShiftNet V2.1',
        sensor: 'Commercial-RGB',
        sensorFamily: 'OPTICAL',
        availableBands: ['R', 'G', 'B'],
      });
      expect(badBands.compatible).toBe(false);
      expect(badBands.code).toBe('INCOMPATIBLE_SENSOR_BANDS');
    });
  });

  describe('4. End-to-End Lifecycle Scenarios, Duplicate Suppression & MongoDB Offline Honesty', () => {
    it('reports isolated store honestly when MONGODB_URI is absent', async () => {
      const storage = await getLandWatchStorageStatus();
      expect(storage.atlasConnected).toBe(false);
      expect(storage.configured).toBe(false);
      expect(storage.storageMode).toBe('ISOLATED_LOCAL_STORE');
    });

    it('blocks monitoring on 100 sq ft property with IMAGE_UNSUITABLE and zero queued jobs', async () => {
      const prop = makeProperty(9.2903, 'wf_micro');
      await upsertProperty(prop);

      const catalog: LandWatchCatalogAdapter = {
        async searchScenes() {
          return {
            ok: true,
            providerName: 'Element84 Earth Search STAC',
            scenes: [
              makeScene({ id: 'S2_NEW', datetime: '2026-11-20T05:10:00Z' }),
              makeScene({ id: 'S2_OLD', datetime: '2026-11-01T05:10:00Z' }),
            ],
          };
        },
      };

      const res = await runPropertyMonitoringCheck({
        property: prop,
        actorId: prop.ownerId,
        actorRole: 'analyst',
        catalogAdapter: catalog,
      });

      expect(res.observation.lifecycleStatus).toBe('IMAGE_UNSUITABLE');
      expect(res.observation.imageSuitability).toBe('UNSUITABLE_FOR_PROPERTY_ANALYSIS');
      expect(res.job).toBeNull();
      expect((await listJobsForProperty(prop.propertyId)).length).toBe(0);
      expect((await listAlertsForTenant(prop.tenantId)).length).toBe(0);
    });

    it('handles missing imagery, cloudy imagery, no-new-acquisition, failed co-reg, failed model inference, and duplicate jobs', async () => {
      const prop = makeProperty(25_000, 'wf_large');
      await upsertProperty(prop);

      // A. Missing imagery
      const emptyRes = await runPropertyMonitoringCheck({
        property: prop,
        actorId: prop.ownerId,
        actorRole: 'analyst',
        catalogAdapter: { async searchScenes() { return { ok: true, providerName: 'STAC', scenes: [] }; } },
      });
      expect(emptyRes.observation.lifecycleStatus).toBe('NO_NEW_IMAGE');

      // B. Cloud-obstructed imagery
      const cloudyRes = await runPropertyMonitoringCheck({
        property: prop,
        actorId: prop.ownerId,
        actorRole: 'analyst',
        catalogAdapter: {
          async searchScenes() {
            return {
              ok: true,
              providerName: 'STAC',
              scenes: [makeScene({ id: 'S2_CLOUD', datetime: '2026-11-18T05:10:00Z', cloudCover: 88 })],
            };
          },
        },
      });
      expect(cloudyRes.observation.lifecycleStatus).toBe('IMAGE_UNSUITABLE');
      expect(cloudyRes.observation.imageSuitability).toBe('IMAGE_QUALITY_INADEQUATE');

      // C. Re-checking same scene (no new acquisition since latest)
      const propWithLatest = { ...prop, latestSceneId: 'S2_CLOUD', latestAcquisitionAt: '2026-11-18T05:10:00Z' };
      const noNewRes = await runPropertyMonitoringCheck({
        property: propWithLatest,
        actorId: prop.ownerId,
        actorRole: 'analyst',
        catalogAdapter: {
          async searchScenes() {
            return {
              ok: true,
              providerName: 'STAC',
              scenes: [makeScene({ id: 'S2_CLOUD', datetime: '2026-11-18T05:10:00Z', cloudCover: 88 })],
            };
          },
        },
      });
      expect(noNewRes.observation.lifecycleStatus).toBe('NO_NEW_IMAGE');
      expect(noNewRes.observation.isNewAcquisitionConfirmed).toBe(false);

      // D. Failed co-registration -> INCONCLUSIVE & zero alerts
      const twoClearScenes: LandWatchCatalogAdapter = {
        async searchScenes() {
          return {
            ok: true,
            providerName: 'STAC',
            scenes: [
              makeScene({ id: 'S2_AFTER_1', datetime: '2026-11-25T05:10:00Z', cloudCover: 2 }),
              makeScene({ id: 'S2_BEFORE_1', datetime: '2026-11-10T05:10:00Z', cloudCover: 3 }),
            ],
          };
        },
      };
      const failedCoregExec: LandWatchAnalysisExecutor = {
        async execute() {
          return {
            ok: false,
            coRegistrationStatus: 'FAILED',
            rmsePixels: 2.8,
            validOverlapPct: 40,
            changedPct: null,
            changedAreaM2: null,
            confidence: 0.1,
            uncertainty: 0.9,
            beforeImageUrl: '/api/satellite/process?url=before.tif',
            afterImageUrl: '/api/satellite/process?url=after.tif',
            sparkJobId: null,
            error: 'Phase correlation RMSE > 2.5px',
          };
        },
      };
      const coregRes = await runPropertyMonitoringCheck({
        property: { ...prop, monitoringConfig: { ...prop.monitoringConfig, intendedChangeType: 'earthwork_clearing' } },
        actorId: prop.ownerId,
        actorRole: 'analyst',
        catalogAdapter: twoClearScenes,
        analysisExecutor: failedCoregExec,
        runInlineForTest: true,
      });
      expect(coregRes.observation.lifecycleStatus).toBe('INCONCLUSIVE');
      expect(coregRes.observation.coRegistrationStatus).toBe('FAILED');
      expect((await listAlertsForTenant(prop.tenantId)).length).toBe(0);

      // E. Duplicate job suppression when job stays queued
      let releaseSlow!: () => void;
      const slowGate = new Promise<void>((resolve) => {
        releaseSlow = resolve;
      });
      const slowExec: LandWatchAnalysisExecutor = {
        async execute() {
          await slowGate;
          return {
            ok: true,
            coRegistrationStatus: 'GOOD',
            rmsePixels: 0.18,
            validOverlapPct: 100,
            changedPct: 12.4,
            changedAreaM2: 3100,
            confidence: 0.88,
            uncertainty: 0.12,
            beforeImageUrl: '/api/satellite/process?url=before.tif',
            afterImageUrl: '/api/satellite/process?url=after.tif',
            sparkJobId: 'spark_job_test_1',
          };
        },
      };
      const firstAsync = await runPropertyMonitoringCheck({
        property: prop,
        actorId: prop.ownerId,
        actorRole: 'analyst',
        catalogAdapter: twoClearScenes,
        analysisExecutor: slowExec,
        runInlineForTest: false,
      });
      expect(firstAsync.deduplicatedJob).toBe(false);
      expect(firstAsync.job?.status).toBe('queued');

      const secondDuplicate = await runPropertyMonitoringCheck({
        property: prop,
        actorId: prop.ownerId,
        actorRole: 'analyst',
        catalogAdapter: twoClearScenes,
        analysisExecutor: slowExec,
        runInlineForTest: false,
      });
      expect(secondDuplicate.deduplicatedJob).toBe(true);
      expect(secondDuplicate.job?.jobId).toBe(firstAsync.job?.jobId);

      // Release slow worker cleanly before awaiting background completion
      releaseSlow();
      await firstAsync.backgroundPromise;

      // Verify observation provenance persisted cleanly
      const obsList = await listObservationsForProperty(prop.propertyId);
      expect(obsList.length).toBeGreaterThanOrEqual(4);
      const latest = obsList[0];
      expect(latest.propertyAreaM2).toBeGreaterThan(24_000);
      expect(latest.modelProvenance.modelName).toBeTruthy();
      expect(latest.suitabilityDetails.assumptions.length).toBeGreaterThan(0);
    });

    it('supports custom Before/After date selection and persists heatmapUrl and plainSummary even with an existing latestSceneId', async () => {
      const prop = {
        ...makeProperty(30_000, 'wf_custom_dates'),
        latestSceneId: 'S2_HISTORICAL_AFTER',
        latestAcquisitionAt: '2025-11-15T05:10:00Z',
      };
      await upsertProperty(prop);

      let capturedSearchOpts: Record<string, unknown> = {};
      const customCatalog: LandWatchCatalogAdapter = {
        async searchScenes(params) {
          capturedSearchOpts = params as unknown as Record<string, unknown>;
          return {
            ok: true,
            providerName: 'Element84 Earth Search STAC',
            scenes: [
              makeScene({ id: 'S2_CUSTOM_BEFORE', datetime: '2021-01-14T05:10:00Z', cloudCover: 1.5 }),
              makeScene({ id: 'S2_HISTORICAL_AFTER', datetime: '2025-11-15T05:10:00Z', cloudCover: 2.0 }),
            ],
          };
        },
      };

      const customExec: LandWatchAnalysisExecutor = {
        async execute() {
          return {
            ok: true,
            coRegistrationStatus: 'GOOD',
            rmsePixels: 0.14,
            validOverlapPct: 99.4,
            changedPct: 14.2,
            changedAreaM2: 4260,
            confidence: 0.89,
            uncertainty: 0.11,
            beforeImageUrl: '/api/satellite/asset?file=lw_before_custom.png',
            afterImageUrl: '/api/satellite/asset?file=lw_after_custom.png',
            alignedBeforeUrl: '/api/satellite/asset?file=lw_before_custom.png',
            alignedAfterUrl: '/api/satellite/asset?file=lw_after_custom.png',
            heatmapUrl: '/api/satellite/asset?file=lw_heatmap_custom.png',
            plainSummary: 'Significant land change detected across 4,260 m² (14.2% of your parcel).',
            changeBreakdown: {
              vegetationLossPct: 6.1,
              vegetationGainPct: 0.4,
              waterShiftPct: 0.2,
              builtupDisturbancePct: 7.5,
            },
            sparkJobId: 'spark_custom_1',
          };
        },
      };

      const res = await runPropertyMonitoringCheck({
        property: prop,
        actorId: prop.ownerId,
        actorRole: 'analyst',
        beforeDate: '2021-01-15',
        afterDate: '2025-11-15',
        windowDays: 30,
        allowCustomDateReanalysis: true,
        catalogAdapter: customCatalog,
        analysisExecutor: customExec,
        runInlineForTest: true,
      });

      expect(capturedSearchOpts.beforeDate).toBe('2021-01-15');
      expect(capturedSearchOpts.afterDate).toBe('2025-11-15');
      expect(capturedSearchOpts.windowDays).toBe(30);
      expect(res.observation.lifecycleStatus).toBe('POSSIBLE_CHANGE');
      expect(res.observation.suitabilityDetails.status).toBe('CONDITIONALLY_SUITABLE');
      expect(res.observation.alertId).toBeNull();
      expect(res.observation.beforeSceneId).toBe('S2_CUSTOM_BEFORE');
      expect(res.observation.sceneId).toBe('S2_HISTORICAL_AFTER');
      expect(res.observation.heatmapUrl).toBe('/api/satellite/asset?file=lw_heatmap_custom.png');
      expect(res.observation.alignedBeforeUrl).toBe('/api/satellite/asset?file=lw_before_custom.png');
      expect(res.observation.plainSummary).toContain('4,260 m²');
      expect(res.observation.changeBreakdown?.builtupDisturbancePct).toBe(7.5);
    });
  });
});
