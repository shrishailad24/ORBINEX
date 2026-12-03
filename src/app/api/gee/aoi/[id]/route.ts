import { NextResponse } from 'next/server';
import { deleteSharedAoi, exportSharedAoiAsGeoJson, getSharedAoi } from '@/lib/gee/aoi-manager';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const aoi = await getSharedAoi(id);
  if (!aoi) {
    return NextResponse.json({ ok: false, error: `Shared AOI '${id}' not found.` }, { status: 404 });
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
  const { id } = await context.params;
  const confirmParam = new URL(request.url).searchParams.get('confirm') === 'true';
  const res = await deleteSharedAoi(id, confirmParam);
  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: res.status });
  }
  return NextResponse.json({ ok: true, deletedId: res.deletedId });
}
