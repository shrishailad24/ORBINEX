/**
 * ORBINEX GeoGames — Pure Deterministic GIS Scoring Engine
 *
 * All game scoring runs server-side with reproducible geospatial formulas:
 * - GeoDetect: Polygon rasterization -> TP/FP/FN -> Precision, Recall, IoU, F1 vs real masks
 * - GeoGuess AI: Great-circle WGS84 Haversine distance -> proximity score
 * - Disaster Commander: Graph traversal validation + Dijkstra safe shortest path benchmark
 */

import type { DisasterScenario, RealEoChallengeScene } from './types';

export interface GeoDetectResult {
  score: number;
  maxScore: number;
  precision: number;
  recall: number;
  iou: number;
  f1: number;
  categoryMatch: boolean;
  aiAgreementIoU: number;
  playerChangedPct: number;
  referenceChangedPct: number;
  aiPredictedChangedPct: number;
  dominantCategory: string;
  explanation: string;
}

function pointInPolygon(x: number, y: number, poly: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

export function rasterizeNormalizedPolygons(
  polygons: Array<Array<[number, number]>>,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(width * height);
  const cleanPolys = polygons.filter((p) => Array.isArray(p) && p.length >= 3);
  if (cleanPolys.length === 0) return out;

  for (let r = 0; r < height; r++) {
    const py = (r + 0.5) / height;
    for (let c = 0; c < width; c++) {
      const px = (c + 0.5) / width;
      for (const poly of cleanPolys) {
        if (pointInPolygon(px, py, poly)) {
          out[r * width + c] = 1;
          break;
        }
      }
    }
  }
  return out;
}

function computeBinaryStats(pred: Uint8Array, targetBits: string) {
  let tp = 0;
  let fp = 0;
  let fn = 0;
  const n = Math.min(pred.length, targetBits.length);
  for (let i = 0; i < n; i++) {
    const p = pred[i] === 1;
    const t = targetBits[i] === '1';
    if (p && t) tp++;
    else if (p && !t) fp++;
    else if (!p && t) fn++;
  }
  const precision = tp + fp > 0 ? tp / (tp + fp) : tp === 0 && fn === 0 ? 1 : 0;
  const recall = tp + fn > 0 ? tp / (tp + fn) : tp === 0 && fp === 0 ? 1 : 0;
  const iou = tp + fp + fn > 0 ? tp / (tp + fp + fn) : 1;
  const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
  return { precision, recall, iou, f1, tp, fp, fn };
}

export function evaluateGeoDetectSubmission(params: {
  scene: RealEoChallengeScene;
  polygons: Array<Array<[number, number]>>;
  selectedCategory: string;
}): GeoDetectResult {
  const { scene, polygons, selectedCategory } = params;
  const w = scene.gridWidth;
  const h = scene.gridHeight;
  const playerMask = rasterizeNormalizedPolygons(polygons, w, h);

  let playerPx = 0;
  for (let i = 0; i < playerMask.length; i++) playerPx += playerMask[i];
  const playerChangedPct = Number(((100 * playerPx) / Math.max(1, playerMask.length)).toFixed(2));

  const refStats = computeBinaryStats(playerMask, scene.referenceChangeMaskBits);
  const aiStats = computeBinaryStats(playerMask, scene.aiChangeMaskBits);

  const normSelected = selectedCategory.trim().toLowerCase();
  const normDom = scene.dominantCategory.toLowerCase();
  const categoryMatch =
    normSelected.length >= 4 &&
    (normDom.includes(normSelected) || normSelected.split(/\s+/).some((tok) => tok.length >= 4 && normDom.includes(tok)));

  // Score out of 1000: 700 pts from spatial F1/IoU quality + 300 pts from change-driver classification
  const spatialPts = Math.round(700 * (0.65 * refStats.f1 + 0.35 * refStats.iou));
  const categoryPts = categoryMatch ? 300 : 0;
  const score = Math.max(0, Math.min(1000, spatialPts + categoryPts));

  return {
    score,
    maxScore: 1000,
    precision: Number(refStats.precision.toFixed(4)),
    recall: Number(refStats.recall.toFixed(4)),
    iou: Number(refStats.iou.toFixed(4)),
    f1: Number(refStats.f1.toFixed(4)),
    categoryMatch,
    aiAgreementIoU: Number(aiStats.iou.toFixed(4)),
    playerChangedPct,
    referenceChangedPct: scene.referenceChangedPct,
    aiPredictedChangedPct: scene.aiPredictedChangedPct,
    dominantCategory: scene.dominantCategory,
    explanation: `Measured Sentinel-2 spectral deltas (${scene.beforeDate} -> ${scene.afterDate}) flagged ${scene.referenceChangedPct}% changed area led by '${scene.dominantCategory}'. Separate GeoShiftNet_Global_SpectralFusion_v1 predictions flagged ${scene.aiPredictedChangedPct}% transitions (AI predictions are model suggestions, not ground truth).`,
  };
}

export function haversineDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371.0088;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((R * c).toFixed(2));
}

