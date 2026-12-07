import { describe, it, expect } from 'vitest';
import { GET } from './route';

describe('GET /api/entity/expand single-service fallback', () => {
  it('resolves aircraft registration prefix in-process without requiring INTEL_URL sidecar', async () => {
    const req = new Request('http://localhost:3000/api/entity/expand?type=aircraft&id=VT-ANB&registration=VT-ANB&model=B788');
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.entity).toEqual({ type: 'aircraft', id: 'VT-ANB' });
    expect(Array.isArray(body.nodes)).toBe(true);
    expect(body.nodes.some((n: { id: string }) => n.id === 'country:India')).toBe(true);
    expect(body.nodes.some((n: { id: string }) => n.id === 'aircraft:model:B788')).toBe(true);
  });

  it('validates entity type and id length cleanly', async () => {
    const badType = await GET(new Request('http://localhost:3000/api/entity/expand?type=invalid&id=test'));
    expect(badType.status).toBe(400);

    const shortId = await GET(new Request('http://localhost:3000/api/entity/expand?type=aircraft&id=a'));
    expect(shortId.status).toBe(400);
  });
});
