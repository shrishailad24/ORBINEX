import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { getDhubriPilotAoi } from './dhubri-pilot';
import {
  computeGeoJsonPolygonAreaKm2,
  validateDateRange,
  validateGeeAoi,
  validateMaxCloudCover,
} from './validation';
import { atomicWriteFile, withFileLock } from './storage';
import { getPythonBinary } from '@/lib/satellite/image-processor';
import { getCesiumViewerMode } from '@/components/geointel/Cesium3DViewer';
import {
  classifyGeePanelState,
  resolveStudioLayerTileUrl,
  STUDIO_LAYER_CATALOG,
} from '@/components/geointel/GeeIntelligencePanel';

describe('ORBINEX Google Earth Engine & Cesium 3D Complete Unit Tests (GEE-01 to GEE-06)', () => {
  it('derives the approximate Dhubri pilot AOI with verified=false, preserved coordinates, and EPSG:4326 provenance', () => {
    const dhubri = getDhubriPilotAoi(10);
    expect(dhubri.id).toBe('dhubri-assam');
    expect(dhubri.crs).toBe('EPSG:4326');
    expect(dhubri.source).toContain('dhubri-assam');
    expect(dhubri.verified).toBe(false);
    expect(dhubri.isApproximate).toBe(true);
    expect(dhubri.boundaryNote.toLowerCase()).toContain('approximate');
    expect(dhubri.center.lat).toBe(26.02);
    expect(dhubri.center.lng).toBe(89.98);
    expect(dhubri.areaKm2).toBeGreaterThan(350);
    expect(dhubri.geojson.type).toBe('Polygon');
  });

  it('validates GeoJSON ring closure, rejects self-intersecting polygons, and computes actual polygon area', () => {
    const valid = validateGeeAoi({ bbox: [89.88, 25.93, 90.08, 26.11] });
    expect(valid.ok).toBe(true);

    const invalidOrder = validateGeeAoi({ bbox: [90.5, 25.9, 89.8, 26.1] });
    expect(invalidOrder.ok).toBe(false);

    const hugeAoi = validateGeeAoi({ bbox: [70, 10, 85, 25] });
    expect(hugeAoi.ok).toBe(false);

    const invalidPoly = validateGeeAoi({
      geojson: { type: 'Polygon', coordinates: [[[0, 0], [1, 0]]] },
    });
    expect(invalidPoly.ok).toBe(false);

    // Unclosed polygon ring must be rejected
    const unclosed = validateGeeAoi({
      geojson: {
        type: 'Polygon',
        coordinates: [[[89.9, 25.95], [90.05, 25.95], [90.05, 26.08], [89.9, 26.08]]],
      },
    });
    expect(unclosed.ok).toBe(false);

    // Self-intersecting bowtie polygon must be rejected
    const bowtie = validateGeeAoi({
      geojson: {
        type: 'Polygon',
        coordinates: [
          [
            [89.9, 25.95],
            [90.05, 26.08],
            [90.05, 25.95],
            [89.9, 26.08],
            [89.9, 25.95],
          ],
        ],
      },
    });
    expect(bowtie.ok).toBe(false);

    // Triangle covers ~half the bounding box area, not full bbox area
    const rectArea = validateGeeAoi({ bbox: [89.9, 25.95, 90.05, 26.08] });
    const triArea = validateGeeAoi({
      geojson: {
        type: 'Polygon',
        coordinates: [[[89.9, 25.95], [90.05, 25.95], [90.05, 26.08], [89.9, 25.95]]],
      },
    });
    expect(rectArea.ok && triArea.ok).toBe(true);
    if (rectArea.ok && triArea.ok) {
      expect(triArea.value.areaKm2).toBeLessThan(rectArea.value.areaKm2 * 0.6);
      const holePolyKm2 = computeGeoJsonPolygonAreaKm2({
        type: 'Polygon',
        coordinates: [
          [[89.9, 25.95], [90.05, 25.95], [90.05, 26.08], [89.9, 26.08], [89.9, 25.95]],
          [[89.95, 25.99], [90.0, 25.99], [90.0, 26.04], [89.95, 26.04], [89.95, 25.99]],
        ],
      });
      expect(holePolyKm2).toBeLessThan(rectArea.value.areaKm2);
    }
  });

  it('validates date windows and cloud cover percentage strictly', () => {
    expect(validateDateRange('2024-01-01', '2024-04-01').ok).toBe(true);
    expect(validateDateRange('2024-05-01', '2024-04-01').ok).toBe(false);
    expect(validateDateRange('2024-02-30', '2024-03-10').ok).toBe(false);
    expect(validateMaxCloudCover(25).ok).toBe(true);
    expect(validateMaxCloudCover(120).ok).toBe(false);
  });

  it('executes Python GEE multi-sensor specs, NDVI/NDWI/MNDWI band math, overlap coverage, GeoTIFF export params, and auth fallback', () => {
    const pyScript = `
import sys, os, json, numpy as np
sys.path.insert(0, r'${path.join(process.cwd(), 'src', 'lib', 'gee').replace(/\\/g, '\\\\')}')
import gee_service

# 1. Sensor specs: Sentinel-2, Sentinel-1, Landsat
s2 = gee_service.get_sensor_spec('sentinel-2')
s1 = gee_service.get_sensor_spec('sentinel-1')
ls = gee_service.get_sensor_spec('landsat')
assert s2['bands']['NIR'] == 'B8' and s2['bands']['SWIR1'] == 'B11'
assert s1['supports_optical_indices'] is False and 'VV' in s1['polarizations']
assert ls['bands']['NIR'] == 'SR_B5' and ls['bands']['SWIR1'] == 'SR_B6'

# 2. NDVI = (NIR - RED) / (NIR + RED)
ndvi = gee_service.compute_ndvi_array(np.array([0.5, 0.1, 0.0]), np.array([0.1, 0.4, 0.0]))
assert abs(float(ndvi[0]) - ((0.5 - 0.1) / 0.6)) < 1e-6
assert float(ndvi[1]) < 0
assert np.isnan(ndvi[2])

# 3. McFeeters NDWI = (GREEN - NIR) / (GREEN + NIR)
ndwi = gee_service.compute_mcfeeters_ndwi_array(np.array([0.3, 0.1, 0.0]), np.array([0.05, 0.5, 0.0]))
assert float(ndwi[0]) > 0.7
assert float(ndwi[1]) < -0.6
assert np.isnan(ndwi[2])

# 4. Xu MNDWI = (GREEN - SWIR1) / (GREEN + SWIR1)
mndwi = gee_service.compute_mndwi_array(np.array([0.35, 0.1, 0.0]), np.array([0.05, 0.4, 0.0]))
assert float(mndwi[0]) > 0.7
assert float(mndwi[1]) < -0.5
assert np.isnan(mndwi[2])

# 5. Cloud/shadow masking (Sentinel-2 + Landsat QA_PIXEL) & valid_overlap_pct
assert gee_service.is_s2_pixel_clear(0, 4) is True
assert gee_service.is_s2_pixel_clear(1 << 10, 4) is False
assert gee_service.is_s2_pixel_clear(1 << 11, 4) is False
assert gee_service.is_s2_pixel_clear(0, 3) is False
assert gee_service.is_s2_pixel_clear(0, 9) is False
assert gee_service.is_landsat_pixel_clear(0) is True
assert gee_service.is_landsat_pixel_clear(1 << 3) is False
assert gee_service.is_landsat_pixel_clear(1 << 4) is False

b_mask = np.array([[True, True], [False, True]])
a_mask = np.array([[True, False], [True, True]])
assert gee_service.compute_valid_overlap_pct(b_mask, a_mask) == 50.0
assert gee_service.compute_valid_overlap_pct(b_mask, a_mask, aoi_mask=np.array([[True, False], [True, True]])) == 66.67

# 6. GeoTIFF export params (valid GEO_TIFF, non-COG) & toFloat() invocation
export_params = gee_service.build_geotiff_download_params({'type': 'Polygon'}, scale=20)
assert export_params['format'] == 'GEO_TIFF'
assert export_params['crs'] == 'EPSG:4326'
assert export_params['filePerBand'] is False

class FakeImg:
    def __init__(self):
        self.called = []
    def select(self, bands):
        self.called.append(('select', tuple(bands)))
        return self
    def toFloat(self):
        self.called.append(('toFloat',))
        return self
    def clip(self, geom):
        self.called.append(('clip',))
        return self
    def getDownloadURL(self, params):
        self.called.append(('getDownloadURL', params['format']))
        return 'https://earthengine.example.com/mock.tif'

fake = FakeImg()
url = gee_service._safe_geotiff_url(fake, {'type': 'Polygon'}, ['NDVI', 'NDWI'], scale=20)
assert url == 'https://earthengine.example.com/mock.tif'
assert ('toFloat',) in fake.called

# 7. Graceful failure when env credentials removed
env_backup = {k: os.environ.pop(k, None) for k in ('GEE_PROJECT_ID', 'GEE_SERVICE_ACCOUNT', 'GEE_SERVICE_ACCOUNT_EMAIL', 'GEE_PRIVATE_KEY', 'GEE_PRIVATE_KEY_JSON', 'GOOGLE_APPLICATION_CREDENTIALS', 'GEE_USE_INTERACTIVE_AUTH')}
try:
    ee_mod, status = gee_service.initialize_ee()
    assert ee_mod is None
    assert status['ok'] is False
    assert status['code'] in ('GEE_NOT_CONFIGURED', 'EE_NOT_INSTALLED')
finally:
    for k, v in env_backup.items():
        if v is not None:
            os.environ[k] = v

print(json.dumps({"verified": True}))
`;
    const res = spawnSync(getPythonBinary(), ['-c', pyScript], { encoding: 'utf-8' });
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('"verified": true');
  });

  it('resolves Sentinel-1 and Landsat composite/change tile URLs cleanly in the Studio Layer Manager', () => {
    const s1Tile = resolveStudioLayerTileUrl('sentinel-1', {
      indicesResult: { provider: 'sentinel-1', layers: { sentinel1_sar: { tile_url: 'https://ee/s1-comp/{z}/{x}/{y}' } } },
      changeResult: null,
    });
    expect(s1Tile).toBe('https://ee/s1-comp/{z}/{x}/{y}');

    const s1ChangeTile = resolveStudioLayerTileUrl('sentinel-1', {
      indicesResult: null,
      changeResult: { provider: 'sentinel-1', layers: { after_sar: { tile_url: 'https://ee/s1-after/{z}/{x}/{y}' } } },
    });
    expect(s1ChangeTile).toBe('https://ee/s1-after/{z}/{x}/{y}');

    const landsatCompTile = resolveStudioLayerTileUrl('landsat', {
      indicesResult: { provider: 'landsat', layers: { landsat_composite: { tile_url: 'https://ee/ls-comp/{z}/{x}/{y}' } } },
      changeResult: null,
    });
    expect(landsatCompTile).toBe('https://ee/ls-comp/{z}/{x}/{y}');

    // Ensure Sentinel-2 changeResult does NOT leak into Landsat layer
    const noLeak = resolveStudioLayerTileUrl('landsat', {
      indicesResult: null,
      changeResult: { provider: 'sentinel-2', layers: { after_rgb: { tile_url: 'https://ee/s2-after/{z}/{x}/{y}' } } },
    });
    expect(noLeak).toBeNull();
  });

  it('serializes concurrent read-modify-write storage updates atomically without losing records', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'orbinex-lock-test-'));
    const storeFile = path.join(tmpDir, 'items.json');
    try {
      await atomicWriteFile(storeFile, JSON.stringify([]));
      await Promise.all(
        Array.from({ length: 12 }, (_, idx) =>
          withFileLock(storeFile, async () => {
            const current = JSON.parse(await fs.readFile(storeFile, 'utf-8')) as number[];
            await new Promise((r) => setTimeout(r, 5));
            current.push(idx);
            await atomicWriteFile(storeFile, JSON.stringify(current));
          }),
        ),
      );
      const finalArr = JSON.parse(await fs.readFile(storeFile, 'utf-8')) as number[];
      expect(finalArr).toHaveLength(12);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('provides clean Cesium fallback, 12-layer Studio catalog, and frontend credential fallbacks', () => {
    expect(STUDIO_LAYER_CATALOG.length).toBe(12);
    expect(STUDIO_LAYER_CATALOG.some((l) => l.id === 'mndwi')).toBe(true);
    expect(STUDIO_LAYER_CATALOG.some((l) => l.id === 'sentinel-1')).toBe(true);
    expect(STUDIO_LAYER_CATALOG.some((l) => l.id === 'landsat')).toBe(true);

    const noKeyCesium = getCesiumViewerMode('', '');
    expect(noKeyCesium.mode).toBe('open_globe_fallback');
    expect(noKeyCesium.hasGoogleTilesKey).toBe(false);
    expect(noKeyCesium.hasCesiumIonToken).toBe(false);
    expect(noKeyCesium.setupMessage).toContain('NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY');
    expect(noKeyCesium.setupMessage).toContain('NEXT_PUBLIC_CESIUM_ION_TOKEN');
    expect(noKeyCesium.policyNotice).toContain('NEVER be used');

    const withKeyCesium = getCesiumViewerMode('test-restricted-maps-tile-key', 'test-cesium-ion-token');
    expect(withKeyCesium.mode).toBe('google_photorealistic_3d');
    expect(withKeyCesium.hasCesiumIonToken).toBe(true);
    expect(withKeyCesium.setupMessage).toBeNull();
    expect(withKeyCesium.attributionNotice).toContain('Google');

    const noCredsUi = classifyGeePanelState({
      healthLoading: false,
      geeReady: false,
      requestLoading: false,
      errorMsg: null,
      emptyResult: false,
      hasData: false,
    });
    expect(noCredsUi.state).toBe('unavailable_credentials');
    expect(noCredsUi.canRunQueries).toBe(false);
  });
});
