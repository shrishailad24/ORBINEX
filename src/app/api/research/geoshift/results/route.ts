import { NextResponse } from 'next/server';
import { enforceResearchAuth } from '@/lib/research/route-utils';
import { getLatestSparkGeoShiftResult } from '@/lib/research/spark-store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'geoshift:results', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const latest = await getLatestSparkGeoShiftResult();
  if (!latest) {
    return NextResponse.json({
      ok: true,
      hasResults: false,
      note: 'No Spark+GeoShiftNet pipeline run completed yet. Submit a job via /api/research/geoshift/execute.',
      result: null,
    });
  }
  return NextResponse.json({
    ok: true,
    hasResults: true,
    result: latest,
  });
}
