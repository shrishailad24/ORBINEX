import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { getPropertyById, recordLandWatchAudit, upsertProperty } from '@/lib/landwatch/store';
import { extractKmlTextFromKmzBuffer } from '@/lib/landwatch/documents';
import {
  parseKmlBoundaryCoordinates,
  MAX_BOUNDARY_UPLOAD_BYTES,
  validateAndComputePropertyBoundary,
  validateUploadedBoundaryFile,
} from '@/lib/landwatch/geometry';
import { evaluatePropertyObservationSuitability } from '@/lib/landwatch/suitability';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:boundary', 30);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 });
  }

  const existing = await getPropertyById(id);
  if (!existing) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
  }

  const forbidden = checkTenantOwnership(auth.actor, existing.tenantId);
  if (forbidden) return forbidden;

  const contentType = request.headers.get('content-type') || '';
  let filename: string | undefined;
  let validation;

  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData();
    const file = form.get('file');
    if (!file || !(file instanceof File)) {
      return NextResponse.json(
        { ok: false, code: 'MISSING_FILE', error: 'Multipart upload must include a "file" field containing GeoJSON.' },
        { status: 400 },
      );
    }
    if (file.size > MAX_BOUNDARY_UPLOAD_BYTES) {
      return NextResponse.json(
        { ok: false, code: 'UPLOAD_TOO_LARGE', error: `File size exceeds ${MAX_BOUNDARY_UPLOAD_BYTES} bytes.` },
        { status: 413 },
      );
    }
    filename = file.name;
    if (file.name.toLowerCase().endsWith('.kmz')) {
      const kml = extractKmlTextFromKmzBuffer(Buffer.from(await file.arrayBuffer()));
      const kmlRing = kml ? parseKmlBoundaryCoordinates(kml) : null;
      validation = kmlRing
        ? validateAndComputePropertyBoundary({ coordinates: kmlRing, crs: 'EPSG:4326' })
        : { valid: false, code: 'INVALID_AOI', errors: ['Uploaded KMZ archive did not contain a valid KML polygon.'] };
    } else {
      const rawText = await file.text();
      validation = validateUploadedBoundaryFile({
        filename: file.name,
        mimeType: file.type,
        rawText,
        byteSize: file.size,
      });
    }
  } else {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof body.rawText === 'string' && typeof body.filename === 'string') {
      filename = body.filename;
      validation = validateUploadedBoundaryFile({
        filename: body.filename,
        mimeType: typeof body.mimeType === 'string' ? body.mimeType : undefined,
        rawText: body.rawText,
        byteSize: Buffer.byteLength(body.rawText, 'utf-8'),
      });
    } else {
      validation = validateAndComputePropertyBoundary({
        geojson: body.geojson ?? body.geometry ?? (body.type ? body : undefined),
        coordinates: Array.isArray(body.coordinates) ? (body.coordinates as number[][]) : undefined,
        bbox: Array.isArray(body.bbox) ? (body.bbox as number[]) : undefined,
        crs: typeof body.crs === 'string' ? body.crs : undefined,
      });
    }
  }

  if (!validation.valid || !validation.geometry || !validation.metrics) {
    return NextResponse.json(
      { ok: false, code: validation.code || 'INVALID_AOI', errors: validation.errors },
      { status: validation.code === 'UPLOAD_TOO_LARGE' ? 413 : 400 },
    );
  }

  const baselineSuitability = evaluatePropertyObservationSuitability({
    propertyMetrics: validation.metrics,
    intendedChangeType: existing.monitoringConfig.intendedChangeType,
    sceneAvailable: true,
    sensorName: existing.monitoringConfig.preferredSensor === 'Sentinel-1' ? 'Sentinel-1 SAR' : 'Sentinel-2 L2A',
    sensorFamily: existing.monitoringConfig.preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
    gsdMeters: existing.monitoringConfig.preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
    acquisitionDate: new Date().toISOString(),
    cloudCoverPct: 0,
    aoiCoveragePct: 100,
  });

  const provenance = filename
    ? filename.toLowerCase().endsWith('.kmz')
      ? ('kmz_upload' as const)
      : filename.toLowerCase().endsWith('.kml')
        ? ('kml_upload' as const)
        : ('geojson_upload' as const)
    : ('drawn_polygon' as const);

  const updated = {
    ...existing,
    geometry: validation.geometry,
    metrics: validation.metrics,
    boundaryProvenance: provenance,
    boundaryFilename: filename || existing.boundaryFilename,
    latestSuitability: baselineSuitability.status,
    updatedAt: new Date().toISOString(),
  };

  await upsertProperty(updated);
  await recordLandWatchAudit({
    actorId: auth.actor.userId,
    actorRole: auth.actor.role,
    tenantId: auth.actor.tenantId,
    action: 'PROPERTY_BOUNDARY_UPDATED',
    resourceType: 'boundary',
    resourceId: id,
    statusCode: 200,
    metadata: {
      filename: filename || null,
      areaM2: updated.metrics.areaM2,
      areaSqFt: updated.metrics.areaSqFt,
      baselineSuitability: baselineSuitability.status,
    },
  });

  return NextResponse.json({
    ok: true,
    property: updated,
    metrics: updated.metrics,
    baselineSuitability,
  });
}
