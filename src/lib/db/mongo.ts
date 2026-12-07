/**
 * ORBINEX — MongoDB Atlas / MongoDB Server Connection Manager & Bootstrapper
 * Fail-closed: never fakes connected=true when MONGODB_URI is absent or unreachable.
 */

import { MongoClient, type Db, type MongoClientOptions } from 'mongodb';
import {
  ALL_ORBINEX_COLLECTIONS,
  ORBINEX_COLLECTIONS,
} from './schemas';

export type MongoFailureCategory =
  | 'OK'
  | 'UNCONFIGURED'
  | 'TLS_HANDSHAKE_ALERT_80'
  | 'DNS_SRV_ERROR'
  | 'NETWORK_TIMEOUT'
  | 'AUTH_FAILED'
  | 'UNKNOWN';

const CIRCUIT_COOLDOWN_MS = 30_000;
const TRANSIENT_COOLDOWN_MS = 5_000;
const MAX_CONNECT_RETRIES = 2;

const globalForMongo = globalThis as unknown as {
  orbinexMongoClient?: MongoClient;
  orbinexMongoPromise?: Promise<MongoClient>;
  orbinexMongoCircuitOpenUntil?: number;
  orbinexMongoLastError?: string | null;
  orbinexMongoLastCategory?: MongoFailureCategory;
};

export interface MongoHealthStatus {
  ok: boolean;
  configured: boolean;
  connected: boolean;
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
  database: string;
  collectionCount: number;
  missingCollections: string[];
  latencyMs: number | null;
  error: string | null;
  failureCategory: MongoFailureCategory;
  remediation: string | null;
  nextRetryAt: string | null;
  code: 'OK' | 'MONGODB_URI_NOT_CONFIGURED' | 'MONGODB_CONNECTION_FAILED';
}

export function getMongoDatabaseName(): string {
  return process.env.MONGODB_DB_NAME?.trim() || process.env.MONGODB_DATABASE?.trim() || 'orbinex_dev';
}

export function isMongoConfigured(): boolean {
  return Boolean(process.env.MONGODB_URI && process.env.MONGODB_URI.trim().length > 0);
}

export function sanitizeMongoErrorMessage(raw: string): string {
  return raw.replace(/mongodb(\+srv)?:\/\/([^@\s]+)@/gi, 'mongodb$1://***:***@');
}

export function classifyMongoFailure(raw: string): MongoFailureCategory {
  const lower = raw.toLowerCase();
  if (lower.includes('ssl alert number 80') || lower.includes('tlsv1 alert internal error') || lower.includes('err_ssl_tlsv1_alert_internal_error')) {
    return 'TLS_HANDSHAKE_ALERT_80';
  }
  if (lower.includes('authentication failed') || lower.includes('bad auth') || lower.includes('auth failed')) {
    return 'AUTH_FAILED';
  }
  if (lower.includes('querysrv') || lower.includes('enotfound') || lower.includes('eai_again') || lower.includes('nonameservers')) {
    return 'DNS_SRV_ERROR';
  }
  if (lower.includes('timed out') || lower.includes('etimedout') || lower.includes('econnrefused') || lower.includes('serverselectiontimeout')) {
    return 'NETWORK_TIMEOUT';
  }
  return 'UNKNOWN';
}

export function buildAtlasRemediationHint(category: MongoFailureCategory): string | null {
  switch (category) {
    case 'UNCONFIGURED':
      return 'Set MONGODB_URI in .env.local with a valid MongoDB Atlas cluster URI.';
    case 'TLS_HANDSHAKE_ALERT_80':
      return 'Atlas rejected the TLS handshake with Alert 80 (internal_error). Check MongoDB Atlas Network Access (IP Access List) for your current public IP and verify the cluster is not paused.';
    case 'AUTH_FAILED':
      return 'Verify Atlas database username, password, and authSource in MONGODB_URI.';
    case 'DNS_SRV_ERROR':
      return 'Check DNS SRV lookup permissions or outbound network connectivity for mongodb+srv resolution.';
    case 'NETWORK_TIMEOUT':
      return 'Verify outbound TCP port 27017 access and firewall rules to MongoDB Atlas shards.';
    default:
      return 'Inspect Atlas cluster status and network access rules; operating in isolated local store fallback until resolved.';
  }
}

