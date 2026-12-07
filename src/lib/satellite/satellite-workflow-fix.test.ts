import { describe, it, expect, afterEach } from 'vitest';
import { validateAndNormalizeAoi, buildLargeAoiSubdivision } from './aoi';
import { buildHistoricalComparison } from './historical-providers';
import { parseSTACFeature, PUBLIC_STAC_PROVIDERS } from './stac-client';
import { POST as reportPost } from '@/app/api/satellite/report/route';
import { POST as analysePost } from '@/app/api/satellite/analyse/route';
import { POST as aoiPost } from '@/app/api/satellite/aoi/route';
import { POST as vhrOrderPost, GET as vhrOrderGet } from '@/app/api/satellite/vhr/order/route';

describe('ORBINEX Satellite Intelligence Workflow Fix & Evidence Gating', () => {
  describe('1. AOI Validation, Closure, CRS & Large-AOI Subdivision', () => {
    it('validates and auto-closes valid polygon coordinates with WGS-84 geodesic area', () => {
      const res = validateAndNormalizeAoi({
        coordinates: [
          [89.88, 25.92],
          [90.08, 25.92],
          [90.08, 26.12],
          [89.88, 26.12], // unclosed last point
        ],
      });
      expect(res.valid).toBe(true);
      expect(res.crs).toBe('EPSG:4326');
      expect(res.normalizedGeometry?.coordinates[0]).toHaveLength(5);
      expect(res.areaKm2).toBeGreaterThan(400);
      expect(res.areaKm2).toBeLessThan(500);
    });

    it('rejects self-intersecting bowtie polygons, bad CRS, and out-of-range coordinates', () => {
      const bowtie = validateAndNormalizeAoi({
        coordinates: [
          [89.0, 25.0],
          [90.0, 26.0],
          [90.0, 25.0],
          [89.0, 26.0],
          [89.0, 25.0],
        ],
      });
      expect(bowtie.valid).toBe(false);
      expect(bowtie.code).toBe('INVALID_AOI');

      const badCrs = validateAndNormalizeAoi({
        bbox: [89.0, 25.0, 90.0, 26.0],
        crs: 'EPSG:32645',
      });
      expect(badCrs.valid).toBe(false);
      expect(badCrs.code).toBe('CRS_MISMATCH');

      const outBounds = validateAndNormalizeAoi({ bbox: [-190, 25, 90, 26] });
      expect(outBounds.valid).toBe(false);
    });

    it('subdivides a ~40,000 km² mega-AOI into deterministic stable tiles and tracks joint coverage', () => {
      const megaBbox: [number, number, number, number] = [88.979, 25.12, 90.981, 26.92];
      const subdiv = buildLargeAoiSubdivision(megaBbox, [], []);
      expect(subdiv.isSubdivided).toBe(true);
      expect(subdiv.totalTiles).toBe(16);
      expect(subdiv.jointCoveragePct).toBe(0);
      expect(subdiv.incompleteCoverageNotice).toContain('16 deterministic tiles');
    });
  });

  describe('2. Date Validation, Public Provider Registry & Commercial Isolation', () => {
    const origAirbus = process.env.AIRBUS_API_KEY;
    const origOneAtlas = process.env.ONEATLAS_API_KEY;

    afterEach(() => {
      if (origAirbus) process.env.AIRBUS_API_KEY = origAirbus;
      else delete process.env.AIRBUS_API_KEY;
      if (origOneAtlas) process.env.ONEATLAS_API_KEY = origOneAtlas;
      else delete process.env.ONEATLAS_API_KEY;
    });

    it('rejects reversed dates cleanly with INVALID_DATE_RANGE', async () => {
      const pair = await buildHistoricalComparison(26.02, 89.98, '2024-01-15', '2020-01-15', 'Sentinel-2', 5);
      expect(pair.error?.code).toBe('INVALID_DATE_RANGE');
      expect(pair.before.hasValidObservation).toBe(false);
      expect(pair.after.hasValidObservation).toBe(false);
      expect(pair.spatialAlignmentStatus).toBe('UNAVAILABLE');
    });

    it('strictly blocks mixing public Sentinel-2 imagery into unconfigured Commercial VHR slots', async () => {
      delete process.env.AIRBUS_API_KEY;
      delete process.env.ONEATLAS_API_KEY;

      const pair = await buildHistoricalComparison(26.02, 89.98, '2020-01-15', '2024-01-15', 'Pléiades Neo', 5);
      expect(pair.before.hasValidObservation).toBe(false);
      expect(pair.after.hasValidObservation).toBe(false);
      expect(pair.before.unavailabilityCode).toBe('COMMERCIAL_CREDENTIALS_MISSING');
      expect(pair.error?.code).toBe('COMMERCIAL_CREDENTIALS_MISSING');
    });

    it('extracts Sentinel-2 PB 05.00 baseline metadata and band availability from STAC items', () => {
      expect(PUBLIC_STAC_PROVIDERS.map((p) => p.id)).toContain('copernicus-cdse-stac');
      const s = parseSTACFeature({
        id: 'S2B_MSIL2A_20240119T044119_N0510_R033_T45RZJ_20240119T081000',
        collection: 'sentinel-2-l2a',
        bbox: [89.8, 25.8, 90.2, 26.2],
        properties: { datetime: '2024-01-19T04:41:19Z', 'eo:cloud_cover': 2.5, 's2:processing_baseline': '05.10' },
        assets: {
          thumbnail: { href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/thumb.jpg' },
          visual: { href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/TCI.tif' },
          nir: { href: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/B08.tif' },
        },
      });
      expect(s?.metadata.processingBaseline).toBe('05.10');
      expect(s?.metadata.pb05OffsetApplied).toBe(true);
      expect(s?.availableBands).toContain('nir');
      expect(s?.lifecycleState).toBe('ASSET_ACCESSIBLE');
    });
  });

  describe('3. Evidence-Gated PDF Report, Change Preconditions & API Routes', () => {
    it('blocks FULL_INTELLIGENCE_DOSSIER with HTTP 422 when observations are unavailable, and serves AVAILABILITY_REPORT PDF', async () => {
      const blockedRes = await reportPost(
        new Request('http://localhost/api/satellite/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestedMode: 'FULL_INTELLIGENCE_DOSSIER',
            aoi: { name: 'Dhubri AOI', lat: 26.02, lng: 89.98, bbox: [89.9, 25.9, 90.1, 26.1] },
            beforeObservation: { sceneId: 'UNSPECIFIED_BEFORE_SCENE' },
            afterObservation: { sceneId: 'UNSPECIFIED_AFTER_SCENE' },
          }),
        })
      );
      expect(blockedRes.status).toBe(422);
      const errJson = await blockedRes.json();
      expect(errJson.errorCode).toBe('REPORT_EVIDENCE_INCOMPLETE');

      const availRes = await reportPost(
        new Request('http://localhost/api/satellite/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            requestedMode: 'AVAILABILITY_REPORT',
            aoi: { name: 'Dhubri AOI', lat: 26.02, lng: 89.98, bbox: [89.9, 25.9, 90.1, 26.1] },
            beforeObservation: {
              sceneId: 'UNSPECIFIED_BEFORE_SCENE',
              targetDate: '2020-01-15',
              unavailabilityCode: 'NO_SCENES_IN_TEMPORAL_WINDOW',
              unavailabilityReason: 'Test unavailability note',
            },
            afterObservation: {
              sceneId: 'UNSPECIFIED_AFTER_SCENE',
              targetDate: '2024-01-15',
              unavailabilityCode: 'CLOUD_THRESHOLD_EXCEEDED',
            },
          }),
        })
      );
      expect(availRes.status).toBe(200);
      expect(availRes.headers.get('content-type')).toBe('application/pdf');
      const buf = Buffer.from(await availRes.arrayBuffer());
      expect(buf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
    });

    it('rejects reversed or identical pairs in /api/satellite/analyse', async () => {
      const revRes = await analysePost(
        new Request('http://localhost/api/satellite/analyse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            beforeUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/a.png',
            afterUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/b.png',
            beforeDate: '2024-01-15',
            afterDate: '2020-01-15',
          }),
        })
      );
      expect(revRes.status).toBe(400);
      expect((await revRes.json()).errorCode).toBe('INVALID_DATE_RANGE');

      const identRes = await analysePost(
        new Request('http://localhost/api/satellite/analyse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            beforeUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/same.png',
            afterUrl: 'https://sentinel-cogs.s3.us-west-2.amazonaws.com/same.png',
            beforeDate: '2020-01-15',
            afterDate: '2024-01-15',
          }),
        })
      );
      expect(identRes.status).toBe(400);
      expect((await identRes.json()).errorCode).toBe('IDENTICAL_OBSERVATIONS');
    });

    it('validates AOI via /api/satellite/aoi and persists commercial VHR order-prep authorization audit log', async () => {
      const aoiRes = await aoiPost(
        new Request('http://localhost/api/satellite/aoi', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bbox: [88.979, 25.12, 90.981, 26.92], save: false }),
        })
      );
      expect(aoiRes.status).toBe(200);
      const aoiData = await aoiRes.json();
      expect(aoiData.aoiSubdivision.totalTiles).toBe(16);

      const vhrRes = await vhrOrderPost(
        new Request('http://localhost/api/satellite/vhr/order', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            providerId: 'airbus-neo',
            areaKm2: 25,
            bbox: [89.9, 25.9, 90.1, 26.1],
            humanApprovalSigned: true,
            signedByAnalyst: 'test-analyst',
          }),
        })
      );
      expect(vhrRes.status).toBe(200);
      const vhrData = await vhrRes.json();
      expect(vhrData.orderId).toContain('vhr-prep-');
      expect(vhrData.safetyInterlock.automatedBillingPrevented).toBe(true);

      const getRes = await vhrOrderGet(new Request(`http://localhost/api/satellite/vhr/order?orderId=${vhrData.orderId}`));
      expect(getRes.status).toBe(200);
    });
  });
});
