/**
 * ORBINEX LandWatch — Persistence Layer (MongoDB Atlas + Honest Isolated Test/Dev Store)
 *
 * Uses ORBINEX's 18-collection MongoDB schema (users, areas_of_interest, satellite_observations,
 * processing_jobs, alerts, audit_logs) when MONGODB_URI is configured and reachable.
 * When MONGODB_URI is absent or offline, persists to an explicitly tagged isolated JSON store
 * and NEVER claims Atlas is connected or silently substitutes a local mongod process.
 */

import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import type { Db } from 'mongodb';
import {
  getMongoDatabaseName,
  resolveMongoDbWithStatus,
} from '@/lib/db/mongo';
import {
  type LandWatchAlert,
  type LandWatchAuditLog,
  type LandWatchChangeDetection,
  type LandWatchCustomer,
  type LandWatchDocument,
  type LandWatchNotification,
  type LandWatchObservation,
  type LandWatchProcessingJob,
  type LandWatchProperty,
  type LandWatchReviewerFeedback,
  type LandWatchVerificationEvent,
} from './types';

export interface IsolatedStoreSnapshot {
  customers: LandWatchCustomer[];
  properties: LandWatchProperty[];
  observations: LandWatchObservation[];
  jobs: LandWatchProcessingJob[];
  alerts: LandWatchAlert[];
  auditLogs: LandWatchAuditLog[];
  feedback?: LandWatchReviewerFeedback[];
  documents?: LandWatchDocument[];
  changeDetections?: LandWatchChangeDetection[];
  verifications?: LandWatchVerificationEvent[];
  notifications?: LandWatchNotification[];
}

export interface LandWatchStorageStatus {
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
  atlasConnected: boolean;
  configured: boolean;
  database: string;
  note: string;
}

const DEFAULT_STORE_PATH = path.resolve(process.cwd(), '.cache', 'orbinex-data', 'landwatch-isolated-store.json');

let injectedTestDb: Db | null = null;
let storeMutex: Promise<void> = Promise.resolve();

export function setLandWatchTestDb(db: Db | null): void {
  injectedTestDb = db;
}

function getIsolatedStorePath(): string {
  const envPath = process.env.ORBINEX_LANDWATCH_STORE_PATH?.trim();
  return envPath ? path.resolve(envPath) : DEFAULT_STORE_PATH;
}

async function withStoreLock<T>(fn: () => Promise<T>): Promise<T> {
  const prev = storeMutex;
  let release!: () => void;
  storeMutex = new Promise<void>((res) => {
    release = res;
  });
  await prev;
  try {
    return await fn();
  } finally {
    release();
  }
}

async function readIsolatedStore(): Promise<IsolatedStoreSnapshot> {
  const filePath = getIsolatedStorePath();
  try {
    const raw = await fsp.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<IsolatedStoreSnapshot>;
    return {
      customers: Array.isArray(parsed.customers) ? parsed.customers : [],
      properties: Array.isArray(parsed.properties) ? parsed.properties : [],
      observations: Array.isArray(parsed.observations) ? parsed.observations : [],
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
      alerts: Array.isArray(parsed.alerts) ? parsed.alerts : [],
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      feedback: Array.isArray(parsed.feedback) ? parsed.feedback : [],
      documents: Array.isArray(parsed.documents) ? parsed.documents : [],
      changeDetections: Array.isArray(parsed.changeDetections) ? parsed.changeDetections : [],
      verifications: Array.isArray(parsed.verifications) ? parsed.verifications : [],
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
    };
  } catch {
    return {
      customers: [],
      properties: [],
      observations: [],
      jobs: [],
      alerts: [],
      auditLogs: [],
      feedback: [],
      documents: [],
      changeDetections: [],
      verifications: [],
      notifications: [],
    };
  }
}

async function readIsolatedStoreLocked(): Promise<IsolatedStoreSnapshot> {
  return withStoreLock(readIsolatedStore);
}

