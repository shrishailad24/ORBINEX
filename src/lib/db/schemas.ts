/**
 * ORBINEX — Canonical 18-Collection MongoDB Schema Validators & Indexes
 * Matches DATABASE_MIGRATION_PLAN.md (Phase 1 -> Phase 2).
 */

import type { CreateIndexesOptions, Document, IndexDescription } from 'mongodb';

export interface CollectionSpec {
  name: string;
  validator: Document;
  indexes: IndexDescription[];
}

export function bboxToGeoJsonPolygon(bbox: [number, number, number, number]): {
  type: 'Polygon';
  coordinates: [[[number, number], [number, number], [number, number], [number, number], [number, number]]];
} {
  const [minLon, minLat, maxLon, maxLat] = bbox;
  return {
    type: 'Polygon',
    coordinates: [
      [
        [minLon, minLat],
        [maxLon, minLat],
        [maxLon, maxLat],
        [minLon, maxLat],
        [minLon, minLat],
      ],
    ],
  };
}

function baseValidator(required: string[], properties: Record<string, Document>): Document {
  return {
    $jsonSchema: {
      bsonType: 'object',
      required,
      properties,
    },
  };
}

const geoJsonPolygonProp: Document = {
  bsonType: 'object',
  required: ['type', 'coordinates'],
  properties: {
    type: { enum: ['Polygon', 'MultiPolygon'] },
    coordinates: { bsonType: 'array' },
  },
};

