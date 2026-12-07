import { NextResponse } from 'next/server';
import { authenticateLandWatchRequest, enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import { getLandWatchStorageStatus, recordLandWatchAudit } from '@/lib/landwatch/store';
import { runScheduledMonitoringSweep } from '@/lib/landwatch/workflow';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'monitor:sweep', 10);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const sweep = await runScheduledMonitoringSweep({
    actorId: auth.actor.userId,
    actorRole: auth.actor.role,
    tenantId: auth.actor.tenantId,
    forceAll: body.forceAll === true,
    runInline: body.runInline === true,
  });

  await recordLandWatchAudit({
    actorId: auth.actor.userId,
    actorRole: auth.actor.role,
    tenantId: auth.actor.tenantId,
    action: 'SCHEDULED_MONITORING_SWEEP_RUN',
    resourceType: 'monitoring',
    resourceId: auth.actor.tenantId,
    statusCode: 200,
    metadata: {
      checkedCount: sweep.checkedCount,
      skippedNotDueCount: sweep.skippedNotDueCount,
    },
  });

  return NextResponse.json({
    ok: true,
    ...sweep,
    storage: await getLandWatchStorageStatus(),
  });
}