export function resetMongoCircuitBreaker(): void {
  globalForMongo.orbinexMongoCircuitOpenUntil = 0;
  globalForMongo.orbinexMongoLastError = null;
  globalForMongo.orbinexMongoLastCategory = undefined;
}

export function getMongoConnectionState() {
  const now = Date.now();
  const openUntil = globalForMongo.orbinexMongoCircuitOpenUntil || 0;
  const circuitOpen = openUntil > now;
  return {
    configured: isMongoConfigured(),
    connected: Boolean(globalForMongo.orbinexMongoClient),
    circuitOpen,
    nextRetryAt: circuitOpen ? new Date(openUntil).toISOString() : null,
    lastCategory: globalForMongo.orbinexMongoLastCategory || (isMongoConfigured() ? 'UNKNOWN' : 'UNCONFIGURED'),
    lastError: globalForMongo.orbinexMongoLastError || null,
  };
}

function isTransientMongoError(rawMsg: string): boolean {
  const cat = classifyMongoFailure(rawMsg);
  return cat === 'NETWORK_TIMEOUT' || cat === 'UNKNOWN';
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function getMongoClientOptions(): MongoClientOptions {
  const maxPool = Math.max(2, Number(process.env.MONGODB_MAX_POOL_SIZE || 20));
  return {
    maxPoolSize: Number.isFinite(maxPool) ? maxPool : 20,
    minPoolSize: 2,
    serverSelectionTimeoutMS: 5000,
    connectTimeoutMS: 5000,
    socketTimeoutMS: 15000,
    retryWrites: true,
    retryReads: true,
  };
}

export async function getMongoClient(): Promise<MongoClient> {
  const uri = process.env.MONGODB_URI?.trim();
  if (!uri) {
    globalForMongo.orbinexMongoLastCategory = 'UNCONFIGURED';
    throw new Error('MONGODB_URI is not configured in environment.');
  }
  if (globalForMongo.orbinexMongoClient) {
    return globalForMongo.orbinexMongoClient;
  }

  const now = Date.now();
  if (
    globalForMongo.orbinexMongoCircuitOpenUntil &&
    now < globalForMongo.orbinexMongoCircuitOpenUntil &&
    globalForMongo.orbinexMongoLastError
  ) {
    throw new Error(globalForMongo.orbinexMongoLastError);
  }

  if (!globalForMongo.orbinexMongoPromise) {
    globalForMongo.orbinexMongoPromise = (async () => {
      let lastErr: unknown;
      for (let attempt = 0; attempt <= MAX_CONNECT_RETRIES; attempt += 1) {
        const client = new MongoClient(uri, getMongoClientOptions());
        try {
          const connected = await client.connect();
          globalForMongo.orbinexMongoClient = connected;
          globalForMongo.orbinexMongoCircuitOpenUntil = 0;
          globalForMongo.orbinexMongoLastError = null;
          globalForMongo.orbinexMongoLastCategory = 'OK';
          return connected;
        } catch (err) {
          lastErr = err;
          await client.close().catch(() => {});
          const msg = sanitizeMongoErrorMessage(err instanceof Error ? err.message : String(err));
          if (attempt < MAX_CONNECT_RETRIES && isTransientMongoError(msg)) {
            await sleep(150 * Math.pow(2, attempt));
            continue;
          }
          break;
        }
      }
      const safeMsg = sanitizeMongoErrorMessage(lastErr instanceof Error ? lastErr.message : String(lastErr));
      const cat = classifyMongoFailure(safeMsg);
      globalForMongo.orbinexMongoLastError = safeMsg;
      globalForMongo.orbinexMongoLastCategory = cat;
      globalForMongo.orbinexMongoCircuitOpenUntil =
        Date.now() + (isTransientMongoError(safeMsg) ? TRANSIENT_COOLDOWN_MS : CIRCUIT_COOLDOWN_MS);
      throw lastErr;
    })().finally(() => {
      globalForMongo.orbinexMongoPromise = undefined;
    });
  }
  return globalForMongo.orbinexMongoPromise;
}

export async function getMongoDb(): Promise<Db> {
  const client = await getMongoClient();
  return client.db(getMongoDatabaseName());
}

export function verifyWriteAcknowledged<T extends { acknowledged?: boolean }>(res: T, opLabel: string): T {
  if (!res || res.acknowledged !== true) {
    throw new Error(`MongoDB write for ${opLabel} was not acknowledged by the server.`);
  }
  return res;
}

export async function resolveMongoDbWithStatus(): Promise<{
  db: Db | null;
  storageMode: 'MONGODB_ATLAS' | 'ISOLATED_LOCAL_STORE';
  atlasConnected: boolean;
  configured: boolean;
  database: string;
  failureCategory: MongoFailureCategory;
  remediation: string | null;
  note: string;
}> {
  const database = getMongoDatabaseName();
  if (!isMongoConfigured()) {
    return {
      db: null,
      storageMode: 'ISOLATED_LOCAL_STORE',
      atlasConnected: false,
      configured: false,
      database,
      failureCategory: 'UNCONFIGURED',
      remediation: buildAtlasRemediationHint('UNCONFIGURED'),
      note: 'MONGODB_URI is not configured. Operating on isolated local store; live MongoDB Atlas persistence is pending configuration.',
    };
  }
  try {
    const db = await getMongoDb();
    return {
      db,
      storageMode: 'MONGODB_ATLAS',
      atlasConnected: true,
      configured: true,
      database,
      failureCategory: 'OK',
      remediation: null,
      note: 'Connected to MongoDB Atlas database.',
    };
  } catch (err) {
    const msg = sanitizeMongoErrorMessage(err instanceof Error ? err.message : String(err));
    const cat = classifyMongoFailure(msg);
    return {
      db: null,
      storageMode: 'ISOLATED_LOCAL_STORE',
      atlasConnected: false,
      configured: true,
      database,
      failureCategory: cat,
      remediation: buildAtlasRemediationHint(cat),
      note: `MongoDB connection failed (${msg}); isolated fallback store active.`,
    };
  }
}

export async function ensureAllCollectionsAndIndexes(
  db?: Db,
  includeExtendedModules = false,
): Promise<{
  createdCollections: string[];
  updatedValidators: string[];
  indexesEnsured: number;
}> {
  const targetDb = db || (await getMongoDb());
  const existingInfos = await targetDb.listCollections({}, { nameOnly: true }).toArray();
  const existingNames = new Set(existingInfos.map((c) => c.name));

  const specs = includeExtendedModules ? ALL_ORBINEX_COLLECTIONS : ORBINEX_COLLECTIONS;
  const createdCollections: string[] = [];
  const updatedValidators: string[] = [];
  let indexesEnsured = 0;

  for (const spec of specs) {
    if (!existingNames.has(spec.name)) {
      await targetDb.createCollection(spec.name, {
        validator: spec.validator,
        validationLevel: 'moderate',
        validationAction: 'error',
      });
      createdCollections.push(spec.name);
    } else {
      await targetDb.command({
        collMod: spec.name,
        validator: spec.validator,
        validationLevel: 'moderate',
        validationAction: 'error',
      });
      updatedValidators.push(spec.name);
    }
    if (spec.indexes.length > 0) {
      await targetDb.collection(spec.name).createIndexes(spec.indexes);
      indexesEnsured += spec.indexes.length;
    }
  }
  return { createdCollections, updatedValidators, indexesEnsured };
}

export async function runIsolatedCrudSelfTest(db?: Db): Promise<{
  ok: boolean;
  pingOk: boolean;
  insertedAcknowledged: boolean;
  readMatched: boolean;
  updatedAcknowledged: boolean;
  deletedAcknowledged: boolean;
  absentAfterDelete: boolean;
  error: string | null;
}> {
  const probeId = `probe_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    const targetDb = db || (await getMongoDb());
    const ping = await targetDb.admin().command({ ping: 1 });
    const pingOk = Boolean(ping && ping.ok === 1);
    const col = targetDb.collection('_orbinex_health_probe');
    const ins = verifyWriteAcknowledged(
      await col.insertOne({ probeId, createdAt: new Date().toISOString(), status: 'created' }),
      'probe.insertOne',
    );
    const readDoc = await col.findOne({ probeId });
    const upd = verifyWriteAcknowledged(
      await col.updateOne({ probeId }, { $set: { status: 'updated' } }),
      'probe.updateOne',
    );
    const readUpdated = await col.findOne({ probeId });
    const del = verifyWriteAcknowledged(await col.deleteOne({ probeId }), 'probe.deleteOne');
    const afterDel = await col.findOne({ probeId });
    return {
      ok: Boolean(pingOk && ins.acknowledged && readDoc && upd.acknowledged && readUpdated?.status === 'updated' && del.acknowledged && !afterDel),
      pingOk,
      insertedAcknowledged: Boolean(ins.acknowledged),
      readMatched: Boolean(readDoc && readUpdated?.status === 'updated'),
      updatedAcknowledged: Boolean(upd.acknowledged),
      deletedAcknowledged: Boolean(del.acknowledged),
      absentAfterDelete: !afterDel,
      error: null,
    };
  } catch (err) {
    return {
      ok: false,
      pingOk: false,
      insertedAcknowledged: false,
      readMatched: false,
      updatedAcknowledged: false,
      deletedAcknowledged: false,
      absentAfterDelete: false,
      error: sanitizeMongoErrorMessage(err instanceof Error ? err.message : String(err)),
    };
  }
}

export async function checkMongoHealth(): Promise<MongoHealthStatus> {
  const dbName = getMongoDatabaseName();
  if (!isMongoConfigured()) {
    return {
      ok: false,
      configured: false,
      connected: false,
      storageMode: 'ISOLATED_LOCAL_STORE',
      database: dbName,
      collectionCount: 0,
      missingCollections: ORBINEX_COLLECTIONS.map((c) => c.name),
      latencyMs: null,
      error: 'MONGODB_URI environment variable is not set.',
      failureCategory: 'UNCONFIGURED',
      remediation: buildAtlasRemediationHint('UNCONFIGURED'),
      nextRetryAt: null,
      code: 'MONGODB_URI_NOT_CONFIGURED',
    };
  }

  const t0 = Date.now();
  try {
    const db = await getMongoDb();
    await db.admin().command({ ping: 1 });
    const cols = await db.listCollections({}, { nameOnly: true }).toArray();
    const present = new Set(cols.map((c) => c.name));
    const missing = ORBINEX_COLLECTIONS.map((c) => c.name).filter((n) => !present.has(n));
    return {
      ok: true,
      configured: true,
      connected: true,
      storageMode: 'MONGODB_ATLAS',
      database: dbName,
      collectionCount: cols.length,
      missingCollections: missing,
      latencyMs: Date.now() - t0,
      error: null,
      failureCategory: 'OK',
      remediation: null,
      nextRetryAt: null,
      code: 'OK',
    };
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const safeMsg = sanitizeMongoErrorMessage(rawMsg);
    const category = classifyMongoFailure(safeMsg);
    const state = getMongoConnectionState();
    return {
      ok: false,
      configured: true,
      connected: false,
      storageMode: 'ISOLATED_LOCAL_STORE',
      database: dbName,
      collectionCount: 0,
      missingCollections: ORBINEX_COLLECTIONS.map((c) => c.name),
      latencyMs: Date.now() - t0,
      error: safeMsg,
      failureCategory: category,
      remediation: buildAtlasRemediationHint(category),
      nextRetryAt: state.nextRetryAt,
      code: 'MONGODB_CONNECTION_FAILED',
    };
  }
}
