/**
 * ORBINEX LandWatch — Core Domain Types & Policy Constants
 * Preserves existing ORBINEX satellite & MongoDB schemas while formalizing
 * tenant-isolated property monitoring and Resolution-Aware Observability.
 */

export const LANDWATCH_BOUNDARY_DISCLAIMER =
  'Customer-drawn or uploaded boundaries define an analytical monitoring AOI only and are NOT proof of legal property ownership, title deed validity, or an official cadastral survey. ORBINEX never labels detected surface changes as illegal occupation, encroachment, or unauthorized construction.';

export const LANDWATCH_OWNERSHIP_DOCUMENT_DISCLAIMER =
  'Uploaded ownership records and survey sketches are preserved strictly as customer-supplied reference files and do NOT constitute independently verified legal ownership or cadastral title.';

export const LANDWATCH_ALERT_LEGAL_NOTICE =
  'Satellite imagery detects physical surface reflectance or radar changes only. It CANNOT verify legal ownership, identify occupants, or establish illegal occupation. Visual and ground verification is required before taking legal or administrative action.';

export type SubscriptionTier = 'basic' | 'plus';
export type MonitoringCadence = 'daily' | 'weekly' | 'on_new_pass';
export type PropertyType = 'agricultural' | 'residential_plot' | 'commercial' | 'vacant_land' | 'forest' | 'other';
export type AreaUnit = 'm2' | 'sqft' | 'acres' | 'hectares';
export type MonitoringFocusCategory =
  | 'possible_encroachment'
  | 'new_construction'
  | 'boundary_disturbance'
  | 'land_excavation'
  | 'vegetation_removal'
  | 'dumping_disturbance'
  | 'other_physical_change';
export type NotificationChannel = 'in_app' | 'push_fcm' | 'email' | 'sms' | 'whatsapp';
export type IntendedChangeType =
  | 'structural_boundary'
  | 'roof_modification'
  | 'earthwork_clearing'
  | 'vegetation_shift'
  | 'water_inundation'
  | 'general_land_cover';

export type ResolutionSuitabilityStatus =
  | 'SUITABLE'
  | 'CONDITIONALLY_SUITABLE'
  | 'UNSUITABLE_FOR_PROPERTY_ANALYSIS'
  | 'INSUFFICIENT_IMAGE_COVERAGE'
  | 'IMAGE_QUALITY_INADEQUATE'
  | 'INSUFFICIENT_TEMPORAL_COVERAGE';

export type ObservationLifecycleStatus =
  | 'NEW_IMAGE_AVAILABLE'
  | 'NO_NEW_IMAGE'
  | 'IMAGE_UNSUITABLE'
  | 'PROCESSING'
  | 'ANALYSIS_COMPLETE'
  | 'POSSIBLE_CHANGE'
  | 'INCONCLUSIVE'
  | 'PROVIDER_FAILURE';

export type CoRegistrationState = 'GOOD' | 'ACCEPTABLE' | 'POOR' | 'FAILED' | 'NOT_RUN' | 'UNAVAILABLE';

export interface GeoJsonPolygon {
  type: 'Polygon';
  coordinates: number[][][];
}

export interface PropertyGeometryMetrics {
  bbox: [number, number, number, number];
  center: [number, number]; // [lat, lng]
  areaM2: number;
  areaSqFt: number;
  areaAcres: number;
  areaKm2: number;
  perimeterM: number;
  widthMeters: number;
  heightMeters: number;
  aspectRatio: number;
  vertexCount: number;
  crs: 'EPSG:4326';
}

export interface MonitoringSubscriptionConfig {
  enabled: boolean;
  cadence: MonitoringCadence;
  preferredSensor: 'Sentinel-2' | 'Sentinel-1' | 'Commercial-VHR';
  maxCloudCoverPct: number;
  intendedChangeType: IntendedChangeType;
  alertMinConfidence: number;
  emailAlertsEnabled: boolean;
  lastCheckedAt: string | null;
}

