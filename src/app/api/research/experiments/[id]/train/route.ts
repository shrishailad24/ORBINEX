import { NextResponse } from 'next/server';
import { httpStatusForResearchResult, runResearchWorker } from '@/lib/research/client';
import { getExperimentById, saveExperiment } from '@/lib/research/store';
import { checkOwnerOrForbidden, enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';

export const maxDuration = 60;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = enforceResearchAuth(request, 'experiments:train', 5, 'analyst');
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

  if (exp.status === 'cancelled') {
    return NextResponse.json({ ok: false, error: 'Cannot train a cancelled experiment.' }, { status: 409 });
  }

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;
  exp.status = 'running';
  exp.updatedAt = new Date().toISOString();
  await saveExperiment(exp);

  const workerRes = await runResearchWorker(
    'benchmark',
    {
      seed: exp.seed,
      epochs: exp.epochs,
      include_limited_labels: Boolean(body.includeLimitedLabels),
      include_sensitivity: Boolean(body.includeSensitivity),
    },
    55_000,
  );

  if (workerRes.ok) {
    exp.status = 'completed';
    exp.results = workerRes;
    exp.error = null;
  } else {
    exp.status = 'failed';
    exp.error = String(workerRes.error || 'Research benchmark execution failed.');
  }
  exp.updatedAt = new Date().toISOString();
  await saveExperiment(exp);

  return NextResponse.json({ ok: Boolean(workerRes.ok), experiment: exp }, { status: httpStatusForResearchResult(workerRes) });
}
