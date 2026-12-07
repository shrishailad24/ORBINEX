import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createSignedAuthToken } from '@/lib/gee/auth';
import { GET as geeHealth } from './health/route';
import { POST as geeSearch } from './imagery/search/route';
import { POST as geeComposite } from './imagery/composite/route';
import { POST as geeIndices } from './analysis/indices/route';
import { POST as geeChange } from './analysis/change/route';
import { GET as listAois, POST as saveAoi } from './aoi/route';
import { GET as getAoiById, DELETE as deleteAoiById } from './aoi/[id]/route';
import { POST as exportJob } from './analysis/export/route';
import { GET as getJobById } from './jobs/[id]/route';
import { POST as generateGeeReport } from './reports/route';

const TEST_SECRET = 'orbinex-test-auth-secret-32chars!!';
let prevAuthSecret: string | undefined;

function bearerHeaders(userId: string, role: 'viewer' | 'analyst' | 'admin', ip = '198.51.100.10') {
  const token = createSignedAuthToken({ userId, role });
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'x-real-ip': ip,
  };
}

describe('ORBINEX /api/gee/* endpoints, Security & Concurrency Tests (GEE-01 to GEE-06)', () => {
  beforeAll(() => {
    prevAuthSecret = process.env.ORBINEX_AUTH_SECRET;
    process.env.ORBINEX_AUTH_SECRET = TEST_SECRET;
  });

  afterAll(() => {
    if (prevAuthSecret === undefined) {
      delete process.env.ORBINEX_AUTH_SECRET;
    } else {
      process.env.ORBINEX_AUTH_SECRET = prevAuthSecret;
    }
  });

  it('GET /api/gee/health reports honest GEE readiness and unverified approximate Dhubri pilot metadata', async () => {
    const res = await geeHealth();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dhubri_pilot_aoi?.id).toBe('dhubri-assam');
    expect(body.dhubri_pilot_aoi?.crs).toBe('EPSG:4326');
    expect(body.dhubri_pilot_aoi?.verified).toBe(false);
    expect(body.dhubri_pilot_aoi?.isApproximate).toBe(true);
    expect(typeof body.ok).toBe('boolean');
  });

  it('fails closed when server auth secret is absent or caller sends spoofed x-orbinex-role / no token', async () => {
    // 1. Unauthenticated requests rejected with 401
    const unauthAoiPost = await saveAoi(
      new Request('http://localhost:3000/api/gee/aoi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-orbinex-role': 'admin', 'x-real-ip': '198.51.100.20' },
        body: JSON.stringify({ name: 'Spoofed', bbox: [89.9, 25.95, 90.05, 26.08] }),
      }),
    );
    expect(unauthAoiPost.status).toBe(401);

    const unauthExport = await exportJob(
      new Request('http://localhost:3000/api/gee/analysis/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-orbinex-role': 'admin', 'x-real-ip': '198.51.100.20' },
        body: JSON.stringify({ provider: 'landsat', format: 'csv', aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-02-01' }),
      }),
    );
    expect(unauthExport.status).toBe(401);

    const unauthReport = await generateGeeReport(
      new Request('http://localhost:3000/api/gee/reports', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-orbinex-role': 'analyst', 'x-real-ip': '198.51.100.20' },
        body: JSON.stringify({ aoiId: 'dhubri-assam', provider: 'sentinel-2' }),
      }),
    );
    expect(unauthReport.status).toBe(401);

    const unauthJob = await getJobById(
      new Request('http://localhost:3000/api/gee/jobs/gee-job-nonexistent?download=1', {
        headers: { 'x-orbinex-role': 'admin', 'x-real-ip': '198.51.100.20' },
      }),
      { params: Promise.resolve({ id: 'gee-job-nonexistent' }) },
    );
    expect(unauthJob.status).toBe(401);

    // 2. When ORBINEX_AUTH_SECRET is unset, even previously issued tokens fail closed
    const secretBackup = process.env.ORBINEX_AUTH_SECRET;
    delete process.env.ORBINEX_AUTH_SECRET;
    try {
      const noSecretRes = await saveAoi(
        new Request('http://localhost:3000/api/gee/aoi', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-real-ip': '198.51.100.21' },
          body: JSON.stringify({ name: 'No Secret', bbox: [89.9, 25.95, 90.05, 26.08] }),
        }),
      );
      expect(noSecretRes.status).toBe(401);
      const body = await noSecretRes.json();
      expect(body.code).toBe('AUTH_NOT_CONFIGURED');
    } finally {
      process.env.ORBINEX_AUTH_SECRET = secretBackup;
    }
  });

  it('enforces RBAC role restrictions (viewer rejected with 403 on mutations/exports/reports) and protects built-in dhubri-assam AOI', async () => {
    const viewerHeaders = bearerHeaders('viewer-user-1', 'viewer', '198.51.100.30');

    const viewerSave = await saveAoi(
      new Request('http://localhost:3000/api/gee/aoi', {
        method: 'POST',
        headers: viewerHeaders,
        body: JSON.stringify({ name: 'Viewer Blocked AOI', bbox: [89.9, 25.95, 90.05, 26.08] }),
      }),
    );
    expect(viewerSave.status).toBe(403);

    const viewerExport = await exportJob(
      new Request('http://localhost:3000/api/gee/analysis/export', {
        method: 'POST',
        headers: viewerHeaders,
        body: JSON.stringify({ provider: 'landsat', format: 'csv', aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-02-01' }),
      }),
    );
    expect(viewerExport.status).toBe(403);

    const viewerReport = await generateGeeReport(
      new Request('http://localhost:3000/api/gee/reports', {
        method: 'POST',
        headers: viewerHeaders,
        body: JSON.stringify({ aoiId: 'dhubri-assam', provider: 'sentinel-2' }),
      }),
    );
    expect(viewerReport.status).toBe(403);

    // Built-in dhubri-assam overwrite & delete blocked even for admin
    const adminHeaders = bearerHeaders('admin-user-1', 'admin', '198.51.100.31');
    const overwriteDhubri = await saveAoi(
      new Request('http://localhost:3000/api/gee/aoi', {
        method: 'POST',
        headers: adminHeaders,
        body: JSON.stringify({ aoiId: 'dhubri-assam', name: 'Hijacked Dhubri', bbox: [77.5, 12.9, 77.6, 13.0] }),
      }),
    );
    expect(overwriteDhubri.status).toBe(403);

    const deleteDhubri = await deleteAoiById(
      new Request('http://localhost:3000/api/gee/aoi/dhubri-assam?confirm=true', {
        method: 'DELETE',
        headers: adminHeaders,
      }),
      { params: Promise.resolve({ id: 'dhubri-assam' }) },
    );
    expect(deleteDhubri.status).toBe(403);
  });

  it('enforces per-user ownership on shared AOIs and export jobs/downloads, preventing cross-user access', async () => {
    const analystA = bearerHeaders('analyst-alpha', 'analyst', '198.51.100.40');
    const analystB = bearerHeaders('analyst-beta', 'analyst', '198.51.100.41');

    // Analyst A creates a private AOI
    const createRes = await saveAoi(
      new Request('http://localhost:3000/api/gee/aoi', {
        method: 'POST',
        headers: analystA,
        body: JSON.stringify({
          name: 'Alpha Private AOI',
          bbox: [89.9, 25.95, 90.05, 26.08],
          verified: true,
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const id = created.aoi.aoiId;
    expect(created.aoi.ownerId).toBe('analyst-alpha');
    expect(created.aoi.verified).toBe(false);

    // Unauthenticated list hides Alpha's private AOI while returning public dhubri-assam
    const publicListRes = await listAois(new Request('http://localhost:3000/api/gee/aoi', { headers: { 'x-real-ip': '198.51.100.42' } }));
    expect(publicListRes.status).toBe(200);
    const publicList = await publicListRes.json();
    expect(publicList.aois.some((a: { aoiId: string }) => a.aoiId === 'dhubri-assam')).toBe(true);
    expect(publicList.aois.some((a: { aoiId: string }) => a.aoiId === id)).toBe(false);

    // Analyst B cannot read, overwrite, or delete Analyst A's AOI
    const bRead = await getAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}`, { headers: analystB }),
      { params: Promise.resolve({ id }) },
    );
    expect(bRead.status).toBe(403);

    const bOverwrite = await saveAoi(
      new Request('http://localhost:3000/api/gee/aoi', {
        method: 'POST',
        headers: analystB,
        body: JSON.stringify({ aoiId: id, name: 'Stolen AOI', bbox: [89.9, 25.95, 90.05, 26.08] }),
      }),
    );
    expect(bOverwrite.status).toBe(403);

    const bDelete = await deleteAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}?confirm=true`, { method: 'DELETE', headers: analystB }),
      { params: Promise.resolve({ id }) },
    );
    expect(bDelete.status).toBe(403);

    // Analyst A can export GeoJSON and delete after confirmation
    const exportRes = await getAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}?format=geojson`, { headers: analystA }),
      { params: Promise.resolve({ id }) },
    );
    expect(exportRes.status).toBe(200);
    const geojson = await exportRes.json();
    expect(geojson.type).toBe('Feature');
    expect(geojson.properties.crs).toBe('EPSG:4326');

    const unconfirmedDel = await deleteAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}`, { method: 'DELETE', headers: analystA }),
      { params: Promise.resolve({ id }) },
    );
    expect(unconfirmedDel.status).toBe(400);

    const confirmedDel = await deleteAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}?confirm=true`, { method: 'DELETE', headers: analystA }),
      { params: Promise.resolve({ id }) },
    );
    expect(confirmedDel.status).toBe(200);
  });

  it('rejects invalid AOIs, unsupported providers, and bad dates cleanly with HTTP 400 when authenticated', async () => {
    const authHeaders = bearerHeaders('analyst-val', 'analyst', '198.51.100.50');

    const badProvider = await geeSearch(
      new Request('http://localhost:3000/api/gee/imagery/search', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ provider: 'unknown-sat', aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-02-01' }),
      }),
    );
    expect(badProvider.status).toBe(400);

    const badSearch = await geeSearch(
      new Request('http://localhost:3000/api/gee/imagery/search', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ bbox: [95, 25, 89, 26], startDate: '2024-01-01', endDate: '2024-02-01' }),
      }),
    );
    expect(badSearch.status).toBe(400);

    const badDates = await geeComposite(
      new Request('http://localhost:3000/api/gee/imagery/composite', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ aoiId: 'dhubri-assam', startDate: '2024-05-01', endDate: '2024-01-01' }),
      }),
    );
    expect(badDates.status).toBe(400);

    const badIndices = await geeIndices(
      new Request('http://localhost:3000/api/gee/analysis/indices', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-02-01', maxCloudCover: 150 }),
      }),
    );
    expect(badIndices.status).toBe(400);

    const badChange = await geeChange(
      new Request('http://localhost:3000/api/gee/analysis/change', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          aoiId: 'dhubri-assam',
          beforeStartDate: '2020-01-01',
          beforeEndDate: '2020-04-01',
          afterStartDate: '2024-04-01',
          afterEndDate: '2024-01-01',
        }),
      }),
    );
    expect(badChange.status).toBe(400);
  });

  it('creates GeoJSON/CSV export jobs with owner isolation, rejects misleading cog format, and enforces download ownership', async () => {
    const analystA = bearerHeaders('analyst-export-a', 'analyst', '198.51.100.60');
    const analystB = bearerHeaders('analyst-export-b', 'analyst', '198.51.100.61');

    // Misleading COG format must be refused with HTTP 400
    const cogReject = await exportJob(
      new Request('http://localhost:3000/api/gee/analysis/export', {
        method: 'POST',
        headers: analystA,
        body: JSON.stringify({
          provider: 'sentinel-2',
          format: 'cog',
          aoiId: 'dhubri-assam',
          startDate: '2024-01-01',
          endDate: '2024-04-01',
        }),
      }),
    );
    expect(cogReject.status).toBe(400);

    const csvRes = await exportJob(
      new Request('http://localhost:3000/api/gee/analysis/export', {
        method: 'POST',
        headers: analystA,
        body: JSON.stringify({
          provider: 'landsat',
          format: 'csv',
          aoiId: 'dhubri-assam',
          startDate: '2024-01-01',
          endDate: '2024-04-01',
        }),
      }),
    );
    expect(csvRes.status).toBe(200);
    const csvBody = await csvRes.json();
    const jobId = csvBody.job.jobId;
    expect(csvBody.job.status).toBe('completed');
    expect(csvBody.job.ownerId).toBe('analyst-export-a');

    // Cross-user read & download blocked with 403
    const bJobRes = await getJobById(
      new Request(`http://localhost:3000/api/gee/jobs/${jobId}?download=1`, { headers: analystB }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(bJobRes.status).toBe(403);

    // Owner download succeeds
    const getJobRes = await getJobById(
      new Request(`http://localhost:3000/api/gee/jobs/${jobId}?download=1`, { headers: analystA }),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(getJobRes.status).toBe(200);
    const csvText = await getJobRes.text();
    expect(csvText).toContain('landsat');
  });

  it('returns HTTP 503 with GEE_NOT_CONFIGURED when GEE credentials are absent, and generates an honest unavailable-metrics PDF for authenticated analysts', async () => {
    const prevProject = process.env.GEE_PROJECT_ID;
    delete process.env.GEE_PROJECT_ID;
    const analystHeaders = bearerHeaders('analyst-pdf', 'analyst', '198.51.100.70');
    try {
      const res = await geeSearch(
        new Request('http://localhost:3000/api/gee/imagery/search', {
          method: 'POST',
          headers: analystHeaders,
          body: JSON.stringify({ provider: 'sentinel-1', aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-04-01' }),
        }),
      );
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(['GEE_NOT_CONFIGURED', 'EE_NOT_INSTALLED']).toContain(body.code);

      const pdfRes = await generateGeeReport(
        new Request('http://localhost:3000/api/gee/reports', {
          method: 'POST',
          headers: analystHeaders,
          body: JSON.stringify({ aoiId: 'dhubri-assam', provider: 'sentinel-2' }),
        }),
      );
      expect(pdfRes.status).toBe(200);
      const pdfBuf = await pdfRes.arrayBuffer();
      expect(pdfBuf.byteLength).toBeGreaterThan(5000);
    } finally {
      if (prevProject !== undefined) process.env.GEE_PROJECT_ID = prevProject;
    }
  });

  it('prevents concurrent read-modify-write AOI data loss and enforces per-endpoint rate limiting', async () => {
    const authHeaders = bearerHeaders('analyst-concurrency', 'analyst', '198.51.100.80');
    const createdIds: string[] = [];

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        saveAoi(
          new Request('http://localhost:3000/api/gee/aoi', {
            method: 'POST',
            headers: authHeaders,
            body: JSON.stringify({
              name: `Concurrent AOI ${i}`,
              bbox: [89.9 + i * 0.001, 25.95, 90.02 + i * 0.001, 26.05],
            }),
          }),
        ),
      ),
    );
    for (const res of results) {
      expect(res.status).toBe(201);
      const data = await res.json();
      createdIds.push(data.aoi.aoiId);
    }

    const listRes = await listAois(
      new Request('http://localhost:3000/api/gee/aoi', { headers: bearerHeaders('analyst-concurrency', 'analyst', '198.51.100.81') }),
    );
    const listBody = await listRes.json();
    for (const id of createdIds) {
      expect(listBody.aois.some((a: { aoiId: string }) => a.aoiId === id)).toBe(true);
    }

    // Clean up concurrent test AOIs
    for (const id of createdIds) {
      await deleteAoiById(
        new Request(`http://localhost:3000/api/gee/aoi/${id}?confirm=true`, { method: 'DELETE', headers: authHeaders }),
        { params: Promise.resolve({ id }) },
      );
    }

    // Rate limit enforcement (>10 export requests/min from same IP returns 429)
    const rlHeaders = bearerHeaders('analyst-ratelimit', 'analyst', '198.51.100.99');
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await exportJob(
        new Request('http://localhost:3000/api/gee/analysis/export', {
          method: 'POST',
          headers: rlHeaders,
          body: JSON.stringify({ provider: 'landsat', format: 'csv', aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-02-01' }),
        }),
      );
      statuses.push(r.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(statuses[11]).toBe(429);
  });
});
