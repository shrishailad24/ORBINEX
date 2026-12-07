import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import { GET as catalogGet } from '@/app/api/geogames/catalog/route';
import { GET as playerGet, POST as playerPost } from '@/app/api/geogames/player/route';
import { POST as scorePost } from '@/app/api/geogames/score/route';
import { DISASTER_SCENARIOS, REAL_EO_CHALLENGES } from './catalog';
import {
  evaluateDisasterCommanderRoute,
  evaluateGeoDetectSubmission,
  evaluateGeoGuessSubmission,
  haversineDistanceKm,
  rasterizeNormalizedPolygons,
} from './engine';
import { clearGeoGamesLocalStoreSync } from './store';

function makeJsonReq(url: string, method: string, body?: unknown): Request {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe('ORBINEX GeoGames — Real EO Assets, GIS Scoring, Simulation Routing & Leaderboard Persistence', () => {
  const tmpStore = path.join(os.tmpdir(), `orbinex_geogames_${process.pid}.json`);
  const origStoreEnv = process.env.ORBINEX_GEOGAMES_STORE_PATH;
  const origMongoUri = process.env.MONGODB_URI;

  beforeEach(() => {
    process.env.ORBINEX_GEOGAMES_STORE_PATH = tmpStore;
    delete process.env.MONGODB_URI;
    clearGeoGamesLocalStoreSync();
  });

  afterEach(() => {
    clearGeoGamesLocalStoreSync();
    if (origStoreEnv) process.env.ORBINEX_GEOGAMES_STORE_PATH = origStoreEnv;
    else delete process.env.ORBINEX_GEOGAMES_STORE_PATH;
    if (origMongoUri) process.env.MONGODB_URI = origMongoUri;
    else delete process.env.MONGODB_URI;
  });

  it('strips secret ground truth masks and GeoGuess coordinates from /api/geogames/catalog', async () => {
    const res = await catalogGet(new Request('http://localhost:3000/api/geogames/catalog'));
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.catalog).toHaveLength(7);
    expect(data.geoDetectChallenges).toHaveLength(10);
    expect(data.geoGuessChallenges).toHaveLength(10);
    expect(data.disasterScenarios).toHaveLength(3);

    expect('referenceChangeMaskBits' in data.geoDetectChallenges[0]).toBe(false);
    expect('centerLat' in data.geoGuessChallenges[0]).toBe(false);
    expect('country' in data.geoGuessChallenges[0]).toBe(false);
  });

  it('rasterizes polygons and scores GeoDetect precision/recall/IoU deterministically', () => {
    const mask = rasterizeNormalizedPolygons(
      [
        [
          [0, 0],
          [0.5, 0],
          [0.5, 0.5],
          [0, 0.5],
        ],
      ],
      10,
      10,
    );
    const covered = Array.from(mask).filter((v) => v === 1).length;
    expect(covered).toBe(25);

    const nairobi = REAL_EO_CHALLENGES.find((s) => s.siteId === 'africa_nairobi_savanna')!;
    const evalRes = evaluateGeoDetectSubmission({
      scene: nairobi,
      polygons: [
        [
          [0.1, 0.1],
          [0.8, 0.1],
          [0.8, 0.8],
          [0.1, 0.8],
        ],
      ],
      selectedCategory: 'Deforestation / Vegetation Loss',
    });
    expect(evalRes.categoryMatch).toBe(true);
    expect(evalRes.precision).toBeGreaterThanOrEqual(0);
    expect(evalRes.recall).toBeGreaterThanOrEqual(0);
    expect(evalRes.score).toBeGreaterThanOrEqual(300);
  });

  it('computes accurate Haversine distance and penalizes simulated Disaster Commander hazard crossings', async () => {
    // Bengaluru (12.9716, 77.5946) to Mumbai (19.0760, 72.8777) ~ 845 km
    const dist = haversineDistanceKm(12.9716, 77.5946, 19.076, 72.8777);
    expect(dist).toBeGreaterThan(820);
    expect(dist).toBeLessThan(875);

    const munich = REAL_EO_CHALLENGES.find((s) => s.siteId === 'europe_munich_temperate')!;
    const exactGuess = evaluateGeoGuessSubmission({
      scene: munich,
      guessLat: munich.centerLat,
      guessLng: munich.centerLng,
      guessedCountry: 'Germany',
    });
    expect(exactGuess.distanceKm).toBe(0);
    expect(exactGuess.score).toBe(5000);

    // Disaster Commander: blocked road cluster_west -> cluster_island must fail
    const dhubriSim = DISASTER_SCENARIOS.dhubri_monsoon_flood;
    const unsafe = evaluateDisasterCommanderRoute({
      scenario: dhubriSim,
      nodePath: ['depot_north', 'cluster_west', 'cluster_island', 'hosp_east'],
    });
    expect(unsafe.validRoute).toBe(false);
    expect(unsafe.score).toBe(0);
    expect(unsafe.hazardHits.length).toBeGreaterThan(0);

    // Safe bypass: depot_north -> cluster_west -> shelter_south -> cluster_island -> hosp_east (12+10+9+12 = 43 <= 48 min!)
    const safe = evaluateDisasterCommanderRoute({
      scenario: dhubriSim,
      nodePath: ['depot_north', 'cluster_west', 'shelter_south', 'cluster_island', 'hosp_east'],
    });
    expect(safe.validRoute).toBe(true);
    expect(safe.withinDeadline).toBe(true);
    expect(safe.score).toBeGreaterThanOrEqual(900);
  });

  it('persists server-scored XP, achievements, and leaderboard via /api/geogames/*', async () => {
    const profRes = await playerPost(
      makeJsonReq('http://localhost:3000/api/geogames/player', 'POST', {
        playerId: 'tester_01',
        displayName: 'GeoTester',
      }),
    );
    expect(profRes.status).toBe(200);

    // Reject missing polygon
    const badGd = await scorePost(
      makeJsonReq('http://localhost:3000/api/geogames/score', 'POST', {
        gameId: 'geodetect',
        playerId: 'tester_01',
        siteId: 'asia_bengaluru_urban',
        polygons: [],
        selectedCategory: 'Deforestation / Vegetation Loss',
      }),
    );
    expect(badGd.status).toBe(400);

    // Score GeoGuess + Disaster Commander and verify leaderboard/badges
    const munich = REAL_EO_CHALLENGES.find((s) => s.siteId === 'europe_munich_temperate')!;
    const okGuess = await scorePost(
      makeJsonReq('http://localhost:3000/api/geogames/score', 'POST', {
        gameId: 'geoguess',
        playerId: 'tester_01',
        displayName: 'GeoTester',
        siteId: munich.siteId,
        guessLat: munich.centerLat,
        guessLng: munich.centerLng,
        guessedCountry: munich.country,
      }),
    );
    expect(okGuess.status).toBe(200);
    const guessJson = await okGuess.json();
    expect(guessJson.result.score).toBe(5000);
    expect(guessJson.player.xp).toBeGreaterThan(0);
    expect(guessJson.player.achievements).toContain('Global Geolocation Navigator');
    expect(guessJson.leaderboard[0].displayName).toBe('GeoTester');

    const getPl = await playerGet(new Request('http://localhost:3000/api/geogames/player?playerId=tester_01'));
    expect(getPl.status).toBe(200);
    expect((await getPl.json()).player.gamesPlayed).toBe(1);
  });
});
