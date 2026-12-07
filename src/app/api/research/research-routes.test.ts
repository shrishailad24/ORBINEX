import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createSignedAuthToken } from '@/lib/gee/auth';
import { GET as researchHealth } from './health/route';
import { GET as listDatasets, POST as registerDataset } from './datasets/route';
import { GET as getDataset } from './datasets/[id]/route';
import { GET as listExperiments, POST as createExperiment } from './experiments/route';
import { GET as getExperiment } from './experiments/[id]/route';
import { POST as trainExperiment } from './experiments/[id]/train/route';
import { POST as cancelExperiment } from './experiments/[id]/cancel/route';
import { GET as getMetrics } from './experiments/[id]/metrics/route';
import { POST as runValidation } from './validation/run/route';
import { GET as getValidation } from './validation/[id]/route';
import { POST as analyzeDrift } from './drift/analyze/route';
import { POST as analyzeChange } from './change/analyze/route';
import { GET as getReport } from './reports/[id]/route';
import { GET as listEvidence, POST as createEvidence } from './evidence/route';

const TEST_SECRET = 'orbinex-research-test-secret-32chars!';
let prevSecret: string | undefined;

function authHeaders(userId: string, role: 'viewer' | 'analyst' | 'admin', ip = '203.0.113.10') {
  const token = createSignedAuthToken({ userId, role });
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'x-real-ip': ip,
  };
}

