import { NextResponse } from 'next/server';
import { getExperimentById } from '@/lib/research/store';
import { checkOwnerOrForbidden, enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = enforceResearchAuth(request, 'experiments:metrics', 60, 'viewer');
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

  return NextResponse.json({
    ok: true,
    experimentId: exp.experimentId,
    status: exp.status,
    results: exp.results,
  });
}
