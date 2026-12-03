import { NextResponse } from 'next/server';
import { listSharedAois, saveSharedAoi } from '@/lib/gee/aoi-manager';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const aois = await listSharedAois();
    return NextResponse.json({ ok: true, count: aois.length, aois });
  } catch (err: unknown) {
    console.error('[ORBINEX][GEE:aoi:GET]', err instanceof Error ? err.message : err);
    return NextResponse.json({ ok: false, error: 'Failed to load shared AOIs.' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const res = await saveSharedAoi({
    aoiId: typeof body.aoiId === 'string' ? body.aoiId : undefined,
    name: typeof body.name === 'string' ? body.name : '',
    bbox: body.bbox,
    geojson: body.geojson,
    source: typeof body.source === 'string' ? body.source : undefined,
    provenance: typeof body.provenance === 'string' ? body.provenance : undefined,
    description: typeof body.description === 'string' ? body.description : undefined,
    verified: Boolean(body.verified),
  });

  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
  }
  return NextResponse.json({ ok: true, aoi: res.aoi }, { status: 201 });
}
