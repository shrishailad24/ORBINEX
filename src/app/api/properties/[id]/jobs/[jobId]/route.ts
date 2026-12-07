import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import {
  getLandWatchStorageStatus,
  getProcessingJobById,
  getPropertyById,
  listObservationsForProperty,
} from '@/lib/landwatch/store';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

/**
 * Returns live status, stage progress, and linked observation for a LandWatch processing job.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; jobId: string }> },
) {
  try {
    const rl = enforceLandWatchRateLimit(request, 'properties:jobs:get', 120);
    if (rl) return rl;

    const auth = await authenticateLandWatchRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
    }

    const { id, jobId } = await context.params;
    if (!ID_PATTERN.test(id) || !ID_PATTERN.test(jobId)) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_ID', error: 'Invalid property or job identifier.' },
        { status: 400 },
      );
    }

    const property = await getPropertyById(id);
    if (!property) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
    }

    const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
    if (forbidden) return forbidden;

    const job = await getProcessingJobById(jobId);
    if (!job || job.propertyId !== id || job.tenantId !== property.tenantId) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Monitoring job '${jobId}' not found.` }, { status: 404 });
    }

    const observations = await listObservationsForProperty(id);
    const observation = observations.find((o) => o.observationId === job.observationId) || null;

    return NextResponse.json({
      ok: true,
      job,
      observation,
      storage: await getLandWatchStorageStatus(),
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        code: 'BACKEND_UNAVAILABLE',
        error: err instanceof Error ? err.message : 'Unable to fetch monitoring job status.',
        remediation: 'Check backend connectivity and retry.',
      },
      { status: 503 },
    );
  }
}
