import { NextResponse } from 'next/server';
import { checkGeeRateLimit, isServerAuthConfigured } from '@/lib/gee/auth';
import { runResearchWorker } from '@/lib/research/client';
import { checkSparkLakeArtifacts } from '@/lib/research/spark-store';

export const dynamic = 'force-dynamic';

export async function GET(request?: Request) {
  if (request) {
    const rl = checkGeeRateLimit(request, 'research:spark:health', 60);
    if (rl) return rl;
  }

  const [workerHealth, lakeArtifacts] = await Promise.all([
    runResearchWorker('spark_health', {}, 45_000),
    checkSparkLakeArtifacts(),
  ]);

  return NextResponse.json(
    {
      ok: Boolean(workerHealth.ok),
      auth_configured: isServerAuthConfigured(),
      spark: workerHealth.spark || { available: false },
      recent_jobs_count: workerHealth.recent_jobs_count || 0,
      lake_artifacts: lakeArtifacts,
    },
    { status: 200 },
  );
}
