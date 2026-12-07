/**
 * ORBINEX — Satellite Imagery & Geospatial Intelligence Types
 * Defines data structures for STAC items, optical/SAR scenes, historical comparison pairs, and AOI filters.
 */

export type SatellitePlatform = 'Sentinel-2' | 'Sentinel-1' | 'Landsat-8' | 'Landsat-9' | 'Landsat' | 'Pléiades Neo' | 'SkySat' | 'WorldView-3' | 'NASA-GIBS' | 'Wayback' | 'High-Res';

export type ImageryModality = 'optical' | 'sar' | 'thermal' | 'composite';

export interface GeoBoundingBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

export type MapLibreQuadCoordinates = [
  [number, number], // Top-Left: [lng, lat]
  [number, number], // Top-Right: [lng, lat]
  [number, number], // Bottom-Right: [lng, lat]
  [number, number]  // Bottom-Left: [lng, lat]
];

export interface SatelliteSceneAsset {
  key: string;
  name: string;
  href: string;
  type: string;
  isCOG?: boolean;
  role: 'visual' | 'thumbnail' | 'data' | 'metadata';
}

export type SatelliteLifecycleState =
  | 'DISCOVERED'
  | 'ASSET_ACCESSIBLE'
  | 'DOWNLOADED'
  | 'PREPROCESSED'
  | 'VALIDATED'
  | 'READY_FOR_ANALYSIS';

export type SatelliteErrorCode =
  | 'NO_OBSERVATION_FOUND'
  | 'INVALID_AOI'
  | 'INVALID_DATE_RANGE'
  | 'NO_SCENES_IN_TEMPORAL_WINDOW'
  | 'AOI_NOT_COVERED'
  | 'CLOUD_THRESHOLD_EXCEEDED'
  | 'MISSING_REQUIRED_BANDS'
  | 'ASSET_NOT_ACCESSIBLE'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_AUTHENTICATION_FAILED'
  | 'PROVIDER_UNREACHABLE'
  | 'DOWNLOAD_FAILED'
  | 'RASTER_VALIDATION_FAILED'
  | 'CRS_MISMATCH'
  | 'TEMPORAL_ALIGNMENT_FAILED'
  | 'INSUFFICIENT_VALID_OVERLAP'
  | 'CHANGE_DETECTION_NOT_READY'
  | 'COMMERCIAL_CREDENTIALS_MISSING'
  | 'COMMERCIAL_QUOTE_UNAVAILABLE'
  | 'PURCHASE_NOT_AUTHORIZED'
  | 'REPORT_EVIDENCE_INCOMPLETE'
  | 'IDENTICAL_OBSERVATIONS';

export interface ProviderQueryDiagnostic {
  providerId: string;
  providerName: string;
  endpoint: string;
  collections: string[];
  status: 'ok' | 'timeout' | 'auth_failed' | 'error';
  httpStatus?: number;
  latencyMs: number;
  rawFeatureCount: number;
  usableSceneCount: number;
  errorMessage?: string;
}

export interface AoiTileCell {
  tileId: string;
  row: number;
  col: number;
  bbox: [number, number, number, number];
  center: [number, number];
  areaKm2: number;
  beforeCovered?: boolean;
  afterCovered?: boolean;
  beforeSceneId?: string;
  afterSceneId?: string;
}

export interface AoiSubdivisionSummary {
  isSubdivided: boolean;
  thresholdKm2: number;
  totalTiles: number;
  beforeCoveredTiles: number;
  afterCoveredTiles: number;
  jointCoveredTiles: number;
  beforeCoveragePct: number;
  afterCoveragePct: number;
  jointCoveragePct: number;
  incompleteCoverageNotice?: string;
  tiles: AoiTileCell[];
}

export interface SatelliteScene {
  id: string;
  platform: SatellitePlatform;
  modality: ImageryModality;
  collection: string;
  datetime: string;
  cloudCover: number | null;
  bbox: [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]
  coordinates: MapLibreQuadCoordinates;
  thumbnailUrl: string;
  visualUrl: string;
  tileUrlTemplate?: string;
  providerId?: string;
  providerName?: string;
  aoiCoveragePct?: number;
  availableBands?: string[];
  lifecycleState?: SatelliteLifecycleState;
  assetUrls?: Record<string, string>;
  processingBaseline?: string;
  processingLevel?: string;
  selectionReason?: string;
  metadata: {
    resolutionMeters: number;
    orbitDirection?: 'ascending' | 'descending';
    polarization?: string[];
    instrument?: string;
    sunElevation?: number;
    processingBaseline?: string;
    pb05OffsetApplied?: boolean;
    crs?: string;
  };
}

export interface HistoricalObservationSlot {
  targetDate: string;
  matchedScene: SatelliteScene | null;
  tileUrl?: string;
  hasValidObservation?: boolean;
  deltaDays?: number;
  isOutOfTolerance?: boolean;
  unavailabilityCode?: SatelliteErrorCode;
  unavailabilityReason?: string;
  recoveryAction?: string;
  retryable?: boolean;
  temporalWarning?: string;
  actualAcquisitionDate?: string;
  lifecycleState?: SatelliteLifecycleState;
  providerDiagnostics?: ProviderQueryDiagnostic[];
  searchWindowDays?: number;
}

export interface HistoricalComparisonPair {
  locationName: string;
  center: { lat: number; lng: number };
  zoom: number;
  before: HistoricalObservationSlot;
  after: HistoricalObservationSlot;
  temporalGapDays?: number;
  temporalAnomalyWarning?: string;
  spatialAlignmentStatus?: 'ALIGNED' | 'PARTIAL' | 'MISALIGNED' | 'UNAVAILABLE';
  aoiAreaKm2?: number;
  aoiSubdivision?: AoiSubdivisionSummary;
  searchConfig?: {
    windowDays: number;
    maxCloudCover: number;
    minCoveragePct: number;
    platform: string;
  };
  error?: {
    code: SatelliteErrorCode;
    message: string;
    recoveryAction: string;
    retryable: boolean;
  };
}

export interface STACSearchQuery {
  bbox?: [number, number, number, number];
  lat?: number;
  lng?: number;
  radiusKm?: number;
  startDate?: string;
  endDate?: string;
  targetDate?: string;
  windowDays?: number;
  platform?: SatellitePlatform | 'all';
  maxCloudCover?: number; // 0 - 100
  minCoveragePct?: number; // 0 - 100
  requiredBands?: string[];
  providerId?: string;
  limit?: number;
}
