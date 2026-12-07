import { NextResponse } from 'next/server';
import { enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';
import { getSparkJobRecord } from '@/lib/research/spark-store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = enforceResearchAuth(request, 'spark:jobs:get', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid Spark job ID.' }, { status: 400 });
  }

  const job = await getSparkJobRecord(id);
  if (!job) {
    return NextResponse.json({ ok: false, error: `Spark job '${id}' not found.` }, { status: 404 });
  }
  return NextResponse.json({ ok: true, job });
}
