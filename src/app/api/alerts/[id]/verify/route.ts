import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { getAlertById, getLandWatchStorageStatus, listDocumentsForProperty } from '@/lib/landwatch/store';
import { applyAlertVerificationAction } from '@/lib/landwatch/verification';
import { LANDWATCH_ALERT_LEGAL_NOTICE } from '@/lib/landwatch/types';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

const OWNER_ALLOWED_ACTIONS = new Set([
  'RECOGNIZED_CHANGE',
  'FLAGGED_SUSPICIOUS',
  'MARKED_FALSE_ALARM',
  'EVIDENCE_UPLOADED',
  'EXPERT_REVIEW_REQUESTED',
  'EXPERT_FINDING',
  'MARKED_RESOLVED',
  'MARKED_UNRESOLVED',
] as const);

type AllowedAction = typeof OWNER_ALLOWED_ACTIONS extends Set<infer T> ? T : never;

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'alerts:verify', 30);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid alert identifier.' }, { status: 400 });
  }

  const alert = await getAlertById(id);
  if (!alert) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Alert '${id}' not found.` }, { status: 404 });
  }

  const forbidden = checkTenantOwnership(auth.actor, alert.tenantId);
  if (forbidden) return forbidden;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || '').trim() as AllowedAction;
  if (!OWNER_ALLOWED_ACTIONS.has(action)) {
    return NextResponse.json(
      { ok: false, code: 'INVALID_ACTION', error: `Unsupported verification action '${action}'.` },
      { status: 400 },
    );
  }

  const expertAllowlist = new Set(
    (process.env.ORBINEX_LANDWATCH_EXPERT_EMAILS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  );
  const isExpertAuthorized =
    auth.actor.role === 'admin' || expertAllowlist.has(auth.actor.email.trim().toLowerCase());
  if (action === 'EXPERT_FINDING' && (!isExpertAuthorized || alert.verificationStatus !== 'EXPERT_REVIEW')) {
    return NextResponse.json(
      {
        ok: false,
        code: 'FORBIDDEN_EXPERT_ACTION',
        error:
          'Only explicitly authorized admin/expert reviewers (with owner-requested EXPERT_REVIEW) may record an EXPERT_FINDING.',
      },
      { status: 403 },
    );
  }

  // Verify any referenced document IDs belong strictly to the same tenant + property
  const rawDocs = Array.isArray(body.attachmentDocumentIds)
    ? body.attachmentDocumentIds.filter((d): d is string => typeof d === 'string')
    : [];
  const ownedDocs = await listDocumentsForProperty(alert.propertyId, auth.actor.tenantId);
  const ownedSet = new Set(ownedDocs.map((d) => d.documentId));
  const verifiedDocIds = rawDocs.filter((docId) => ownedSet.has(docId));

  try {
    const res = await applyAlertVerificationAction({
      alert,
      actorId: auth.actor.userId,
      actorRole: action === 'EXPERT_FINDING' ? 'expert' : 'owner',
      action,
      note: typeof body.note === 'string' ? body.note : null,
      attachmentDocumentIds: verifiedDocIds,
      expertRoleAuthorized: isExpertAuthorized,
    });

    return NextResponse.json({
      ok: true,
      alert: res.alert,
      event: res.event,
      verificationHistory: res.history,
      legalNotice: LANDWATCH_ALERT_LEGAL_NOTICE,
      storage: await getLandWatchStorageStatus(),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, code: 'VERIFICATION_FAILED', error: err instanceof Error ? err.message : 'Verification failed.' },
      { status: 400 },
    );
  }
}
