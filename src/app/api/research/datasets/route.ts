import { NextResponse } from 'next/server';
import { UNIFIED_DATASET_REGISTRY } from '@/lib/datasets/registry';
import { listDatasets, registerDataset } from '@/lib/research/store';
import { enforceResearchAuth } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'datasets:list', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const userDatasets = await listDatasets(auth.actor);
  return NextResponse.json({
    ok: true,
    catalogCount: UNIFIED_DATASET_REGISTRY.length,
    registeredCount: userDatasets.length,
    catalogDatasets: UNIFIED_DATASET_REGISTRY.slice(0, 12).map((d) => ({
      id: d.id,
      name: d.name,
      category: d.category,
      provider: d.provider,
      nativeResolution: d.nativeResolution,
      license: d.license,
      status: d.status,
    })),
    registeredDatasets: userDatasets,
  });
}

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'datasets:register', 20, 'analyst');
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const version = typeof body.version === 'string' ? body.version.trim() : '';
  const source = typeof body.source === 'string' ? body.source.trim() : '';
  const geography = typeof body.geography === 'string' ? body.geography.trim() : 'Dhubri, Assam (Approximate Pilot)';
  const bands = Array.isArray(body.bands) ? body.bands.map(String).filter(Boolean) : ['B02', 'B03', 'B04', 'B08', 'B11', 'B12'];

  if (name.length < 2 || !/^[a-zA-Z0-9._-]{1,32}$/.test(version) || source.length < 2) {
    return NextResponse.json(
      { ok: false, error: 'Valid name, version, and source are required.' },
      { status: 400 },
    );
  }

  const rawType = typeof body.sourceType === 'string' ? body.sourceType : 'synthetic_test_fixture';
  const sourceType =
    rawType === 'real_stac' || rawType === 'real_gee' || rawType === 'synthetic_test_fixture'
      ? rawType
      : 'synthetic_test_fixture';

  const res = await registerDataset(
    {
      datasetId: typeof body.datasetId === 'string' ? body.datasetId : undefined,
      name,
      version,
      source,
      sourceType,
      geography,
      bands,
      resolutionM: Math.max(0.1, Number(body.resolutionM) || 10),
      license: typeof body.license === 'string' ? body.license : 'Copernicus Open Access',
      referenceLimitations:
        typeof body.referenceLimitations === 'string'
          ? body.referenceLimitations
          : 'Reference products (WorldCover/Dynamic World) are experimental indicators, not authoritative ground truth.',
    },
    auth.actor,
  );

  if (!res.ok) {
    return NextResponse.json({ ok: false, error: res.error }, { status: res.status });
  }
  return NextResponse.json({ ok: true, dataset: res.dataset }, { status: 201 });
}
