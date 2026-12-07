import { NextResponse } from 'next/server';
import { POST as generateSatelliteReportPost } from '@/app/api/satellite/report/route';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { buildGlobalEvidenceAssessment } from '@/lib/landwatch/global-evidence';
import {
  getLandWatchStorageStatus,
  getPropertyById,
  listAlertsForProperty,
  listAuditLogsForTenant,
  listChangeDetectionsForProperty,
  listDocumentsForProperty,
  listObservationsForProperty,
  listVerificationEventsForProperty,
} from '@/lib/landwatch/store';
import { LANDWATCH_ALERT_LEGAL_NOTICE } from '@/lib/landwatch/types';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

async function resolveProtectedObservation(
  request: Request,
  propertyId: string,
  requestedObsId?: string | null,
): Promise<
  | { errorRes: Response }
  | {
      auth: Extract<Awaited<ReturnType<typeof authenticateLandWatchRequest>>, { ok: true }>;
      property: NonNullable<Awaited<ReturnType<typeof getPropertyById>>>;
      observation: Awaited<ReturnType<typeof listObservationsForProperty>>[number] | null;
    }
> {
  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return { errorRes: NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status }) };
  }

  if (!ID_PATTERN.test(propertyId)) {
    return { errorRes: NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 }) };
  }

  const property = await getPropertyById(propertyId);
  if (!property) {
    return { errorRes: NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${propertyId}' not found.` }, { status: 404 }) };
  }

  const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
  if (forbidden) return { errorRes: forbidden };

  const observations = await listObservationsForProperty(propertyId);
  const observation = requestedObsId
    ? observations.find((o) => o.observationId === requestedObsId) || null
    : observations[0] || null;

  if (requestedObsId && !observation) {
    return {
      errorRes: NextResponse.json(
        { ok: false, code: 'NOT_FOUND', error: `Observation '${requestedObsId}' not found for this property.` },
        { status: 404 },
      ),
    };
  }

  return { auth, property, observation };
}

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:report:get', 30);
  if (rl) return rl;

  const { id } = await context.params;
  const { searchParams } = new URL(request.url);
  const obsId = searchParams.get('observationId');
  const resolved = await resolveProtectedObservation(request, id, obsId);
  if ('errorRes' in resolved) return resolved.errorRes;

  const [storage, changeDetections, alerts, verifications, documents, auditLogs] = await Promise.all([
    getLandWatchStorageStatus(),
    listChangeDetectionsForProperty(resolved.property.propertyId, resolved.auth.actor.tenantId),
    listAlertsForProperty(resolved.property.propertyId, resolved.auth.actor.tenantId),
    listVerificationEventsForProperty(resolved.property.propertyId, resolved.auth.actor.tenantId),
    listDocumentsForProperty(resolved.property.propertyId, resolved.auth.actor.tenantId),
    listAuditLogsForTenant(resolved.auth.actor.tenantId, 40),
  ]);
  const globalEvidence = buildGlobalEvidenceAssessment(resolved.property, resolved.observation);
  const ownerStatements = verifications.filter((v) => v.attributedSource === 'OWNER_STATEMENT');
  const expertFindings = verifications.filter((v) => v.attributedSource === 'EXPERT_FINDING');

  return NextResponse.json({
    ok: true,
    generatedAt: new Date().toISOString(),
    property: resolved.property,
    observation: resolved.observation,
    globalEvidence,
    changeDetections,
    alerts,
    verifications,
    documents: documents.map((d) => ({ ...d, storageKey: '[PRIVATE_ENCRYPTED_VAULT]' })),
    reportSections: {
      observedPhysicalChange: {
        observationId: resolved.observation?.observationId || null,
        beforeDate: resolved.observation?.previousAcquisitionDate || null,
        afterDate: resolved.observation?.acquisitionDate || null,
        sensor: resolved.observation?.sensor || resolved.property.monitoringConfig.preferredSensor,
        qualityIndicators: resolved.observation?.qualityIndicators || null,
        coRegistrationStatus: resolved.observation?.coRegistrationStatus || null,
        detections: changeDetections,
      },
      aiInterpretation: {
        modelProvenance: resolved.observation?.modelProvenance || null,
        lifecycleStatus: resolved.observation?.lifecycleStatus || null,
        confidenceScoreNotAccuracy: resolved.observation?.confidence ?? null,
        uncertainty: resolved.observation?.uncertainty ?? null,
        validatedCoverage: globalEvidence.validatedCoverage,
      },
      ownerStatement: ownerStatements,
      expertVerification: expertFindings,
      legalDetermination: {
        status: 'NOT_PROVIDED_BY_ORBINEX',
        notice: LANDWATCH_ALERT_LEGAL_NOTICE,
      },
    },
    auditTimeline: auditLogs.filter((l) => l.resourceId === id || l.metadata?.propertyId === id),
    storage,
  });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:report:pdf', 15);
  if (rl) return rl;

  const { id } = await context.params;
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const obsId = typeof body.observationId === 'string' ? body.observationId : null;
  const resolved = await resolveProtectedObservation(request, id, obsId);
  if ('errorRes' in resolved) return resolved.errorRes;

  const { property, observation } = resolved;
  if (!observation) {
    return NextResponse.json(
      { ok: false, code: 'NO_OBSERVATION', error: 'Run a land monitoring check before generating a report.' },
      { status: 400 },
    );
  }

  const hasBoth = Boolean(observation.beforeImageUrl && observation.afterImageUrl && observation.sceneId && observation.beforeSceneId);
  const requestedMode = hasBoth
    ? 'FULL_INTELLIGENCE_DOSSIER'
    : observation.afterImageUrl
      ? 'SINGLE_OBSERVATION_REPORT'
      : 'AVAILABILITY_REPORT';

  const payload = {
    requestedMode,
    aoi: {
      name: property.name,
      region: 'ORBINEX LandWatch Monitored Parcel',
      lat: property.metrics.center[0],
      lng: property.metrics.center[1],
      bbox: property.metrics.bbox,
      areaKm2: property.metrics.areaKm2,
    },
    beforeObservation: {
      hasValidObservation: Boolean(observation.beforeImageUrl),
      sceneId: observation.beforeSceneId || 'UNAVAILABLE',
      targetDate: observation.previousAcquisitionDate || undefined,
      datetime: observation.previousAcquisitionDate || undefined,
      platform: observation.sensor,
      cloudCover: observation.cloudCoverPct,
      imageUrl: observation.beforeImageUrl || undefined,
    },
    afterObservation: {
      hasValidObservation: Boolean(observation.afterImageUrl),
      sceneId: observation.sceneId || 'UNAVAILABLE',
      targetDate: observation.acquisitionDate || undefined,
      datetime: observation.acquisitionDate || undefined,
      platform: observation.sensor,
      cloudCover: observation.cloudCoverPct,
      imageUrl: observation.afterImageUrl || undefined,
    },
    changeAnalysis: observation.changeSummary
      ? {
          aoi_area_km2: property.metrics.areaKm2,
          valid_overlap_pct: observation.qualityIndicators.validOverlapPct ?? observation.qualityIndicators.aoiCoveragePct,
          total_change_pct: observation.changeSummary.changedPct ?? 0,
          changed_area_km2: Number(((observation.changeSummary.changedAreaM2 ?? 0) / 1_000_000).toFixed(4)),
          metrics: {
            vegetation_loss_pct: observation.changeBreakdown?.vegetationLossPct ?? 0,
            vegetation_gain_pct: observation.changeBreakdown?.vegetationGainPct ?? 0,
            water_shift_pct: observation.changeBreakdown?.waterShiftPct ?? 0,
            builtup_disturbance_pct: observation.changeBreakdown?.builtupDisturbancePct ?? 0,
          },
          findings: observation.changeBreakdown?.findings || [observation.plainSummary || observation.lifecycleDescription],
          limitations: observation.changeBreakdown?.limitations || observation.suitabilityDetails.limitations.join(' '),
          confidence_pct: observation.qualityIndicators.heuristicInputQualityScore ?? 0,
        }
      : undefined,
  };

  return generateSatelliteReportPost(
    new Request('http://internal.orbinex.local/api/satellite/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  );
}
