/**
 * ORBINEX GeoGames — Domain Types & Modular 7-Game Registry Types
 */

export type GeoGameId =
  | 'geodetect'
  | 'geoguess'
  | 'disaster_commander'
  | 'geocity_builder'
  | 'wildfire_guardian'
  | 'terrain_explorer'
  | 'landcover_challenge';

export type GeoGameDifficulty = 'Beginner' | 'Intermediate' | 'Expert';

export type GeoGameCategory =
  | 'Change Detection'
  | 'Geolocation & Imagery'
  | 'Disaster Response'
  | 'Urban & GIS Planning'
  | 'Terrain & Hydrology'
  | 'Land Cover AI';

export interface GeoGameCatalogEntry {
  gameId: GeoGameId;
  title: string;
  subtitle: string;
  category: GeoGameCategory;
  status: 'IMPLEMENTED' | 'PLANNED';
  difficultyModes: GeoGameDifficulty[];
  datasetsUsed: string[];
  aiModelsUsed: string[];
  description: string;
}

export interface RealEoChallengeScene {
  siteId: string;
  continent: string;
  country: string;
  region: string;
  city: string;
  biome: string;
  difficulty: GeoGameDifficulty;
  centerLat: number;
  centerLng: number;
  bboxWgs84: [number, number, number, number];
  geodesicAreaKm2: number;
  utmCrs: string;
  beforeDate: string;
  afterDate: string;
  beforeImageUrl: string;
  afterImageUrl: string;
  refOverlayUrl: string;
  aiOverlayUrl: string;
  dominantCategory: string;
  referenceChangedPct: number;
  aiPredictedChangedPct: number;
  spectralBreakdownPx: Record<string, number>;
  worldcoverClassShares: Record<string, number>;
  terrainClues: {
    elevationRangeM: [number, number];
    meanSlopeDeg: number;
    meanNdvi: number;
    surfaceWaterPct: number;
  };
  datasetSource: string;
  license: string;
  aiModelProvenance: string;
  gridWidth: number;
  gridHeight: number;
  referenceChangeMaskBits: string;
  aiChangeMaskBits: string;
}

export type DisasterScenarioId = 'dhubri_monsoon_flood' | 'alpine_rockslide_cut' | 'dryland_wildfire_corridor';

export interface DisasterNode {
  id: string;
  label: string;
  kind: 'depot' | 'stranded' | 'hospital' | 'shelter' | 'junction';
  xPct: number; // 0-100 SVG coordinate
  yPct: number;
  elevM: number;
  victimsWaiting?: number;
}

export interface DisasterEdge {
  from: string;
  to: string;
  distanceKm: number;
  travelMin: number;
  hazardBlocked: boolean;
  hazardReason?: string;
}

export interface DisasterScenario {
  scenarioId: DisasterScenarioId;
  title: string;
  regionLabel: string;
  difficulty: GeoGameDifficulty;
  isSimulation: true;
  simulationNotice: string;
  historicalBasis: string;
  timeBudgetMin: number;
  supplyCapacityUnits: number;
  bgImageUrl: string;
  startNodeId: string;
  targetHospitalId: string;
  requiredRescueNodeIds: string[];
  nodes: DisasterNode[];
  edges: DisasterEdge[];
}

export interface GeoGamePlayerStats {
  playerId: string;
  displayName: string;
  xp: number;
  level: number;
  streakDays: number;
  gamesPlayed: number;
  dailyCompletedDate: string | null;
  achievements: string[];
  categoryScores: Record<GeoGameId, number>;
  recentHistory: Array<{
    sessionId: string;
    gameId: GeoGameId;
    challengeId: string;
    score: number;
    maxScore: number;
    xpEarned: number;
    playedAt: string;
  }>;
  updatedAt: string;
}

export interface LeaderboardEntry {
  playerId: string;
  displayName: string;
  xp: number;
  level: number;
  gamesPlayed: number;
  achievementsCount: number;
  updatedAt: string;
}
