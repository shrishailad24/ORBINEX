import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { POST as registerPost } from '@/app/api/customers/register/route';
import { POST as propertiesPost } from '@/app/api/properties/route';
import { GET as docsGet, POST as docsPost } from '@/app/api/properties/[id]/documents/route';
import { GET as docDownloadGet } from '@/app/api/properties/[id]/documents/[docId]/route';
import { GET as alertsGet } from '@/app/api/alerts/route';
import { GET as alertDetailGet } from '@/app/api/alerts/[id]/route';
import { POST as alertVerifyPost } from '@/app/api/alerts/[id]/verify/route';
import { GET as notifGet, POST as notifPost } from '@/app/api/notifications/route';
import { GET as reportGet } from '@/app/api/properties/[id]/report/route';
import { extractKmlTextFromKmzBuffer } from './documents';
import { parseKmlBoundaryCoordinates, validateUploadedBoundaryFile } from './geometry';
import { clearIsolatedStoreSync, getLandWatchDocumentById } from './store';
import {
  runPropertyMonitoringCheck,
  runScheduledMonitoringSweep,
  type LandWatchAnalysisExecutor,
  type LandWatchCatalogAdapter,
} from './workflow';
import type { LandWatchProperty } from './types';
import type { SatelliteScene } from '@/lib/satellite/types';