async function writeIsolatedStore(data: IsolatedStoreSnapshot): Promise<void> {
  const filePath = getIsolatedStorePath();
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const payload = JSON.stringify(data, null, 2);
  const tmp = `${filePath}.tmp_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  try {
    await fsp.writeFile(tmp, payload, 'utf-8');
    await fsp.rename(tmp, filePath);
  } catch {
    await fsp.writeFile(filePath, payload, 'utf-8');
    await fsp.unlink(tmp).catch(() => {});
  }
}

async function resolveActiveMongoDb(): Promise<{ db: Db | null; status: LandWatchStorageStatus }> {
  const dbName = getMongoDatabaseName();
  if (injectedTestDb) {
    return {
      db: injectedTestDb,
      status: {
        storageMode: 'MONGODB_ATLAS',
        atlasConnected: true,
        configured: true,
        database: dbName,
        note: 'Using injected test MongoDB database instance.',
      },
    };
  }

  const resolved = await resolveMongoDbWithStatus();
  return {
    db: resolved.db,
    status: {
      storageMode: resolved.storageMode,
      atlasConnected: resolved.atlasConnected,
      configured: resolved.configured,
      database: resolved.database,
      note: resolved.note,
    },
  };
}

export async function getLandWatchStorageStatus(): Promise<LandWatchStorageStatus> {
  const { status } = await resolveActiveMongoDb();
  return status;
}

export async function findCustomerByEmail(email: string): Promise<LandWatchCustomer | null> {
  const norm = email.trim().toLowerCase();
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('users').findOne({ email: norm });
    return (doc as unknown as LandWatchCustomer) || null;
  }
  const snap = await readIsolatedStore();
  return snap.customers.find((c) => c.email.toLowerCase() === norm) || null;
}

export async function findCustomerById(userId: string): Promise<LandWatchCustomer | null> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('users').findOne({ userId });
    return (doc as unknown as LandWatchCustomer) || null;
  }
  const snap = await readIsolatedStoreLocked();
  return snap.customers.find((c) => c.userId === userId) || null;
}

export async function findCustomerByFirebaseUid(firebaseUid: string): Promise<LandWatchCustomer | null> {
  if (!firebaseUid) return null;
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('users').findOne({ firebaseUid });
    return (doc as unknown as LandWatchCustomer) || null;
  }
  const snap = await readIsolatedStoreLocked();
  return snap.customers.find((c) => c.firebaseUid === firebaseUid) || null;
}

export async function upsertCustomer(customer: LandWatchCustomer): Promise<LandWatchCustomer> {
  const normalized: LandWatchCustomer = { ...customer, email: customer.email.trim().toLowerCase() };
  if (!normalized.passwordHash) delete normalized.passwordHash;
  if (!normalized.passwordSalt) delete normalized.passwordSalt;
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('users').updateOne(
      { userId: normalized.userId },
      { $set: { ...normalized, schemaVersion: '2.0' } },
      { upsert: true },
    );
    return normalized;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const idx = snap.customers.findIndex((c) => c.userId === normalized.userId || c.email === normalized.email);
    if (idx >= 0) snap.customers[idx] = normalized;
    else snap.customers.push(normalized);
    await writeIsolatedStore(snap);
    return normalized;
  });
}

export async function listPropertiesByTenant(tenantId: string, includeArchived = false): Promise<LandWatchProperty[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const filter: Record<string, unknown> = { domain: 'landwatch', tenantId };
    if (!includeArchived) filter.archived = { $ne: true };
    const docs = await db.collection('areas_of_interest').find(filter).sort({ updatedAt: -1 }).toArray();
    return docs as unknown as LandWatchProperty[];
  }
  const snap = await readIsolatedStore();
  return snap.properties
    .filter((p) => p.tenantId === tenantId && (includeArchived || !p.archived))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export async function getPropertyById(propertyId: string): Promise<LandWatchProperty | null> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('areas_of_interest').findOne({ domain: 'landwatch', propertyId });
    return (doc as unknown as LandWatchProperty) || null;
  }
  const snap = await readIsolatedStore();
  return snap.properties.find((p) => p.propertyId === propertyId) || null;
}

export async function upsertProperty(property: LandWatchProperty): Promise<LandWatchProperty> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const mongoDoc = {
      ...property,
      domain: 'landwatch',
      aoiId: property.aoiId,
      name: property.name,
      geometry: property.geometry,
      center: {
        type: 'Point',
        coordinates: [property.metrics.center[1], property.metrics.center[0]],
      },
      bbox: property.metrics.bbox,
      geodesicAreaKm2: property.metrics.areaKm2,
      schemaVersion: '2.0',
    };
    await db.collection('areas_of_interest').updateOne(
      { aoiId: property.aoiId },
      { $set: mongoDoc },
      { upsert: true },
    );
    return property;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const idx = snap.properties.findIndex((p) => p.propertyId === property.propertyId);
    if (idx >= 0) snap.properties[idx] = property;
    else snap.properties.unshift(property);
    await writeIsolatedStore(snap);
    return property;
  });
}

function mapProvenanceBadge(obs: LandWatchObservation): 'VERIFIED' | 'EXPERIMENTAL' | 'UNVERIFIED' | 'BLOCKED' | 'INSUFFICIENT EVIDENCE' {
  if (obs.lifecycleStatus === 'IMAGE_UNSUITABLE') return 'BLOCKED';
  if (obs.lifecycleStatus === 'INCONCLUSIVE' || obs.lifecycleStatus === 'NO_NEW_IMAGE' || obs.lifecycleStatus === 'PROVIDER_FAILURE') {
    return 'INSUFFICIENT EVIDENCE';
  }
  if (obs.suitabilityDetails.status === 'SUITABLE' && obs.coRegistrationStatus === 'GOOD') return 'VERIFIED';
  return 'EXPERIMENTAL';
}

export async function saveObservation(obs: LandWatchObservation): Promise<LandWatchObservation> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = {
      ...obs,
      domain: 'landwatch',
      sceneId: obs.sceneId || 'NONE',
      provenanceBadge: mapProvenanceBadge(obs),
      observedAt: obs.createdAt,
      schemaVersion: '2.0',
    };
    await db.collection('satellite_observations').updateOne(
      { observationId: obs.observationId },
      { $set: doc },
      { upsert: true },
    );
    return obs;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const idx = snap.observations.findIndex((o) => o.observationId === obs.observationId);
    if (idx >= 0) snap.observations[idx] = obs;
    else snap.observations.unshift(obs);
    await writeIsolatedStore(snap);
    return obs;
  });
}

export async function listObservationsForProperty(propertyId: string): Promise<LandWatchObservation[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('satellite_observations')
      .find({ propertyId })
      .sort({ createdAt: -1 })
      .toArray();
    return docs as unknown as LandWatchObservation[];
  }
  const snap = await readIsolatedStore();
  return snap.observations
    .filter((o) => o.propertyId === propertyId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function listObservationsForTenant(tenantId: string, limit = 50): Promise<LandWatchObservation[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('satellite_observations')
      .find({ domain: 'landwatch', tenantId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs as unknown as LandWatchObservation[];
  }
  const snap = await readIsolatedStore();
  return snap.observations
    .filter((o) => o.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit);
}

export async function findActiveJobByIdempotencyKey(idempotencyKey: string): Promise<LandWatchProcessingJob | null> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('processing_jobs').findOne({
      idempotencyKey,
      status: { $in: ['queued', 'running'] },
    });
    return (doc as unknown as LandWatchProcessingJob) || null;
  }
  const snap = await readIsolatedStoreLocked();
  return (
    snap.jobs.find(
      (j) => j.idempotencyKey === idempotencyKey && (j.status === 'queued' || j.status === 'running'),
    ) || null
  );
}

export async function upsertProcessingJob(job: LandWatchProcessingJob): Promise<LandWatchProcessingJob> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('processing_jobs').updateOne(
      { jobId: job.jobId },
      { $set: { ...job, aoiId: job.propertyId, schemaVersion: '2.0' } },
      { upsert: true },
    );
    return job;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const idx = snap.jobs.findIndex((j) => j.jobId === job.jobId);
    if (idx >= 0) snap.jobs[idx] = job;
    else snap.jobs.unshift(job);
    await writeIsolatedStore(snap);
    return job;
  });
}

export async function getProcessingJobById(jobId: string): Promise<LandWatchProcessingJob | null> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('processing_jobs').findOne({ jobId });
    return (doc as unknown as LandWatchProcessingJob) || null;
  }
  const snap = await readIsolatedStore();
  return snap.jobs.find((j) => j.jobId === jobId) || null;
}

export async function listJobsForProperty(propertyId: string): Promise<LandWatchProcessingJob[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db.collection('processing_jobs').find({ propertyId }).sort({ createdAt: -1 }).toArray();
    return docs as unknown as LandWatchProcessingJob[];
  }
  const snap = await readIsolatedStore();
  return snap.jobs
    .filter((j) => j.propertyId === propertyId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function saveLandWatchAlert(alert: LandWatchAlert): Promise<LandWatchAlert> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('alerts').updateOne(
      { alertId: alert.alertId },
      { $set: { ...alert, domain: 'landwatch', aoiId: alert.propertyId, schemaVersion: '2.0' } },
      { upsert: true },
    );
    return alert;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const idx = snap.alerts.findIndex((a) => a.alertId === alert.alertId);
    if (idx >= 0) snap.alerts[idx] = alert;
    else snap.alerts.unshift(alert);
    await writeIsolatedStore(snap);
    return alert;
  });
}

export async function listAlertsForTenant(tenantId: string): Promise<LandWatchAlert[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db.collection('alerts').find({ domain: 'landwatch', tenantId }).sort({ triggeredAt: -1 }).toArray();
    return docs as unknown as LandWatchAlert[];
  }
  const snap = await readIsolatedStore();
  return snap.alerts
    .filter((a) => a.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.triggeredAt) - Date.parse(a.triggeredAt));
}

export async function recordLandWatchAudit(entry: Omit<LandWatchAuditLog, 'auditId' | 'timestamp'>): Promise<LandWatchAuditLog> {
  const full: LandWatchAuditLog = {
    ...entry,
    auditId: `lwaud_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date().toISOString(),
  };
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('audit_logs').insertOne({ ...full, schemaVersion: '2.0' }).catch(() => {});
    return full;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    snap.auditLogs.unshift(full);
    if (snap.auditLogs.length > 500) snap.auditLogs = snap.auditLogs.slice(0, 500);
    await writeIsolatedStore(snap);
    return full;
  });
}

