import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { readDecryptedDocumentFile } from '@/lib/landwatch/documents';
import { getLandWatchDocumentById, getPropertyById, recordLandWatchAudit } from '@/lib/landwatch/store';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string; docId: string }> },
) {
  const rl = enforceLandWatchRateLimit(request, 'properties:documents:download', 40);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id, docId } = await context.params;
  if (!ID_PATTERN.test(id) || !ID_PATTERN.test(docId)) {
    return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid identifier.' }, { status: 400 });
  }

  const property = await getPropertyById(id);
  if (!property) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
  }

  const forbiddenProp = checkTenantOwnership(auth.actor, property.tenantId);
  if (forbiddenProp) return forbiddenProp;

  const doc = await getLandWatchDocumentById(docId);
  if (!doc || doc.propertyId !== id) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Document '${docId}' not found.` }, { status: 404 });
  }

  const forbiddenDoc = checkTenantOwnership(auth.actor, doc.tenantId);
  if (forbiddenDoc) return forbiddenDoc;

  try {
    const plaintext = await readDecryptedDocumentFile(doc);
    await recordLandWatchAudit({
      actorId: auth.actor.userId,
      actorRole: auth.actor.role,
      tenantId: auth.actor.tenantId,
      action: 'DOCUMENT_ACCESSED',
      resourceType: 'document',
      resourceId: doc.documentId,
      statusCode: 200,
      metadata: { propertyId: id, filename: doc.filename },
    });

    return new NextResponse(new Uint8Array(plaintext), {
      status: 200,
      headers: {
        'Content-Type': doc.mimeType,
        'Content-Length': String(plaintext.byteLength),
        'Content-Disposition': `attachment; filename="${doc.filename}"`,
        'Cache-Control': 'private, no-store, max-age=0',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, code: 'DOCUMENT_READ_FAILED', error: err instanceof Error ? err.message : 'Unable to read document.' },
      { status: 500 },
    );
  }
}