export function evaluateGeoGuessSubmission(params: {
  scene: RealEoChallengeScene;
  guessLat: number;
  guessLng: number;
  guessedCountry?: string;
}): {
  score: number;
  maxScore: number;
  distanceKm: number;
  countryMatch: boolean;
  actualLat: number;
  actualLng: number;
  actualCountry: string;
  actualCity: string;
  actualContinent: string;
  actualBiome: string;
  explanation: string;
} {
  const { scene, guessLat, guessLng, guessedCountry } = params;
  const distanceKm = haversineDistanceKm(guessLat, guessLng, scene.centerLat, scene.centerLng);
  // Up to 4500 pts by Haversine geodesic distance + 500 pts exact country recognition
  const distScore = Math.round(4500 * Math.exp(-distanceKm / 1500));
  const countryMatch = Boolean(
    guessedCountry && guessedCountry.trim().toLowerCase() === scene.country.toLowerCase(),
  );
  const score = Math.max(0, Math.min(5000, distScore + (countryMatch ? 500 : 0)));

  return {
    score,
    maxScore: 5000,
    distanceKm,
    countryMatch,
    actualLat: scene.centerLat,
    actualLng: scene.centerLng,
    actualCountry: scene.country,
    actualCity: scene.city,
    actualContinent: scene.continent,
    actualBiome: scene.biome,
    explanation: `Verified coordinates belong to ${scene.city}, ${scene.region}, ${scene.country} (${scene.continent}) — Biome: ${scene.biome}. GLO-30 Elevation: ${scene.terrainClues.elevationRangeM[0]}–${scene.terrainClues.elevationRangeM[1]} m, Mean NDVI: ${scene.terrainClues.meanNdvi}, Surface Water: ${scene.terrainClues.surfaceWaterPct}%.`,
  };
}

export interface DisasterRouteEvalResult {
  score: number;
  maxScore: number;
  validRoute: boolean;
  totalMinutes: number;
  totalDistanceKm: number;
  withinDeadline: boolean;
  rescuedClusters: string[];
  missedClusters: string[];
  hazardHits: string[];
  optimalBenchmarkMin: number;
  explanation: string;
}

function dijkstraSafeMinTime(scenario: DisasterScenario, src: string, dst: string): number {
  const dist: Record<string, number> = {};
  const unvisited = new Set<string>();
  for (const n of scenario.nodes) {
    dist[n.id] = Infinity;
    unvisited.add(n.id);
  }
  dist[src] = 0;
  while (unvisited.size > 0) {
    let cur: string | null = null;
    for (const id of unvisited) {
      if (cur === null || dist[id] < dist[cur]) cur = id;
    }
    if (cur === null || dist[cur] === Infinity) break;
    unvisited.delete(cur);
    if (cur === dst) return dist[cur];
    for (const e of scenario.edges) {
      if (e.hazardBlocked) continue;
      const nxt = e.from === cur ? e.to : e.to === cur ? e.from : null;
      if (!nxt || !unvisited.has(nxt)) continue;
      const alt = dist[cur] + e.travelMin;
      if (alt < dist[nxt]) dist[nxt] = alt;
    }
  }
  return Infinity;
}

