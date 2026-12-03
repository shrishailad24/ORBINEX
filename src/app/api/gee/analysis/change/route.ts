import { NextResponse } from 'next/server';
import { authenticateGeeRequest, checkGeeRateLimit } from '@/lib/gee/auth';
import { httpStatusForGeeResult, runGeeWorker } from '@/lib/gee/client';
import { normalizeProvider, resolveRequestAoi } from '@/lib/gee/route-helper';
import { validateDateRange, validateMaxCloudCover } from '@/lib/gee/validation';

export const maxDuration = 60;

interface ChangeRequestBody {
  provider?: unknown;
  orbitPass?: unknown;
  aoiId?: string;
  bbox?: unknown;
  geojson?: unknown;
  aoiSource?: string;
  beforeStartDate?: unknown;
  beforeEndDate?: unknown;
  afterStartDate?: unknown;
  afterEndDate?: unknown;
  maxCloudCover?: unknown;
}

export async function POST(request: Request) {
  const rateLimited = checkGeeRateLimit(request, 'change', 15);
  if (rateLimited) return rateLimited;

  const auth = authenticateGeeRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  let body: ChangeRequestBody;
  try {
    body = (await request.json()) as ChangeRequestBody;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const providerCheck = normalizeProvider(body.provider);
  if (!providerCheck.ok) {
    return NextResponse.json({ ok: false, error: providerCheck.error }, { status: 400 });
  }

  const aoiCheck = resolveRequestAoi(body);
  if (!aoiCheck.ok) {
    return NextResponse.json({ ok: false, error: aoiCheck.error }, { status: 400 });
  }

  const beforeCheck = validateDateRange(body.beforeStartDate, body.beforeEndDate, 'before date window');
  if (!beforeCheck.ok) {
    return NextResponse.json({ ok: false, error: beforeCheck.error }, { status: 400 });
  }

  const afterCheck = validateDateRange(body.afterStartDate, body.afterEndDate, 'after date window');
  if (!afterCheck.ok) {
    return NextResponse.json({ ok: false, error: afterCheck.error }, { status: 400 });
  }

  const cloudCheck = validateMaxCloudCover(body.maxCloudCover, 30);
  if (!cloudCheck.ok) {
    return NextResponse.json({ ok: false, error: cloudCheck.error }, { status: 400 });
  }

  try {
    const orbitPass = body.orbitPass === 'ASCENDING' || body.orbitPass === 'DESCENDING' ? body.orbitPass : undefined;
    const result = await runGeeWorker('change', {
      provider: providerCheck.value,
      orbitPass,
      bbox: aoiCheck.value.bbox,
      geojson: aoiCheck.value.geojson,
      aoiSource: aoiCheck.value.source,
      beforeStartDate: beforeCheck.value.start,
      beforeEndDate: beforeCheck.value.end,
      afterStartDate: afterCheck.value.start,
      afterEndDate: afterCheck.value.end,
      maxCloudCover: cloudCheck.value,
    });

    return NextResponse.json(
      {
        ...result,
        aoi: aoiCheck.value,
      },
      { status: httpStatusForGeeResult(result) },
    );
  } catch (err: unknown) {
    console.error('[ORBINEX][GEE:change] Execution error:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, code: 'GEE_EXECUTION_ERROR', error: 'Google Earth Engine change analysis failed safely.' },
      { status: 500 },
    );
  }
}
