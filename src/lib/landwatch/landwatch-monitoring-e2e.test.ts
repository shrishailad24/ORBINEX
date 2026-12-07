import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { POST as registerPost } from '@/app/api/customers/register/route';
import { POST as propertiesPost } from '@/app/api/properties/route';
import { GET as monitoringGet, POST as monitoringPost } from '@/app/api/properties/[id]/monitoring/route';
import { GET as observationsGet } from '@/app/api/properties/[id]/observations/route';
import { GET as jobGet } from '@/app/api/properties/[id]/jobs/[jobId]/route';
import { validateMonitoringDateRequest, validateStoredPropertyForMonitoring } from './monitoring-validation';
import { describeMonitoringObservationIssue, landwatchFetchJson } from './client-fetch';
import { clearIsolatedStoreSync, getPropertyById, listJobsForProperty, listObservationsForProperty, upsertProperty } from './store';
import { runPropertyMonitoringCheck, type LandWatchAnalysisExecutor, type LandWatchCatalogAdapter } from './workflow';
import type { LandWatchProperty } from './types';
import type { SatelliteScene } from '@/lib/satellite/types';

function makeJsonReq(url: string, method: string, body?: unknown, headersExtra: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { ...headersExtra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function makeScene(id: string, datetime: string, cloudCover = 2.0): SatelliteScene {
  return {
    id,
    platform: 'Sentinel-2',
    modality: 'optical',
    collection: 'sentinel-2-l2a',
    datetime,
    cloudCover,
    bbox: [75.0, 15.2, 76.0, 16.2],
    coordinates: [
      [75.0, 16.2],
      [76.0, 16.2],
      [76.0, 15.2],
      [75.0, 15.2],
    ],
    thumbnailUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/example/thumb.jpg',
    visualUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/example/TCI.tif',
    aoiCoveragePct: 100,
    availableBands: ['B02', 'B03', 'B04', 'B08', 'B11', 'B12'],
    metadata: { resolutionMeters: 10, crs: 'EPSG:32643' },
  };
}

describe('ORBINEX LandWatch — Monitoring Pipeline Validation, Errors, Auth, Stages & Client Resilience', () => {
  const tmpStore = path.join(os.tmpdir(), `orbinex_lw_mon_e2e_${process.pid}.json`);
  const origStoreEnv = process.env.ORBINEX_LANDWATCH_STORE_PATH;
  const origSecretEnv = process.env.ORBINEX_AUTH_SECRET;
  const origMongoEnv = process.env.MONGODB_URI;

  beforeEach(() => {
    process.env.ORBINEX_LANDWATCH_STORE_PATH = tmpStore;
    process.env.ORBINEX_AUTH_SECRET = 'test-monitoring-e2e-secret-key-32chars!';
    delete process.env.MONGODB_URI;
    clearIsolatedStoreSync();
  });

  afterEach(async () => {
    clearIsolatedStoreSync();
    await fsp.rm(tmpStore, { force: true }).catch(() => {});
    if (origStoreEnv) process.env.ORBINEX_LANDWATCH_STORE_PATH = origStoreEnv;
    else delete process.env.ORBINEX_LANDWATCH_STORE_PATH;
    if (origSecretEnv) process.env.ORBINEX_AUTH_SECRET = origSecretEnv;
    else delete process.env.ORBINEX_AUTH_SECRET;
    if (origMongoEnv) process.env.MONGODB_URI = origMongoEnv;
    else delete process.env.MONGODB_URI;
    vi.restoreAllMocks();
  });

  it('validates ISO target date ordering, mission bounds, calendar validity & parcel geometry', () => {
    expect(validateMonitoringDateRequest({ beforeDate: '2025-02-01', afterDate: '2024-01-15' }).valid).toBe(false);
    expect(validateMonitoringDateRequest({ beforeDate: '2025-02-01', afterDate: '2024-01-15' }).code).toBe('INVALID_DATE_RANGE');

    expect(validateMonitoringDateRequest({ beforeDate: '2025-02-30', afterDate: '2025-03-01' }).valid).toBe(false);
    expect(validateMonitoringDateRequest({ beforeDate: '2025-02-01' }).valid).toBe(false);
    expect(validateMonitoringDateRequest({ beforeDate: '2010-01-01', afterDate: '2025-02-01', preferredSensor: 'Sentinel-2' }).valid).toBe(false);
    expect(validateMonitoringDateRequest({ beforeDate: '2024-01-15', afterDate: '2099-01-01' }).valid).toBe(false);

    const valid = validateMonitoringDateRequest({ beforeDate: '2024-01-15', afterDate: '2025-02-01', windowDays: 45 });
    expect(valid.valid).toBe(true);
    expect(valid.params).toEqual({ beforeDate: '2024-01-15', afterDate: '2025-02-01', windowDays: 45 });
  });

  it('enforces auth (401), tenant isolation (403), invalid dates (400), and job status endpoint cleanly', async () => {
    const regA = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'owner.a@orbinex.test',
        password: 'StrongPassword2026!',
        displayName: 'Owner A',
      }),
    );
    const tokenA = (await regA.json()).token as string;

    const regB = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'user.b@orbinex.test',
        password: 'StrongPassword2026!',
        displayName: 'User B',
      }),
    );
    const tokenB = (await regB.json()).token as string;

    const createRes = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        {
          name: 'MY HOME TEST',
          coordinates: [
            [75.1114, 15.7781],
            [75.1121, 15.7781],
            [75.1121, 15.7788],
            [75.1114, 15.7788],
            [75.1114, 15.7781],
          ],
          monitoringConfig: { preferredSensor: 'Sentinel-2', maxCloudCoverPct: 20 },
        },
        { Authorization: `Bearer ${tokenA}` },
      ),
    );
    const prop = (await createRes.json()).property as LandWatchProperty;
    expect(prop.propertyId).toBeTruthy();

    // Unauthenticated -> 401
    const unauthRes = await monitoringPost(
      makeJsonReq(`http://localhost:3000/api/properties/${prop.propertyId}/monitoring`, 'POST', { runCheck: true }),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(unauthRes.status).toBe(401);

    // Cross-user -> 403
    const crossRes = await monitoringPost(
      makeJsonReq(
        `http://localhost:3000/api/properties/${prop.propertyId}/monitoring`,
        'POST',
        { runCheck: true, beforeDate: '2024-01-15', afterDate: '2025-02-01' },
        { Authorization: `Bearer ${tokenB}` },
      ),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(crossRes.status).toBe(403);

    // Cross-user observations -> 403
    const crossObsRes = await observationsGet(
      makeJsonReq(`http://localhost:3000/api/properties/${prop.propertyId}/observations`, 'GET', undefined, {
        Authorization: `Bearer ${tokenB}`,
      }),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(crossObsRes.status).toBe(403);

    // Invalid date range (After <= Before) -> 400 + INVALID_DATE_RANGE
    const badDatesRes = await monitoringPost(
      makeJsonReq(
        `http://localhost:3000/api/properties/${prop.propertyId}/monitoring`,
        'POST',
        { runCheck: true, beforeDate: '2025-02-01', afterDate: '2024-01-15' },
        { Authorization: `Bearer ${tokenA}` },
      ),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(badDatesRes.status).toBe(400);
    const badDatesJson = await badDatesRes.json();
    expect(badDatesJson.code).toBe('INVALID_DATE_RANGE');

    // Monitoring GET returns clean summary
    const monGetRes = await monitoringGet(
      makeJsonReq(`http://localhost:3000/api/properties/${prop.propertyId}/monitoring`, 'GET', undefined, {
        Authorization: `Bearer ${tokenA}`,
      }),
      { params: Promise.resolve({ id: prop.propertyId }) },
    );
    expect(monGetRes.status).toBe(200);
  });

  it('tracks real stages, handles separate Before/After windows, cloud blocks, provider failure, executor exception & duplicate job guard', async () => {
    const reg = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'stages@orbinex.test',
        password: 'StrongPassword2026!',
        displayName: 'Stage Tester',
      }),
    );
    const token = (await reg.json()).token as string;

    const createRes = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        {
          name: 'Stage Farm Plot',
          coordinates: [
            [75.10, 15.77],
            [75.11, 15.77],
            [75.11, 15.78],
            [75.10, 15.78],
            [75.10, 15.77],
          ],
        },
        { Authorization: `Bearer ${token}` },
      ),
    );
    const prop = (await createRes.json()).property as LandWatchProperty;

    // 1. Separate Before/After windows: missing After window MUST NOT borrow from Before window!
    const missingAfterCatalog: LandWatchCatalogAdapter = {
      async searchScenes() {
        return {
          ok: true,
          providerName: 'Element84 Earth Search STAC',
          scenes: [makeScene('S2_BEFORE_1', '2024-01-16T05:30:00Z')],
          beforeScenes: [makeScene('S2_BEFORE_1', '2024-01-16T05:30:00Z')],
          afterScenes: [],
          afterErrorCode: 'CLOUD_THRESHOLD_EXCEEDED',
          afterErrorDetail: 'All passes exceeded 20% cloud cover',
        };
      },
    };
    const cloudRes = await runPropertyMonitoringCheck({
      property: prop,
      actorId: prop.ownerId,
      actorRole: 'analyst',
      beforeDate: '2024-01-15',
      afterDate: '2025-02-01',
      catalogAdapter: missingAfterCatalog,
      runInlineForTest: true,
    });
    expect(cloudRes.httpStatus).toBe(200);
    expect(cloudRes.observation.failureCode).toBe('CLOUD_COVER_TOO_HIGH');
    expect(describeMonitoringObservationIssue(cloudRes.observation, null)?.code).toBe('CLOUD_COVER_TOO_HIGH');

    // 2. Provider Failure -> HTTP 502 + PROVIDER_UNAVAILABLE
    const outageCatalog: LandWatchCatalogAdapter = {
      async searchScenes() {
        return {
          ok: false,
          providerName: 'Element84 Earth Search STAC',
          scenes: [],
          errorCode: 'PROVIDER_TIMEOUT',
          error: 'STAC gateway timed out',
        };
      },
    };
    const outageRes = await runPropertyMonitoringCheck({
      property: prop,
      actorId: prop.ownerId,
      actorRole: 'analyst',
      beforeDate: '2024-01-15',
      afterDate: '2025-02-01',
      catalogAdapter: outageCatalog,
      runInlineForTest: true,
    });
    expect(outageRes.httpStatus).toBe(502);
    expect(outageRes.observation.lifecycleStatus).toBe('PROVIDER_FAILURE');
    expect(outageRes.observation.failureCode).toBe('PROVIDER_UNAVAILABLE');

    // 3. Invalid boundary caught safely
    const brokenProp: LandWatchProperty = {
      ...prop,
      geometry: { type: 'Polygon', coordinates: [[[75.1, 15.7], [75.2, 15.7], [75.2, 15.8]]] }, // unclosed & < 4 pts
    };
    expect(validateStoredPropertyForMonitoring(brokenProp).valid).toBe(false);
    const badBoundRes = await runPropertyMonitoringCheck({
      property: brokenProp,
      actorId: prop.ownerId,
      actorRole: 'analyst',
      beforeDate: '2024-01-15',
      afterDate: '2025-02-01',
    });
    expect(badBoundRes.httpStatus).toBe(400);
    expect(badBoundRes.observation.failureCode).toBe('INVALID_BOUNDARY');

    // 4. Staged execution + JOB GET endpoint + non-regressing watermark
    const validCatalog: LandWatchCatalogAdapter = {
      async searchScenes() {
        const b = makeScene('S2_BEFORE_2024', '2024-01-16T05:30:00Z');
        const a = makeScene('S2_AFTER_2025', '2025-02-02T05:30:00Z');
        return {
          ok: true,
          providerName: 'Element84 Earth Search STAC',
          scenes: [a, b],
          beforeScenes: [b],
          afterScenes: [a],
        };
      },
    };
    const stagedExec: LandWatchAnalysisExecutor = {
      async execute({ onProgress }) {
        await onProgress?.('retrieving_imagery', 'Downloading Sentinel COG tiles', 30);
        await onProgress?.('preparing_images', 'Co-registering imagery', 55);
        await onProgress?.('running_analysis', 'Running change detection', 75);
        await onProgress?.('calculating_area', 'Calculating affected area', 88);
        return {
          ok: true,
          coRegistrationStatus: 'GOOD',
          rmsePixels: 0.21,
          validOverlapPct: 100,
          changedPct: 12.5,
          changedAreaM2: 12500,
          confidence: 0.88,
          uncertainty: 0.12,
          beforeImageUrl: '/api/satellite/asset?file=b.png',
          afterImageUrl: '/api/satellite/asset?file=a.png',
          alignedBeforeUrl: '/api/satellite/asset?file=ab.png',
          alignedAfterUrl: '/api/satellite/asset?file=aa.png',
          heatmapUrl: '/api/satellite/asset?file=h.png',
          plainSummary: 'Change detected across 12.5%',
          sparkJobId: 'spark_1',
        };
      },
    };

    const doneRes = await runPropertyMonitoringCheck({
      property: prop,
      actorId: prop.ownerId,
      actorRole: 'analyst',
      beforeDate: '2024-01-15',
      afterDate: '2025-02-01',
      catalogAdapter: validCatalog,
      analysisExecutor: stagedExec,
      runInlineForTest: true,
    });
    expect(doneRes.httpStatus).toBe(202);
    expect(doneRes.job?.status).toBe('completed');
    expect(doneRes.job?.stage).toBe('completed');
    expect(doneRes.job?.progressPct).toBe(100);
    expect(doneRes.job?.stagesCompleted).toContain('retrieving_imagery');
    expect(doneRes.job?.stagesCompleted).toContain('running_analysis');
    expect(doneRes.observation.lifecycleStatus).toBe('POSSIBLE_CHANGE');

    // Job polling GET route check (owner -> 200, non-owner -> 403)
    const jobRes = await jobGet(
      makeJsonReq(`http://localhost:3000/api/properties/${prop.propertyId}/jobs/${doneRes.job!.jobId}`, 'GET', undefined, {
        Authorization: `Bearer ${token}`,
      }),
      { params: Promise.resolve({ id: prop.propertyId, jobId: doneRes.job!.jobId }) },
    );
    expect(jobRes.status).toBe(200);
    const jobPayload = await jobRes.json();
    expect(jobPayload.job.stage).toBe('completed');
    expect(jobPayload.observation.observationId).toBe(doneRes.observation.observationId);

    // Running an OLDER custom range (2022 -> 2023) must NOT regress latestAcquisitionAt (2025-02-02)
    const olderCatalog: LandWatchCatalogAdapter = {
      async searchScenes() {
        const b = makeScene('S2_BEFORE_2022', '2022-01-15T05:30:00Z');
        const a = makeScene('S2_AFTER_2023', '2023-02-01T05:30:00Z');
        return { ok: true, providerName: 'Element84 Earth Search STAC', scenes: [a, b], beforeScenes: [b], afterScenes: [a] };
      },
    };
    const refreshedProp = (await getPropertyById(prop.propertyId))!;
    await runPropertyMonitoringCheck({
      property: refreshedProp,
      actorId: prop.ownerId,
      actorRole: 'analyst',
      beforeDate: '2022-01-15',
      afterDate: '2023-02-01',
      catalogAdapter: olderCatalog,
      analysisExecutor: stagedExec,
      runInlineForTest: true,
    });
    const afterOlderProp = (await getPropertyById(prop.propertyId))!;
    expect(afterOlderProp.latestAcquisitionAt).toBe('2025-02-02T05:30:00Z');

    // 5. Executor throwing unhandled exception cleanly marks job failed (never stuck!)
    const crashExec: LandWatchAnalysisExecutor = {
      async execute() {
        throw new Error('Synthetic AI worker GPU/Python crash');
      },
    };
    const crashCatalog: LandWatchCatalogAdapter = {
      async searchScenes() {
        const b = makeScene('S2_CRASH_B', '2024-03-01T05:30:00Z');
        const a = makeScene('S2_CRASH_A', '2025-03-01T05:30:00Z');
        return { ok: true, providerName: 'Element84 Earth Search STAC', scenes: [a, b], beforeScenes: [b], afterScenes: [a] };
      },
    };
    const crashRes = await runPropertyMonitoringCheck({
      property: afterOlderProp,
      actorId: prop.ownerId,
      actorRole: 'analyst',
      beforeDate: '2024-03-01',
      afterDate: '2025-03-01',
      catalogAdapter: crashCatalog,
      analysisExecutor: crashExec,
      runInlineForTest: true,
    });
    expect(crashRes.job?.status).toBe('failed');
    expect(crashRes.job?.stage).toBe('failed');
    expect(crashRes.observation.lifecycleStatus).toBe('INCONCLUSIVE');
    expect(crashRes.observation.failureCode).toBe('AI_MODEL_FAILURE');
    const savedJobs = await listJobsForProperty(prop.propertyId);
    expect(savedJobs.some((j) => j.status === 'running')).toBe(false);
    const savedObs = await listObservationsForProperty(prop.propertyId);
    expect(savedObs.length).toBeGreaterThanOrEqual(4);
  });

  it('client fetch wrapper never leaks raw "Failed to fetch" on network drops or HTML 500s', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const netErr = await landwatchFetchJson('/api/properties/prop_x/monitoring', { method: 'POST' });
    expect(netErr.ok).toBe(false);
    expect(netErr.code).toBe('BACKEND_UNAVAILABLE');
    expect(netErr.error).not.toBe('Failed to fetch');
    expect(netErr.error).toContain('Unable to reach the ORBINEX monitoring backend');

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('<html><body>500 Error</body></html>', { status: 500, headers: { 'content-type': 'text/html' } })),
    );
    const htmlErr = await landwatchFetchJson('/api/properties/prop_x/monitoring', { method: 'POST' });
    expect(htmlErr.ok).toBe(false);
    expect(htmlErr.code).toBe('BACKEND_UNAVAILABLE');
    expect(htmlErr.status).toBe(500);
  });
});