export interface LandWatchCustomer {
  userId: string;
  tenantId: string;
  firebaseUid?: string | null;
  email: string;
  displayName: string;
  photoURL?: string | null;
  emailVerified?: boolean;
  authProvider?: 'firebase_google' | 'firebase_password' | 'legacy_local';
  role: 'landwatch_user' | 'viewer' | 'analyst' | 'admin';
  accountStatus?: 'active' | 'pending_verification' | 'disabled';
  subscriptionTier: SubscriptionTier;
  passwordHash?: string;
  passwordSalt?: string;
  preferences: {
    defaultCadence: MonitoringCadence;
    emailAlerts: boolean;
    maxCloudCoverPct: number;
    units: 'metric' | 'imperial';
  };
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt: string | null;
}

export type PublicCustomerProfile = Omit<LandWatchCustomer, 'passwordHash' | 'passwordSalt'>;

export interface PropertyLocationDetails {
  country?: string;
  state?: string;
  district?: string;
  cityVillage?: string;
  address?: string;
  surveyNumber?: string;
  declaredArea?: number | null;
  declaredAreaUnit?: AreaUnit;
}

export interface NotificationPreferences {
  consentGranted: boolean;
  consentTimestamp: string | null;
  inApp: boolean;
  pushFcm: boolean;
  fcmToken?: string | null;
  email: boolean;
  emailAddress?: string | null;
  sms: boolean;
  phoneE164?: string | null;
  whatsapp: boolean;
  whatsappE164?: string | null;
}

