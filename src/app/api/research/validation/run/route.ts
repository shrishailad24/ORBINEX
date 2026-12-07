import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { checkOwnerOrForbidden, enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';
import { getExperimentById, saveValidationRecord } from '@/lib/research/store';

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'validation:run', 15, 'analyst');
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  const expId = typeof body.experimentId === 'string' ? body.experimentId.trim() : '';
  if (!ID_PATTERN.test(expId)) {
    return NextResponse.json({ ok: false, error: 'Valid experimentId is required.' }, { status: 400 });
  }

  const exp = await getExperimentById(expId);
  if (!exp) {
    return NextResponse.json({ ok: false, error: `Experiment '${expId}' not found.` }, { status: 404 });
  }
  const forbidden = checkOwnerOrForbidden(auth.actor, exp.ownerId);
  if (forbidden) return forbidden;

  const gate = (exp.results?.validation_gate as Record<string, unknown> | undefined) || null;
  if (!gate) {
    return NextResponse.json(
      { ok: false, error: 'Experiment has no completed evaluation outputs yet; run training first.' },
      { status: 400 },
    );
  }

  const valRec = await saveValidationRecord({
    validationId: `val-${crypto.randomUUID().slice(0, 10)}`,
    ownerId: auth.actor.userId,
    experimentId: exp.experimentId,
    status: String(gate.status || 'LIVE_DATA_NOT_VERIFIED'),
    passed: Boolean(gate.passed),
    reasons: Array.isArray(gate.reasons) ? gate.reasons.map(String) : [],
    outcome: gate,
    createdAt: new Date().toISOString(),
  });

  return NextResponse.json({ ok: true, validation: valRec }, { status: 201 });
}