export const ORBINEX_COLLECTIONS: CollectionSpec[] = [
  {
    name: 'users',
    validator: baseValidator(['userId', 'email', 'role'], {
      userId: { bsonType: 'string' },
      email: { bsonType: 'string' },
      role: { enum: ['viewer', 'analyst', 'admin', 'OWNER', 'ORGANISATION_ADMIN', 'PROPERTY_MANAGER', 'ANALYST', 'VIEWER', 'SUPPORT', 'AUDITOR', 'PLATFORM_ADMIN'] },
      active: { bsonType: 'bool' },
    }),
    indexes: [
      { key: { userId: 1 }, unique: true, name: 'ux_users_userId' },
      { key: { email: 1 }, unique: true, name: 'ux_users_email' },
    ],
  },
  {
    name: 'projects',
    validator: baseValidator(['projectId', 'ownerId', 'name'], {
      projectId: { bsonType: 'string' },
      ownerId: { bsonType: 'string' },
      name: { bsonType: 'string' },
    }),
    indexes: [
      { key: { projectId: 1 }, unique: true, name: 'ux_projects_projectId' },
      { key: { ownerId: 1, updatedAt: -1 }, name: 'ix_projects_owner_updated' },
    ],
  },
  {
    name: 'areas_of_interest',
    validator: baseValidator(['aoiId', 'name', 'geometry', 'geodesicAreaKm2'], {
      aoiId: { bsonType: 'string' },
      name: { bsonType: 'string' },
      geometry: geoJsonPolygonProp,
      geodesicAreaKm2: { bsonType: ['double', 'int'] },
    }),
    indexes: [
      { key: { aoiId: 1 }, unique: true, name: 'ux_aoi_aoiId' },
      { key: { geometry: '2dsphere' }, name: 'geo_aoi_geometry' },
      { key: { center: '2dsphere' }, name: 'geo_aoi_center' },
      { key: { ownerId: 1, createdAt: -1 }, name: 'ix_aoi_owner_created' },
    ],
  },
  {
    name: 'satellite_scenes',
    validator: baseValidator(['sceneId', 'collection', 'sensorFamily', 'geometry'], {
      sceneId: { bsonType: 'string' },
      collection: { bsonType: 'string' },
      sensorFamily: { enum: ['OPTICAL', 'SAR', 'THERMAL', 'MULTISPECTRAL', 'OTHER'] },
      geometry: geoJsonPolygonProp,
    }),
    indexes: [
      { key: { sceneId: 1 }, unique: true, name: 'ux_scenes_sceneId' },
      { key: { geometry: '2dsphere' }, name: 'geo_scenes_geometry' },
      { key: { collection: 1, acquisitionAt: -1 }, name: 'ix_scenes_collection_acq' },
      { key: { mgrsTile: 1, acquisitionAt: -1 }, name: 'ix_scenes_mgrs_acq' },
    ],
  },
  {
    name: 'satellite_observations',
    validator: baseValidator(['observationId', 'sceneId', 'aoiId', 'provenanceBadge'], {
      observationId: { bsonType: 'string' },
      sceneId: { bsonType: 'string' },
      aoiId: { bsonType: 'string' },
      provenanceBadge: { enum: ['VERIFIED', 'EXPERIMENTAL', 'UNVERIFIED', 'BLOCKED', 'INSUFFICIENT EVIDENCE'] },
    }),
    indexes: [
      { key: { observationId: 1 }, unique: true, name: 'ux_obs_id' },
      { key: { aoiId: 1, observedAt: -1 }, name: 'ix_obs_aoi_date' },
      { key: { sceneId: 1 }, name: 'ix_obs_sceneId' },
    ],
  },
  {
    name: 'processing_jobs',
    validator: baseValidator(['jobId', 'jobType', 'status'], {
      jobId: { bsonType: 'string' },
      jobType: { bsonType: 'string' },
      status: { enum: ['queued', 'running', 'completed', 'failed', 'cancelled'] },
    }),
    indexes: [
      { key: { jobId: 1 }, unique: true, name: 'ux_procjobs_jobId' },
      { key: { status: 1, createdAt: -1 }, name: 'ix_procjobs_status_created' },
      { key: { ownerId: 1, aoiId: 1 }, name: 'ix_procjobs_owner_aoi' },
    ],
  },
  {
    name: 'spark_jobs',
    validator: baseValidator(['jobId', 'executionMode', 'jobName', 'status'], {
      jobId: { bsonType: 'string' },
      executionMode: { enum: ['local', 'cluster'] },
      jobName: { bsonType: 'string' },
      status: { enum: ['queued', 'running', 'completed', 'failed', 'cancelled'] },
    }),
    indexes: [
      { key: { jobId: 1 }, unique: true, name: 'ux_sparkjobs_jobId' },
      { key: { status: 1, startedAt: -1 }, name: 'ix_sparkjobs_status_started' },
      { key: { jobName: 1, completedAt: -1 }, name: 'ix_sparkjobs_name_completed' },
    ],
  },
  {
    name: 'change_detection_results',
    validator: baseValidator(['changeId', 'aoiId', 'sensorFamily', 'provenanceBadge'], {
      changeId: { bsonType: 'string' },
      aoiId: { bsonType: 'string' },
      sensorFamily: { bsonType: 'string' },
      provenanceBadge: { enum: ['VERIFIED', 'EXPERIMENTAL', 'UNVERIFIED', 'BLOCKED', 'INSUFFICIENT EVIDENCE'] },
    }),
    indexes: [
      { key: { changeId: 1 }, unique: true, name: 'ux_changes_changeId' },
      { key: { geometry: '2dsphere' }, name: 'geo_changes_geometry' },
      { key: { aoiId: 1, createdAt: -1 }, name: 'ix_changes_aoi_created' },
      { key: { sparkJobId: 1 }, name: 'ix_changes_sparkJobId' },
    ],
  },
  {
    name: 'vegetation_analysis',
    validator: baseValidator(['recordId', 'aoiId', 'sensorFamily'], {
      recordId: { bsonType: 'string' },
      aoiId: { bsonType: 'string' },
      sensorFamily: { bsonType: 'string' },
    }),
    indexes: [
      { key: { recordId: 1 }, unique: true, name: 'ux_veg_recordId' },
      { key: { aoiId: 1, acquisitionAt: 1 }, name: 'ix_veg_aoi_acq' },
      { key: { aoiGeometry: '2dsphere' }, name: 'geo_veg_geometry' },
    ],
  },
  {
    name: 'water_analysis',
    validator: baseValidator(['recordId', 'aoiId', 'sensorFamily'], {
      recordId: { bsonType: 'string' },
      aoiId: { bsonType: 'string' },
      sensorFamily: { bsonType: 'string' },
    }),
    indexes: [
      { key: { recordId: 1 }, unique: true, name: 'ux_water_recordId' },
      { key: { aoiId: 1, acquisitionAt: 1 }, name: 'ix_water_aoi_acq' },
      { key: { aoiGeometry: '2dsphere' }, name: 'geo_water_geometry' },
    ],
  },
  {
    name: 'flood_analysis',
    validator: baseValidator(['floodId', 'aoiId', 'calibrationType'], {
      floodId: { bsonType: 'string' },
      aoiId: { bsonType: 'string' },
      calibrationType: { bsonType: 'string' },
    }),
    indexes: [
      { key: { floodId: 1 }, unique: true, name: 'ux_flood_floodId' },
      { key: { aoiId: 1, analyzedAt: -1 }, name: 'ix_flood_aoi_analyzed' },
      { key: { aoiGeometry: '2dsphere' }, name: 'geo_flood_geometry' },
    ],
  },
  {
    name: 'infrastructure_analysis',
    validator: baseValidator(['infraId', 'aoiId'], {
      infraId: { bsonType: 'string' },
      aoiId: { bsonType: 'string' },
    }),
    indexes: [
      { key: { infraId: 1 }, unique: true, name: 'ux_infra_infraId' },
      { key: { aoiId: 1, analyzedAt: -1 }, name: 'ix_infra_aoi_analyzed' },
    ],
  },
  {
    name: 'ai_inference_results',
    validator: baseValidator(['inferenceId', 'modelName', 'modelVersion', 'evaluationScope'], {
      inferenceId: { bsonType: 'string' },
      modelName: { bsonType: 'string' },
      modelVersion: { bsonType: 'string' },
      evaluationScope: { enum: ['in_domain', 'ood_benchmark', 'experimental_inference', 'checkpoint_verification'] },
    }),
    indexes: [
      { key: { inferenceId: 1 }, unique: true, name: 'ux_ai_inferenceId' },
      { key: { modelName: 1, executedAt: -1 }, name: 'ix_ai_model_executed' },
    ],
  },
  {
    name: 'alerts',
    validator: baseValidator(['alertId', 'eventType', 'severity'], {
      alertId: { bsonType: 'string' },
      eventType: { bsonType: 'string' },
      severity: { enum: ['info', 'warning', 'critical', 'low', 'medium', 'high'] },
    }),
    indexes: [
      { key: { alertId: 1 }, unique: true, name: 'ux_alerts_alertId' },
      { key: { acknowledged: 1, severity: 1, triggeredAt: -1 }, name: 'ix_alerts_ack_sev_time' },
      { key: { geometry: '2dsphere' }, name: 'geo_alerts_geometry' },
    ],
  },
  {
    name: 'intelligence_reports',
    validator: baseValidator(['reportId', 'aoiId', 'configSha256'], {
      reportId: { bsonType: 'string' },
      aoiId: { bsonType: 'string' },
      configSha256: { bsonType: 'string' },
    }),
    indexes: [
      { key: { reportId: 1 }, unique: true, name: 'ux_reports_reportId' },
      { key: { configSha256: 1 }, unique: true, name: 'ux_reports_sha256' },
      { key: { aoiId: 1, generatedAt: -1 }, name: 'ix_reports_aoi_generated' },
    ],
  },
  {
    name: 'data_provenance',
    validator: baseValidator(['provenanceId', 'entityType', 'entityId'], {
      provenanceId: { bsonType: 'string' },
      entityType: { bsonType: 'string' },
      entityId: { bsonType: 'string' },
    }),
    indexes: [
      { key: { provenanceId: 1 }, unique: true, name: 'ux_prov_provenanceId' },
      { key: { entityType: 1, entityId: 1 }, name: 'ix_prov_entity' },
    ],
  },
  {
    name: 'audit_logs',
    validator: baseValidator(['auditId', 'action', 'resourceType'], {
      auditId: { bsonType: 'string' },
      action: { bsonType: 'string' },
      resourceType: { bsonType: 'string' },
    }),
    indexes: [
      { key: { auditId: 1 }, unique: true, name: 'ux_audit_auditId' },
      { key: { actorId: 1, timestamp: -1 }, name: 'ix_audit_actor_ts' },
      { key: { resourceType: 1, timestamp: -1 }, name: 'ix_audit_resource_ts' },
    ],
  },
  {
    name: 'system_metrics',
    validator: baseValidator(['metricId', 'component'], {
      metricId: { bsonType: 'string' },
      component: { enum: ['mongodb', 'spark', 'nextjs', 'python_worker'] },
    }),
    indexes: [
      { key: { metricId: 1 }, unique: true, name: 'ux_sysmetrics_id' },
      { key: { component: 1, recordedAt: -1 }, name: 'ix_sysmetrics_comp_time' },
    ],
  },
];