export async function listAuditLogsForTenant(tenantId: string, limit = 40): Promise<LandWatchAuditLog[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db.collection('audit_logs').find({ tenantId }).sort({ timestamp: -1 }).limit(limit).toArray();
    return docs as unknown as LandWatchAuditLog[];
  }
  const snap = await readIsolatedStore();
  return snap.auditLogs
    .filter((a) => a.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, limit);
}

export function clearIsolatedStoreSync(): void {
  const filePath = getIsolatedStorePath();
  if (fs.existsSync(filePath)) {
    fs.unlinkSync(filePath);
  }
}

export async function saveLandWatchFeedback(entry: LandWatchReviewerFeedback): Promise<LandWatchReviewerFeedback> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('landwatch_feedback').updateOne(
      { feedbackId: entry.feedbackId },
      { $set: { ...entry, schemaVersion: '2.0' } },
      { upsert: true },
    );
    return entry;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const list = Array.isArray(snap.feedback) ? snap.feedback : [];
    list.unshift(entry);
    snap.feedback = list.slice(0, 500);
    await writeIsolatedStore(snap);
    return entry;
  });
}

export async function listFeedbackForProperty(propertyId: string, tenantId: string): Promise<LandWatchReviewerFeedback[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('landwatch_feedback')
      .find({ propertyId, tenantId })
      .sort({ createdAt: -1 })
      .toArray();
    return docs as unknown as LandWatchReviewerFeedback[];
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.feedback || [])
    .filter((f) => f.propertyId === propertyId && f.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function listAllActiveMonitoredProperties(): Promise<LandWatchProperty[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('areas_of_interest')
      .find({ domain: 'landwatch', archived: { $ne: true }, 'monitoringConfig.enabled': true })
      .sort({ updatedAt: -1 })
      .toArray();
    return docs as unknown as LandWatchProperty[];
  }
  const snap = await readIsolatedStoreLocked();
  return snap.properties.filter((p) => !p.archived && p.monitoringConfig?.enabled);
}

