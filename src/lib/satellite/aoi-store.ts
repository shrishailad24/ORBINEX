/**
 * ORBINEX — Server-side AOI Provenance Store
 */

import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { calculateGeodesicArea } from './providers/small-area-evaluator';
import { type AoiValidationResult, type StoredAoiRecord } from './aoi';

const AOI_STORE_PATH = path.resolve(process.cwd(), '.cache', 'orbinex-data', 'satellite_aois.json');

export async function saveAoiRecord(params: {
  name: string;
  validation: AoiValidationResult;
  userId: string;
  provenance: StoredAoiRecord['provenance'];
}): Promise<StoredAoiRecord> {
  if (!params.validation.valid || !params.validation.bbox || !params.validation.normalizedGeometry || !params.validation.center) {
    throw new Error('Cannot store an invalid AOI record.');
  }

  const record: StoredAoiRecord = {
    aoiId: `aoi-${crypto.randomUUID().slice(0, 12)}`,
    name: params.name.trim() || 'Unnamed AOI',
    geometry: params.validation.normalizedGeometry,
    bbox: params.validation.bbox,
    crs: 'EPSG:4326',
    areaKm2: params.validation.areaKm2 || Number(calculateGeodesicArea(params.validation.bbox).areaKm2.toFixed(4)),
    center: params.validation.center,
    createdAt: new Date().toISOString(),
    userId: params.userId,
    provenance: params.provenance,
  };

  await fs.mkdir(path.dirname(AOI_STORE_PATH), { recursive: true });
  let existing: StoredAoiRecord[] = [];
  try {
    const raw = await fs.readFile(AOI_STORE_PATH, 'utf-8');
    existing = JSON.parse(raw);
    if (!Array.isArray(existing)) existing = [];
  } catch {
    existing = [];
  }
  existing.unshift(record);
  if (existing.length > 200) existing = existing.slice(0, 200);

  const tmp = `${AOI_STORE_PATH}.tmp_${process.pid}_${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(existing, null, 2), 'utf-8');
  await fs.rename(tmp, AOI_STORE_PATH);
  return record;
}

export async function listAoiRecords(userId?: string): Promise<StoredAoiRecord[]> {
  try {
    const raw = await fs.readFile(AOI_STORE_PATH, 'utf-8');
    const all = JSON.parse(raw) as StoredAoiRecord[];
    if (!Array.isArray(all)) return [];
    return userId ? all.filter((a) => a.userId === userId) : all;
  } catch {
    return [];
  }
}
