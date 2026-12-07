import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import { clearIsolatedStoreSync } from './store';
import { buildSquareParcelFromAreaM2 } from './geometry';
import { POST as registerPost } from '@/app/api/customers/register/route';
import { POST as loginPost } from '@/app/api/customers/login/route';
import { GET as profileGet, PATCH as profilePatch } from '@/app/api/customers/profile/route';
import { GET as dashboardGet } from '@/app/api/customers/dashboard/route';
import { GET as propertiesGet, POST as propertiesPost } from '@/app/api/properties/route';
import {
  DELETE as propertyDelete,
  GET as propertyGet,
  PATCH as propertyPatch,
} from '@/app/api/properties/[id]/route';
import { POST as boundaryPost } from '@/app/api/properties/[id]/boundary/route';
import { GET as observationsGet } from '@/app/api/properties/[id]/observations/route';
import { GET as monitoringGet, POST as monitoringPost } from '@/app/api/properties/[id]/monitoring/route';

function makeJsonReq(url: string, method: string, body?: unknown, token?: string): Request {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe('ORBINEX LandWatch — Customer & Property API Integration, Auth & Tenant Isolation', () => {
  const tmpStore = path.join(os.tmpdir(), `orbinex_lw_api_${process.pid}.json`);
  const origStoreEnv = process.env.ORBINEX_LANDWATCH_STORE_PATH;
  const origAuthSecret = process.env.ORBINEX_AUTH_SECRET;
  const origMongoUri = process.env.MONGODB_URI;

  beforeEach(() => {
    process.env.ORBINEX_LANDWATCH_STORE_PATH = tmpStore;
    process.env.ORBINEX_AUTH_SECRET = 'test-orbinex-landwatch-secret-min-32-chars';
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

  it('enforces customer registration, login, profile updates, strict tenant isolation, boundary upload & archival', async () => {
    // 1. Register Tenant A
    const regARes = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'alice@bengaluru.example',
        password: 'StrongPassword123!',
        displayName: 'Alice Parcel Owner',
        subscriptionTier: 'plus',
      }),
    );
    expect(regARes.status).toBe(201);
    const regA = await regARes.json();
    expect(regA.ok).toBe(true);
    expect(regA.customer.passwordHash).toBeUndefined();
    expect(regA.storage.atlasConnected).toBe(false);
    const tokenA = regA.token as string;

    // 2. Register Tenant B
    const regBRes = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'bob@mumbai.example',
        password: 'AnotherPassword123!',
        displayName: 'Bob Other Tenant',
      }),
    );
    expect(regBRes.status).toBe(201);
    const tokenB = (await regBRes.json()).token as string;

    // 3. Login check + profile update
    const loginRes = await loginPost(
      makeJsonReq('http://localhost:3000/api/customers/login', 'POST', {
        email: 'alice@bengaluru.example',
        password: 'StrongPassword123!',
      }),
    );
    expect(loginRes.status).toBe(200);

    const profPatchRes = await profilePatch(
      makeJsonReq(
        'http://localhost:3000/api/customers/profile',
        'PATCH',
        { preferences: { defaultCadence: 'daily', maxCloudCoverPct: 15 } },
        tokenA,
      ),
    );
    expect(profPatchRes.status).toBe(200);
    const profGetRes = await profileGet(makeJsonReq('http://localhost:3000/api/customers/profile', 'GET', undefined, tokenA));
    expect((await profGetRes.json()).customer.preferences.defaultCadence).toBe('daily');

    // 4. Create 100 sq ft property as Tenant A and confirm baseline suitability rejects Sentinel-2 10m
    const poly100SqFt = buildSquareParcelFromAreaM2(12.9716, 77.5946, 9.2903);
    const createPropRes = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        {
          name: 'Tiny 100 sq ft Plot',
          geojson: poly100SqFt,
          monitoringConfig: { preferredSensor: 'Sentinel-2', intendedChangeType: 'structural_boundary' },
        },
        tokenA,
      ),
    );
    expect(createPropRes.status).toBe(201);
    const createdProp = await createPropRes.json();
    expect(createdProp.baselineSuitability.status).toBe('UNSUITABLE_FOR_PROPERTY_ANALYSIS');
    const propId = createdProp.property.propertyId as string;

    // 5. Tenant B MUST NOT access, modify, archive, upload boundaries, or monitor Tenant A's property
    const ctx = { params: Promise.resolve({ id: propId }) };
    expect((await propertyGet(makeJsonReq('http://localhost/p', 'GET', undefined, tokenB), ctx)).status).toBe(403);
    expect((await propertyPatch(makeJsonReq('http://localhost/p', 'PATCH', { name: 'Hijacked' }, tokenB), ctx)).status).toBe(403);
    expect((await propertyDelete(makeJsonReq('http://localhost/p', 'DELETE', undefined, tokenB), ctx)).status).toBe(403);
    expect((await observationsGet(makeJsonReq('http://localhost/o', 'GET', undefined, tokenB), ctx)).status).toBe(403);
    expect((await monitoringGet(makeJsonReq('http://localhost/m', 'GET', undefined, tokenB), ctx)).status).toBe(403);

    // Unauthenticated header-spoofing attempt MUST fail closed 401
    const spoofed = await propertiesGet(
      new Request('http://localhost/api/properties', {
        method: 'GET',
        headers: { 'x-user-id': regA.customer.userId, 'x-orbinex-role': 'admin' },
      }),
    );
    expect(spoofed.status).toBe(401);

    // Tenant B listing contains 0 properties
    const listBRes = await propertiesGet(makeJsonReq('http://localhost/api/properties', 'GET', undefined, tokenB));
    expect((await listBRes.json()).count).toBe(0);

    // 6. Multipart GeoJSON boundary upload validation on Tenant A's property
    const largerPoly = buildSquareParcelFromAreaM2(12.9716, 77.5946, 25_000);
    const form = new FormData();
    form.append('file', new File([JSON.stringify({ type: 'Feature', geometry: largerPoly, properties: {} })], 'parcel.geojson', { type: 'application/geo+json' }));
    const uploadRes = await boundaryPost(
      new Request(`http://localhost/api/properties/${propId}/boundary`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${tokenA}` },
        body: form,
      }),
      ctx,
    );
    expect(uploadRes.status).toBe(200);
    const uploaded = await uploadRes.json();
    expect(uploaded.metrics.areaM2).toBeGreaterThan(24_000);
    // Sentinel-2 10m for intended structural_boundary remains CONDITIONALLY_SUITABLE (coarse screening)
    expect(uploaded.baselineSuitability.status).toBe('CONDITIONALLY_SUITABLE');

    // Also confirm earthwork_clearing macro property becomes SUITABLE when created cleanly
    const suitablePropRes = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        {
          name: 'Macro Clearing Farm Parcel',
          geojson: largerPoly,
          monitoringConfig: { preferredSensor: 'Sentinel-2', intendedChangeType: 'earthwork_clearing' },
        },
        tokenA,
      ),
    );
    expect(suitablePropRes.status).toBe(201);
    expect((await suitablePropRes.json()).baselineSuitability.status).toBe('SUITABLE');

    // 7. Monitoring preference configuration
    const monPostRes = await monitoringPost(
      makeJsonReq('http://localhost/m', 'POST', { cadence: 'on_new_pass', maxCloudCoverPct: 12 }, tokenA),
      ctx,
    );
    expect(monPostRes.status).toBe(200);
    expect((await monPostRes.json()).monitoringConfig.cadence).toBe('on_new_pass');

    // 8. Archival preserves property & history (soft delete ONLY)
    const archRes = await propertyDelete(makeJsonReq('http://localhost/p', 'DELETE', undefined, tokenA), ctx);
    expect(archRes.status).toBe(200);
    const archJson = await archRes.json();
    expect(archJson.archived).toBe(true);
    expect(archJson.historicalRecordsPreserved).toBe(true);

    // Default property list excludes archived (only suitableProp remains active), ?includeArchived=true & dashboard reveal both
    const activeList = await (await propertiesGet(makeJsonReq('http://localhost/api/properties', 'GET', undefined, tokenA))).json();
    expect(activeList.count).toBe(1);
    const fullList = await (await propertiesGet(makeJsonReq('http://localhost/api/properties?includeArchived=true', 'GET', undefined, tokenA))).json();
    expect(fullList.count).toBe(2);

    const dash = await (await dashboardGet(makeJsonReq('http://localhost/api/customers/dashboard', 'GET', undefined, tokenA))).json();
    expect(dash.summary.archivedPropertyCount).toBe(1);

    // Monitoring new cycles is blocked on archived property (409), while observation history GET stays intact (200)
    expect((await observationsGet(makeJsonReq('http://localhost/o', 'GET', undefined, tokenA), ctx)).status).toBe(200);
    expect((await monitoringPost(makeJsonReq('http://localhost/m', 'POST', { enabled: true }, tokenA), ctx)).status).toBe(409);
  });
});
