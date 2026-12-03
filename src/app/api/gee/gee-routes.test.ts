import { describe, it, expect } from 'vitest';
import { GET as geeHealth } from './health/route';
import { POST as geeSearch } from './imagery/search/route';
import { POST as geeComposite } from './imagery/composite/route';
import { POST as geeIndices } from './analysis/indices/route';
import { POST as geeChange } from './analysis/change/route';

describe('ORBINEX /api/gee/* endpoints', () => {
  it('GET /api/gee/health reports honest GEE readiness and Dhubri pilot AOI metadata', async () => {
    const res = await geeHealth();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.dhubri_pilot_aoi?.id).toBe('dhubri-assam');
    expect(body.dhubri_pilot_aoi?.crs).toBe('EPSG:4326');
    expect(typeof body.ok).toBe('boolean');
  });

  it('rejects invalid AOIs and date ranges with HTTP 400 across all GEE POST routes', async () => {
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

  it('returns HTTP 503 with GEE_NOT_CONFIGURED when GEE credentials are not set', async () => {
    const prevProject = process.env.GEE_PROJECT_ID;
    delete process.env.GEE_PROJECT_ID;
    try {
      const res = await geeSearch(
        new Request('http://localhost:3000/api/gee/imagery/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ aoiId: 'dhubri-assam', startDate: '2024-01-01', endDate: '2024-04-01' }),
        }),
      );
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.ok).toBe(false);
      expect(['GEE_NOT_CONFIGURED', 'EE_NOT_INSTALLED']).toContain(body.code);
    } finally {
      if (prevProject !== undefined) process.env.GEE_PROJECT_ID = prevProject;
    }
  });
});
