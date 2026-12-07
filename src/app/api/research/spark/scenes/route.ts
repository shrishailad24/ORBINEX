import { NextResponse } from 'next/server';
import { runResearchWorker, httpStatusForResearchResult } from '@/lib/research/client';
import { enforceResearchAuth } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'spark:scenes', 30, 'viewer');
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const region = url.searchParams.get('region') || undefined;
  const mission = url.searchParams.get('mission') || undefined;

  const res = await runResearchWorker('spark_sql', { region, mission }, 45_000);
  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error || 'Spark SQL query failed.', code: res.code }, { status: httpStatusForResearchResult(res) });
  }
  return NextResponse.json({
    ok: true,
    totalScenes: res.total_scenes_filtered,
    scenes: res.scene_summary || [],
  });
}
