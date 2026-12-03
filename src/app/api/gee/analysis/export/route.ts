import { NextResponse } from 'next/server';
import { createAndExecuteGeeExportJob, type GeeExportFormat } from '@/lib/gee/jobs';
import { normalizeProvider, resolveRequestAoi } from '@/lib/gee/route-helper';
import { validateDateRange, validateMaxCloudCover } from '@/lib/gee/validation';

export const maxDuration = 60;

const VALID_FORMATS = new Set<GeeExportFormat>(['geotiff', 'cog', 'geojson', 'csv']);

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const formatRaw = typeof body.format === 'string' ? body.format.toLowerCase() as GeeExportFormat : 'cog';
  if (!VALID_FORMATS.has(formatRaw)) {
    return NextResponse.json({ ok: false, error: 'Unsupported export format. Allowed: geotiff, cog, geojson, csv.' }, { status: 400 });
  }

  const providerCheck = normalizeProvider(body.provider);
  if (!providerCheck.ok) {
    return NextResponse.json({ ok: false, error: providerCheck.error }, { status: 400 });
  }

  const aoiCheck = resolveRequestAoi(body as { aoiId?: string; bbox?: unknown; geojson?: unknown; aoiSource?: string });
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

  const job = await createAndExecuteGeeExportJob({
    provider: providerCheck.value,
    format: formatRaw,
    aoi: aoiCheck.value,
    startDate: dateCheck.value.start,
    endDate: dateCheck.value.end,
    maxCloudCover: cloudCheck.value,
    csvPayload: typeof body.csvPayload === 'string' ? body.csvPayload : undefined,
    geojsonPayload: body.geojsonPayload && typeof body.geojsonPayload === 'object'
      ? (body.geojsonPayload as Record<string, unknown>)
      : undefined,
  });

  const status = job.status === 'blocked_unconfigured' ? 503 : job.status === 'failed' ? 500 : 200;
  return NextResponse.json({ ok: job.status === 'completed', job }, { status });
}
