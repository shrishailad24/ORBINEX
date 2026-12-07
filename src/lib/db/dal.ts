/**
 * ORBINEX — Shared MongoDB Data-Access Layer (User Preferences, GeoGuide Places & Pagination)
 * Uses MongoDB Atlas when reachable via resolveMongoDbWithStatus() and falls back safely
 * to isolated local JSON persistence without fabricating Atlas connectivity.
 */

import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { Db } from 'mongodb';
import { resolveMongoDbWithStatus, verifyWriteAcknowledged } from './mongo';

export interface UserPreferencesRecord {
  userId: string;
  preferredLanguage: string;
  defaultSensor: 'Sentinel-2' | 'Sentinel-1' | 'Landsat';
  units: 'metric' | 'imperial';
  emailDigestEnabled: boolean;
  theme?: 'dark' | 'system';
  updatedAt: string;
}

export interface GeoGuideSavedPlace {
  placeId: string;
  userId: string;
  name: string;
  country?: string;
  lat: number;
  lng: number;
  notes?: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedResult<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
}

interface DalLocalSnapshot {
  preferences: Record<string, UserPreferencesRecord>;
  geoguidePlaces: GeoGuideSavedPlace[];
}

const DEFAULT_DAL_PATH = path.resolve(process.cwd(), '.cache', 'orbinex-data', 'orbinex-preferences-store.json');
let injectedDalTestDb: Db | null = null;
let dalMutex: Promise<void> = Promise.resolve();

export function setDalTestDb(db: Db | null): void {
  injectedDalTestDb = db;
}

function getDalPath(): string {
  const custom = process.env.ORBINEX_PREFS_STORE_PATH?.trim();
  return custom ? path.resolve(custom) : DEFAULT_DAL_PATH;
}

async function withDalLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = dalMutex;
  let release!: () => void;
  dalMutex = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function readLocalDal(): Promise<DalLocalSnapshot> {
  try {
    const raw = await fsp.readFile(getDalPath(), 'utf-8');
    const parsed = JSON.parse(raw) as Partial<DalLocalSnapshot>;
    return {
      preferences: parsed.preferences && typeof parsed.preferences === 'object' ? parsed.preferences : {},
      geoguidePlaces: Array.isArray(parsed.geoguidePlaces) ? parsed.geoguidePlaces : [],
    };
  } catch {
    return { preferences: {}, geoguidePlaces: [] };
  }
}

async function writeLocalDal(snap: DalLocalSnapshot): Promise<void> {
  const p = getDalPath();
  await fsp.mkdir(path.dirname(p), { recursive: true });
  const tmp = `${p}.tmp_${process.pid}_${Date.now()}`;
  const payload = JSON.stringify(snap, null, 2);
  try {
    await fsp.writeFile(tmp, payload, 'utf-8');
    await fsp.rename(tmp, p);
  } catch {
    await fsp.writeFile(p, payload, 'utf-8');
    await fsp.unlink(tmp).catch(() => {});
  }
}

async function resolveDalDb(): Promise<{ db: Db | null; storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE' }> {
  if (injectedDalTestDb) return { db: injectedDalTestDb, storageMode: 'MONGODB_ATLAS' };
  const resolved = await resolveMongoDbWithStatus();
  return { db: resolved.db, storageMode: resolved.storageMode };
}

export async function getUserPreferences(userId: string): Promise<{
  preferences: UserPreferencesRecord;
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
}> {
  const cleanUser = userId.trim();
  if (!cleanUser) throw new Error('userId is required');
  const { db, storageMode } = await resolveDalDb();
  const defaults: UserPreferencesRecord = {
    userId: cleanUser,
    preferredLanguage: 'en',
    defaultSensor: 'Sentinel-2',
    units: 'metric',
    emailDigestEnabled: false,
    updatedAt: new Date().toISOString(),
  };

  if (db) {
    const found = (await db.collection('user_preferences').findOne({ userId: cleanUser })) as unknown as UserPreferencesRecord | null;
    return { preferences: found || defaults, storageMode };
  }
  const snap = await readLocalDal();
  return { preferences: snap.preferences[cleanUser] || defaults, storageMode };
}

