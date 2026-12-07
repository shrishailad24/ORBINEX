import { NextResponse } from 'next/server';
import { enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import { getGeoGamesLeaderboard, getOrCreateGeoGamePlayer } from '@/lib/geogames/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'geogames:player:get', 60);
  if (rl) return rl;

  const { searchParams } = new URL(request.url);
  const playerId = searchParams.get('playerId') || 'guest_explorer';
  const [{ player, storageMode }, leaderboard] = await Promise.all([
    getOrCreateGeoGamePlayer(playerId),
    getGeoGamesLeaderboard(15),
  ]);

  return NextResponse.json({
    ok: true,
    player,
    leaderboard,
    storageMode,
  });
}

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'geogames:player:post', 20);
  if (rl) return rl;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const playerId = typeof body.playerId === 'string' && body.playerId.trim() ? body.playerId.trim() : 'guest_explorer';
  const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : undefined;

  const [{ player, storageMode }, leaderboard] = await Promise.all([
    getOrCreateGeoGamePlayer(playerId, displayName),
    getGeoGamesLeaderboard(15),
  ]);

  return NextResponse.json({
    ok: true,
    player,
    leaderboard,
    storageMode,
  });
}
