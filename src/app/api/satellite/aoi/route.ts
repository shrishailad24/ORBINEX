import { NextResponse } from 'next/server';
import {
  validateAndNormalizeAoi,
  buildLargeAoiSubdivision,
  type StoredAoiRecord,
} from '@/lib/satellite/aoi';
import { saveAoiRecord, listAoiRecords } from '@/lib/satellite/aoi-store';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const userId = searchParams.get('userId') || undefined;
  const aois = await listAoiRecords(userId);
  return NextResponse.json({ ok: true, count: aois.length, aois });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const validation = validateAndNormalizeAoi({
      geojson: body.geojson,
      bbox: body.bbox,
      coordinates: body.coordinates,
      crs: body.crs,
    });

    if (!validation.valid || !validation.bbox) {
      return NextResponse.json(
        {
          ok: false,
          code: validation.code || 'INVALID_AOI',
          errors: validation.errors,
        },
        { status: 400 }
      );
    }

    const subdivision = buildLargeAoiSubdivision(validation.bbox);
    let stored: StoredAoiRecord | null = null;
    if (body.save === true) {
      stored = await saveAoiRecord({
        name: String(body.name || 'Custom Satellite AOI'),
        validation,
        userId: String(body.userId || 'local-analyst'),
        provenance: body.provenance || (body.geojson ? 'geojson_upload' : 'bbox_input'),
      });
    }

    return NextResponse.json({
      ok: true,
      validation,
      aoiSubdivision: subdivision,
      savedRecord: stored,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        code: 'INVALID_AOI',
        errors: [err instanceof Error ? err.message : 'Failed to parse AOI payload'],
      },
      { status: 400 }
    );
  }
}
