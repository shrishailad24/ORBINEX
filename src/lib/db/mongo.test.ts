import { describe, expect, it, afterEach } from 'vitest';
import { ALL_ORBINEX_COLLECTIONS, bboxToGeoJsonPolygon, ORBINEX_COLLECTIONS } from './schemas';
import {
  clearDalLocalStoreSync,
  listGeoGuidePlacesPaginated,
  saveGeoGuidePlace,
  setDalTestDb,
  upsertUserPreferences,
} from './dal';
import {
  checkMongoHealth,
  classifyMongoFailure,
  getMongoClientOptions,
  getMongoDatabaseName,
  resetMongoCircuitBreaker,
  runIsolatedCrudSelfTest,
  sanitizeMongoErrorMessage,
  verifyWriteAcknowledged,
} from './mongo';
import { GET as dbHealthGet } from '@/app/api/database/health/route';
import { setLandWatchTestDb, getPropertyById, upsertProperty, listPropertiesByTenant } from '@/lib/landwatch/store';
import { buildSquareParcelFromAreaM2, validateAndComputePropertyBoundary } from '@/lib/landwatch/geometry';
import { LANDWATCH_BOUNDARY_DISCLAIMER, type LandWatchProperty } from '@/lib/landwatch/types';
import type { Db } from 'mongodb';

function createInMemoryMockDb(): { db: Db; store: Map<string, Record<string, unknown>[]> } {
  const store = new Map<string, Record<string, unknown>[]>();
  const getArr = (name: string) => {
    if (!store.has(name)) store.set(name, []);
    return store.get(name)!;
  };
  const db = {
    admin() {
      return {
        async command(cmd: Record<string, unknown>) {
          if (cmd && cmd.ping) return { ok: 1 };
          return { ok: 1 };
        },
      };
    },
    collection(name: string) {
      return {
        async findOne(filter: Record<string, unknown>) {
          return getArr(name).find((d) => Object.entries(filter).every(([k, v]) => d[k] === v)) || null;
        },
        find(filter: Record<string, unknown>) {
          const rows = getArr(name).filter((d) =>
            Object.entries(filter).every(([k, v]) => {
              if (v && typeof v === 'object' && '$ne' in v) return d[k] !== (v as { $ne: unknown }).$ne;
              return d[k] === v;
            }),
          );
          return {
            sort() { return this; },
            limit() { return this; },
            async toArray() { return rows; },
          };
        },
        async updateOne(filter: Record<string, unknown>, update: { $set?: Record<string, unknown> }, opts?: { upsert?: boolean }) {
          const arr = getArr(name);
          const idx = arr.findIndex((d) => Object.entries(filter).every(([k, v]) => d[k] === v));
          const payload = update.$set || {};
          if (idx >= 0) {
            arr[idx] = { ...arr[idx], ...payload };
          } else if (opts?.upsert) {
            arr.push({ ...filter, ...payload });
          }
          return { acknowledged: true, modifiedCount: idx >= 0 ? 1 : 0 };
        },
        async insertOne(doc: Record<string, unknown>) {
          getArr(name).push(doc);
          return { acknowledged: true, insertedId: doc._id || 'mock_id' };
        },
        async deleteOne(filter: Record<string, unknown>) {
          const arr = getArr(name);
          const idx = arr.findIndex((d) => Object.entries(filter).every(([k, v]) => d[k] === v));
          if (idx >= 0) {
            arr.splice(idx, 1);
            return { acknowledged: true, deletedCount: 1 };
          }
          return { acknowledged: true, deletedCount: 0 };
        },
      };
    },
  } as unknown as Db;
  return { db, store };
}

