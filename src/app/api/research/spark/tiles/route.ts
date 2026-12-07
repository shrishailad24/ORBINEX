import { NextResponse } from 'next/server';
import { httpStatusForResearchResult, runResearchWorker } from '@/lib/research/client';
import { enforceResearchAuth } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'spark:tiles', 30, 'viewer');
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const region = url.searchParams.get('region') || undefined;
  const status = url.searchParams.get('status') || undefined;

  const res = await runResearchWorker('spark_sql', { region, status }, 45_000);
  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error || 'Spark tile manifest query failed.', code: res.code }, { status: httpStatusForResearchResult(res) });
  }
  return NextResponse.json({
    ok: true,
    totalTiles: res.total_tiles_filtered,
    validTiles: res.total_valid_tiles,
    regions: res.region_tile_summary || [],
  });
}
