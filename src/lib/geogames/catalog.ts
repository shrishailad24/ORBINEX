/**
 * ORBINEX GeoGames — Modular 7-Game Registry & Simulated Disaster Scenarios
 */

import rawChallenges from './real-eo-challenges.json';
import type {
  DisasterScenario,
  DisasterScenarioId,
  GeoGameCatalogEntry,
  RealEoChallengeScene,
} from './types';

export const REAL_EO_CHALLENGES: RealEoChallengeScene[] = rawChallenges as unknown as RealEoChallengeScene[];

export const GEOGAMES_CATALOG: GeoGameCatalogEntry[] = [
  {
    gameId: 'geodetect',
    title: 'GeoDetect — Satellite Change Detective',
    subtitle: 'Flagship multi-temporal EO puzzle',
    category: 'Change Detection',
    status: 'IMPLEMENTED',
    difficultyModes: ['Beginner', 'Intermediate', 'Expert'],
    datasetsUsed: ['Copernicus Sentinel-2 L2A', 'ESA WorldCover 10m'],
    aiModelsUsed: ['GeoShiftNet_Global_SpectralFusion_v1'],
    description:
      'Compare real multi-date satellite captures using the interactive swipe slider, draw change polygons around physical transitions, classify the driver, and score Precision/Recall/IoU against spectral reference masks and GeoShiftNet AI.',
  },
  {
    gameId: 'geoguess',
    title: 'GeoGuess AI — Global Location Challenge',
    subtitle: '6-continent imagery & terrain deduction',
    category: 'Geolocation & Imagery',
    status: 'IMPLEMENTED',
    difficultyModes: ['Beginner', 'Intermediate', 'Expert'],
    datasetsUsed: ['Copernicus Sentinel-2 L2A', 'Copernicus DEM GLO-30', 'ESA WorldCover'],
    aiModelsUsed: ['Terrain & Biome Indicator Extractor'],
    description:
      'Examine real Earth observation tiles, NDVI, surface water, elevation bounds, and slope geometry to pinpoint the city, country, and coordinates on an interactive world map. Scored by exact Haversine distance.',
  },
  {
    gameId: 'disaster_commander',
    title: 'Disaster Commander — Rescue Mission',
    subtitle: 'GIS network routing under hazard constraints',
    category: 'Disaster Response',
    status: 'IMPLEMENTED',
    difficultyModes: ['Beginner', 'Intermediate', 'Expert'],
    datasetsUsed: ['Copernicus GLO-30 DEM', 'Simulated Flood / Rockslide / Fire Corridors'],
    aiModelsUsed: ['Dijkstra Safe-Path GIS Optimizer'],
    description:
      'Act as Emergency Response Coordinator in clearly labeled disaster simulations informed by real basin elevation and imagery. Plan hazard-free rescue paths between depots, stranded clusters, shelters, and hospitals within mission deadlines.',
  },
  {
    gameId: 'geocity_builder',
    title: 'GeoCity Builder — Smart City Planner',
    subtitle: 'Slope, buffer & flood-constrained planning',
    category: 'Urban & GIS Planning',
    status: 'PLANNED',
    difficultyModes: ['Beginner', 'Intermediate'],
    datasetsUsed: ['OpenStreetMap', 'Copernicus DEM'],
    aiModelsUsed: ['Spatial Suitability Scorer'],
    description: 'Planned Phase 5 module: balance green space, clinic/school proximity, slope safety, and flood avoidance.',
  },
  {
    gameId: 'wildfire_guardian',
    title: 'Wildfire Guardian — Forest Protection',
    subtitle: 'Thermal hotspots & evacuation routing',
    category: 'Disaster Response',
    status: 'PLANNED',
    difficultyModes: ['Intermediate', 'Expert'],
    datasetsUsed: ['NASA FIRMS VIIRS/MODIS', 'Copernicus DEM'],
    aiModelsUsed: ['Burn & Wind Risk Model'],
    description: 'Planned Phase 6 module: track historical thermal hotspots, slope spread factors, and evacuation corridors.',
  },
  {
    gameId: 'terrain_explorer',
    title: 'Terrain Explorer — Mountain Challenge',
    subtitle: '3D slope, elevation gain & mountain passes',
    category: 'Terrain & Hydrology',
    status: 'PLANNED',
    difficultyModes: ['Beginner', 'Expert'],
    datasetsUsed: ['Copernicus DEM GLO-30', 'SRTM 30m'],
    aiModelsUsed: ['Least-Cost Path Terrain Engine'],
    description: 'Planned Phase 7 module: plot least-cost trekking lines avoiding excessive slope grades.',
  },
  {
    gameId: 'landcover_challenge',
    title: 'LandCover Challenge — AI vs Human',
    subtitle: 'Human taxonomy vs GeoShiftNet & WorldCover',
    category: 'Land Cover AI',
    status: 'PLANNED',
    difficultyModes: ['Beginner', 'Intermediate', 'Expert'],
    datasetsUsed: ['Sentinel-2 L2A', 'ESA WorldCover 10m'],
    aiModelsUsed: ['GeoShiftNet_Global_SpectralFusion_v1'],
    description: 'Planned Phase 8 module: inspect class-by-class disagreements and uncertainty hotspots.',
  },
];

