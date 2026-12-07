import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';
import path from 'path';
import os from 'os';
import fs from 'fs';
import crypto from 'crypto';
import { execFileSync } from 'child_process';

describe('API Route: POST /api/satellite/align', () => {
  const aoiBbox: [number, number, number, number] = [89.9, 25.95, 90.05, 26.08];
  const beforeSensor = 'Sentinel-2';
  const afterSensor = 'Sentinel-1 SAR';

  let tempFixtureDir = '';
  let synthS2Path = '';
  let synthS1Path = '';
  let cacheHash = '';

  beforeAll(() => {
    tempFixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbinex-align-fixture-'));
    synthS2Path = path.join(tempFixtureDir, 'synthetic_s2_before.png');
    synthS1Path = path.join(tempFixtureDir, 'synthetic_s1_after.png');

    // Deterministic synthetic 64x64 raster pair generated via local PIL + NumPy (no downloads)
    const pyScript = [
      'import sys, numpy as np',
      'from PIL import Image',
      'rng = np.random.default_rng(42)',
      'h, w = 64, 64',
      'yy, xx = np.mgrid[0:h, 0:w]',
      'pattern = (110 + 45 * np.sin(xx / 5.0) + 45 * np.cos(yy / 6.0) + rng.normal(0, 4, (h, w))).clip(20, 235)',
      'before = np.stack([pattern, (pattern * 0.92).clip(15, 240), (pattern * 0.78).clip(10, 245)], axis=-1).astype(np.uint8)',
      'shifted = np.roll(pattern, shift=(1, -1), axis=(0, 1))',
      'after = np.stack([shifted, shifted, shifted], axis=-1).astype(np.uint8)',
      'Image.fromarray(before, mode="RGB").save(sys.argv[1], format="PNG")',
      'Image.fromarray(after, mode="RGB").save(sys.argv[2], format="PNG")',
    ].join('; ');

    const pythonExe = process.platform === 'win32' ? 'python' : 'python3';
    execFileSync(pythonExe, ['-c', pyScript, synthS2Path, synthS1Path], { stdio: 'pipe' });

    const queryKey = `${synthS2Path}_${synthS1Path}_${aoiBbox.join(',')}_${beforeSensor}_${afterSensor}`;
    cacheHash = crypto.createHash('sha256').update(queryKey).digest('hex').slice(0, 16);
  });

  afterAll(() => {
    if (tempFixtureDir && fs.existsSync(tempFixtureDir)) {
      fs.rmSync(tempFixtureDir, { recursive: true, force: true });
    }
    if (cacheHash) {
      const cacheDir = path.join(process.cwd(), '.cache', 'satellite-aligned');
      for (const fileName of [
        `aligned_before_${cacheHash}.png`,
        `aligned_after_${cacheHash}.png`,
        `alignment_meta_${cacheHash}.json`,
      ]) {
        const target = path.join(cacheDir, fileName);
        if (fs.existsSync(target)) {
          fs.rmSync(target, { force: true });
        }
      }
    }
  });

  it('rejects missing parameters with 400 Bad Request', async () => {
    const req = new NextRequest('http://localhost:3000/api/satellite/align', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });

    const res = await POST(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('mandatory');
  });

  it('executes real raster co-registration and returns quality metrics and common grid', async () => {
    const req = new NextRequest('http://localhost:3000/api/satellite/align', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        beforePath: synthS2Path,
        afterPath: synthS1Path,
        aoiBbox,
        beforeSensor,
        afterSensor,
        gridSize: 320,
      }),
    });

    const res = await POST(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.status).toBe('success');
    expect(['GOOD', 'ACCEPTABLE', 'POOR', 'FAILED']).toContain(data.quality_status);
    expect(data.metrics).toBeDefined();
    expect(data.metrics.displacement_meters).toBeDefined();
    expect(data.metrics.rmse_pixels).toBeDefined();
    expect(data.metrics.rmse_meters).toBeDefined();
    expect(data.grid.target_crs).toContain('EPSG:');
    expect(data.grid.common_gsd_meters).toBe(10.0);
    expect(data.alignedBeforeUrl).toBeDefined();
    expect(data.alignedAfterUrl).toBeDefined();
  });
});
