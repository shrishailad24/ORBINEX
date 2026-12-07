import { NextResponse } from 'next/server';
import { enforceResearchAuth } from '@/lib/research/route-utils';
import { listSparkJobRecords } from '@/lib/research/spark-store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'spark:jobs:list', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const jobs = await listSparkJobRecords();
  return NextResponse.json({ ok: true, count: jobs.length, jobs });
}
