import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { enforceResearchAuth } from '@/lib/research/route-utils';
import { listExperiments, saveExperiment, type ResearchExperimentRecord } from '@/lib/research/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'experiments:list', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const experiments = await listExperiments(auth.actor);
  return NextResponse.json({ ok: true, count: experiments.length, experiments });
}

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'experiments:create', 20, 'analyst');
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const title = typeof body.title === 'string' ? body.title.trim().slice(0, 140) : '';
  if (title.length < 3) {
    return NextResponse.json({ ok: false, error: 'Experiment title (min 3 chars) is required.' }, { status: 400 });
  }

  const seed = Math.max(0, Math.min(999999, Math.trunc(Number(body.seed) || 42)));
  const epochs = Math.max(2, Math.min(20, Math.trunc(Number(body.epochs) || 6)));
  const now = new Date().toISOString();

  const rec: ResearchExperimentRecord = {
    experimentId: `exp-${crypto.randomUUID().slice(0, 10)}`,
    ownerId: auth.actor.userId,
    title,
    hypothesis:
      typeof body.hypothesis === 'string' && body.hypothesis.trim()
        ? body.hypothesis.trim().slice(0, 300)
        : 'H1-H5: Hybrid spatial-temporal CORAL adaptation + Dual-Gate abstention improves cross-region calibration.',
    datasetId: typeof body.datasetId === 'string' && body.datasetId.trim() ? body.datasetId.trim() : 'synthetic-dhubri-v1',
    modelArchitecture: typeof body.modelArchitecture === 'string' ? body.modelArchitecture : 'GeoShiftNet-CORAL-DualGate',
    status: 'queued',
    seed,
    epochs,
    results: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };

  await saveExperiment(rec);
  return NextResponse.json({ ok: true, experiment: rec }, { status: 201 });
}
