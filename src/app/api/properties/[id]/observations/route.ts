import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { getLandWatchStorageStatus, getPropertyById, listJobsForProperty, listObservationsForProperty } from '@/lib/landwatch/store';
import { runPropertyMonitoringCheck } from '@/lib/landwatch/workflow';
import { type SuitabilityPolicyConfig } from '@/lib/landwatch/types';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const rl = enforceLandWatchRateLimit(request, 'properties:observations:get', 60);
    if (rl) return rl;

    const auth = await authenticateLandWatchRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!ID_PATTERN.test(id)) {
      return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 });
    }

    const property = await getPropertyById(id);
    if (!property) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
    }

    const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
    if (forbidden) return forbidden;

    const [observations, jobs, storage] = await Promise.all([
      listObservationsForProperty(id),
      listJobsForProperty(id),
      getLandWatchStorageStatus(),
    ]);

    return NextResponse.json({
      ok: true,
      propertyId: id,
      archived: property.archived,
      count: observations.length,
      observations,
      jobs,
      storage,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        code: 'BACKEND_UNAVAILABLE',
        error: err instanceof Error ? err.message : 'Unable to fetch property observations.',
        remediation: 'Verify backend and database health and retry.',
      },
      { status: 503 },
    );
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const rl = enforceLandWatchRateLimit(request, 'properties:observations:check', 15);
    if (rl) return rl;

    const auth = await authenticateLandWatchRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!ID_PATTERN.test(id)) {
      return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 });
    }

    const property = await getPropertyById(id);
    if (!property) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
    }

    const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
    if (forbidden) return forbidden;

    if (property.archived) {
      return NextResponse.json(
        { ok: false, code: 'PROPERTY_ARCHIVED', error: 'Cannot start new observations for an archived property.' },
        { status: 409 },
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const result = await runPropertyMonitoringCheck({
      property,
      actorId: auth.actor.userId,
      actorRole: auth.actor.role,
      requestedModel: typeof body.requestedModel === 'string' ? body.requestedModel : undefined,
      policyOverrides: (body.policyOverrides || undefined) as Partial<SuitabilityPolicyConfig> | undefined,
      allowConditionalScreening: body.allowConditionalScreening !== false,
      startDate: typeof body.startDate === 'string' ? body.startDate : undefined,
      endDate: typeof body.endDate === 'string' ? body.endDate : undefined,
      beforeDate: typeof body.beforeDate === 'string' ? body.beforeDate : undefined,
      afterDate: typeof body.afterDate === 'string' ? body.afterDate : undefined,
      windowDays: typeof body.windowDays === 'number' && Number.isFinite(body.windowDays) ? body.windowDays : undefined,
      allowCustomDateReanalysis: body.allowCustomDateReanalysis === true,
    });

    const okFlag = result.httpStatus === 200 || result.httpStatus === 202;
    return NextResponse.json(
      {
        ok: okFlag,
        code: result.observation.failureCode || (okFlag ? 'OK' : 'MONITORING_CHECK_FAILED'),
        error: result.validationError || (!okFlag ? result.observation.errorDetail : undefined),
        remediation: result.observation.errorRemediation || undefined,
        observation: result.observation,
        job: result.job,
        deduplicatedJob: result.deduplicatedJob,
        storage: await getLandWatchStorageStatus(),
      },
      { status: result.httpStatus },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to start satellite observation check.';
    return NextResponse.json(
      {
        ok: false,
        code: 'BACKEND_UNAVAILABLE',
        error: msg,
        remediation: 'Verify backend service connectivity and retry.',
      },
      { status: 503 },
    );
  }
}
