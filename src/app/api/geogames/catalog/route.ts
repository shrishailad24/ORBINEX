import { NextResponse } from 'next/server';
import { enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import {
  DISASTER_SCENARIOS,
  GEOGAMES_CATALOG,
  getDailyChallengeInfo,
  REAL_EO_CHALLENGES,
} from '@/lib/geogames/catalog';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'geogames:catalog', 60);
  if (rl) return rl;

  const geoDetectChallenges = REAL_EO_CHALLENGES.map((s) => ({
    siteId: s.siteId,
    title: `${s.city}, ${s.country} — ${s.biome}`,
    continent: s.continent,
    country: s.country,
    biome: s.biome,
    difficulty: s.difficulty,
    geodesicAreaKm2: s.geodesicAreaKm2,
    utmCrs: s.utmCrs,
    beforeDate: s.beforeDate,
    afterDate: s.afterDate,
    beforeImageUrl: s.beforeImageUrl,
    afterImageUrl: s.afterImageUrl,
    aiOverlayUrl: s.aiOverlayUrl,
    aiPredictedChangedPct: s.aiPredictedChangedPct,
    aiModelProvenance: s.aiModelProvenance,
    datasetSource: s.datasetSource,
    license: s.license,
    terrainClues: s.terrainClues,
  }));

  // GeoGuess deliberately strips coordinates, country, city, continent, and overlay labels until player submits!
  const geoGuessChallenges = REAL_EO_CHALLENGES.map((s, idx) => ({
    siteId: s.siteId,
    mysteryTitle: `Mystery EO Tile #${idx + 1} (${s.difficulty})`,
    difficulty: s.difficulty,
    utmZoneBand: s.utmCrs.slice(0, 7) + 'xx',
    geodesicAreaKm2: s.geodesicAreaKm2,
    afterDate: s.afterDate,
    imageUrl: s.afterImageUrl,
    terrainClues: s.terrainClues,
    datasetSource: s.datasetSource,
    license: s.license,
  }));

  return NextResponse.json({
    ok: true,
    catalog: GEOGAMES_CATALOG,
    dailyChallenge: getDailyChallengeInfo(),
    geoDetectChallenges,
    geoGuessChallenges,
    disasterScenarios: Object.values(DISASTER_SCENARIOS),
    countriesList: Array.from(new Set(REAL_EO_CHALLENGES.map((s) => s.country))).sort(),
  });
}
