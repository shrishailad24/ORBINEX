import { NextResponse } from 'next/server';
import { submitBackgroundSparkJob } from '@/lib/research/client';
import { enforceResearchAuth } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'spark:jobs:submit', 10, 'analyst');
  if (!auth.ok) return auth.response;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const mode = body.mode === 'ingest_only' ? 'spark_ingest' : 'spark_execute_geoshift';
  const rawSeeds = Array.isArray(body.seeds) ? body.seeds.map(Number).filter(Number.isFinite).slice(0, 3) : [42];
  const seeds = rawSeeds.length > 0 ? rawSeeds : [42];
  const epochs = Math.max(2, Math.min(16, Math.round(Number(body.epochs) || 6)));

  const launched = await submitBackgroundSparkJob(mode, {
    seeds,
    epochs,
    include_mllib_baseline: body.includeMllibBaseline !== false,
    reuse_checkpoints: body.reuseCheckpoints !== false,
    requestedByRole: auth.actor.role,
  });

  if (!launched.ok) {
    const status = launched.code === 'RESEARCH_WORKER_UNAVAILABLE' ? 503 : 500;
    return NextResponse.json({ ok: false, code: launched.code, error: launched.error }, { status });
  }

  return NextResponse.json(
    {
      ok: true,
      jobId: launched.jobId,
      mode,
      statusUrl: `/api/research/spark/jobs/${launched.jobId}`,
      status: 'queued',
    },
    { status: 202 },
  );
}
