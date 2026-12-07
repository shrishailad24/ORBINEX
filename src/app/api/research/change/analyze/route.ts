import { NextResponse } from 'next/server';
import { httpStatusForResearchResult, runResearchWorker } from '@/lib/research/client';
import { enforceResearchAuth } from '@/lib/research/route-utils';

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'change:analyze', 20, 'viewer');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const areaKm2 = Math.max(0.01, Math.min(2500, Number(body.areaKm2) || 398.34));
  const seed = Math.max(0, Math.min(999999, Math.trunc(Number(body.seed) || 42)));
  const res = await runResearchWorker('change_analyze', { areaKm2, seed }, 30_000);
  return NextResponse.json(res, { status: httpStatusForResearchResult(res) });
}