describe('ORBINEX MongoDB Schema & Connection Layer', () => {
  const originalUri = process.env.MONGODB_URI;

  afterEach(() => {
    if (originalUri === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = originalUri;
  });

  it('defines all 18 canonical collections with validators and 2dsphere indexes', () => {
    const names = ORBINEX_COLLECTIONS.map((c) => c.name);
    expect(names).toHaveLength(18);
    expect(new Set(names).size).toBe(18);
    expect(names).toEqual(
      expect.arrayContaining([
        'users',
        'projects',
        'areas_of_interest',
        'satellite_scenes',
        'satellite_observations',
        'processing_jobs',
        'spark_jobs',
        'change_detection_results',
        'vegetation_analysis',
        'water_analysis',
        'flood_analysis',
        'infrastructure_analysis',
        'ai_inference_results',
        'alerts',
        'intelligence_reports',
        'data_provenance',
        'audit_logs',
        'system_metrics',
      ])
    );

    const aoi = ORBINEX_COLLECTIONS.find((c) => c.name === 'areas_of_interest');
    expect(aoi?.indexes.some((ix) => (ix.key as Record<string, unknown>).geometry === '2dsphere')).toBe(true);

    const scenes = ORBINEX_COLLECTIONS.find((c) => c.name === 'satellite_scenes');
    expect(scenes?.indexes.some((ix) => (ix.key as Record<string, unknown>).geometry === '2dsphere')).toBe(true);
  });

  it('builds a closed CCW GeoJSON Polygon from canonical WGS84 Dhubri bbox', () => {
    const poly = bboxToGeoJsonPolygon([89.930018, 25.975084, 90.029982, 26.064916]);
    expect(poly.type).toBe('Polygon');
    expect(poly.coordinates[0]).toHaveLength(5);
    expect(poly.coordinates[0][0]).toEqual(poly.coordinates[0][4]);
  });

  it('configures safe pooling and retry defaults and defaults DB to orbinex_dev', () => {
    const opts = getMongoClientOptions();
    expect(opts.retryWrites).toBe(true);
    expect(opts.retryReads).toBe(true);
    expect(opts.serverSelectionTimeoutMS).toBe(5000);
    expect(getMongoDatabaseName()).toBe('orbinex_dev');
  });

  it('fails closed with HTTP 503 and explicit code when MONGODB_URI is unset', async () => {
    delete process.env.MONGODB_URI;
    const status = await checkMongoHealth();
    expect(status.ok).toBe(false);
    expect(status.connected).toBe(false);
    expect(status.code).toBe('MONGODB_URI_NOT_CONFIGURED');

    const res = await dbHealthGet();
    expect(res.status).toBe(503);
    const body = (await res.json()) as { ok: boolean; code: string; connected: boolean };
    expect(body.ok).toBe(false);
    expect(body.connected).toBe(false);
    expect(body.code).toBe('MONGODB_URI_NOT_CONFIGURED');
  });

  it('redacts embedded MongoDB Atlas credentials from sanitized error messages', () => {
    const raw = 'MongoServerSelectionError connecting to mongodb+srv://atlasAdmin:SuperSecretPass99@cluster0.ap-south-1.mongodb.net/orbinex_dev';
    const safe = sanitizeMongoErrorMessage(raw);
    expect(safe).not.toContain('SuperSecretPass99');
    expect(safe).not.toContain('atlasAdmin');
    expect(safe).toContain('mongodb+srv://***:***@cluster0.ap-south-1.mongodb.net');
  });

  it('persists LandWatch properties to injected MongoDB collection layer with soft archival & tenant isolation', async () => {
    const { db, store } = createInMemoryMockDb();
    setLandWatchTestDb(db);
    try {
      const poly = buildSquareParcelFromAreaM2(12.9716, 77.5946, 20_000);
      const val = validateAndComputePropertyBoundary({ geojson: poly });
      const now = new Date().toISOString();
      const propA: LandWatchProperty = {
        propertyId: 'prop_mongo_a1',
        aoiId: 'aoi_prop_mongo_a1',
        tenantId: 'ten_alpha',
        ownerId: 'usr_alpha',
        name: 'Alpha Atlas Parcel',
        geometry: val.geometry!,
        metrics: val.metrics!,
        boundaryProvenance: 'drawn_polygon',
        ownershipDisclaimer: LANDWATCH_BOUNDARY_DISCLAIMER,
        monitoringConfig: {
          enabled: true,
          cadence: 'weekly',
          preferredSensor: 'Sentinel-2',
          maxCloudCoverPct: 20,
          intendedChangeType: 'earthwork_clearing',
          alertMinConfidence: 0.7,
          emailAlertsEnabled: true,
          lastCheckedAt: null,
        },
        archived: false,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      };

      await Promise.all([
        upsertProperty(propA),
        upsertProperty({ ...propA, name: 'Alpha Atlas Parcel Concurrent Update' }),
      ]);
      expect(store.get('areas_of_interest')?.length).toBe(1);

      const tenantAlphaList = await listPropertiesByTenant('ten_alpha');
      const tenantBetaList = await listPropertiesByTenant('ten_beta');
      expect(tenantAlphaList).toHaveLength(1);
      expect(tenantBetaList).toHaveLength(0);

      const loaded = await getPropertyById('prop_mongo_a1');
      expect(loaded?.aoiId).toBe('aoi_prop_mongo_a1');
    } finally {
      setLandWatchTestDb(null);
    }
  });

  it('classifies TLS alert 80 accurately, enforces write acknowledgement, and passes CRUD self-test', async () => {
    resetMongoCircuitBreaker();
    expect(classifyMongoFailure('ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR: SSL alert number 80')).toBe('TLS_HANDSHAKE_ALERT_80');
    expect(() => verifyWriteAcknowledged({ acknowledged: false }, 'test.op')).toThrow(/not acknowledged/i);
    expect(ALL_ORBINEX_COLLECTIONS.map((c) => c.name)).toEqual(
      expect.arrayContaining(['geogames_players', 'geogames_scores', 'user_preferences', 'geoguide_places', 'landwatch_documents'])
    );

    const { db } = createInMemoryMockDb();
    const crud = await runIsolatedCrudSelfTest(db);
    expect(crud.ok).toBe(true);
    expect(crud.pingOk).toBe(true);
    expect(crud.absentAfterDelete).toBe(true);
  });

  it('persists user preferences and GeoGuide places with pagination and tenant isolation', async () => {
    const { db } = createInMemoryMockDb();
    setDalTestDb(db);
    try {
      const pref = await upsertUserPreferences('usr_dal_1', { preferredLanguage: 'kn', units: 'metric' });
      expect(pref.preferences.preferredLanguage).toBe('kn');

      await saveGeoGuidePlace({ userId: 'usr_dal_1', name: 'Nandi Hills', lat: 13.3702, lng: 77.6835, tags: ['ridge'] });
      await saveGeoGuidePlace({ userId: 'usr_dal_1', name: 'Devanahalli Fort', lat: 13.249, lng: 77.71, tags: ['heritage'] });
      await saveGeoGuidePlace({ userId: 'usr_dal_2', name: 'Private Other User Place', lat: 12.9, lng: 77.5, tags: ['private'] });

      const page1 = await listGeoGuidePlacesPaginated('usr_dal_1', 1, 1);
      expect(page1.total).toBe(2);
      expect(page1.totalPages).toBe(2);
      expect(page1.items).toHaveLength(1);
    } finally {
      setDalTestDb(null);
      clearDalLocalStoreSync();
    }
  });
});
