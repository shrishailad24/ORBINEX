import { NextResponse } from 'next/server';
import { getDatasetById } from '@/lib/research/store';
import { checkOwnerOrForbidden, enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = enforceResearchAuth(request, 'datasets:get', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid dataset ID.' }, { status: 400 });
  }

  const ds = await getDatasetById(id);
  if (!ds) {
    return NextResponse.json({ ok: false, error: `Dataset '${id}' not found.` }, { status: 404 });
  }

  const forbidden = checkOwnerOrForbidden(auth.actor, ds.ownerId);
  if (forbidden) return forbidden;

  return NextResponse.json({ ok: true, dataset: ds });
}
