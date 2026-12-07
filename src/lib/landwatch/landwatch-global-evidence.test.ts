import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import { POST as registerPost } from '@/app/api/customers/register/route';
import { GET as propertiesGet, POST as propertiesPost } from '@/app/api/properties/route';
import { GET as feedbackGet, POST as feedbackPost } from '@/app/api/properties/[id]/feedback/route';
import { GET as reportGet } from '@/app/api/properties/[id]/report/route';
import {
  buildGlobalEvidenceAssessment,
  computeWgs84PolygonAreaKm2,
  recommendGlobalUtmCrs,
} from './global-evidence';
import { clearIsolatedStoreSync } from './store';
import type { LandWatchObservation, LandWatchProperty } from './types';

function makeTestObservation(
  prop: LandWatchProperty,
  overrides: Partial<LandWatchObservation>,
): LandWatchObservation {
  return {
    observationId: 'obs_test',
    propertyId: prop.propertyId,
    aoiId: prop.aoiId,
    tenantId: prop.tenantId,
    ownerId: prop.ownerId,
    lifecycleStatus: 'POSSIBLE_CHANGE',
    lifecycleDescription: 'Test observation',
    propertyAreaM2: prop.metrics.areaM2,
    propertyAreaSqFt: prop.metrics.areaSqFt,
    propertyAreaAcres: prop.metrics.areaAcres,
    acquisitionDate: '2025-02-06T05:30:00Z',
    previousAcquisitionDate: '2024-02-10T05:30:00Z',
    sceneId: 's2_b',
    beforeSceneId: 's2_a',
    provider: 'planetary-computer',
    sensor: 'Sentinel-2',
    gsdMeters: 10,
    pixelDimensions: [32, 32],
    intersectingPixels: 1024,
    estimatedUsefulPixelCoveragePct: 95,
    cloudCoverPct: 4,
    qualityIndicators: { aoiCoveragePct: 95, validOverlapPct: 95, rmsePixels: 0.25 },
    imageAvailability: 'AVAILABLE',
    imageSuitability: 'SUITABLE',
    suitabilityDetails: {
      status: 'SUITABLE',
      canRunChangeDetection: true,
      canEmitAutomatedAlerts: true,
      reliabilityTier: 'LOW_SCREENING_ONLY',
      summary: 'Test',
      reasons: [],
      limitations: [],
      assumptions: [],
      propertyMetrics: {
        areaM2: prop.metrics.areaM2,
        areaSqFt: prop.metrics.areaSqFt,
        areaAcres: prop.metrics.areaAcres,
        widthMeters: prop.metrics.widthMeters,
        heightMeters: prop.metrics.heightMeters,
        aspectRatio: prop.metrics.aspectRatio,
      },
      imageryMetrics: {
        acquisitionDate: '2025-02-06T05:30:00Z',
        provider: 'planetary-computer',
        sensor: 'Sentinel-2',
        sensorFamily: 'MULTISPECTRAL',
        gsdMeters: 10,
        pixelAreaM2: 100,
        pixelDimensions: [32, 32],
        intersectingPixels: 1024,
        equivalentPixelCount: 1024,
        estimatedUsefulPixelCoveragePct: 95,
        cloudCoverPct: 4,
        aoiCoveragePct: 95,
        temporalGapHours: 8760,
      },
      policyUsed: {} as LandWatchObservation['suitabilityDetails']['policyUsed'],
    },
    coRegistrationStatus: 'GOOD',
    processingStatus: 'completed',
    modelProvenance: {
      modelName: 'GeoShiftNet V2.1',
      modelVersion: '2.1',
      checkpointPath: null,
      checkpointHash: null,
      sensor: 'Sentinel-2',
      inputBands: ['B02', 'B03', 'B04', 'B08', 'B11', 'B12'],
      preprocessingConfig: 'self_zscore',
      verificationStatus: 'VALIDATED_FOR_INFERENCE',
      provenanceNote: 'Test provenance',
    },
    confidence: 0.82,
    uncertainty: 0.18,
    beforeImageUrl: null,
    afterImageUrl: null,
    changeSummary: null,
    processingJobId: null,
    ...overrides,
  } as LandWatchObservation;
}

