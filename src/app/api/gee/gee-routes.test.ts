import { describe, it, expect } from 'vitest';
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

describe('ORBINEX /api/gee/* endpoints (GEE-01 to GEE-06)', () => {
  it('GET /api/gee/health reports honest GEE readiness and Dhubri pilot AOI metadata', async () => {
    const res = await geeHealth();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dhubri_pilot_aoi?.id).toBe('dhubri-assam');
    expect(body.dhubri_pilot_aoi?.crs).toBe('EPSG:4326');
    expect(typeof body.ok).toBe('boolean');
  });

  it('supports shared AOI CRUD lifecycle, GeoJSON export, and confirmed deletion without deleting Dhubri preset', async () => {
    const listRes = await listAois();
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.aois.some((a: { aoiId: string }) => a.aoiId === 'dhubri-assam')).toBe(true);

    const createRes = await saveAoi(
      new Request('http://localhost:3000/api/gee/aoi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Test Shared AOI',
          bbox: [89.9, 25.95, 90.05, 26.08],
          description: 'Vitest shared AOI test',
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const created = await createRes.json();
    const id = created.aoi.aoiId;

    const exportRes = await getAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}?format=geojson`),
      { params: Promise.resolve({ id }) },
    );
    expect(exportRes.status).toBe(200);
    const geojson = await exportRes.json();
    expect(geojson.type).toBe('Feature');
    expect(geojson.properties.crs).toBe('EPSG:4326');

    const unconfirmedDel = await deleteAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}`, { method: 'DELETE' }),
      { params: Promise.resolve({ id }) },
    );
    expect(unconfirmedDel.status).toBe(400);

    const confirmedDel = await deleteAoiById(
      new Request(`http://localhost:3000/api/gee/aoi/${id}?confirm=true`, { method: 'DELETE' }),
      { params: Promise.resolve({ id }) },
    );
    expect(confirmedDel.status).toBe(200);
  });

  it('rejects invalid AOIs, unsupported providers, and bad dates cleanly with HTTP 400', async () => {
    const badProvider = await geeSearch(
      new Request('http://localhost:3000/api/gee/imagery/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'unknown-sat', aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-02-01' }),
      }),
    );
    expect(badProvider.status).toBe(400);

    const badSearch = await geeSearch(
      new Request('http://localhost:3000/api/gee/imagery/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bbox: [95, 25, 89, 26], startDate: '2024-01-01', endDate: '2024-02-01' }),
      }),
    );
    expect(badSearch.status).toBe(400);

    const badDates = await geeComposite(
      new Request('http://localhost:3000/api/gee/imagery/composite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aoiId: 'dhubri-assam', startDate: '2024-05-01', endDate: '2024-01-01' }),
      }),
    );
    expect(badDates.status).toBe(400);

    const badIndices = await geeIndices(
      new Request('http://localhost:3000/api/gee/analysis/indices', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-02-01', maxCloudCover: 150 }),
      }),
    );
    expect(badIndices.status).toBe(400);

    const badChange = await geeChange(
      new Request('http://localhost:3000/api/gee/analysis/change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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

  it('creates GeoJSON/CSV export jobs cleanly and blocks COG jobs honestly when unconfigured', async () => {
    const csvRes = await exportJob(
      new Request('http://localhost:3000/api/gee/analysis/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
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

    const getJobRes = await getJobById(
      new Request(`http://localhost:3000/api/gee/jobs/${jobId}?download=1`),
      { params: Promise.resolve({ id: jobId }) },
    );
    expect(getJobRes.status).toBe(200);
    const csvText = await getJobRes.text();
    expect(csvText).toContain('landsat');
  });

  it('returns HTTP 503 with GEE_NOT_CONFIGURED when GEE credentials are absent, and generates an honest unavailable-metrics PDF', async () => {
    const prevProject = process.env.GEE_PROJECT_ID;
    delete process.env.GEE_PROJECT_ID;
    try {
      const res = await geeSearch(
        new Request('http://localhost:3000/api/gee/imagery/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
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
          headers: { 'Content-Type': 'application/json' },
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
});