export async function getAlertById(alertId: string): Promise<LandWatchAlert | null> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('alerts').findOne({ domain: 'landwatch', alertId });
    return (doc as unknown as LandWatchAlert) || null;
  }
  const snap = await readIsolatedStoreLocked();
  return snap.alerts.find((a) => a.alertId === alertId) || null;
}

export async function listAlertsForProperty(propertyId: string, tenantId: string): Promise<LandWatchAlert[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('alerts')
      .find({ domain: 'landwatch', propertyId, tenantId })
      .sort({ triggeredAt: -1 })
      .toArray();
    return docs as unknown as LandWatchAlert[];
  }
  const snap = await readIsolatedStoreLocked();
  return snap.alerts
    .filter((a) => a.propertyId === propertyId && a.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.triggeredAt) - Date.parse(a.triggeredAt));
}

export async function findDuplicateOpenAlertForProperty(params: {
  propertyId: string;
  tenantId: string;
  dedupSignature: string;
}): Promise<LandWatchAlert | null> {
  const all = await listAlertsForProperty(params.propertyId, params.tenantId);
  return (
    all.find(
      (a) =>
        a.dedupSignature === params.dedupSignature &&
        a.verificationStatus !== 'RESOLVED' &&
        a.verificationStatus !== 'FALSE_ALARM',
    ) || null
  );
}

