import { NextResponse } from 'next/server';
import { enforceResearchAuth } from '@/lib/research/route-utils';
import { checkSparkLakeArtifacts, getLatestSparkGeoShiftResult, listSparkJobRecords } from '@/lib/research/spark-store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'spark:status', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const [jobs, latestResult, lake] = await Promise.all([
    listSparkJobRecords(),
    getLatestSparkGeoShiftResult(),
    checkSparkLakeArtifacts(),
  ]);

  const activeJobs = jobs.filter((j) => j.status === 'running' || j.status === 'queued');
  return NextResponse.json({
    ok: true,
    activeJobCount: activeJobs.length,
    totalJobsCount: jobs.length,
    jobs: jobs.map((j) => ({
      jobId: j.job_id,
      status: j.status,
      currentStep: j.current_step || j.status,
      seeds: j.seeds,
      epochs: j.epochs,
      startedAt: j.started_at,
      completedAt: j.completed_at,
      telemetry: j.telemetry || null,
      error: j.error || null,
    })),
    lake,
    latestSummary: latestResult
      ? {
          jobId: latestResult.job_id,
          sqlAnalytics: latestResult.sql_analytics,
          splitValidation: latestResult.split_validation,
          sparkSnapshots: latestResult.spark_status_snapshots,
          nonDistributedScanBaseline: latestResult.non_distributed_scan_baseline,
          mllibBaseline: latestResult.mllib_baseline,
          telemetry: latestResult.telemetry,
        }
      : null,
  });
}