export interface LandWatchProperty {
  propertyId: string;
  aoiId: string;
  tenantId: string;
  ownerId: string;
  name: string;
  propertyType?: PropertyType;
  locationDetails?: PropertyLocationDetails;
  monitoringFocus?: MonitoringFocusCategory[];
  notificationPreferences?: NotificationPreferences;
  label?: string;
  notes?: string;
  geometry: GeoJsonPolygon;
  metrics: PropertyGeometryMetrics;
  boundaryProvenance: 'drawn_polygon' | 'drawn_rectangle' | 'geojson_upload' | 'kml_upload' | 'kmz_upload' | 'bbox_input';
  boundaryFilename?: string;
  ownershipDisclaimer: string;
  monitoringConfig: MonitoringSubscriptionConfig;
  baselineSceneId?: string | null;
  baselineAcquisitionDate?: string | null;
  nextScheduledCheckAt?: string | null;
  latestStatus?: ObservationLifecycleStatus;
  latestSuitability?: ResolutionSuitabilityStatus;
  latestObservationId?: string;
  latestSceneId?: string;
  latestAcquisitionAt?: string;
  archived: boolean;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SuitabilityPolicyConfig {
  minReliablePixelEquivalents: number;
  minConditionalPixelEquivalents: number;
  minReliableWidthInPixels: number;
  minConditionalWidthInPixels: number;
  minReliableCoveragePct: number;
  minConditionalCoveragePct: number;
  maxReliableCloudPct: number;
  maxConditionalCloudPct: number;
  maxCoRegistrationRmsePixels: number;
  minTemporalGapHours: number;
  maxAspectRatioBeforeWarning: number;
}

export interface SuitabilityAssessment {
  status: ResolutionSuitabilityStatus;
  canRunChangeDetection: boolean;
  canEmitAutomatedAlerts: boolean;
  reliabilityTier: 'HIGH' | 'LOW_SCREENING_ONLY' | 'NONE';
  summary: string;
  reasons: string[];
  limitations: string[];
  assumptions: string[];
  propertyMetrics: {
    areaM2: number;
    areaSqFt: number;
    areaAcres: number;
    widthMeters: number;
    heightMeters: number;
    aspectRatio: number;
  };
  imageryMetrics: {
    acquisitionDate: string | null;
    provider: string;
    sensor: string;
    sensorFamily: 'OPTICAL' | 'SAR' | 'THERMAL' | 'MULTISPECTRAL';
    gsdMeters: number;
    pixelAreaM2: number;
    pixelDimensions: [number, number] | null;
    intersectingPixels: number;
    equivalentPixelCount: number;
    estimatedUsefulPixelCoveragePct: number;
    cloudCoverPct: number | null;
    aoiCoveragePct: number;
    temporalGapHours: number | null;
  };
  policyUsed: SuitabilityPolicyConfig;
}

export interface ModelProvenanceRecord {
  modelName: string;
  modelVersion: string;
  checkpointPath: string | null;
  checkpointHash: string | null;
  sensor: string;
  inputBands: string[];
  preprocessingConfig: string;
  verificationStatus:
    | 'VALIDATED_FOR_INFERENCE'
    | 'RADIOMETRIC_ANALYZER'
    | 'CHECKPOINT_MISSING'
    | 'INCOMPATIBLE_SENSOR_BANDS';
  provenanceNote: string;
}

export interface LandWatchObservation {
  observationId: string;
  propertyId: string;
  aoiId: string;
  tenantId: string;
  ownerId: string;
  lifecycleStatus: ObservationLifecycleStatus;
  lifecycleDescription: string;
  propertyAreaM2: number;
  propertyAreaSqFt: number;
  propertyAreaAcres: number;
  acquisitionDate: string | null;
  previousAcquisitionDate: string | null;
  sceneId: string | null;
  beforeSceneId: string | null;
  provider: string;
  sensor: string;
  gsdMeters: number | null;
  pixelDimensions: [number, number] | null;
  intersectingPixels: number;
  estimatedUsefulPixelCoveragePct: number;
  cloudCoverPct: number | null;
  qualityIndicators: {
    aoiCoveragePct: number;
    boaOffsetHandled?: boolean;
    validOverlapPct?: number;
    rmsePixels?: number | null;
    heuristicInputQualityScore?: number;
    heuristicInputQualityLabel?: 'Heuristic Input Quality Score';
    resamplingHistory?: Array<{
      band: string;
      nativeGsdM: number;
      targetGsdM: number;
      wasResampled: boolean;
      resamplingMethod: string;
    }>;
  };
  imageAvailability: 'AVAILABLE' | 'NO_NEW_ACQUISITION' | 'UNAVAILABLE' | 'PROVIDER_ERROR';
  imageSuitability: ResolutionSuitabilityStatus;
  suitabilityDetails: SuitabilityAssessment;
  coRegistrationStatus: CoRegistrationState;
  processingStatus: 'not_required' | 'queued' | 'running' | 'completed' | 'failed';
  modelProvenance: ModelProvenanceRecord;
  confidence: number | null;
  uncertainty: number | null;
  beforeImageUrl: string | null;
  afterImageUrl: string | null;
  alignedBeforeUrl?: string | null;
  alignedAfterUrl?: string | null;
  heatmapUrl?: string | null;
  plainSummary?: string;
  changeBreakdown?: {
    vegetationLossPct?: number;
    vegetationGainPct?: number;
    waterShiftPct?: number;
    builtupDisturbancePct?: number;
    findings?: string[];
    limitations?: string;
    methodologyMode?: string;
  };
  changeSummary: {
    changedAreaM2: number | null;
    changedPct: number | null;
    methodologyNote: string;
    legalDisclaimer: string;
  } | null;
  processingJobId: string | null;
  sparkJobId: string | null;
  sparkStatus?: 'SUBMITTED' | 'FAILED' | 'SKIPPED' | null;
  sparkError?: string | null;
  alertId: string | null;
  isNewAcquisitionConfirmed: boolean;
  failureCode?: MonitoringFailureCode | null;
  errorRemediation?: string | null;
  errorDetail: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MonitoringJobStage =
  | 'validating_property'
  | 'checking_availability'
  | 'retrieving_imagery'
  | 'preparing_images'
  | 'running_analysis'
  | 'calculating_area'
  | 'saving_results'
  | 'generating_report'
  | 'completed'
  | 'failed';

export type MonitoringFailureCode =
  | 'NO_IMAGERY_FOUND'
  | 'CLOUD_COVER_TOO_HIGH'
  | 'PROVIDER_UNAVAILABLE'
  | 'INVALID_BOUNDARY'
  | 'INVALID_DATE_RANGE'
  | 'AUTH_FAILED'
  | 'BACKEND_UNAVAILABLE'
  | 'AI_MODEL_FAILURE'
  | 'DATABASE_WRITE_FAILED'
  | 'CO_REGISTRATION_FAILED'
  | 'DUPLICATE_JOB'
  | 'UNSUITABLE_RESOLUTION';

export interface LandWatchProcessingJob {
  jobId: string;
  propertyId: string;
  tenantId: string;
  ownerId: string;
  observationId: string;
  idempotencyKey: string;
  jobType: 'landwatch_observation' | 'landwatch_scheduled_sweep';
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';
  stage?: MonitoringJobStage;
  stageLabel?: string;
  progressPct?: number;
  stagesCompleted?: MonitoringJobStage[];
  failureCode?: MonitoringFailureCode | null;
  requestedDates?: {
    beforeDate: string | null;
    afterDate: string | null;
    windowDays: number;
  };
  executionBackend: 'async_worker' | 'spark_local';
  sparkJobId: string | null;
  beforeSceneId: string | null;
  afterSceneId: string;
  retryCount?: number;
  nextRetryAt?: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export type DetectedChangeCategory =
  | 'new_construction_like'
  | 'possible_building_expansion'
  | 'vegetation_removal'
  | 'excavation_earth_disturbance'
  | 'road_or_access_formation'
  | 'surface_disturbance'
  | 'other_land_cover_change';

export type BoundaryRelation = 'INSIDE_BOUNDARY' | 'ON_BOUNDARY_EDGE' | 'NEAR_BOUNDARY_BUFFER';

export type AlertVerificationStatus =
  | 'DETECTED'
  | 'QUALITY_CHECK'
  | 'PRELIMINARY_ALERT'
  | 'OWNER_NOTIFIED'
  | 'OWNER_REVIEW'
  | 'EVIDENCE_SUBMITTED'
  | 'EXPERT_REVIEW'
  | 'RESOLVED'
  | 'UNRESOLVED'
  | 'FALSE_ALARM';

export type AlertPrioritySeverity = 'informational' | 'low' | 'medium' | 'high';

export interface LandWatchChangeDetection {
  detectionId: string;
  propertyId: string;
  tenantId: string;
  ownerId: string;
  observationId: string;
  beforeSceneId: string | null;
  afterSceneId: string | null;
  beforeDate: string | null;
  afterDate: string | null;
  sourceSatellite: string;
  sensor: string;
  gsdMeters: number;
  category: DetectedChangeCategory;
  affectedPolygon: GeoJsonPolygon;
  estimatedAffectedAreaM2: number;
  distanceFromBoundaryM: number;
  boundaryRelation: BoundaryRelation;
  modelName: string;
  modelVersion: string;
  modelScore: number;
  calibratedUncertainty: number | null;
  imageQuality: 'GOOD' | 'DEGRADED' | 'REJECTED';
  alignmentQuality: CoRegistrationState;
  evidenceRefs: {
    beforeImageUrl: string | null;
    afterImageUrl: string | null;
    alignedBeforeUrl?: string | null;
    alignedAfterUrl?: string | null;
    heatmapUrl?: string | null;
  };
  createdAt: string;
}

export interface LandWatchAlert {
  alertId: string;
  propertyId: string;
  tenantId: string;
  ownerId: string;
  observationId: string;
  detectionId?: string | null;
  severity: 'info' | 'warning' | 'critical' | 'low' | 'medium' | 'high';
  prioritySeverity?: AlertPrioritySeverity;
  verificationStatus?: AlertVerificationStatus;
  eventType: 'POSSIBLE_SURFACE_CHANGE' | 'PROVIDER_FAILURE' | 'SUITABILITY_WARNING';
  detectedCategory?: DetectedChangeCategory;
  title: string;
  message: string;
  affectedPolygon?: GeoJsonPolygon | null;
  estimatedAffectedAreaM2?: number | null;
  distanceFromBoundaryM?: number | null;
  boundaryRelation?: BoundaryRelation | null;
  observationDate?: string | null;
  previousObservationDate?: string | null;
  sourceSatellite?: string | null;
  sourceSensor?: string | null;
  sourceSceneIds?: { before: string | null; after: string | null };
  modelName?: string | null;
  modelVersion?: string | null;
  imageQuality?: 'GOOD' | 'DEGRADED' | 'REJECTED';
  alignmentQuality?: CoRegistrationState;
  evidenceImageRefs?: {
    beforeImageUrl: string | null;
    afterImageUrl: string | null;
    alignedBeforeUrl?: string | null;
    alignedAfterUrl?: string | null;
    heatmapUrl?: string | null;
  };
  dedupSignature?: string;
  suppressedDuplicateCount?: number;
  lastObservedAt?: string;
  notificationDeliverySummary?: Partial<Record<NotificationChannel, NotificationDeliveryStatus>>;
  confidence: number;
  uncertainty: number;
  acknowledged: boolean;
  triggeredAt: string;
}

export type DocumentCategory =
  | 'ownership_document'
  | 'survey_sketch'
  | 'land_record'
  | 'registration_document'
  | 'ground_photo'
  | 'other_evidence';

export interface LandWatchDocument {
  documentId: string;
  propertyId: string;
  alertId?: string | null;
  tenantId: string;
  ownerId: string;
  category: DocumentCategory;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  encryptedAtRest: boolean;
  storageKey: string;
  legalVerificationNote: string;
  notes?: string | null;
  uploadedAt: string;
}

export type VerificationActionType =
  | 'DETECTED'
  | 'QUALITY_CHECK'
  | 'PRELIMINARY_ALERT'
  | 'OWNER_NOTIFIED'
  | 'RECOGNIZED_CHANGE'
  | 'FLAGGED_SUSPICIOUS'
  | 'MARKED_FALSE_ALARM'
  | 'EVIDENCE_UPLOADED'
  | 'EXPERT_REVIEW_REQUESTED'
  | 'EXPERT_FINDING'
  | 'MARKED_RESOLVED'
  | 'MARKED_UNRESOLVED';

export interface LandWatchVerificationEvent {
  verificationId: string;
  alertId: string;
  propertyId: string;
  tenantId: string;
  actorId: string;
  actorRole: 'system' | 'owner' | 'expert';
  action: VerificationActionType;
  resultingStatus: AlertVerificationStatus;
  attributedSource: 'AI_DETECTION' | 'SYSTEM_GATE' | 'OWNER_STATEMENT' | 'EXPERT_FINDING';
  note: string | null;
  attachmentDocumentIds: string[];
  createdAt: string;
}

export type NotificationDeliveryStatus =
  | 'SENT'
  | 'DELIVERED'
  | 'QUEUED_RETRY'
  | 'NOT_CONFIGURED'
  | 'CONSENT_REQUIRED'
  | 'FAILED';

export interface LandWatchNotification {
  notificationId: string;
  alertId: string;
  propertyId: string;
  tenantId: string;
  ownerId: string;
  channel: NotificationChannel;
  status: NotificationDeliveryStatus;
  title: string;
  body: string;
  secureLinkPath: string;
  providerName: string;
  providerMessageId: string | null;
  errorReason: string | null;
  attempts: number;
  lastAttemptAt: string;
  consentVerified: boolean;
  readAt: string | null;
  createdAt: string;
}

export interface LandWatchAuditLog {
  auditId: string;
  actorId: string;
  actorRole: string;
  tenantId: string | null;
  action: string;
  resourceType:
    | 'customer'
    | 'property'
    | 'boundary'
    | 'monitoring'
    | 'observation'
    | 'job'
    | 'document'
    | 'change_detection'
    | 'alert'
    | 'verification'
    | 'notification';
  resourceId: string;
  statusCode: number;
  metadata?: Record<string, unknown>;
  timestamp: string;
}

export type ReviewerVerdict =
  | 'correct_detection'
  | 'false_positive'
  | 'missed_change'
  | 'wrong_category'
  | 'uncertain';

export interface LandWatchReviewerFeedback {
  feedbackId: string;
  propertyId: string;
  tenantId: string;
  observationId: string;
  reviewerId: string;
  verdict: ReviewerVerdict;
  correctedCategory: string | null;
  referenceEvidenceSource: string | null;
  notes: string | null;
  quarantineForTrainingReview: boolean;
  excludeFromHoldoutBenchmarks: boolean;
  createdAt: string;
}
