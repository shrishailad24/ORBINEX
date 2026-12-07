import { NextResponse } from 'next/server';
import {
  authenticateGeeRequest,
  canAccessOwnedResource,
  checkGeeRateLimit,
  requireGeeRole,
} from '@/lib/gee/auth';
import { deleteSharedAoi, exportSharedAoiAsGeoJson, getSharedAoi } from '@/lib/gee/aoi-manager';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const rateLimited = checkGeeRateLimit(request, 'aoi:get', 60);
  if (rateLimited) return rateLimited;

  const { id } = await context.params;
  if (id !== 'dhubri-assam') {
    const auth = authenticateGeeRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
    }
    const aoi = await getSharedAoi(id);
    if (!aoi) {
      return NextResponse.json({ ok: false, error: `Shared AOI '${id}' not found.` }, { status: 404 });
    }
    if (aoi.ownerId !== 'system' && !canAccessOwnedResource(auth.actor, aoi.ownerId)) {
      return NextResponse.json(
        { ok: false, code: 'FORBIDDEN', error: 'Forbidden: you do not own this AOI.' },
        { status: 403 },
      );
    }

    const format = new URL(request.url).searchParams.get('format');
    if (format === 'geojson') {
      const feature = exportSharedAoiAsGeoJson(aoi);
      return new Response(JSON.stringify(feature, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/geo+json',
          'Content-Disposition': `attachment; filename="orbinex-aoi-${aoi.aoiId}.geojson"`,
        },
      });
    }
    return NextResponse.json({ ok: true, aoi });
  }

  const aoi = await getSharedAoi('dhubri-assam');
  if (!aoi) {
    return NextResponse.json({ ok: false, error: "Shared AOI 'dhubri-assam' not found." }, { status: 404 });
  }

  const format = new URL(request.url).searchParams.get('format');
  if (format === 'geojson') {
    const feature = exportSharedAoiAsGeoJson(aoi);
    return new Response(JSON.stringify(feature, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/geo+json',
        'Content-Disposition': `attachment; filename="orbinex-aoi-${aoi.aoiId}.geojson"`,
      },
    });
  }

  return NextResponse.json({ ok: true, aoi });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const rateLimited = checkGeeRateLimit(request, 'aoi:delete', 20);
  if (rateLimited) return rateLimited;

  const auth = requireGeeRole(request, 'analyst');
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  const confirmParam = new URL(request.url).searchParams.get('confirm') === 'true';
  const res = await deleteSharedAoi(id, confirmParam, auth.actor);
  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: res.status });
  }
  return NextResponse.json({ ok: true, deletedId: res.deletedId });
}