export async function upsertUserPreferences(
  userId: string,
  patch: Partial<Omit<UserPreferencesRecord, 'userId' | 'updatedAt'>>,
): Promise<{
  preferences: UserPreferencesRecord;
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
}> {
  const cleanUser = userId.trim();
  if (!cleanUser) throw new Error('userId is required');
  const current = (await getUserPreferences(cleanUser)).preferences;
  const next: UserPreferencesRecord = {
    ...current,
    ...patch,
    userId: cleanUser,
    updatedAt: new Date().toISOString(),
  };
  const { db, storageMode } = await resolveDalDb();
  if (db) {
    verifyWriteAcknowledged(
      await db.collection('user_preferences').updateOne({ userId: cleanUser }, { $set: next }, { upsert: true }),
      'user_preferences.updateOne',
    );
    return { preferences: next, storageMode };
  }
  return withDalLock(async () => {
    const snap = await readLocalDal();
    snap.preferences[cleanUser] = next;
    await writeLocalDal(snap);
    return { preferences: next, storageMode };
  });
}

export async function saveGeoGuidePlace(params: {
  userId: string;
  name: string;
  lat: number;
  lng: number;
  country?: string;
  notes?: string;
  tags?: string[];
  placeId?: string;
}): Promise<{
  place: GeoGuideSavedPlace;
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
}> {
  const cleanUser = params.userId.trim();
  if (!cleanUser) throw new Error('userId is required');
  const now = new Date().toISOString();
  const place: GeoGuideSavedPlace = {
    placeId: params.placeId?.trim() || `ggp_${crypto.randomUUID().slice(0, 12)}`,
    userId: cleanUser,
    name: params.name.trim().slice(0, 140),
    country: params.country?.trim().slice(0, 80),
    lat: Number(params.lat),
    lng: Number(params.lng),
    notes: params.notes?.trim().slice(0, 500),
    tags: Array.isArray(params.tags) ? params.tags.slice(0, 12).map((t) => String(t).trim()) : [],
    createdAt: now,
    updatedAt: now,
  };

  const { db, storageMode } = await resolveDalDb();
  if (db) {
    verifyWriteAcknowledged(
      await db.collection('geoguide_places').updateOne(
        { placeId: place.placeId, userId: cleanUser },
        { $set: place },
        { upsert: true },
      ),
      'geoguide_places.updateOne',
    );
    return { place, storageMode };
  }
  return withDalLock(async () => {
    const snap = await readLocalDal();
    const idx = snap.geoguidePlaces.findIndex((p) => p.placeId === place.placeId && p.userId === cleanUser);
    if (idx >= 0) snap.geoguidePlaces[idx] = { ...snap.geoguidePlaces[idx], ...place, createdAt: snap.geoguidePlaces[idx].createdAt };
    else snap.geoguidePlaces.unshift(place);
    await writeLocalDal(snap);
    return { place, storageMode };
  });
}

export async function listGeoGuidePlacesPaginated(
  userId: string,
  page = 1,
  pageSize = 20,
): Promise<PaginatedResult<GeoGuideSavedPlace>> {
  const cleanUser = userId.trim();
  const safePage = Math.max(1, Math.floor(page));
  const safeSize = Math.min(100, Math.max(1, Math.floor(pageSize)));
  const skip = (safePage - 1) * safeSize;
  const { db, storageMode } = await resolveDalDb();

  if (db) {
    const col = db.collection('geoguide_places');
    const allRows = (await col.find({ userId: cleanUser }).sort({ updatedAt: -1 }).toArray()) as unknown as GeoGuideSavedPlace[];
    const total = allRows.length;
    return {
      items: allRows.slice(skip, skip + safeSize),
      page: safePage,
      pageSize: safeSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / safeSize)),
      storageMode,
    };
  }
  const snap = await readLocalDal();
  const owned = snap.geoguidePlaces
    .filter((p) => p.userId === cleanUser)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  return {
    items: owned.slice(skip, skip + safeSize),
    page: safePage,
    pageSize: safeSize,
    total: owned.length,
    totalPages: Math.max(1, Math.ceil(owned.length / safeSize)),
    storageMode,
  };
}

export function clearDalLocalStoreSync(): void {
  const p = getDalPath();
  if (fs.existsSync(p)) fs.unlinkSync(p);
}
