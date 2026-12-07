/**
 * ORBINEX GeoGames — Isolated Persistence Layer (MongoDB Atlas + Atomic Isolated Local Store)
 *
 * Strictly isolated from ORBINEX main auth (`users`) and LandWatch stores:
 * Uses `geogames_players`, `geogames_scores`, `geogames_annotations`, `geogames_leaderboards`
 * when Atlas is reachable, falling back safely to `.cache/orbinex-data/geogames-isolated-store.json`.
 */

import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { Db } from 'mongodb';
import {
  getMongoDatabaseName,
  resolveMongoDbWithStatus,
  verifyWriteAcknowledged,
} from '@/lib/db/mongo';
import type { GeoGameId, GeoGamePlayerStats, LeaderboardEntry } from './types';

interface GeoGamesStoreSnapshot {
  players: Record<string, GeoGamePlayerStats>;
  annotations: Array<Record<string, unknown>>;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), '.cache', 'orbinex-data', 'geogames-isolated-store.json');

let injectedTestDb: Db | null = null;
let storeMutex: Promise<void> = Promise.resolve();

export function setGeoGamesTestDb(db: Db | null): void {
  injectedTestDb = db;
}

function getStorePath(): string {
  const env = process.env.ORBINEX_GEOGAMES_STORE_PATH?.trim();
  return env ? path.resolve(env) : DEFAULT_STORE_PATH;
}