export type IndexOpsHelper = CreateIndexesOptions;

export const LANDWATCH_PROTECTION_COLLECTIONS: CollectionSpec[] = [
  {
    name: 'landwatch_documents',
    validator: baseValidator(['documentId', 'propertyId', 'tenantId', 'ownerId', 'category'], {
      documentId: { bsonType: 'string' },
      propertyId: { bsonType: 'string' },
      tenantId: { bsonType: 'string' },
      ownerId: { bsonType: 'string' },
      category: { bsonType: 'string' },
    }),
    indexes: [
      { key: { documentId: 1 }, unique: true, name: 'ux_lwdocs_docId' },
      { key: { propertyId: 1, uploadedAt: -1 }, name: 'ix_lwdocs_prop_uploaded' },
      { key: { tenantId: 1, alertId: 1 }, name: 'ix_lwdocs_tenant_alert' },
    ],
  },
  {
    name: 'landwatch_verifications',
    validator: baseValidator(['verificationId', 'alertId', 'propertyId', 'tenantId', 'action'], {
      verificationId: { bsonType: 'string' },
      alertId: { bsonType: 'string' },
      propertyId: { bsonType: 'string' },
      tenantId: { bsonType: 'string' },
      action: { bsonType: 'string' },
    }),
    indexes: [
      { key: { verificationId: 1 }, unique: true, name: 'ux_lwverif_verifId' },
      { key: { alertId: 1, createdAt: 1 }, name: 'ix_lwverif_alert_created' },
      { key: { propertyId: 1, createdAt: -1 }, name: 'ix_lwverif_prop_created' },
    ],
  },
  {
    name: 'landwatch_notifications',
    validator: baseValidator(['notificationId', 'alertId', 'propertyId', 'tenantId', 'channel', 'status'], {
      notificationId: { bsonType: 'string' },
      alertId: { bsonType: 'string' },
      propertyId: { bsonType: 'string' },
      tenantId: { bsonType: 'string' },
      channel: { enum: ['in_app', 'push_fcm', 'email', 'sms', 'whatsapp'] },
      status: { enum: ['SENT', 'DELIVERED', 'QUEUED_RETRY', 'NOT_CONFIGURED', 'CONSENT_REQUIRED', 'FAILED'] },
    }),
    indexes: [
      { key: { notificationId: 1 }, unique: true, name: 'ux_lwnotif_id' },
      { key: { tenantId: 1, createdAt: -1 }, name: 'ix_lwnotif_tenant_created' },
      { key: { alertId: 1, channel: 1 }, name: 'ix_lwnotif_alert_chan' },
    ],
  },
];