function makeJsonReq(url: string, method: string, body?: unknown, headersExtra: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { ...headersExtra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe('ORBINEX LandWatch — Global Equal-Area, Evidence Scorecard & Reviewer Feedback Isolation', () => {
  const tmpStore = path.join(os.tmpdir(), `orbinex_lw_global_${process.pid}.json`);
  const origStoreEnv = process.env.ORBINEX_LANDWATCH_STORE_PATH;
  const origAuthSecret = process.env.ORBINEX_AUTH_SECRET;
  const origMongoUri = process.env.MONGODB_URI;

  beforeEach(() => {
    process.env.ORBINEX_LANDWATCH_STORE_PATH = tmpStore;
    process.env.ORBINEX_AUTH_SECRET = 'test-orbinex-global-secret-min-32-chars';
    delete process.env.MONGODB_URI;
    clearIsolatedStoreSync();
  });

  afterEach(() => {
    clearIsolatedStoreSync();
    if (origStoreEnv) process.env.ORBINEX_LANDWATCH_STORE_PATH = origStoreEnv;
    else delete process.env.ORBINEX_LANDWATCH_STORE_PATH;
    if (origAuthSecret) process.env.ORBINEX_AUTH_SECRET = origAuthSecret;
    else delete process.env.ORBINEX_AUTH_SECRET;
    if (origMongoUri) process.env.MONGODB_URI = origMongoUri;
    else delete process.env.MONGODB_URI;
  });

  it('computes accurate global geodesic polygon area and UTM zones across continents', () => {
    const equatorKm2 = computeWgs84PolygonAreaKm2([
      [0, 0],
      [0.01, 0],
      [0.01, 0.01],
      [0, 0.01],
    ]);
    const highLatKm2 = computeWgs84PolygonAreaKm2([
      [10, 60],
      [10.01, 60],
      [10.01, 60.01],
      [10, 60.01],
    ]);
    expect(equatorKm2).toBeGreaterThan(1.2);
    expect(equatorKm2).toBeLessThan(1.27);
    expect(highLatKm2).toBeGreaterThan(0.58);
    expect(highLatKm2).toBeLessThan(0.65);

    expect(recommendGlobalUtmCrs(48.1351, 11.582)).toBe('EPSG:32632');
    expect(recommendGlobalUtmCrs(-31.9505, 115.8605)).toBe('EPSG:32750');
  });

  it('enforces tenant isolation on /api/properties/[id]/feedback and returns globalEvidence on report GET', async () => {
    const regA = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'munich@orbinex.test',
        password: 'GlobalPassword2026!',
        displayName: 'Munich Analyst',
      }),
    );
    const tokA = (await regA.json()).token as string;

    const regB = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'perth@orbinex.test',
        password: 'GlobalPassword2026!',
        displayName: 'Perth Analyst',
      }),
    );
    const tokB = (await regB.json()).token as string;

    const createRes = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        {
          name: 'Munich Test Plot',
          bbox: [11.577, 48.132, 11.586, 48.138],
          preferredSensor: 'Sentinel-2',
        },
        { Authorization: `Bearer ${tokA}` },
      ),
    );
    expect(createRes.status).toBe(201);
    const prop = (await createRes.json()).property as LandWatchProperty;

    // Report GET returns separated globalEvidence structure
    const repRes = await reportGet(
      new Request(`http://localhost:3000/api/properties/${prop.propertyId}/report`, {
        headers: { Authorization: `Bearer ${tokA}` },
      }),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(repRes.status).toBe(200);
    const repJson = await repRes.json();
    expect(repJson.globalEvidence.globalRegionZone.recommendedUtmZone).toBe('EPSG:32632');
    expect(repJson.globalEvidence.sections).toHaveProperty('OBSERVED');
    expect(repJson.globalEvidence.sections).toHaveProperty('UNCERTAIN');

    // Unauthenticated feedback blocked with 401
    const unauthFb = await feedbackPost(
      makeJsonReq(`http://localhost:3000/api/properties/${prop.propertyId}/feedback`, 'POST', { verdict: 'false_positive' }),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(unauthFb.status).toBe(401);

    // Cross-tenant feedback blocked with 403
    const crossFb = await feedbackPost(
      makeJsonReq(
        `http://localhost:3000/api/properties/${prop.propertyId}/feedback`,
        'POST',
        { verdict: 'false_positive' },
        { Authorization: `Bearer ${tokB}` },
      ),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(crossFb.status).toBe(403);

    // Owner submits reviewer correction -> quarantined cleanly from holdouts
    const okFb = await feedbackPost(
      makeJsonReq(
        `http://localhost:3000/api/properties/${prop.propertyId}/feedback`,
        'POST',
        { verdict: 'false_positive', correctedCategory: 'Seasonal crop harvest', notes: 'Summer harvest stubble' },
        { Authorization: `Bearer ${tokA}` },
      ),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(okFb.status).toBe(201);
    const fbJson = await okFb.json();
    expect(fbJson.feedback.quarantineForTrainingReview).toBe(true);
    expect(fbJson.feedback.excludeFromHoldoutBenchmarks).toBe(true);

    const listFb = await feedbackGet(
      new Request(`http://localhost:3000/api/properties/${prop.propertyId}/feedback`, {
        headers: { Authorization: `Bearer ${tokA}` },
      }),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(listFb.status).toBe(200);
    expect((await listFb.json()).feedback).toHaveLength(1);

    const dummyAssessment = buildGlobalEvidenceAssessment(prop, null);
    expect(dummyAssessment.decisionState).toBe('INCONCLUSIVE');
    expect(dummyAssessment.validatedCoverage.inValidatedScope).toBe(false);
    expect(dummyAssessment.validatedCoverage.coverageTier).toBe('OUTSIDE_VALIDATED_COVERAGE');
    expect(dummyAssessment.scorecard.modelGeographicSuitability).toBe('OUT_OF_DOMAIN_HIGH_UNCERTAINTY');

    // Bengaluru local coverage vs quality-gate blocked INCONCLUSIVE
    const blrProp: LandWatchProperty = {
      ...prop,
      metrics: { ...prop.metrics, center: [13.02, 77.64] },
    };
    const blrPreliminary = buildGlobalEvidenceAssessment(
      blrProp,
      makeTestObservation(blrProp, {
        observationId: 'obs_1',
        lifecycleStatus: 'POSSIBLE_CHANGE',
        coRegistrationStatus: 'GOOD',
        cloudCoverPct: 4,
        confidence: 0.82,
        uncertainty: 0.18,
        qualityIndicators: { aoiCoveragePct: 95, validOverlapPct: 95, rmsePixels: 0.25 },
      }),
    );
    expect(blrPreliminary.decisionState).toBe('PRELIMINARY');
    expect(blrPreliminary.qualityGateBlocked).toBe(false);
    expect(blrPreliminary.validatedCoverage.inValidatedScope).toBe(true);
    expect(blrPreliminary.validatedCoverage.coverageTier).toBe('LOCAL_SUPERVISED_BENGALURU');

    const qualityBlocked = buildGlobalEvidenceAssessment(
      blrProp,
      makeTestObservation(blrProp, {
        observationId: 'obs_2',
        lifecycleStatus: 'IMAGE_UNSUITABLE',
        coRegistrationStatus: 'POOR',
        cloudCoverPct: 88,
        confidence: 0.91,
        uncertainty: 0.2,
        qualityIndicators: { aoiCoveragePct: 12, validOverlapPct: 12, rmsePixels: 1.8 },
      }),
    );
    expect(qualityBlocked.decisionState).toBe('INCONCLUSIVE');
    expect(qualityBlocked.qualityGateBlocked).toBe(true);

    const propsA = await propertiesGet(new Request('http://localhost:3000/api/properties', { headers: { Authorization: `Bearer ${tokA}` } }));
    expect(propsA.status).toBe(200);
  });
});
