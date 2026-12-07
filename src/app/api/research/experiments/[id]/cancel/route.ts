import { NextResponse } from 'next/server';
import { getExperimentById, saveExperiment } from '@/lib/research/store';
import { checkOwnerOrForbidden, enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = enforceResearchAuth(request, 'experiments:cancel', 20, 'analyst');
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid experiment ID.' }, { status: 400 });
  }

  const exp = await getExperimentById(id);
  if (!exp) {
    return NextResponse.json({ ok: false, error: `Experiment '${id}' not found.` }, { status: 404 });
  }

  const forbidden = checkOwnerOrForbidden(auth.actor, exp.ownerId);
  if (forbidden) return forbidden;

  exp.status = 'cancelled';
  exp.updatedAt = new Date().toISOString();
  await saveExperiment(exp);

  return NextResponse.json({ ok: true, experiment: exp });
}
