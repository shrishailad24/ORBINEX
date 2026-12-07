import { NextResponse } from 'next/server';
import { httpStatusForResearchResult, runResearchWorker } from '@/lib/research/client';
import { enforceResearchAuth } from '@/lib/research/route-utils';

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'drift:analyze', 20, 'viewer');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const seed = Math.max(0, Math.min(999999, Math.trunc(Number(body.seed) || 42)));
  const res = await runResearchWorker('drift_analyze', { seed }, 60_000);
  return NextResponse.json(res, { status: httpStatusForResearchResult(res) });
}
