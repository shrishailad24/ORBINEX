import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { validateAndComputePropertyBoundary } from '@/lib/landwatch/geometry';
import {
  getPropertyById,
  listJobsForProperty,
  listObservationsForProperty,
  recordLandWatchAudit,
  upsertProperty,
} from '@/lib/landwatch/store';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:get', 60);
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
  if (forbidden) {
    await recordLandWatchAudit({
      actorId: auth.actor.userId,
      actorRole: auth.actor.role,
      tenantId: auth.actor.tenantId,
      action: 'TENANT_ACCESS_DENIED',
      resourceType: 'property',
      resourceId: id,
      statusCode: 403,
    });
    return forbidden;
  }

  const [observations, jobs] = await Promise.all([
    listObservationsForProperty(id),
    listJobsForProperty(id),
  ]);

  return NextResponse.json({
    ok: true,
    property,
    observations,
    jobs,
  });
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:patch', 30);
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

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  let nextGeometry = existing.geometry;
  let nextMetrics = existing.metrics;
  let nextProvenance = existing.boundaryProvenance;

  if (body.geojson || body.geometry || body.coordinates || body.bbox) {
    const val = validateAndComputePropertyBoundary({
      geojson: body.geojson ?? body.geometry,
      coordinates: Array.isArray(body.coordinates) ? (body.coordinates as number[][]) : undefined,
      bbox: Array.isArray(body.bbox) ? (body.bbox as number[]) : undefined,
      crs: typeof body.crs === 'string' ? body.crs : undefined,
    });
    if (!val.valid || !val.geometry || !val.metrics) {
      return NextResponse.json(
        { ok: false, code: val.code || 'INVALID_AOI', errors: val.errors },
        { status: 400 },
      );
    }
    nextGeometry = val.geometry;
    nextMetrics = val.metrics;
    nextProvenance = body.geojson ? 'geojson_upload' : body.coordinates ? 'drawn_polygon' : 'bbox_input';
  }

  const updated = {
    ...existing,
    name: typeof body.name === 'string' && body.name.trim().length >= 2 ? body.name.trim().slice(0, 120) : existing.name,
    label: typeof body.label === 'string' ? body.label.trim().slice(0, 80) : existing.label,
    notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : existing.notes,
    geometry: nextGeometry,
    metrics: nextMetrics,
    boundaryProvenance: nextProvenance,
    archived: typeof body.archived === 'boolean' ? body.archived : existing.archived,
    archivedAt: body.archived === false ? null : existing.archivedAt,
    updatedAt: new Date().toISOString(),
  };

  await upsertProperty(updated);
  await recordLandWatchAudit({
    actorId: auth.actor.userId,
    actorRole: auth.actor.role,
    tenantId: auth.actor.tenantId,
    action: 'PROPERTY_UPDATED',
    resourceType: 'property',
    resourceId: id,
    statusCode: 200,
    metadata: { areaM2: updated.metrics.areaM2 },
  });

  return NextResponse.json({ ok: true, property: updated });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:archive', 20);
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

  // Soft archival ONLY — never delete historical observations, processing jobs, alerts, or audit trail
  const archivedProp = {
    ...existing,
    archived: true,
    archivedAt: new Date().toISOString(),
    monitoringConfig: {
      ...existing.monitoringConfig,
      enabled: false,
    },
    updatedAt: new Date().toISOString(),
  };

  await upsertProperty(archivedProp);
  await recordLandWatchAudit({
    actorId: auth.actor.userId,
    actorRole: auth.actor.role,
    tenantId: auth.actor.tenantId,
    action: 'PROPERTY_ARCHIVED',
    resourceType: 'property',
    resourceId: id,
    statusCode: 200,
    metadata: { historicalObservationsPreserved: true },
  });

  return NextResponse.json({
    ok: true,
    archived: true,
    historicalRecordsPreserved: true,
    property: archivedProp,
  });
}