export const ORBINEX_MODULE_COLLECTIONS: CollectionSpec[] = [
  {
    name: 'geogames_players',
    validator: baseValidator(['playerId', 'xp', 'level'], {
      playerId: { bsonType: 'string' },
      xp: { bsonType: ['int', 'double'] },
      level: { bsonType: ['int', 'double'] },
      updatedAt: { bsonType: 'string' },
    }),
    indexes: [
      { key: { playerId: 1 }, unique: true, name: 'ux_geogames_playerId' },
      { key: { xp: -1, updatedAt: -1 }, name: 'ix_geogames_xp_leaderboard' },
    ],
  },
  {
    name: 'geogames_scores',
    validator: baseValidator(['sessionId', 'playerId', 'gameId', 'score'], {
      sessionId: { bsonType: 'string' },
      playerId: { bsonType: 'string' },
      gameId: { bsonType: 'string' },
      score: { bsonType: ['int', 'double'] },
      playedAt: { bsonType: 'string' },
    }),
    indexes: [
      { key: { sessionId: 1 }, unique: true, name: 'ux_geogames_sessionId' },
      { key: { playerId: 1, playedAt: -1 }, name: 'ix_geogames_player_playedAt' },
    ],
  },
  {
    name: 'geogames_annotations',
    validator: baseValidator(['sessionId', 'playerId'], {
      sessionId: { bsonType: 'string' },
      playerId: { bsonType: 'string' },
      createdAt: { bsonType: 'string' },
    }),
    indexes: [
      { key: { sessionId: 1 }, unique: true, name: 'ux_geogames_ann_sessionId' },
      { key: { playerId: 1, createdAt: -1 }, name: 'ix_geogames_ann_player' },
    ],
  },
  {
    name: 'user_preferences',
    validator: baseValidator(['userId', 'updatedAt'], {
      userId: { bsonType: 'string' },
      updatedAt: { bsonType: 'string' },
    }),
    indexes: [{ key: { userId: 1 }, unique: true, name: 'ux_user_prefs_userId' }],
  },
  {
    name: 'geoguide_places',
    validator: baseValidator(['placeId', 'userId', 'name'], {
      placeId: { bsonType: 'string' },
      userId: { bsonType: 'string' },
      name: { bsonType: 'string' },
    }),
    indexes: [
      { key: { placeId: 1 }, unique: true, name: 'ux_geoguide_placeId' },
      { key: { userId: 1, updatedAt: -1 }, name: 'ix_geoguide_user_updated' },
    ],
  },
];

export const ALL_ORBINEX_COLLECTIONS: CollectionSpec[] = [
  ...ORBINEX_COLLECTIONS,
  ...LANDWATCH_PROTECTION_COLLECTIONS,
  ...ORBINEX_MODULE_COLLECTIONS,
];