function makeJsonReq(url: string, method: string, body?: unknown, headersExtra: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { ...headersExtra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function buildMinimalZipSingleDeflateEntry(filename: string, content: string): Buffer {
  const nameBuf = Buffer.from(filename, 'utf-8');
  const rawBuf = Buffer.from(content, 'utf-8');
  const deflated = zlib.deflateRawSync(rawBuf);
  const header = Buffer.alloc(30 + nameBuf.length);
  header.writeUInt32LE(0x04034b50, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(8, 8); // deflate
  header.writeUInt32LE(deflated.length, 18);
  header.writeUInt32LE(rawBuf.length, 22);
  header.writeUInt16LE(nameBuf.length, 26);
  header.writeUInt16LE(0, 28);
  nameBuf.copy(header, 30);
  return Buffer.concat([header, deflated]);
}

function makeScene(id: string, datetime: string): SatelliteScene {
  return {
    id,
    platform: 'Sentinel-2',
    modality: 'optical',
    collection: 'sentinel-2-l2a',
    datetime,
    cloudCover: 3.0,
    bbox: [77.6, 13.15, 77.75, 13.3],
    coordinates: [
      [77.6, 13.3],
      [77.75, 13.3],
      [77.75, 13.15],
      [77.6, 13.15],
    ],
    thumbnailUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/example/thumb.jpg',
    visualUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/example/TCI.tif',
    aoiCoveragePct: 100,
    availableBands: ['B02', 'B03', 'B04', 'B08', 'B11', 'B12'],
    metadata: { resolutionMeters: 10, crs: 'EPSG:32643' },
  };
}

describe('ORBINEX LandWatch — Personal Land Protection End-to-End Workflow', () => {
  const tmpStore = path.join(os.tmpdir(), `orbinex_lw_prot_${process.pid}.json`);
  const tmpVault = path.join(os.tmpdir(), `orbinex_lw_vault_${process.pid}`);
  const origStoreEnv = process.env.ORBINEX_LANDWATCH_STORE_PATH;
  const origVaultEnv = process.env.ORBINEX_LANDWATCH_DOC_DIR;
  const origSecretEnv = process.env.ORBINEX_AUTH_SECRET;
  const origMongoEnv = process.env.MONGODB_URI;

  beforeEach(() => {
    process.env.ORBINEX_LANDWATCH_STORE_PATH = tmpStore;
    process.env.ORBINEX_LANDWATCH_DOC_DIR = tmpVault;
    process.env.ORBINEX_AUTH_SECRET = 'test-personal-land-protection-secret-32chars';
    delete process.env.MONGODB_URI;
    clearIsolatedStoreSync();
  });

  afterEach(async () => {
    clearIsolatedStoreSync();
    await fsp.rm(tmpVault, { recursive: true, force: true }).catch(() => {});
    if (origStoreEnv) process.env.ORBINEX_LANDWATCH_STORE_PATH = origStoreEnv;
    else delete process.env.ORBINEX_LANDWATCH_STORE_PATH;
    if (origVaultEnv) process.env.ORBINEX_LANDWATCH_DOC_DIR = origVaultEnv;
    else delete process.env.ORBINEX_LANDWATCH_DOC_DIR;
    if (origSecretEnv) process.env.ORBINEX_AUTH_SECRET = origSecretEnv;
    else delete process.env.ORBINEX_AUTH_SECRET;
    if (origMongoEnv) process.env.MONGODB_URI = origMongoEnv;
    else delete process.env.MONGODB_URI;
  });

  it('validates KML and KMZ boundary uploads cleanly', () => {
    const sampleKml = `<kml><Document><Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>
      77.6700,13.2080,0 77.6740,13.2080,0 77.6740,13.2120,0 77.6700,13.2120,0 77.6700,13.2080,0
    </coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document></kml>`;
    const parsed = parseKmlBoundaryCoordinates(sampleKml);
    expect(parsed).toHaveLength(5);

    const kmlCheck = validateUploadedBoundaryFile({
      filename: 'farm_plot.kml',
      mimeType: 'application/vnd.google-earth.kml+xml',
      rawText: sampleKml,
      byteSize: Buffer.byteLength(sampleKml, 'utf-8'),
    });
    expect(kmlCheck.valid).toBe(true);
    expect(kmlCheck.metrics!.areaM2).toBeGreaterThan(150_000);

    const kmzBuf = buildMinimalZipSingleDeflateEntry('doc.kml', sampleKml);
    const extracted = extractKmlTextFromKmzBuffer(kmzBuf);
    expect(extracted).toContain('<coordinates>');
  });

  it('runs complete protection lifecycle: register -> private doc -> detect -> dedup alert -> notify -> owner verify -> report', async () => {
    // 1. Register Owner & Separate Tenant Attacker
    const regOwner = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'owner.blr@orbinex.test',
        password: 'ProtectMyLand2026!',
        displayName: 'Landowner Bengaluru',
      }),
    );
    const ownerTok = (await regOwner.json()).token as string;

    const regOther = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'intruder@orbinex.test',
        password: 'OtherUser2026!',
        displayName: 'Other User',
      }),
    );
    const otherTok = (await regOther.json()).token as string;

    // 2. Register property with location details, monitoring focus & notification consent
    const regPropRes = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        {
          name: 'Devanahalli Farm Plot #14',
          propertyType: 'agricultural',
          locationDetails: {
            country: 'India',
            state: 'Karnataka',
            district: 'Bengaluru Rural',
            cityVillage: 'Devanahalli',
            surveyNumber: 'Sy. 114/2B',
          },
          bbox: [77.672, 13.208, 77.675, 13.211],
          monitoringFocus: ['possible_encroachment', 'new_construction'],
          monitoringConfig: {
            enabled: true,
            cadence: 'weekly',
            preferredSensor: 'Sentinel-2',
            alertMinConfidence: 0.65,
          },
          notificationPreferences: {
            consentGranted: true,
            inApp: true,
            email: true,
            sms: true,
            phoneE164: '+919800000001',
          },
        },
        { Authorization: `Bearer ${ownerTok}` },
      ),
    );
    expect(regPropRes.status).toBe(201);
    const property = (await regPropRes.json()).property as LandWatchProperty;
    expect(property.locationDetails?.surveyNumber).toBe('Sy. 114/2B');
    expect(property.notificationPreferences?.consentGranted).toBe(true);

    // 3. Upload private encrypted ownership document -> owner can download; intruder blocked with 403
    const secretPdfText = 'CONFIDENTIAL_DEED_SY_114_2B_OWNER_RECORD';
    const upDocRes = await docsPost(
      makeJsonReq(
        `http://localhost:3000/api/properties/${property.propertyId}/documents`,
        'POST',
        {
          filename: 'land_deed.txt',
          mimeType: 'text/plain',
          category: 'ownership_document',
          contentBase64: Buffer.from(secretPdfText, 'utf-8').toString('base64'),
          notes: 'Owner reference extract',
        },
        { Authorization: `Bearer ${ownerTok}` },
      ),
      { params: Promise.resolve({ id: property.propertyId }) },
    );
    expect(upDocRes.status).toBe(201);
    const upDocJson = await upDocRes.json();
    expect(upDocJson.document.encryptedAtRest).toBe(true);

    const storedDocMeta = await getLandWatchDocumentById(upDocJson.document.documentId);
    const rawCiphertext = await fsp.readFile(path.join(tmpVault, storedDocMeta!.storageKey));
    expect(rawCiphertext.toString('utf-8')).not.toContain('CONFIDENTIAL_DEED');

    const crossDocGet = await docsGet(
      new Request(`http://localhost:3000/api/properties/${property.propertyId}/documents`, {
        headers: { Authorization: `Bearer ${otherTok}` },
      }),
      { params: Promise.resolve({ id: property.propertyId }) },
    );
    expect(crossDocGet.status).toBe(403);

    const ownerDocDownload = await docDownloadGet(
      new Request(`http://localhost:3000/api/properties/${property.propertyId}/documents/${upDocJson.document.documentId}`, {
        headers: { Authorization: `Bearer ${ownerTok}` },
      }),
      { params: Promise.resolve({ id: property.propertyId, docId: upDocJson.document.documentId }) },
    );
    expect(ownerDocDownload.status).toBe(200);
    expect(await ownerDocDownload.text()).toBe(secretPdfText);

    // 4. Execute satellite monitoring detection with real candidate polygon box -> emits alert + notifications
    let afterCounter = 1;
    const mockCatalog: LandWatchCatalogAdapter = {
      async searchScenes() {
        const idA = 'S2B_BLR_20250101';
        const idB = `S2A_BLR_2025020${afterCounter}`;
        return {
          ok: true,
          providerName: 'Element84 Earth Search STAC',
          scenes: [makeScene(idB, `2025-02-0${afterCounter}T05:10:00Z`), makeScene(idA, '2025-01-01T05:10:00Z')],
        };
      },
    };
    const mockExecutor: LandWatchAnalysisExecutor = {
      async execute() {
        return {
          ok: true,
          coRegistrationStatus: 'GOOD',
          rmsePixels: 0.22,
          validOverlapPct: 98.5,
          changedPct: 12.4,
          changedAreaM2: 450,
          confidence: 0.86,
          uncertainty: 0.14,
          beforeImageUrl: '/api/satellite/asset?file=before.png',
          afterImageUrl: '/api/satellite/asset?file=after.png',
          heatmapUrl: '/api/satellite/asset?file=heat.png',
          changeBreakdown: { builtupDisturbancePct: 8.5, vegetationLossPct: 2.1, waterShiftPct: 0 },
          candidateBoxes: [{ x0: 0.3, y0: 0.3, x1: 0.65, y1: 0.65, changeDensity: 0.72, categoryHint: 'new_construction_like' }],
          sparkJobId: null,
          sparkStatus: 'SKIPPED',
        };
      },
    };

    const run1 = await runPropertyMonitoringCheck({
      property,
      actorId: property.ownerId,
      actorRole: 'landwatch_user',
      catalogAdapter: mockCatalog,
      analysisExecutor: mockExecutor,
      runInlineForTest: true,
    });
    expect(run1.observation.lifecycleStatus).toBe('POSSIBLE_CHANGE');
    expect(run1.observation.alertId).toBeTruthy();

    // Verify Alert list, Alert Details, Notification delivery log (never claims fabricated SMS/Email without keys)
    const alertsListRes = await alertsGet(
      new Request('http://localhost:3000/api/alerts', { headers: { Authorization: `Bearer ${ownerTok}` } }),
    );
    expect(alertsListRes.status).toBe(200);
    const alertsJson = await alertsListRes.json();
    expect(alertsJson.unresolvedCount).toBe(1);
    const alertId = alertsJson.alerts[0].alertId as string;

    const detailRes = await alertDetailGet(
      new Request(`http://localhost:3000/api/alerts/${alertId}`, { headers: { Authorization: `Bearer ${ownerTok}` } }),
      { params: Promise.resolve({ id: alertId }) },
    );
    expect(detailRes.status).toBe(200);
    const detailJson = await detailRes.json();
    expect(detailJson.detection.boundaryRelation).toBe('INSIDE_BOUNDARY');
    expect(detailJson.verificationHistory.map((e: { action: string }) => e.action)).toEqual(
      expect.arrayContaining(['DETECTED', 'QUALITY_CHECK', 'PRELIMINARY_ALERT', 'OWNER_NOTIFIED']),
    );

    const notifsRes = await notifGet(
      new Request('http://localhost:3000/api/notifications', { headers: { Authorization: `Bearer ${ownerTok}` } }),
    );
    const notifsJson = await notifsRes.json();
    const inAppN = notifsJson.notifications.find((n: { channel: string }) => n.channel === 'in_app');
    const smsN = notifsJson.notifications.find((n: { channel: string }) => n.channel === 'sms');
    expect(inAppN.status).toBe('DELIVERED');
    expect(smsN.status).toBe('NOT_CONFIGURED');

    // Mark notification read
    const readRes = await notifPost(
      makeJsonReq('http://localhost:3000/api/notifications', 'POST', { notificationId: inAppN.notificationId, action: 'mark_read' }, { Authorization: `Bearer ${ownerTok}` }),
    );
    expect(readRes.status).toBe(200);

    // 5. Repeat pass with same signature triggers Duplicate-Alert Suppression instead of spamming new alerts
    afterCounter = 2;
    const sweep2 = await runScheduledMonitoringSweep({
      actorId: property.ownerId,
      actorRole: 'landwatch_user',
      tenantId: property.tenantId,
      forceAll: true,
      catalogAdapter: mockCatalog,
      analysisExecutor: mockExecutor,
      runInline: true,
    });
    expect(sweep2.checkedCount).toBe(1);

    const alertsAfterDup = await (
      await alertsGet(new Request('http://localhost:3000/api/alerts', { headers: { Authorization: `Bearer ${ownerTok}` } }))
    ).json();
    expect(alertsAfterDup.count).toBe(1);
    expect(alertsAfterDup.alerts[0].suppressedDuplicateCount).toBe(1);

    // 6. Owner verification actions & role enforcement
    const unauthorizedExpert = await alertVerifyPost(
      makeJsonReq(
        `http://localhost:3000/api/alerts/${alertId}/verify`,
        'POST',
        { action: 'EXPERT_FINDING', note: 'Trying to spoof expert role' },
        { Authorization: `Bearer ${ownerTok}` },
      ),
      { params: Promise.resolve({ id: alertId }) },
    );
    expect(unauthorizedExpert.status).toBe(403);

    const verifyOk = await alertVerifyPost(
      makeJsonReq(
        `http://localhost:3000/api/alerts/${alertId}/verify`,
        'POST',
        {
          action: 'MARKED_RESOLVED',
          note: 'Confirmed boundary wall construction with neighbor consent.',
          attachmentDocumentIds: [upDocJson.document.documentId],
        },
        { Authorization: `Bearer ${ownerTok}` },
      ),
      { params: Promise.resolve({ id: alertId }) },
    );
    expect(verifyOk.status).toBe(200);
    const verifyJson = await verifyOk.json();
    expect(verifyJson.alert.verificationStatus).toBe('RESOLVED');

    // 7. Separated Evidence Pack Report
    const repRes = await reportGet(
      new Request(`http://localhost:3000/api/properties/${property.propertyId}/report`, {
        headers: { Authorization: `Bearer ${ownerTok}` },
      }),
      { params: Promise.resolve({ id: property.propertyId }) },
    );
    expect(repRes.status).toBe(200);
    const repJson = await repRes.json();
    expect(repJson.reportSections.observedPhysicalChange.detections).toHaveLength(2);
    expect(repJson.reportSections.ownerStatement).toHaveLength(1);
    expect(repJson.reportSections.legalDetermination.status).toBe('NOT_PROVIDED_BY_ORBINEX');
    expect(repJson.storage.storageMode).toBe('ISOLATED_LOCAL_STORE');
  });
});
