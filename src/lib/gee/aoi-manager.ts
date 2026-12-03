import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { getDhubriPilotAoi, type GeeGeoJsonPolygon } from './dhubri-pilot';
import { validateGeeAoi } from './validation';

export interface SharedAoi {
  aoiId: string;
  name: string;
  geometry: GeeGeoJsonPolygon;
  crs: 'EPSG:4326';
  bbox: [number, number, number, number];
  areaKm2: number;
  createdAt: string;
  updatedAt: string;
  source: string;
  provenance: string;
  description?: string;
  verified: boolean;
}

const AOI_STORE_PATH = () => path.join(process.cwd(), '.cache', 'orbinex-data', 'shared-aois.json');

function buildSeededDhubriAoi(): SharedAoi {
  const pilot = getDhubriPilotAoi(10);
  const now = new Date().toISOString();
  return {
    aoiId: pilot.id,
    name: pilot.name,
    geometry: pilot.geojson,
    crs: 'EPSG:4326',
    bbox: pilot.bbox,
    areaKm2: pilot.areaKm2,
    createdAt: now,
    updatedAt: now,
    source: pilot.source,
    provenance: 'Derived strictly from repository preset dhubri-assam (lat 26.02, lng 89.98, 10km geodesic buffer)',
    description: 'Verified ORBINEX Dhubri Riverine Border pilot AOI (Brahmaputra chars, Assam).',
    verified: true,
  };
}

async function readStore(): Promise<SharedAoi[]> {
  const storePath = AOI_STORE_PATH();
  try {
    const raw = await fs.readFile(storePath, 'utf-8');
    const parsed = JSON.parse(raw) as SharedAoi[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed;
    }
  } catch {
    // Seed store cleanly on first access
  }
  const seeded = [buildSeededDhubriAoi()];
  await writeStore(seeded);
  return seeded;
}

async function writeStore(aois: SharedAoi[]): Promise<void> {
  const storePath = AOI_STORE_PATH();
  await fs.mkdir(path.dirname(storePath), { recursive: true });
  await fs.writeFile(storePath, JSON.stringify(aois, null, 2), 'utf-8');
}

export async function listSharedAois(): Promise<SharedAoi[]> {
  return readStore();
}

export async function getSharedAoi(aoiId: string): Promise<SharedAoi | null> {
  const all = await readStore();
  return all.find((a) => a.aoiId === aoiId) || null;
}

export async function saveSharedAoi(input: {
  aoiId?: string;
  name: string;
  bbox?: unknown;
  geojson?: unknown;
  source?: string;
  provenance?: string;
  description?: string;
  verified?: boolean;
}): Promise<{ ok: true; aoi: SharedAoi } | { ok: false; error: string }> {
  const cleanName = (input.name || '').trim().slice(0, 120);
  if (cleanName.length < 2) {
    return { ok: false, error: 'AOI name must be at least 2 characters.' };
  }

  const check = validateGeeAoi({
    bbox: input.bbox,
    geojson: input.geojson,
    source: input.source,
  });
  if (!check.ok) {
    return { ok: false, error: check.error };
  }

  const all = await readStore();
  const now = new Date().toISOString();
  const targetId = input.aoiId?.trim() || `aoi-${crypto.randomUUID().slice(0, 8)}`;
  const existingIdx = all.findIndex((a) => a.aoiId === targetId);

  const nextAoi: SharedAoi = {
    aoiId: targetId,
    name: cleanName,
    geometry: check.value.geojson,
    crs: 'EPSG:4326',
    bbox: check.value.bbox,
    areaKm2: check.value.areaKm2,
    createdAt: existingIdx >= 0 ? all[existingIdx].createdAt : now,
    updatedAt: now,
    source: input.source || check.value.source,
    provenance: input.provenance || 'ORBINEX Unified Shared AOI Manager',
    description: input.description?.trim().slice(0, 300),
    verified: Boolean(input.verified),
  };

  if (existingIdx >= 0) {
    all[existingIdx] = nextAoi;
  } else {
    all.unshift(nextAoi);
  }
  await writeStore(all);
  return { ok: true, aoi: nextAoi };
}

export async function deleteSharedAoi(
  aoiId: string,
  confirm: boolean,
): Promise<{ ok: true; deletedId: string } | { ok: false; status: number; error: string }> {
  if (!confirm) {
    return { ok: false, status: 400, error: 'Explicit confirmation (`confirm=true`) is required to delete an AOI.' };
  }
  if (aoiId === 'dhubri-assam') {
    return { ok: false, status: 400, error: 'Built-in Dhubri pilot preset cannot be deleted.' };
  }
  const all = await readStore();
  const next = all.filter((a) => a.aoiId !== aoiId);
  if (next.length === all.length) {
    return { ok: false, status: 404, error: `AOI '${aoiId}' not found.` };
  }
  await writeStore(next);
  return { ok: true, deletedId: aoiId };
}

export function exportSharedAoiAsGeoJson(aoi: SharedAoi): GeoJSON.Feature<GeoJSON.Polygon> {
  return {
    type: 'Feature',
    properties: {
      aoiId: aoi.aoiId,
      name: aoi.name,
      crs: aoi.crs,
      bbox: aoi.bbox,
      areaKm2: aoi.areaKm2,
      source: aoi.source,
      provenance: aoi.provenance,
      verified: aoi.verified,
      createdAt: aoi.createdAt,
    },
    geometry: aoi.geometry,
  };
}