async function withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = storeMutex;
  let release!: () => void;
  storeMutex = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function readLocalStore(): Promise<GeoGamesStoreSnapshot> {
  const p = getStorePath();
  try {
    const raw = await fsp.readFile(p, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<GeoGamesStoreSnapshot>;
    return {
      players: parsed.players && typeof parsed.players === 'object' ? parsed.players : {},
      annotations: Array.isArray(parsed.annotations) ? parsed.annotations : [],
    };
  } catch {
    return { players: {}, annotations: [] };
  }
}

async function writeLocalStore(snap: GeoGamesStoreSnapshot): Promise<void> {
  const p = getStorePath();
  await fsp.mkdir(path.dirname(p), { recursive: true });
  const payload = JSON.stringify(snap, null, 2);
  const tmp = `${p}.tmp_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  try {
    await fsp.writeFile(tmp, payload, 'utf-8');
    await fsp.rename(tmp, p);
  } catch {
    await fsp.writeFile(p, payload, 'utf-8');
    await fsp.unlink(tmp).catch(() => {});
  }
}

async function resolveMongo(): Promise<{ db: Db | null; mode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE'; database: string }> {
  const database = getMongoDatabaseName();
  if (injectedTestDb) return { db: injectedTestDb, mode: 'MONGODB_ATLAS', database };
  const resolved = await resolveMongoDbWithStatus();
  return { db: resolved.db, mode: resolved.storageMode, database: resolved.database };
}

function defaultPlayerStats(playerId: string, displayName = 'EO Explorer'): GeoGamePlayerStats {
  return {
    playerId,
    displayName,
    xp: 0,
    level: 1,
    streakDays: 0,
    gamesPlayed: 0,
    dailyCompletedDate: null,
    achievements: [],
    categoryScores: {
      geodetect: 0,
      geoguess: 0,
      disaster_commander: 0,
      geocity_builder: 0,
      wildfire_guardian: 0,
      terrain_explorer: 0,
      landcover_challenge: 0,
    },
    recentHistory: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function getOrCreateGeoGamePlayer(playerId: string, displayName?: string): Promise<{
  player: GeoGamePlayerStats;
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
}> {
  const cleanId = playerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'guest_explorer';
  const cleanName = displayName?.trim().slice(0, 48);
  const { db, mode } = await resolveMongo();

  if (db) {
    const existing = (await db.collection('geogames_players').findOne({ playerId: cleanId })) as unknown as GeoGamePlayerStats | null;
    if (existing) {
      if (cleanName && cleanName !== existing.displayName) {
        existing.displayName = cleanName;
        existing.updatedAt = new Date().toISOString();
        await db.collection('geogames_players').updateOne({ playerId: cleanId }, { $set: { displayName: cleanName, updatedAt: existing.updatedAt } });
      }
      return { player: existing, storageMode: mode };
    }
    const created = defaultPlayerStats(cleanId, cleanName || 'EO Explorer');
    await db.collection('geogames_players').insertOne({ ...created });
    return { player: created, storageMode: mode };
  }

  return withStoreLock(async () => {
    const snap = await readLocalStore();
    let player = snap.players[cleanId];
    if (!player) {
      player = defaultPlayerStats(cleanId, cleanName || 'EO Explorer');
      snap.players[cleanId] = player;
      await writeLocalStore(snap);
    } else if (cleanName && cleanName !== player.displayName) {
      player = { ...player, displayName: cleanName, updatedAt: new Date().toISOString() };
      snap.players[cleanId] = player;
      await writeLocalStore(snap);
    }
    return { player, storageMode: mode };
  });
}

function evaluateAchievements(p: GeoGamePlayerStats, gameId: GeoGameId, score: number, maxScore: number): string[] {
  const badges = new Set(p.achievements);
  if (p.gamesPlayed >= 1) badges.add('First Observation Run');
  if (gameId === 'geodetect' && score >= 500) badges.add('Satellite Change Detective');
  if (gameId === 'geoguess' && score >= 3200) badges.add('Global Geolocation Navigator');
  if (gameId === 'disaster_commander' && score >= 700) badges.add('Crisis Response Coordinator');
  if (p.categoryScores.geodetect > 0 && p.categoryScores.geoguess > 0 && p.categoryScores.disaster_commander > 0) {
    badges.add('ORBINEX Triad Specialist');
  }
  if (score / Math.max(1, maxScore) >= 0.85) badges.add('High-Precision Analyst');
  return Array.from(badges);
}

export async function recordGeoGameOutcome(params: {
  playerId: string;
  displayName?: string;
  gameId: GeoGameId;
  challengeId: string;
  score: number;
  maxScore: number;
  isDailyChallenge?: boolean;
  annotationRecord?: Record<string, unknown>;
}): Promise<{
  player: GeoGamePlayerStats;
  xpEarned: number;
  sessionId: string;
  newAchievements: string[];
}> {
  const { playerId, displayName, gameId, challengeId, score, maxScore, isDailyChallenge, annotationRecord } = params;
  const xpBase = Math.max(25, Math.round((score / Math.max(1, maxScore)) * 200));
  const xpEarned = xpBase + (isDailyChallenge ? 150 : 0);
  const sessionId = `ggs_${crypto.randomUUID().slice(0, 10)}`;
  const nowIso = new Date().toISOString();
  const todayUtc = nowIso.slice(0, 10);

  const { db } = await resolveMongo();
  const applyUpdate = (cur: GeoGamePlayerStats) => {
    const prevAch = new Set(cur.achievements);
    const updated: GeoGamePlayerStats = {
      ...cur,
      displayName: displayName?.trim().slice(0, 48) || cur.displayName,
      xp: cur.xp + xpEarned,
      level: Math.floor((cur.xp + xpEarned) / 250) + 1,
      gamesPlayed: cur.gamesPlayed + 1,
      streakDays: cur.dailyCompletedDate === todayUtc ? Math.max(1, cur.streakDays) : cur.streakDays + (isDailyChallenge ? 1 : 0),
      dailyCompletedDate: isDailyChallenge ? todayUtc : cur.dailyCompletedDate,
      categoryScores: {
        ...cur.categoryScores,
        [gameId]: Math.max(cur.categoryScores[gameId] || 0, score),
      },
      recentHistory: [
        { sessionId, gameId, challengeId, score, maxScore, xpEarned, playedAt: nowIso },
        ...cur.recentHistory,
      ].slice(0, 20),
      updatedAt: nowIso,
    };
    updated.achievements = evaluateAchievements(updated, gameId, score, maxScore);
    const newAchievements = updated.achievements.filter((a) => !prevAch.has(a));
    return { updated, newAchievements };
  };

  if (db) {
    const { player } = await getOrCreateGeoGamePlayer(playerId, displayName);
    const { updated, newAchievements } = applyUpdate(player);
    verifyWriteAcknowledged(
      await db.collection('geogames_players').updateOne({ playerId: updated.playerId }, { $set: updated }, { upsert: true }),
      'geogames_players.updateOne',
    );
    verifyWriteAcknowledged(
      await db.collection('geogames_scores').insertOne({ sessionId, playerId: updated.playerId, gameId, challengeId, score, maxScore, xpEarned, playedAt: nowIso }),
      'geogames_scores.insertOne',
    );
    if (annotationRecord) {
      verifyWriteAcknowledged(
        await db.collection('geogames_annotations').insertOne({ sessionId, playerId: updated.playerId, ...annotationRecord, createdAt: nowIso }),
        'geogames_annotations.insertOne',
      );
    }
    return { player: updated, xpEarned, sessionId, newAchievements };
  }

  const cleanId = playerId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) || 'guest_explorer';
  return withStoreLock(async () => {
    const snap = await readLocalStore();
    const cur = snap.players[cleanId] || defaultPlayerStats(cleanId, displayName);
    const { updated, newAchievements } = applyUpdate(cur);
    snap.players[updated.playerId] = updated;
    if (annotationRecord) {
      snap.annotations.unshift({ sessionId, playerId: updated.playerId, ...annotationRecord, createdAt: nowIso });
      snap.annotations = snap.annotations.slice(0, 300);
    }
    await writeLocalStore(snap);
    return { player: updated, xpEarned, sessionId, newAchievements };
  });
}

export async function getGeoGamesLeaderboard(limit = 15): Promise<LeaderboardEntry[]> {
  const { db } = await resolveMongo();
  if (db) {
    const rows = (await db.collection('geogames_players').find({}).sort({ xp: -1 }).limit(limit).toArray()) as unknown as GeoGamePlayerStats[];
    return rows.map((p) => ({
      playerId: p.playerId,
      displayName: p.displayName,
      xp: p.xp,
      level: p.level,
      gamesPlayed: p.gamesPlayed,
      achievementsCount: p.achievements.length,
      updatedAt: p.updatedAt,
    }));
  }
  const snap = await readLocalStore();
  return Object.values(snap.players)
    .sort((a, b) => b.xp - a.xp)
    .slice(0, limit)
    .map((p) => ({
      playerId: p.playerId,
      displayName: p.displayName,
      xp: p.xp,
      level: p.level,
      gamesPlayed: p.gamesPlayed,
      achievementsCount: p.achievements.length,
      updatedAt: p.updatedAt,
    }));
}

export function clearGeoGamesLocalStoreSync(): void {
  const p = getStorePath();
  if (fs.existsSync(p)) fs.unlinkSync(p);
}