export function evaluateDisasterCommanderRoute(params: {
  scenario: DisasterScenario;
  nodePath: string[];
}): DisasterRouteEvalResult {
  const { scenario, nodePath } = params;
  if (!Array.isArray(nodePath) || nodePath.length < 2) {
    return {
      score: 0,
      maxScore: 1000,
      validRoute: false,
      totalMinutes: 0,
      totalDistanceKm: 0,
      withinDeadline: false,
      rescuedClusters: [],
      missedClusters: [...scenario.requiredRescueNodeIds],
      hazardHits: ['Incomplete dispatch path (need start depot -> rescue cluster(s) -> hospital).'],
      optimalBenchmarkMin: scenario.timeBudgetMin,
      explanation: 'Build a valid connected rescue path before dispatching.',
    };
  }

  let totalMinutes = 0;
  let totalDistanceKm = 0;
  const hazardHits: string[] = [];
  let brokenSegment = false;

  for (let i = 0; i < nodePath.length - 1; i++) {
    const u = nodePath[i];
    const v = nodePath[i + 1];
    const edge = scenario.edges.find((e) => (e.from === u && e.to === v) || (e.from === v && e.to === u));
    if (!edge) {
      brokenSegment = true;
      hazardHits.push(`No road segment connecting '${u}' -> '${v}'.`);
    } else {
      totalMinutes += edge.travelMin;
      totalDistanceKm += edge.distanceKm;
      if (edge.hazardBlocked) {
        hazardHits.push(`${u} -> ${v}: ${edge.hazardReason || 'Simulated hazard corridor blocked'}`);
      }
    }
  }

  const startsAtDepot = nodePath[0] === scenario.startNodeId;
  const endsAtHospital = nodePath[nodePath.length - 1] === scenario.targetHospitalId;
  if (!startsAtDepot) hazardHits.push(`Route must depart from ${scenario.startNodeId}.`);
  if (!endsAtHospital) hazardHits.push(`Route must finish at hospital ${scenario.targetHospitalId}.`);

  const visited = new Set(nodePath);
  const rescuedClusters = scenario.requiredRescueNodeIds.filter((id) => visited.has(id));
  const missedClusters = scenario.requiredRescueNodeIds.filter((id) => !visited.has(id));
  const withinDeadline = totalMinutes <= scenario.timeBudgetMin;
  const validRoute = !brokenSegment && startsAtDepot && endsAtHospital && hazardHits.length === 0;

  // Approximate benchmark via shortest safe depot -> r1 -> r2 -> hospital
  const [r1, r2] = scenario.requiredRescueNodeIds;
  const optA =
    r1 && r2
      ? dijkstraSafeMinTime(scenario, scenario.startNodeId, r1) +
        dijkstraSafeMinTime(scenario, r1, r2) +
        dijkstraSafeMinTime(scenario, r2, scenario.targetHospitalId)
      : dijkstraSafeMinTime(scenario, scenario.startNodeId, scenario.targetHospitalId);
  const optB =
    r1 && r2
      ? dijkstraSafeMinTime(scenario, scenario.startNodeId, r2) +
        dijkstraSafeMinTime(scenario, r2, r1) +
        dijkstraSafeMinTime(scenario, r1, scenario.targetHospitalId)
      : optA;
  const optimalBenchmarkMin = Math.round(Math.min(optA, optB));

  let score = 0;
  if (validRoute) {
    const objectivePts = Math.round(500 * (rescuedClusters.length / Math.max(1, scenario.requiredRescueNodeIds.length)));
    const deadlinePts = withinDeadline ? 250 : Math.max(0, 250 - (totalMinutes - scenario.timeBudgetMin) * 15);
    const efficiencyRatio = optimalBenchmarkMin > 0 && Number.isFinite(optimalBenchmarkMin)
      ? Math.min(1, optimalBenchmarkMin / Math.max(1, totalMinutes))
      : 1;
    const efficiencyPts = Math.round(250 * efficiencyRatio);
    score = objectivePts + deadlinePts + efficiencyPts;
  }

  return {
    score: Math.max(0, Math.min(1000, score)),
    maxScore: 1000,
    validRoute,
    totalMinutes,
    totalDistanceKm: Number(totalDistanceKm.toFixed(1)),
    withinDeadline,
    rescuedClusters,
    missedClusters,
    hazardHits,
    optimalBenchmarkMin,
    explanation: validRoute
      ? `Safe route cleared in ${totalMinutes} min (${totalDistanceKm.toFixed(1)} km, optimal safe Dijkstra path: ${optimalBenchmarkMin} min). Rescued ${rescuedClusters.length}/${scenario.requiredRescueNodeIds.length} clusters.`
      : `Dispatch penalized: ${hazardHits.join(' | ')}`,
  };
}
