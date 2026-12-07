import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import {
  MAX_DOCUMENT_UPLOAD_BYTES,
  storeEncryptedDocumentFile,
  VALID_DOCUMENT_CATEGORIES,
} from '@/lib/landwatch/documents';
import {
  getLandWatchStorageStatus,
  getPropertyById,
  listDocumentsForProperty,
  recordLandWatchAudit,
  saveLandWatchDocument,
} from '@/lib/landwatch/store';
import { LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER, type DocumentCategory } from '@/lib/landwatch/types';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:documents:list', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 });
  }

  const property = await getPropertyById(id);
  if (!property) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
  }

  const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
  if (forbidden) return forbidden;

  const documents = await listDocumentsForProperty(id, auth.actor.tenantId);
  return NextResponse.json({
    ok: true,
    propertyId: id,
    documents,
    disclaimer: LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER,
    storage: await getLandWatchStorageStatus(),
  });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'properties:documents:upload', 20);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 });
  }

  const property = await getPropertyById(id);
  if (!property) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
  }

  const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
  if (forbidden) return forbidden;

  try {
    const contentType = request.headers.get('content-type') || '';
    let filename = 'document.bin';
    let mimeType = 'application/octet-stream';
    let buffer: Buffer;
    let categoryRaw = 'other_evidence';
    let alertId: string | null = null;
    let notes: string | null = null;

    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData();
      const file = form.get('file');
      if (!file || !(file instanceof File)) {
        return NextResponse.json(
          { ok: false, code: 'MISSING_FILE', error: 'Upload must include a "file" field.' },
          { status: 400 },
        );
      }
      if (file.size > MAX_DOCUMENT_UPLOAD_BYTES) {
        return NextResponse.json(
          { ok: false, code: 'UPLOAD_TOO_LARGE', error: `Document exceeds 5 MB limit (${MAX_DOCUMENT_UPLOAD_BYTES} bytes).` },
          { status: 413 },
        );
      }
      filename = file.name;
      mimeType = file.type || 'application/octet-stream';
      buffer = Buffer.from(await file.arrayBuffer());
      categoryRaw = String(form.get('category') || 'other_evidence');
      alertId = typeof form.get('alertId') === 'string' ? String(form.get('alertId')) : null;
      notes = typeof form.get('notes') === 'string' ? String(form.get('notes')) : null;
    } else {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      const contentBase64 = typeof body.contentBase64 === 'string' ? body.contentBase64 : '';
      if (!contentBase64) {
        return NextResponse.json(
          { ok: false, code: 'MISSING_FILE', error: 'Provide multipart "file" or JSON "contentBase64".' },
          { status: 400 },
        );
      }
      filename = typeof body.filename === 'string' ? body.filename : 'document.txt';
      mimeType = typeof body.mimeType === 'string' ? body.mimeType : 'text/plain';
      buffer = Buffer.from(contentBase64, 'base64');
      categoryRaw = typeof body.category === 'string' ? body.category : 'other_evidence';
      alertId = typeof body.alertId === 'string' ? body.alertId : null;
      notes = typeof body.notes === 'string' ? body.notes : null;
    }

    const category: DocumentCategory = VALID_DOCUMENT_CATEGORIES.has(categoryRaw as DocumentCategory)
      ? (categoryRaw as DocumentCategory)
      : 'other_evidence';

    const doc = await storeEncryptedDocumentFile({
      propertyId: id,
      tenantId: auth.actor.tenantId,
      ownerId: auth.actor.userId,
      category,
      filename,
      mimeType,
      buffer,
      alertId,
      notes,
    });

    await saveLandWatchDocument(doc);
    await recordLandWatchAudit({
      actorId: auth.actor.userId,
      actorRole: auth.actor.role,
      tenantId: auth.actor.tenantId,
      action: 'DOCUMENT_UPLOADED',
      resourceType: 'document',
      resourceId: doc.documentId,
      statusCode: 201,
      metadata: {
        propertyId: id,
        category: doc.category,
        sizeBytes: doc.sizeBytes,
        encryptedAtRest: doc.encryptedAtRest,
        alertId: doc.alertId,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        document: doc,
        disclaimer: LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER,
        storage: await getLandWatchStorageStatus(),
      },
      { status: 201 },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Document upload failed.';
    const status = msg.includes('exceeds') ? 413 : msg.includes('Unsupported') || msg.includes('empty') ? 400 : 500;
    return NextResponse.json({ ok: false, code: 'DOCUMENT_UPLOAD_FAILED', error: msg }, { status });
  }
}