export async function saveChangeDetection(detection: LandWatchChangeDetection): Promise<LandWatchChangeDetection> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('change_detection_results').updateOne(
      { changeId: detection.detectionId },
      {
        $set: {
          ...detection,
          changeId: detection.detectionId,
          aoiId: detection.propertyId,
          sensorFamily: detection.sensor.toLowerCase().includes('sar') ? 'SAR' : 'OPTICAL',
          geometry: detection.affectedPolygon,
          provenanceBadge: detection.imageQuality === 'GOOD' ? 'VERIFIED' : 'EXPERIMENTAL',
          domain: 'landwatch',
          schemaVersion: '2.0',
        },
      },
      { upsert: true },
    );
    return detection;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const list = Array.isArray(snap.changeDetections) ? snap.changeDetections : [];
    const idx = list.findIndex((c) => c.detectionId === detection.detectionId);
    if (idx >= 0) list[idx] = detection;
    else list.unshift(detection);
    snap.changeDetections = list.slice(0, 500);
    await writeIsolatedStore(snap);
    return detection;
  });
}

export async function listChangeDetectionsForProperty(propertyId: string, tenantId: string): Promise<LandWatchChangeDetection[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('change_detection_results')
      .find({ domain: 'landwatch', propertyId, tenantId })
      .sort({ createdAt: -1 })
      .toArray();
    return docs as unknown as LandWatchChangeDetection[];
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.changeDetections || [])
    .filter((d) => d.propertyId === propertyId && d.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export async function saveLandWatchDocument(doc: LandWatchDocument): Promise<LandWatchDocument> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('landwatch_documents').updateOne(
      { documentId: doc.documentId },
      { $set: { ...doc, schemaVersion: '2.0' } },
      { upsert: true },
    );
    return doc;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const list = Array.isArray(snap.documents) ? snap.documents : [];
    const idx = list.findIndex((d) => d.documentId === doc.documentId);
    if (idx >= 0) list[idx] = doc;
    else list.unshift(doc);
    snap.documents = list.slice(0, 1000);
    await writeIsolatedStore(snap);
    return doc;
  });
}

export async function getLandWatchDocumentById(documentId: string): Promise<LandWatchDocument | null> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const doc = await db.collection('landwatch_documents').findOne({ documentId });
    return (doc as unknown as LandWatchDocument) || null;
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.documents || []).find((d) => d.documentId === documentId) || null;
}

