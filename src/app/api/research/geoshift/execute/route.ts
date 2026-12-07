import { NextResponse } from 'next/server';
import { submitBackgroundSparkJob } from '@/lib/research/client';
import { enforceResearchAuth } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'geoshift:execute', 10, 'analyst');
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const rawSeeds = Array.isArray(body.seeds) ? body.seeds.map(Number).filter(Number.isFinite).slice(0, 3) : [42];
  const seeds = rawSeeds.length > 0 ? rawSeeds : [42];
  const epochs = Math.max(2, Math.min(16, Math.round(Number(body.epochs) || 8)));

  const launched = await submitBackgroundSparkJob('spark_execute_geoshift', {
    seeds,
    epochs,
    include_mllib_baseline: body.includeMllibBaseline !== false,
    reuse_checkpoints: body.reuseCheckpoints !== false,
  });

  if (!launched.ok) {
    const status = launched.code === 'RESEARCH_WORKER_UNAVAILABLE' ? 503 : 500;
    return NextResponse.json({ ok: false, code: launched.code, error: launched.error }, { status });
  }

  return NextResponse.json(
    {
      ok: true,
      jobId: launched.jobId,
      statusUrl: `/api/research/spark/jobs/${launched.jobId}`,
      resultsUrl: '/api/research/geoshift/results',
      status: 'queued',
    },
    { status: 202 },
  );
}
