import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSignedAuthToken } from '@/lib/gee/auth';
import { GET as sparkHealth } from './health/route';
import { GET as sparkStatus } from './status/route';
import { GET as sparkScenes } from './scenes/route';
import { GET as sparkTiles } from './tiles/route';
import { GET as sparkJobs } from './jobs/route';
import { POST as submitSparkJob } from './jobs/submit/route';
import { GET as getSparkJob } from './jobs/[id]/route';
import { POST as execGeoShift } from '../geoshift/execute/route';
import { GET as getGeoShiftResults } from '../geoshift/results/route';

const TEST_SECRET = 'orbinex-spark-test-secret-32chars!';
let prevSecret: string | undefined;

function tokenHeaders(userId: string, role: 'viewer' | 'analyst' | 'admin', ip = '203.0.113.80') {
  const token = createSignedAuthToken({ userId, role });
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'x-real-ip': ip,
  };
}

describe('ORBINEX /api/research/spark/* & /api/research/geoshift/* Security & Contract Tests', () => {
  beforeAll(() => {
    prevSecret = process.env.ORBINEX_AUTH_SECRET;
    process.env.ORBINEX_AUTH_SECRET = TEST_SECRET;
  });

  afterAll(() => {
    if (prevSecret === undefined) delete process.env.ORBINEX_AUTH_SECRET;
    else process.env.ORBINEX_AUTH_SECRET = prevSecret;
  });

  it('GET /api/research/spark/health reports PySpark, PyArrow & Parquet readiness without blocking', async () => {
    const res = await sparkHealth();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.spark?.pyspark_version).toBe('3.5.5');
    expect(body.spark?.available).toBe(true);
    expect(body.lake_artifacts).toBeDefined();
  }, 60_000);

  it('fails closed (401) for unauthenticated callers and spoofed role headers across Spark endpoints', async () => {
    const spoofed = { 'Content-Type': 'application/json', 'x-orbinex-role': 'admin', 'x-real-ip': '203.0.113.81' };

    expect((await sparkStatus(new Request('http://localhost/api/research/spark/status', { headers: spoofed }))).status).toBe(401);
    expect((await sparkScenes(new Request('http://localhost/api/research/spark/scenes', { headers: spoofed }))).status).toBe(401);
    expect((await sparkTiles(new Request('http://localhost/api/research/spark/tiles', { headers: spoofed }))).status).toBe(401);
    expect((await sparkJobs(new Request('http://localhost/api/research/spark/jobs', { headers: spoofed }))).status).toBe(401);
    expect((await submitSparkJob(new Request('http://localhost/api/research/spark/jobs/submit', { method: 'POST', headers: spoofed, body: '{}' }))).status).toBe(401);
    expect((await execGeoShift(new Request('http://localhost/api/research/geoshift/execute', { method: 'POST', headers: spoofed, body: '{}' }))).status).toBe(401);
    expect((await getGeoShiftResults(new Request('http://localhost/api/research/geoshift/results', { headers: spoofed }))).status).toBe(401);
  });

  it('enforces RBAC (viewer read-only allowed, mutations 403) & rejects malformed job IDs (400)', async () => {
    const viewer = tokenHeaders('spark-viewer-1', 'viewer', '203.0.113.82');

    const stRes = await sparkStatus(new Request('http://localhost/api/research/spark/status', { headers: viewer }));
    expect(stRes.status).toBe(200);

    const gRes = await getGeoShiftResults(new Request('http://localhost/api/research/geoshift/results', { headers: viewer }));
    expect(gRes.status).toBe(200);

    const subForbidden = await submitSparkJob(
      new Request('http://localhost/api/research/spark/jobs/submit', { method: 'POST', headers: viewer, body: '{}' }),
    );
    expect(subForbidden.status).toBe(403);

    const execForbidden = await execGeoShift(
      new Request('http://localhost/api/research/geoshift/execute', { method: 'POST', headers: viewer, body: '{}' }),
    );
    expect(execForbidden.status).toBe(403);

    const badIdRes = await getSparkJob(
      new Request('http://localhost/api/research/spark/jobs/..%2Fbad', { headers: viewer }),
      { params: Promise.resolve({ id: '../bad' }) },
    );
    expect(badIdRes.status).toBe(400);
  });
});
