import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { checkOwnerOrForbidden, enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';
import { getDatasetById, getExperimentById } from '@/lib/research/store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = enforceResearchAuth(request, 'reports:get', 30, 'viewer');
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid report/experiment ID.' }, { status: 400 });
  }

  const exp = await getExperimentById(id);
  if (!exp) {
    return NextResponse.json({ ok: false, error: `Research experiment '${id}' not found.` }, { status: 404 });
  }
  const forbidden = checkOwnerOrForbidden(auth.actor, exp.ownerId);
  if (forbidden) return forbidden;

  const dataset = await getDatasetById(exp.datasetId).catch(() => null);
  const digest = crypto
    .createHash('sha256')
    .update(JSON.stringify({ experimentId: exp.experimentId, results: exp.results, datasetSha: dataset?.sha256 || null }))
    .digest('hex');

  return NextResponse.json({
    ok: true,
    report: {
      reportId: `rep-${exp.experimentId}`,
      experimentId: exp.experimentId,
      title: exp.title,
      hypothesis: exp.hypothesis,
      dataset: dataset
        ? {
            datasetId: dataset.datasetId,
            version: dataset.version,
            sourceType: dataset.sourceType,
            sha256: dataset.sha256,
            referenceLimitations: dataset.referenceLimitations,
          }
        : { datasetId: exp.datasetId, note: 'Unregistered synthetic/custom study dataset reference.' },
      results: exp.results,
      limitations: [
        'Metrics on synthetic_test_fixture verify architecture, calibration, and gate pipelines only.',
        'Independent real-world verification requires live GEE/STAC imagery and ground reference samples.',
      ],
      sha256Digest: digest,
      generatedAt: new Date().toISOString(),
    },
  });
}
