/**
 * ORBINEX LandWatch — Private Encrypted Document Vault & KMZ Boundary Parser (Server-Only)
 *
 * - Never writes customer documents into public/ or unauthenticated paths
 * - Enforces byte size (<= 5 MB), strict MIME allow-list, and filename sanitization
 * - Encrypts file payloads at rest using AES-256-GCM
 * - Never claims uploaded deeds/records are independently verified legal title
 */

import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import zlib from 'zlib';
import {
  LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER,
  type DocumentCategory,
  type LandWatchDocument,
} from './types';

export const MAX_DOCUMENT_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MB

export const ALLOWED_DOCUMENT_MIME_TYPES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'application/json',
  'application/geo+json',
]);

export const VALID_DOCUMENT_CATEGORIES = new Set<DocumentCategory>([
  'ownership_document',
  'survey_sketch',
  'land_record',
  'registration_document',
  'ground_photo',
  'other_evidence',
]);

function getVaultDir(): string {
  const configured = process.env.ORBINEX_LANDWATCH_DOC_DIR?.trim();
  return configured
    ? path.resolve(configured)
    : path.resolve(process.cwd(), '.cache', 'orbinex-data', 'landwatch-private-vault');
}

function resolveVaultEncryptionKey(): { key: Buffer; encryptedAtRest: boolean } {
  const secret = (process.env.ORBINEX_DOC_SECRET || process.env.ORBINEX_AUTH_SECRET || '').trim();
  if (secret.length >= 16) {
    return {
      key: crypto.createHash('sha256').update(`orbinex-lw-vault-v1:${secret}`).digest(),
      encryptedAtRest: true,
    };
  }
  if (process.env.NODE_ENV !== 'production') {
    const devKeyPath = path.join(getVaultDir(), '.dev-vault-key');
    fs.mkdirSync(path.dirname(devKeyPath), { recursive: true });
    let rawHex = '';
    if (fs.existsSync(devKeyPath)) {
      rawHex = fs.readFileSync(devKeyPath, 'utf-8').trim();
    }
    if (rawHex.length < 32) {
      rawHex = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(devKeyPath, rawHex, 'utf-8');
    }
    return {
      key: crypto.createHash('sha256').update(rawHex).digest(),
      encryptedAtRest: true,
    };
  }
  throw new Error('ORBINEX_DOC_SECRET or ORBINEX_AUTH_SECRET is required in production to encrypt documents at rest.');
}

export function sanitizeDocumentFilename(rawName: string): string {
  const base = path.basename(rawName || 'document.bin').replace(/[^a-zA-Z0-9._-]/g, '_');
  return base.slice(0, 120) || 'document.bin';
}

export async function storeEncryptedDocumentFile(params: {
  propertyId: string;
  tenantId: string;
  ownerId: string;
  category: DocumentCategory;
  filename: string;
  mimeType: string;
  buffer: Buffer;
  alertId?: string | null;
  notes?: string | null;
}): Promise<LandWatchDocument> {
  if (params.buffer.byteLength === 0) {
    throw new Error('Document payload cannot be empty.');
  }
  if (params.buffer.byteLength > MAX_DOCUMENT_UPLOAD_BYTES) {
    throw new Error(`Document exceeds maximum allowed size (${MAX_DOCUMENT_UPLOAD_BYTES} bytes).`);
  }
  const cleanMime = (params.mimeType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
  if (!ALLOWED_DOCUMENT_MIME_TYPES.has(cleanMime)) {
    throw new Error(`Unsupported document MIME type "${cleanMime}". Allowed: PDF, PNG, JPEG, WEBP, TXT, JSON/GeoJSON.`);
  }
  const category: DocumentCategory = VALID_DOCUMENT_CATEGORIES.has(params.category) ? params.category : 'other_evidence';
  const documentId = `lwdoc_${crypto.randomUUID().slice(0, 12)}`;
  const cleanName = sanitizeDocumentFilename(params.filename);
  const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');

  const { key, encryptedAtRest } = resolveVaultEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(params.buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  const sealed = Buffer.concat([iv, tag, ciphertext]);

  const storageKey = `${params.tenantId}/${params.propertyId}/${documentId}_${cleanName}.enc`.replace(/\.\./g, '');
  const fullPath = path.resolve(getVaultDir(), storageKey);
  await fsp.mkdir(path.dirname(fullPath), { recursive: true });
  await fsp.writeFile(fullPath, sealed);

  return {
    documentId,
    propertyId: params.propertyId,
    alertId: params.alertId ?? null,
    tenantId: params.tenantId,
    ownerId: params.ownerId,
    category,
    filename: cleanName,
    mimeType: cleanMime,
    sizeBytes: params.buffer.byteLength,
    sha256,
    encryptedAtRest,
    storageKey,
    legalVerificationNote: LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER,
    notes: params.notes ? params.notes.trim().slice(0, 500) : null,
    uploadedAt: new Date().toISOString(),
  };
}

export async function readDecryptedDocumentFile(doc: LandWatchDocument): Promise<Buffer> {
  const vaultRoot = path.resolve(getVaultDir());
  const fullPath = path.resolve(vaultRoot, doc.storageKey);
  if (!fullPath.startsWith(vaultRoot + path.sep)) {
    throw new Error('INVALID_STORAGE_PATH');
  }
  const sealed = await fsp.readFile(fullPath);
  if (sealed.byteLength < 28) {
    throw new Error('CORRUPT_ENCRYPTED_PAYLOAD');
  }
  const { key } = resolveVaultEncryptionKey();
  const iv = sealed.subarray(0, 12);
  const tag = sealed.subarray(12, 28);
  const ciphertext = sealed.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

/**
 * Extracts the first .kml XML file from an uncompressed or Deflate PKZIP (.kmz) buffer using pure Node zlib.
 */
export function extractKmlTextFromKmzBuffer(buf: Buffer): string | null {
  let offset = 0;
  while (offset + 30 <= buf.length) {
    // Local file header signature 0x04034b50
    if (buf.readUInt32LE(offset) !== 0x04034b50) break;
    const compressionMethod = buf.readUInt16LE(offset + 8);
    const compressedSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const entryName = buf.subarray(nameStart, nameStart + nameLen).toString('utf-8').toLowerCase();
    const dataEnd = compressedSize > 0 ? dataStart + compressedSize : buf.length;
    const rawSlice = buf.subarray(dataStart, Math.min(buf.length, dataEnd));
    if (entryName.endsWith('.kml')) {
      if (compressionMethod === 0) return rawSlice.toString('utf-8');
      if (compressionMethod === 8) {
        try {
          return zlib.inflateRawSync(rawSlice).toString('utf-8');
        } catch {
          return null;
        }
      }
    }
    if (compressedSize === 0) break;
    offset = dataEnd;
  }
  return null;
}
