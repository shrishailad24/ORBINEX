import { NextResponse } from 'next/server';
import { authenticateGeeRequest, checkGeeRateLimit, requireGeeRole } from '@/lib/gee/auth';
import { listSharedAois, saveSharedAoi } from '@/lib/gee/aoi-manager';

export const dynamic = 'force-dynamic';

export async function GET(request?: Request) {
  if (request) {
    const rateLimited = checkGeeRateLimit(request, 'aoi:list', 60);
    if (rateLimited) return rateLimited;
  }

  try {
    const auth = request ? authenticateGeeRequest(request) : null;
    const actor = auth && auth.ok ? auth.actor : null;
    const aois = await listSharedAois(actor);
    return NextResponse.json({
      ok: true,
      count: aois.length,
      authenticated: Boolean(actor),
      aois,
    });
  } catch (err: unknown) {
    console.error('[ORBINEX][GEE:aoi:GET]', err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: 'Failed to load shared AOIs.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const rateLimited = checkGeeRateLimit(request, 'aoi:save', 20);
  if (rateLimited) return rateLimited;

  const auth = requireGeeRole(request, 'analyst');
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const res = await saveSharedAoi(
    {
      aoiId: typeof body.aoiId === 'string' ? body.aoiId : undefined,
      name: typeof body.name === 'string' ? body.name : '',
      bbox: body.bbox,
      geojson: body.geojson,
      source: typeof body.source === 'string' ? body.source : undefined,
      provenance: typeof body.provenance === 'string' ? body.provenance : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
    },
    auth.actor,
  );

  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: res.status });
  }
  return NextResponse.json({ ok: true, aoi: res.aoi }, { status: 201 });
}
