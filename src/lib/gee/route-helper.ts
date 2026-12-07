import { NextResponse } from 'next/server';
import { authenticateGeeRequest, checkGeeRateLimit } from './auth';
import { getDhubriPilotAoi } from './dhubri-pilot';
import { runGeeWorker, httpStatusForGeeResult, type GeeAction } from './client';
import { validateDateRange, validateGeeAoi, validateMaxCloudCover } from './validation';

export interface SingleWindowBody {
  provider?: unknown;
  orbitPass?: unknown;
  aoiId?: string;
  bbox?: unknown;
  geojson?: unknown;
  aoiSource?: string;
  startDate?: unknown;
  endDate?: unknown;
  maxCloudCover?: unknown;
  limit?: unknown;
}

const VALID_PROVIDERS = new Set(['sentinel-2', 'sentinel-1', 'landsat']);

export function normalizeProvider(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  const clean = typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : 'sentinel-2';
  if (!VALID_PROVIDERS.has(clean)) {
    return { ok: false, error: `Unsupported provider '${clean}'. Allowed: sentinel-2, sentinel-1, landsat.` };
  }
  return { ok: true, value: clean };
}

export function resolveRequestAoi(body: {
  aoiId?: string;
  bbox?: unknown;
  geojson?: unknown;
  aoiSource?: string;
}) {
  if (!body.bbox && !body.geojson && body.aoiId === 'dhubri-assam') {
    const pilot = getDhubriPilotAoi();
    return validateGeeAoi({
      bbox: pilot.bbox,
      geojson: pilot.geojson,
      source: pilot.source,
    });
  }
  return validateGeeAoi({
    bbox: body.bbox,
    geojson: body.geojson,
    source: body.aoiSource,
  });
}

export async function handleSingleWindowGeeRequest(
  request: Request,
  action: Extract<GeeAction, 'search' | 'composite' | 'indices'>,
) {
  const rateLimited = checkGeeRateLimit(request, action, 20);
  if (rateLimited) return rateLimited;

  const auth = authenticateGeeRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  let body: SingleWindowBody;
  try {
    body = (await request.json()) as SingleWindowBody;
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

  const dateCheck = validateDateRange(body.startDate, body.endDate);
  if (!dateCheck.ok) {
    return NextResponse.json({ ok: false, error: dateCheck.error }, { status: 400 });
  }

  const cloudCheck = validateMaxCloudCover(body.maxCloudCover, 30);
  if (!cloudCheck.ok) {
    return NextResponse.json({ ok: false, error: cloudCheck.error }, { status: 400 });
  }

  try {
    const limit = Math.max(1, Math.min(50, Number(body.limit) || 25));
    const orbitPass = body.orbitPass === 'ASCENDING' || body.orbitPass === 'DESCENDING' ? body.orbitPass : undefined;
    const result = await runGeeWorker(action, {
      provider: providerCheck.value,
      orbitPass,
      bbox: aoiCheck.value.bbox,
      geojson: aoiCheck.value.geojson,
      aoiSource: aoiCheck.value.source,
      startDate: dateCheck.value.start,
      endDate: dateCheck.value.end,
      maxCloudCover: cloudCheck.value,
      limit,
    });

    return NextResponse.json(
      {
        ...result,
        aoi: aoiCheck.value,
      },
      { status: httpStatusForGeeResult(result) },
    );
  } catch (err: unknown) {
    console.error(`[ORBINEX][GEE:${action}] Execution error:`, err instanceof Error ? err.message : err);
    return NextResponse.json(
      { ok: false, code: 'GEE_EXECUTION_ERROR', error: 'Google Earth Engine request failed safely.' },
      { status: 500 },
    );
  }
}
