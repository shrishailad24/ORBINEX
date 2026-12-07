import { NextResponse } from 'next/server';
import { checkGeeRateLimit, requireGeeRole } from '@/lib/gee/auth';
import { createAndExecuteGeeExportJob, type GeeExportFormat } from '@/lib/gee/jobs';
import { normalizeProvider, resolveRequestAoi } from '@/lib/gee/route-helper';
import { validateDateRange, validateMaxCloudCover } from '@/lib/gee/validation';

export const maxDuration = 60;

const VALID_FORMATS = new Set<GeeExportFormat>(['geotiff', 'geojson', 'csv']);

export async function POST(request: Request) {
  const rateLimited = checkGeeRateLimit(request, 'export', 10);
  if (rateLimited) return rateLimited;

  const auth = requireGeeRole(request, 'analyst');
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const formatStr = typeof body.format === 'string' ? body.format.toLowerCase().trim() : 'geotiff';
  if (formatStr === 'cog') {
    return NextResponse.json(
      {
        ok: false,
        error:
          "Format 'cog' is unavailable because Earth Engine getDownloadURL produces standard GeoTIFFs rather than tiled Cloud-Optimized GeoTIFFs. Use 'geotiff', 'geojson', or 'csv'.",
      },
      { status: 400 },
    );
  }
  const formatRaw = formatStr as GeeExportFormat;
  if (!VALID_FORMATS.has(formatRaw)) {
    return NextResponse.json({ ok: false, error: 'Unsupported export format. Allowed: geotiff, geojson, csv.' }, { status: 400 });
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
    ownerId: auth.actor.userId,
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
