import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import path from 'path';
import { getDhubriPilotAoi } from './dhubri-pilot';
import { validateDateRange, validateGeeAoi, validateMaxCloudCover } from './validation';
import { getPythonBinary } from '@/lib/satellite/image-processor';
import { getCesiumViewerMode } from '@/components/geointel/Cesium3DViewer';
import { classifyGeePanelState, STUDIO_LAYER_CATALOG } from '@/components/geointel/GeeIntelligencePanel';

describe('ORBINEX Google Earth Engine & Cesium 3D Complete Unit Tests (GEE-01 to GEE-06)', () => {
  it('derives the Dhubri pilot AOI from repository preset with EPSG:4326 provenance', () => {
    const dhubri = getDhubriPilotAoi(10);
    expect(dhubri.id).toBe('dhubri-assam');
    expect(dhubri.crs).toBe('EPSG:4326');
    expect(dhubri.source).toContain('dhubri-assam');
    expect(dhubri.center.lat).toBe(26.02);
    expect(dhubri.center.lng).toBe(89.98);
    expect(dhubri.areaKm2).toBeGreaterThan(350);
    expect(dhubri.geojson.type).toBe('Polygon');
  });

  it('validates AOI bounds, GeoJSON polygons, area limits, and rejects malformed inputs', () => {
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
  });

  it('validates date windows and cloud cover percentage strictly', () => {
    expect(validateDateRange('2024-01-01', '2024-04-01').ok).toBe(true);
    expect(validateDateRange('2024-05-01', '2024-04-01').ok).toBe(false);
    expect(validateDateRange('2024-02-30', '2024-03-10').ok).toBe(false);
    expect(validateMaxCloudCover(25).ok).toBe(true);
    expect(validateMaxCloudCover(120).ok).toBe(false);
  });

  it('executes Python GEE multi-sensor specs, NDVI/NDWI/MNDWI band math, QA60/SCL/QA_PIXEL cloud masks, and auth fallback', () => {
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

# 5. Cloud/shadow masking (Sentinel-2 + Landsat QA_PIXEL)
assert gee_service.is_s2_pixel_clear(0, 4) is True
assert gee_service.is_s2_pixel_clear(1 << 10, 4) is False
assert gee_service.is_s2_pixel_clear(1 << 11, 4) is False
assert gee_service.is_s2_pixel_clear(0, 3) is False
assert gee_service.is_s2_pixel_clear(0, 9) is False
assert gee_service.is_landsat_pixel_clear(0) is True
assert gee_service.is_landsat_pixel_clear(1 << 3) is False
assert gee_service.is_landsat_pixel_clear(1 << 4) is False

# 6. Graceful failure when env credentials removed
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

  it('provides clean Cesium fallback, 12-layer Studio catalog, and frontend credential fallbacks', () => {
    expect(STUDIO_LAYER_CATALOG.length).toBe(12);
    expect(STUDIO_LAYER_CATALOG.some((l) => l.id === 'mndwi')).toBe(true);
    expect(STUDIO_LAYER_CATALOG.some((l) => l.id === 'sentinel-1')).toBe(true);
    expect(STUDIO_LAYER_CATALOG.some((l) => l.id === 'landsat')).toBe(true);

    const noKeyCesium = getCesiumViewerMode('');
    expect(noKeyCesium.mode).toBe('open_globe_fallback');
    expect(noKeyCesium.hasGoogleTilesKey).toBe(false);
    expect(noKeyCesium.setupMessage).toContain('NEXT_PUBLIC_GOOGLE_MAPS_TILE_API_KEY');
    expect(noKeyCesium.policyNotice).toContain('NEVER be used');

    const withKeyCesium = getCesiumViewerMode('test-restricted-maps-tile-key');
    expect(withKeyCesium.mode).toBe('google_photorealistic_3d');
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
