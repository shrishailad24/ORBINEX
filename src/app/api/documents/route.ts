import { NextResponse } from 'next/server';
import { authenticateLandWatchRequest, enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import { getLandWatchStorageStatus, listDocumentsForTenant } from '@/lib/landwatch/store';
import { LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER } from '@/lib/landwatch/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'documents:list', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const documents = await listDocumentsForTenant(auth.actor.tenantId);
  return NextResponse.json({
    ok: true,
    count: documents.length,
    documents,
    disclaimer: LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER,
    storage: await getLandWatchStorageStatus(),
  });
}
