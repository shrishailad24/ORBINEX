import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import {
  getPropertyById,
  listFeedbackForProperty,
  listObservationsForProperty,
  recordLandWatchAudit,
  saveLandWatchFeedback,
} from '@/lib/landwatch/store';
import { type LandWatchReviewerFeedback, type ReviewerVerdict } from '@/lib/landwatch/types';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

const ALLOWED_VERDICTS = new Set<ReviewerVerdict>([
  'correct_detection',
  'false_positive',
  'missed_change',
  'wrong_category',
  'uncertain',
]);

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:feedback:get', 60);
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

  const items = await listFeedbackForProperty(id, property.tenantId);
  return NextResponse.json({ ok: true, propertyId: id, feedback: items });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:feedback:post', 20);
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

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const verdict = typeof body.verdict === 'string' ? (body.verdict.trim() as ReviewerVerdict) : ('' as ReviewerVerdict);
  if (!ALLOWED_VERDICTS.has(verdict)) {
    return NextResponse.json(
      { ok: false, code: 'INVALID_VERDICT', error: 'Valid reviewer verdict is required.' },
      { status: 400 },
    );
  }

  const observations = await listObservationsForProperty(id);
  const observationId =
    typeof body.observationId === 'string' && body.observationId.trim()
      ? body.observationId.trim()
      : observations[0]?.observationId || property.latestObservationId || 'obs_unspecified';

  const entry: LandWatchReviewerFeedback = {
    feedbackId: `fbk_${crypto.randomUUID().slice(0, 12)}`,
    propertyId: id,
    tenantId: property.tenantId,
    observationId,
    reviewerId: auth.actor.userId,
    verdict,
    correctedCategory:
      typeof body.correctedCategory === 'string' && body.correctedCategory.trim()
        ? body.correctedCategory.trim().slice(0, 80)
        : null,
    referenceEvidenceSource:
      typeof body.referenceEvidenceSource === 'string' && body.referenceEvidenceSource.trim()
        ? body.referenceEvidenceSource.trim().slice(0, 160)
        : null,
    notes:
      typeof body.notes === 'string' && body.notes.trim()
        ? body.notes.trim().slice(0, 500)
        : null,
    quarantineForTrainingReview: true,
    excludeFromHoldoutBenchmarks: true,
    createdAt: new Date().toISOString(),
  };

  await saveLandWatchFeedback(entry);
  await recordLandWatchAudit({
    actorId: auth.actor.userId,
    actorRole: auth.actor.role,
    tenantId: property.tenantId,
    action: 'landwatch.reviewer_feedback.submit',
    resourceType: 'observation',
    resourceId: observationId,
    statusCode: 201,
    metadata: { propertyId: id, verdict },
  });

  return NextResponse.json({ ok: true, feedback: entry }, { status: 201 });
}
