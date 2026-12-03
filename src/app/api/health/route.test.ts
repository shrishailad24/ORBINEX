import { describe, it, expect } from 'vitest';
import os from 'os';
import path from 'path';
import fs from 'fs';
import { GET } from './route';
import { evaluateHealthStatus } from '@/lib/health-check';

describe('GET /api/health real dependency checks', () => {
  it('returns HTTP 200 and operational checks when Python, packages, workers, and cache are present', async () => {
    const res = await GET(new Request('http://localhost:3000/api/health?fresh=1'));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.status).toBe('serving');
    expect(body.checks.python_runtime.status).toBe('ok');
    expect(body.checks.python_runtime.missing_packages).toEqual([]);
    expect(body.checks.satellite_workers.status).toBe('ok');
    expect(body.checks.satellite_workers.missing).toEqual([]);
    expect(body.checks.cache_storage.status).toBe('ok');
  });

  it('returns HTTP 503 degraded when Python dependencies are missing', async () => {
    const res = await evaluateHealthStatus({
      probePython: async () => ({
        ok: false,
        binary: 'python3',
        version: null,
        missingPackages: ['reportlab'],
        error: 'Missing Python modules: reportlab',
      }),
    });

    expect(res.httpStatus).toBe(503);
    expect(res.body.status).toBe('degraded');
    expect(res.body.checks.python_runtime.status).toBe('failed');
    expect(res.body.subsystems.pdf_report_generator).toBe('degraded');
  });

  it('returns HTTP 503 degraded when required satellite worker scripts are missing', async () => {
    const emptyTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbinex-health-missing-'));
    try {
      const res = await evaluateHealthStatus({
        baseDir: emptyTempDir,
        probePython: async () => ({
          ok: true,
          binary: 'python3',
          version: '3.11.9',
          missingPackages: [],
        }),
      });

      expect(res.httpStatus).toBe(503);
      expect(res.body.status).toBe('degraded');
      expect(res.body.checks.satellite_workers.status).toBe('failed');
      expect(res.body.checks.satellite_workers.missing.length).toBe(5);
    } finally {
      fs.rmSync(emptyTempDir, { recursive: true, force: true });
    }
  });
});