export const DISASTER_SCENARIOS: Record<DisasterScenarioId, DisasterScenario> = {
  dhubri_monsoon_flood: {
    scenarioId: 'dhubri_monsoon_flood',
    title: 'Brahmaputra Floodplain Relief Run',
    regionLabel: 'Simulated Flood Scenario — Low-lying Riverine Basin (Dhubri Reference Tile)',
    difficulty: 'Beginner',
    isSimulation: true,
    simulationNotice:
      'TRAINING SIMULATION ONLY — Flooded roads and victim clusters are simulated over real Dhubri Sentinel-2 imagery and GLO-30 topography. Not a live emergency alert.',
    historicalBasis: 'Informed by Copernicus GLO-30 basin relief (24–38 m) & Sentinel-2 monsoon river width.',
    timeBudgetMin: 48,
    supplyCapacityUnits: 120,
    bgImageUrl: '/geogames/scenes/asia_dhubri_floodplain_after.png',
    startNodeId: 'depot_north',
    targetHospitalId: 'hosp_east',
    requiredRescueNodeIds: ['cluster_west', 'cluster_island'],
    nodes: [
      { id: 'depot_north', label: 'Relief Depot North', kind: 'depot', xPct: 16, yPct: 18, elevM: 35 },
      { id: 'junc_highland', label: 'Embankment Ridge', kind: 'junction', xPct: 48, yPct: 18, elevM: 37 },
      { id: 'cluster_west', label: 'Ward 4 Stranded (35)', kind: 'stranded', xPct: 22, yPct: 54, elevM: 28, victimsWaiting: 35 },
      { id: 'cluster_island', label: 'Riverbank Cluster (40)', kind: 'stranded', xPct: 54, yPct: 68, elevM: 29, victimsWaiting: 40 },
      { id: 'shelter_south', label: 'Highland Shelter', kind: 'shelter', xPct: 30, yPct: 84, elevM: 34 },
      { id: 'hosp_east', label: 'District Referral Hospital', kind: 'hospital', xPct: 84, yPct: 44, elevM: 36 },
    ],
    edges: [
      { from: 'depot_north', to: 'cluster_west', distanceKm: 5.2, travelMin: 12, hazardBlocked: false },
      { from: 'depot_north', to: 'junc_highland', distanceKm: 4.8, travelMin: 9, hazardBlocked: false },
      { from: 'cluster_west', to: 'cluster_island', distanceKm: 6.4, travelMin: 18, hazardBlocked: true, hazardReason: 'Simulated Floodwater Submersion (>1.2m)' },
      { from: 'cluster_west', to: 'junc_highland', distanceKm: 5.5, travelMin: 11, hazardBlocked: false },
      { from: 'cluster_west', to: 'shelter_south', distanceKm: 4.9, travelMin: 10, hazardBlocked: false },
      { from: 'shelter_south', to: 'cluster_island', distanceKm: 4.4, travelMin: 9, hazardBlocked: false },
      { from: 'junc_highland', to: 'cluster_island', distanceKm: 7.2, travelMin: 14, hazardBlocked: false },
      { from: 'cluster_island', to: 'hosp_east', distanceKm: 6.8, travelMin: 12, hazardBlocked: false },
      { from: 'junc_highland', to: 'hosp_east', distanceKm: 6.1, travelMin: 11, hazardBlocked: false },
      { from: 'depot_north', to: 'hosp_east', distanceKm: 13.0, travelMin: 26, hazardBlocked: true, hazardReason: 'Simulated Culvert Washout' },
    ],
  },
  alpine_rockslide_cut: {
    scenarioId: 'alpine_rockslide_cut',
    title: 'Alpine Valley Medical Evacuation',
    regionLabel: 'Simulated Landslide Scenario — Steep Mountain Valley (Bernese Oberland Reference)',
    difficulty: 'Intermediate',
    isSimulation: true,
    simulationNotice:
      'TRAINING SIMULATION ONLY — Road closures represent simulated slope failures over real Sentinel-2 & GLO-30 alpine relief.',
    historicalBasis: 'Informed by GLO-30 steep alpine grade (>25 deg) around high-relief ridges.',
    timeBudgetMin: 42,
    supplyCapacityUnits: 100,
    bgImageUrl: '/geogames/scenes/europe_alps_snow_after.png',
    startNodeId: 'heli_pad',
    targetHospitalId: 'valley_trauma',
    requiredRescueNodeIds: ['ridge_camp', 'gorge_station'],
    nodes: [
      { id: 'heli_pad', label: 'Staging Pad West', kind: 'depot', xPct: 14, yPct: 30, elevM: 1240 },
      { id: 'ridge_camp', label: 'Alpine Trail Camp (18)', kind: 'stranded', xPct: 40, yPct: 20, elevM: 1680, victimsWaiting: 18 },
      { id: 'pass_bypass', label: 'Switchback Tunnel', kind: 'junction', xPct: 68, yPct: 26, elevM: 1520 },
      { id: 'gorge_station', label: 'Gorge Rail Stop (24)', kind: 'stranded', xPct: 45, yPct: 72, elevM: 1120, victimsWaiting: 24 },
      { id: 'valley_trauma', label: 'Regional Trauma Center', kind: 'hospital', xPct: 86, yPct: 68, elevM: 980 },
    ],
    edges: [
      { from: 'heli_pad', to: 'ridge_camp', distanceKm: 4.5, travelMin: 11, hazardBlocked: false },
      { from: 'heli_pad', to: 'gorge_station', distanceKm: 6.2, travelMin: 14, hazardBlocked: false },
      { from: 'ridge_camp', to: 'gorge_station', distanceKm: 5.8, travelMin: 15, hazardBlocked: true, hazardReason: 'Simulated Rockslide Debris Zone' },
      { from: 'ridge_camp', to: 'pass_bypass', distanceKm: 4.2, travelMin: 10, hazardBlocked: false },
      { from: 'pass_bypass', to: 'gorge_station', distanceKm: 5.1, travelMin: 11, hazardBlocked: false },
      { from: 'pass_bypass', to: 'valley_trauma', distanceKm: 6.5, travelMin: 15, hazardBlocked: false },
      { from: 'gorge_station', to: 'valley_trauma', distanceKm: 5.4, travelMin: 9, hazardBlocked: false },
    ],
  },
  dryland_wildfire_corridor: {
    scenarioId: 'dryland_wildfire_corridor',
    title: 'Coastal Scrub Fire Evacuation',
    regionLabel: 'Simulated Wildfire Corridor — Mediterranean Scrubland (Perth WUI Reference)',
    difficulty: 'Expert',
    isSimulation: true,
    simulationNotice:
      'TRAINING SIMULATION ONLY — Fire fronts are simulated scenarios; check official emergency broadcasts for real incidents.',
    historicalBasis: 'Informed by Mediterranean coastal scrubland fuel structure and urban interface density.',
    timeBudgetMin: 38,
    supplyCapacityUnits: 140,
    bgImageUrl: '/geogames/scenes/australia_perth_coastal_after.png',
    startNodeId: 'fire_base',
    targetHospitalId: 'coastal_hosp',
    requiredRescueNodeIds: ['suburb_east', 'lookout_ridge'],
    nodes: [
      { id: 'fire_base', label: 'Command Post South', kind: 'depot', xPct: 18, yPct: 80, elevM: 42 },
      { id: 'highway_w', label: 'Coastal Highway Jct', kind: 'junction', xPct: 22, yPct: 34, elevM: 28 },
      { id: 'lookout_ridge', label: 'Scrub Reserve Watch (14)', kind: 'stranded', xPct: 52, yPct: 24, elevM: 112, victimsWaiting: 14 },
      { id: 'suburb_east', label: 'Foothing Estates (45)', kind: 'stranded', xPct: 78, yPct: 52, elevM: 64, victimsWaiting: 45 },
      { id: 'fire_break', label: 'Irrigated Park Buffer', kind: 'shelter', xPct: 50, yPct: 64, elevM: 48 },
      { id: 'coastal_hosp', label: 'Coastal Medical Center', kind: 'hospital', xPct: 84, yPct: 84, elevM: 24 },
    ],
    edges: [
      { from: 'fire_base', to: 'highway_w', distanceKm: 5.0, travelMin: 8, hazardBlocked: false },
      { from: 'fire_base', to: 'fire_break', distanceKm: 4.1, travelMin: 7, hazardBlocked: false },
      { from: 'highway_w', to: 'lookout_ridge', distanceKm: 4.4, travelMin: 9, hazardBlocked: false },
      { from: 'lookout_ridge', to: 'suburb_east', distanceKm: 5.3, travelMin: 12, hazardBlocked: true, hazardReason: 'Simulated Active Crown Fire Line' },
      { from: 'lookout_ridge', to: 'fire_break', distanceKm: 4.7, travelMin: 9, hazardBlocked: false },
      { from: 'fire_break', to: 'suburb_east', distanceKm: 4.2, travelMin: 8, hazardBlocked: false },
      { from: 'suburb_east', to: 'coastal_hosp', distanceKm: 3.9, travelMin: 6, hazardBlocked: false },
      { from: 'fire_break', to: 'coastal_hosp', distanceKm: 4.8, travelMin: 9, hazardBlocked: true, hazardReason: 'Simulated Dense Smoke Closure' },
    ],
  },
};

export function getDailyChallengeInfo() {
  const today = new Date().toISOString().slice(0, 10);
  const hash = Array.from(today).reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  const scene = REAL_EO_CHALLENGES[hash % REAL_EO_CHALLENGES.length];
  return {
    dateUtc: today,
    gameId: 'geodetect' as const,
    siteId: scene.siteId,
    title: `Daily GeoDetect: ${scene.biome} (${scene.continent})`,
    bonusXp: 150,
  };
}