export async function listDocumentsForProperty(propertyId: string, tenantId: string): Promise<LandWatchDocument[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('landwatch_documents')
      .find({ propertyId, tenantId })
      .sort({ uploadedAt: -1 })
      .toArray();
    return docs as unknown as LandWatchDocument[];
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.documents || [])
    .filter((d) => d.propertyId === propertyId && d.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
}

export async function listDocumentsForTenant(tenantId: string): Promise<LandWatchDocument[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('landwatch_documents')
      .find({ tenantId })
      .sort({ uploadedAt: -1 })
      .toArray();
    return docs as unknown as LandWatchDocument[];
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.documents || [])
    .filter((d) => d.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt));
}

export async function saveVerificationEvent(ev: LandWatchVerificationEvent): Promise<LandWatchVerificationEvent> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('landwatch_verifications').updateOne(
      { verificationId: ev.verificationId },
      { $set: { ...ev, schemaVersion: '2.0' } },
      { upsert: true },
    );
    return ev;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const list = Array.isArray(snap.verifications) ? snap.verifications : [];
    // Immutable append-only check: refuse overwriting existing verificationId
    if (!list.some((v) => v.verificationId === ev.verificationId)) {
      list.push(ev);
      snap.verifications = list.slice(-2000);
      await writeIsolatedStore(snap);
    }
    return ev;
  });
}

export async function listVerificationEventsForAlert(alertId: string, tenantId: string): Promise<LandWatchVerificationEvent[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('landwatch_verifications')
      .find({ alertId, tenantId })
      .sort({ createdAt: 1 })
      .toArray();
    return docs as unknown as LandWatchVerificationEvent[];
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.verifications || [])
    .filter((v) => v.alertId === alertId && v.tenantId === tenantId)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export async function listVerificationEventsForProperty(propertyId: string, tenantId: string): Promise<LandWatchVerificationEvent[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('landwatch_verifications')
      .find({ propertyId, tenantId })
      .sort({ createdAt: 1 })
      .toArray();
    return docs as unknown as LandWatchVerificationEvent[];
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.verifications || [])
    .filter((v) => v.propertyId === propertyId && v.tenantId === tenantId)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export async function saveNotificationRecord(notif: LandWatchNotification): Promise<LandWatchNotification> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    await db.collection('landwatch_notifications').updateOne(
      { notificationId: notif.notificationId },
      { $set: { ...notif, schemaVersion: '2.0' } },
      { upsert: true },
    );
    return notif;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const list = Array.isArray(snap.notifications) ? snap.notifications : [];
    const idx = list.findIndex((n) => n.notificationId === notif.notificationId);
    if (idx >= 0) list[idx] = notif;
    else list.unshift(notif);
    snap.notifications = list.slice(0, 1000);
    await writeIsolatedStore(snap);
    return notif;
  });
}

export async function listNotificationsForTenant(tenantId: string, limit = 100): Promise<LandWatchNotification[]> {
  const { db } = await resolveActiveMongoDb();
  if (db) {
    const docs = await db
      .collection('landwatch_notifications')
      .find({ tenantId })
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();
    return docs as unknown as LandWatchNotification[];
  }
  const snap = await readIsolatedStoreLocked();
  return (snap.notifications || [])
    .filter((n) => n.tenantId === tenantId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, limit);
}

export async function markNotificationRead(notificationId: string, tenantId: string): Promise<LandWatchNotification | null> {
  const { db } = await resolveActiveMongoDb();
  const readAt = new Date().toISOString();
  if (db) {
    await db.collection('landwatch_notifications').updateOne({ notificationId, tenantId }, { $set: { readAt } });
    const doc = await db.collection('landwatch_notifications').findOne({ notificationId, tenantId });
    return (doc as unknown as LandWatchNotification) || null;
  }
  return withStoreLock(async () => {
    const snap = await readIsolatedStore();
    const list = snap.notifications || [];
    const idx = list.findIndex((n) => n.notificationId === notificationId && n.tenantId === tenantId);
    if (idx < 0) return null;
    list[idx] = { ...list[idx], readAt };
    snap.notifications = list;
    await writeIsolatedStore(snap);
    return list[idx];
  });
}
