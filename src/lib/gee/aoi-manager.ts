import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { canAccessOwnedResource, type GeeAuthenticatedActor } from './auth';
import { getDhubriPilotAoi, type GeeGeoJsonPolygon } from './dhubri-pilot';
import { atomicWriteFile, withFileLock } from './storage';
import { validateGeeAoi } from './validation';

export interface SharedAoi {
  aoiId: string;
  ownerId?: string;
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
    ownerId: 'system',
    name: pilot.name,
    geometry: pilot.geojson,
    crs: 'EPSG:4326',
    bbox: pilot.bbox,
    areaKm2: pilot.areaKm2,
    createdAt: now,
    updatedAt: now,
    source: pilot.source,
    provenance: 'Derived strictly from repository preset dhubri-assam (lat 26.02, lng 89.98, approximate 10km geodesic buffer)',
    description: pilot.boundaryNote,
    verified: false,
  };
}

function normalizeBuiltInDhubri(aois: SharedAoi[]): SharedAoi[] {
  const fresh = buildSeededDhubriAoi();
  let found = false;
  const normalized = aois.map((entry) => {
    if (entry.aoiId !== 'dhubri-assam') return entry;
    found = true;
    return {
      ...fresh,
      createdAt: entry.createdAt || fresh.createdAt,
    };
  });
  if (!found) {
    normalized.push(fresh);
  }
  return normalized;
}

async function readStoreUnlocked(): Promise<SharedAoi[]> {
  const storePath = AOI_STORE_PATH();
  try {
    const raw = await fs.readFile(storePath, 'utf-8');
    const parsed = JSON.parse(raw) as SharedAoi[];
    if (Array.isArray(parsed) && parsed.length > 0) {
      return normalizeBuiltInDhubri(parsed);
    }
  } catch {
    // Seed store cleanly on first access
  }
  const seeded = [buildSeededDhubriAoi()];
  await atomicWriteFile(storePath, JSON.stringify(seeded, null, 2));
  return seeded;
}

async function readStore(): Promise<SharedAoi[]> {
  return withFileLock(AOI_STORE_PATH(), readStoreUnlocked);
}

export async function listSharedAois(actor?: GeeAuthenticatedActor | null): Promise<SharedAoi[]> {
  const all = await readStore();
  if (!actor) {
    // Unauthenticated callers only receive public system presets, never private user AOIs.
    return all.filter((a) => a.aoiId === 'dhubri-assam' || a.ownerId === 'system');
  }
  return all.filter(
    (a) => a.aoiId === 'dhubri-assam' || a.ownerId === 'system' || canAccessOwnedResource(actor, a.ownerId),
  );
}

export async function getSharedAoi(aoiId: string): Promise<SharedAoi | null> {
  const all = await readStore();
  return all.find((a) => a.aoiId === aoiId) || null;
}

export async function saveSharedAoi(
  input: {
    aoiId?: string;
    name: string;
    bbox?: unknown;
    geojson?: unknown;
    source?: string;
    provenance?: string;
    description?: string;
    verified?: boolean;
  },
  actor: GeeAuthenticatedActor,
): Promise<{ ok: true; aoi: SharedAoi } | { ok: false; status: number; error: string }> {
  const cleanName = (input.name || '').trim().slice(0, 120);
  if (cleanName.length < 2) {
    return { ok: false, status: 400, error: 'AOI name must be at least 2 characters.' };
  }

  const targetId = input.aoiId?.trim() || `aoi-${crypto.randomUUID().slice(0, 8)}`;
  if (targetId === 'dhubri-assam') {
    return {
      ok: false,
      status: 403,
      error: "Built-in 'dhubri-assam' pilot preset is read-only and cannot be overwritten.",
    };
  }
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(targetId)) {
    return { ok: false, status: 400, error: 'Invalid aoiId format.' };
  }

  const check = validateGeeAoi({
    bbox: input.bbox,
    geojson: input.geojson,
    source: input.source,
  });
  if (!check.ok) {
    return { ok: false, status: 400, error: check.error };
  }

  const storePath = AOI_STORE_PATH();
  return withFileLock(storePath, async () => {
    const all = await readStoreUnlocked();
    const now = new Date().toISOString();
    const existingIdx = all.findIndex((a) => a.aoiId === targetId);

    if (existingIdx >= 0 && !canAccessOwnedResource(actor, all[existingIdx].ownerId)) {
      return { ok: false, status: 403, error: 'Forbidden: you do not own this AOI.' };
    }

    const nextAoi: SharedAoi = {
      aoiId: targetId,
      ownerId: existingIdx >= 0 ? all[existingIdx].ownerId : actor.userId,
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
      // User-submitted geometries are never self-certified as authoritative verified borders.
      verified: false,
    };

    if (existingIdx >= 0) {
      all[existingIdx] = nextAoi;
    } else {
      all.unshift(nextAoi);
    }
    await atomicWriteFile(storePath, JSON.stringify(all, null, 2));
    return { ok: true, aoi: nextAoi };
  });
}

export async function deleteSharedAoi(
  aoiId: string,
  confirm: boolean,
  actor: GeeAuthenticatedActor,
): Promise<{ ok: true; deletedId: string } | { ok: false; status: number; error: string }> {
  if (aoiId === 'dhubri-assam') {
    return { ok: false, status: 403, error: 'Built-in Dhubri pilot preset cannot be deleted.' };
  }
  if (!confirm) {
    return { ok: false, status: 400, error: 'Explicit confirmation (`confirm=true`) is required to delete an AOI.' };
  }

  const storePath = AOI_STORE_PATH();
  return withFileLock(storePath, async () => {
    const all = await readStoreUnlocked();
    const existing = all.find((a) => a.aoiId === aoiId);
    if (!existing) {
      return { ok: false, status: 404, error: `AOI '${aoiId}' not found.` };
    }
    if (!canAccessOwnedResource(actor, existing.ownerId)) {
      return { ok: false, status: 403, error: 'Forbidden: you do not own this AOI.' };
    }
    const next = all.filter((a) => a.aoiId !== aoiId);
    await atomicWriteFile(storePath, JSON.stringify(next, null, 2));
    return { ok: true, deletedId: aoiId };
  });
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
