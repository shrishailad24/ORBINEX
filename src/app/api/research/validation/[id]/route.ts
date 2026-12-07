import { NextResponse } from 'next/server';
import { checkOwnerOrForbidden, enforceResearchAuth, ID_PATTERN } from '@/lib/research/route-utils';
import { getValidationById } from '@/lib/research/store';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = enforceResearchAuth(request, 'validation:get', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid validation ID.' }, { status: 400 });
  }

  const val = await getValidationById(id);
  if (!val) {
    return NextResponse.json({ ok: false, error: `Validation run '${id}' not found.` }, { status: 404 });
  }
  const forbidden = checkOwnerOrForbidden(auth.actor, val.ownerId);
  if (forbidden) return forbidden;

  return NextResponse.json({ ok: true, validation: val });
}
