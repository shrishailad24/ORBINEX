import { NextResponse } from 'next/server';
import { enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import { DISASTER_SCENARIOS, getDailyChallengeInfo, REAL_EO_CHALLENGES } from '@/lib/geogames/catalog';
import {
  evaluateDisasterCommanderRoute,
  evaluateGeoDetectSubmission,
  evaluateGeoGuessSubmission,
} from '@/lib/geogames/engine';
import { getGeoGamesLeaderboard, recordGeoGameOutcome } from '@/lib/geogames/store';
import type { DisasterScenarioId } from '@/lib/geogames/types';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'geogames:score:post', 30);
  if (rl) return rl;

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const gameId = typeof body.gameId === 'string' ? body.gameId.trim() : '';
  const playerId = typeof body.playerId === 'string' && body.playerId.trim() ? body.playerId.trim() : 'guest_explorer';
  const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : undefined;
  const daily = getDailyChallengeInfo();

  if (gameId === 'geodetect') {
    const siteId = typeof body.siteId === 'string' ? body.siteId.trim() : '';
    const scene = REAL_EO_CHALLENGES.find((s) => s.siteId === siteId);
    if (!scene) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Unknown GeoDetect site '${siteId}'.` }, { status: 404 });
    }
    const rawPolys = Array.isArray(body.polygons) ? body.polygons : [];
    const polygons: Array<Array<[number, number]>> = rawPolys
      .filter((p) => Array.isArray(p) && p.length >= 3 && p.length <= 200)
      .slice(0, 10)
      .map((p) =>
        (p as unknown[])
          .filter((pt): pt is [number, number] => Array.isArray(pt) && pt.length >= 2 && Number.isFinite(pt[0]) && Number.isFinite(pt[1]))
          .map(([x, y]) => [Math.max(0, Math.min(1, Number(x))), Math.max(0, Math.min(1, Number(y)))]),
      );
    const selectedCategory = typeof body.selectedCategory === 'string' ? body.selectedCategory : '';
    if (polygons.length === 0) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_ANNOTATION', error: 'Draw at least one change polygon (>= 3 vertices) before submitting.' },
        { status: 400 },
      );
    }

    const result = evaluateGeoDetectSubmission({ scene, polygons, selectedCategory });
    const isDaily = siteId === daily.siteId;
    const saved = await recordGeoGameOutcome({
      playerId,
      displayName,
      gameId: 'geodetect',
      challengeId: siteId,
      score: result.score,
      maxScore: result.maxScore,
      isDailyChallenge: isDaily,
      annotationRecord: {
        siteId,
        selectedCategory,
        polygonCount: polygons.length,
        f1: result.f1,
        iou: result.iou,
      },
    });
    const leaderboard = await getGeoGamesLeaderboard(15);

    return NextResponse.json({
      ok: true,
      gameId,
      result: {
        ...result,
        refOverlayUrl: scene.refOverlayUrl,
        aiOverlayUrl: scene.aiOverlayUrl,
        worldcoverClassShares: scene.worldcoverClassShares,
        spectralBreakdownPx: scene.spectralBreakdownPx,
      },
      player: saved.player,
      xpEarned: saved.xpEarned,
      newAchievements: saved.newAchievements,
      leaderboard,
    });
  }

  if (gameId === 'geoguess') {
    const siteId = typeof body.siteId === 'string' ? body.siteId.trim() : '';
    const scene = REAL_EO_CHALLENGES.find((s) => s.siteId === siteId);
    if (!scene) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Unknown GeoGuess scene '${siteId}'.` }, { status: 404 });
    }
    const guessLat = Number(body.guessLat);
    const guessLng = Number(body.guessLng);
    if (!Number.isFinite(guessLat) || !Number.isFinite(guessLng) || guessLat < -90 || guessLat > 90 || guessLng < -180 || guessLng > 180) {
      return NextResponse.json({ ok: false, code: 'INVALID_COORDS', error: 'Click the global map or enter valid latitude/longitude coordinates.' }, { status: 400 });
    }
    const guessedCountry = typeof body.guessedCountry === 'string' ? body.guessedCountry : undefined;

    const result = evaluateGeoGuessSubmission({ scene, guessLat, guessLng, guessedCountry });
    const saved = await recordGeoGameOutcome({
      playerId,
      displayName,
      gameId: 'geoguess',
      challengeId: siteId,
      score: result.score,
      maxScore: result.maxScore,
    });
    const leaderboard = await getGeoGamesLeaderboard(15);

    return NextResponse.json({
      ok: true,
      gameId,
      result,
      player: saved.player,
      xpEarned: saved.xpEarned,
      newAchievements: saved.newAchievements,
      leaderboard,
    });
  }

  if (gameId === 'disaster_commander') {
    const scenarioId = (typeof body.scenarioId === 'string' ? body.scenarioId.trim() : '') as DisasterScenarioId;
    const scenario = DISASTER_SCENARIOS[scenarioId];
    if (!scenario) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Unknown disaster scenario '${scenarioId}'.` }, { status: 404 });
    }
    const nodePath = Array.isArray(body.nodePath)
      ? body.nodePath.filter((n): n is string => typeof n === 'string' && n.length <= 64).slice(0, 24)
      : [];

    const result = evaluateDisasterCommanderRoute({ scenario, nodePath });
    const saved = await recordGeoGameOutcome({
      playerId,
      displayName,
      gameId: 'disaster_commander',
      challengeId: scenarioId,
      score: result.score,
      maxScore: result.maxScore,
    });
    const leaderboard = await getGeoGamesLeaderboard(15);

    return NextResponse.json({
      ok: true,
      gameId,
      result,
      player: saved.player,
      xpEarned: saved.xpEarned,
      newAchievements: saved.newAchievements,
      leaderboard,
    });
  }

  return NextResponse.json(
    { ok: false, code: 'UNSUPPORTED_GAME', error: `Game '${gameId}' is not active in Phase 1-4 (only geodetect, geoguess, disaster_commander are implemented).` },
    { status: 400 },
  );
}