describe('ORBINEX GeoShiftNet /api/research/* Endpoints, Security, Ownership & Worker Tests', () => {
  beforeAll(() => {
    prevSecret = process.env.ORBINEX_AUTH_SECRET;
    process.env.ORBINEX_AUTH_SECRET = TEST_SECRET;
  });

  afterAll(() => {
    if (prevSecret === undefined) delete process.env.ORBINEX_AUTH_SECRET;
    else process.env.ORBINEX_AUTH_SECRET = prevSecret;
  });

  it('GET /api/research/health reports isolated GeoShiftNet Python readiness & runtime capabilities', async () => {
    const res = await researchHealth();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.engine).toBe('GeoShiftNet');
    expect(body.classes).toHaveLength(6);
    expect(body.auth_configured).toBe(true);
  }, 60_000);

  it('rejects unauthenticated callers and spoofed x-orbinex-role headers with 401 across protected research routes', async () => {
    const spoofedHeaders = { 'Content-Type': 'application/json', 'x-orbinex-role': 'admin', 'x-real-ip': '203.0.113.20' };

    expect((await listDatasets(new Request('http://localhost/api/research/datasets', { headers: spoofedHeaders }))).status).toBe(401);
    expect((await createExperiment(new Request('http://localhost/api/research/experiments', { method: 'POST', headers: spoofedHeaders, body: '{}' }))).status).toBe(401);
    expect((await analyzeDrift(new Request('http://localhost/api/research/drift/analyze', { method: 'POST', headers: spoofedHeaders, body: '{}' }))).status).toBe(401);
    expect((await analyzeChange(new Request('http://localhost/api/research/change/analyze', { method: 'POST', headers: spoofedHeaders, body: '{}' }))).status).toBe(401);
    expect((await createEvidence(new Request('http://localhost/api/research/evidence', { method: 'POST', headers: spoofedHeaders, body: '{}' }))).status).toBe(401);
  });

  it('enforces viewer role restrictions (403) and ethics policy on datasets, experiments & evidence', async () => {
    const viewer = authHeaders('res-viewer-1', 'viewer', '203.0.113.30');
    const analyst = authHeaders('res-analyst-1', 'analyst', '203.0.113.31');

    const vDs = await registerDataset(
      new Request('http://localhost/api/research/datasets', {
        method: 'POST',
        headers: viewer,
        body: JSON.stringify({ name: 'Viewer DS', version: 'v1.0', source: 'synthetic_test_fixture' }),
      }),
    );
    expect(vDs.status).toBe(403);

    const vExp = await createExperiment(
      new Request('http://localhost/api/research/experiments', {
        method: 'POST',
        headers: viewer,
        body: JSON.stringify({ title: 'Viewer Experiment' }),
      }),
    );
    expect(vExp.status).toBe(403);

    const badEthics = await createEvidence(
      new Request('http://localhost/api/research/evidence', {
        method: 'POST',
        headers: analyst,
        body: JSON.stringify({
          lat: 26.02,
          lng: 89.98,
          category: 'facial_scan',
          summary: 'Attempted biometric facial recognition check',
        }),
      }),
    );
    expect(badEthics.status).toBe(400);
    const badBody = await badEthics.json();
    expect(badBody.code).toBe('ETHICS_POLICY_VIOLATION');
  });

  it('enforces per-user ownership across datasets, experiments, validation runs & reports, and executes isolated benchmark worker', async () => {
    const alice = authHeaders('researcher-alice', 'analyst', '203.0.113.40');
    const bob = authHeaders('researcher-bob', 'analyst', '203.0.113.41');

    // Alice registers immutable dataset
    const dsRes = await registerDataset(
      new Request('http://localhost/api/research/datasets', {
        method: 'POST',
        headers: alice,
        body: JSON.stringify({
          name: 'Dhubri Multi-Temporal Fixture',
          version: 'v1.0.0',
          source: 'synthetic_test_fixture',
          sourceType: 'synthetic_test_fixture',
        }),
      }),
    );
    expect(dsRes.status).toBe(201);
    const dsId = (await dsRes.json()).dataset.datasetId;

    // Bob cannot read Alice's dataset
    expect((await getDataset(new Request(`http://localhost/api/research/datasets/${dsId}`, { headers: bob }), { params: Promise.resolve({ id: dsId }) })).status).toBe(403);

    // Path traversal / bad ID rejected with 400
    expect((await getDataset(new Request('http://localhost/api/research/datasets/..%2F..%2Fetc', { headers: alice }), { params: Promise.resolve({ id: '../../etc' }) })).status).toBe(400);

    // Alice creates & runs a quick bounded experiment (epochs=2)
    const expRes = await createExperiment(
      new Request('http://localhost/api/research/experiments', {
        method: 'POST',
        headers: alice,
        body: JSON.stringify({ title: 'Alice GeoShiftNet Smoke', datasetId: dsId, seed: 42, epochs: 2 }),
      }),
    );
    expect(expRes.status).toBe(201);
    const expId = (await expRes.json()).experiment.experimentId;

    // Bob cannot read, train, cancel, or get metrics/report for Alice's experiment
    expect((await getExperiment(new Request(`http://localhost/api/research/experiments/${expId}`, { headers: bob }), { params: Promise.resolve({ id: expId }) })).status).toBe(403);
    expect((await trainExperiment(new Request(`http://localhost/api/research/experiments/${expId}/train`, { method: 'POST', headers: bob, body: '{}' }), { params: Promise.resolve({ id: expId }) })).status).toBe(403);
    expect((await cancelExperiment(new Request(`http://localhost/api/research/experiments/${expId}/cancel`, { method: 'POST', headers: bob }), { params: Promise.resolve({ id: expId }) })).status).toBe(403);
    expect((await getMetrics(new Request(`http://localhost/api/research/experiments/${expId}/metrics`, { headers: bob }), { params: Promise.resolve({ id: expId }) })).status).toBe(403);
    expect((await getReport(new Request(`http://localhost/api/research/reports/${expId}`, { headers: bob }), { params: Promise.resolve({ id: expId }) })).status).toBe(403);

    // Alice trains the experiment through the isolated .venv-geoshift worker
    const trainRes = await trainExperiment(
      new Request(`http://localhost/api/research/experiments/${expId}/train`, { method: 'POST', headers: alice, body: '{}' }),
      { params: Promise.resolve({ id: expId }) },
    );
    expect(trainRes.status).toBe(200);
    const trainData = await trainRes.json();
    expect(trainData.experiment.status).toBe('completed');
    expect(trainData.experiment.results.validation_gate.status).toBe('LIVE_DATA_NOT_VERIFIED');

    // Alice runs validation gate & retrieves report
    const valRes = await runValidation(
      new Request('http://localhost/api/research/validation/run', {
        method: 'POST',
        headers: alice,
        body: JSON.stringify({ experimentId: expId }),
      }),
    );
    expect(valRes.status).toBe(201);
    const valId = (await valRes.json()).validation.validationId;
    expect((await getValidation(new Request(`http://localhost/api/research/validation/${valId}`, { headers: bob }), { params: Promise.resolve({ id: valId }) })).status).toBe(403);
    expect((await getValidation(new Request(`http://localhost/api/research/validation/${valId}`, { headers: alice }), { params: Promise.resolve({ id: valId }) })).status).toBe(200);

    const repRes = await getReport(new Request(`http://localhost/api/research/reports/${expId}`, { headers: alice }), { params: Promise.resolve({ id: expId }) });
    expect(repRes.status).toBe(200);
    const repData = await repRes.json();
    expect(repData.report.sha256Digest).toHaveLength(64);

    const aliceListExps = await listExperiments(new Request('http://localhost/api/research/experiments', { headers: alice }));
    expect((await aliceListExps.json()).experiments.length).toBeGreaterThanOrEqual(1);
  }, 90_000);

  it('executes drift detection, uncertainty-aware change detection, and evidence relation isolation', async () => {
    const alice = authHeaders('researcher-alice-2', 'analyst', '203.0.113.42');
    const bob = authHeaders('researcher-bob-2', 'analyst', '203.0.113.43');

    const driftRes = await analyzeDrift(new Request('http://localhost/api/research/drift/analyze', { method: 'POST', headers: alice, body: JSON.stringify({ seed: 42 }) }));
    expect(driftRes.status).toBe(200);
    const chgRes = await analyzeChange(new Request('http://localhost/api/research/change/analyze', { method: 'POST', headers: alice, body: JSON.stringify({ areaKm2: 398.34, seed: 42 }) }));
    expect(chgRes.status).toBe(200);

    const evRes = await createEvidence(
      new Request('http://localhost/api/research/evidence', {
        method: 'POST',
        headers: alice,
        body: JSON.stringify({ lat: 26.02, lng: 89.98, category: 'vegetation_loss', summary: 'Synthetic char vegetation loss check' }),
      }),
    );
    expect(evRes.status).toBe(201);
    const bobEvList = await listEvidence(new Request('http://localhost/api/research/evidence', { headers: bob }));
    expect((await bobEvList.json()).evidence.length).toBe(0);
  }, 90_000);
});
