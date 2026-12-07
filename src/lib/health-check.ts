import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getPythonBinary } from '@/lib/satellite/image-processor';
import { nominatimStats } from '@/lib/nominatim';
import { planetaryEventBus } from '@/lib/satellite/streaming';

const execFileAsync = promisify(execFile);

export const REQUIRED_SATELLITE_WORKERS = [
  'processor.py',
  'analyzer.py',
  'aligner.py',
  'specialist_ai.py',
  'report_generator.py',
] as const;

export const REQUIRED_PYTHON_PACKAGES = ['numpy', 'PIL', 'scipy', 'reportlab'] as const;

export interface PythonProbeResult {
  ok: boolean;
  binary: string;
  version: string | null;
  missingPackages: string[];
  error?: string;
}

export interface HealthEvaluationOptions {
  baseDir?: string;
  probePython?: () => Promise<PythonProbeResult>;
  bypassCache?: boolean;
}

let cachedPythonProbe: { timestamp: number; result: PythonProbeResult } | null = null;
const PYTHON_PROBE_CACHE_MS = 15_000;

export async function defaultPythonProbe(): Promise<PythonProbeResult> {
  const binary = getPythonBinary();
  try {
    const checkScript = [
      'import sys, json, importlib',
      `pkgs = ${JSON.stringify(REQUIRED_PYTHON_PACKAGES)}`,
      'missing = []',
      'for p in pkgs:',
      '    try:',
      '        importlib.import_module(p)',
      '    except Exception:',
      '        missing.append(p)',
      'print(json.dumps({"version": sys.version.split()[0], "missing": missing}))',
    ].join('\n');

    const { stdout } = await execFileAsync(binary, ['-c', checkScript], { timeout: 5000 });
    const parsed = JSON.parse(stdout.trim()) as { version?: string; missing?: string[] };
    const missingPackages = Array.isArray(parsed.missing) ? parsed.missing : [];
    return {
      ok: missingPackages.length === 0,
      binary,
      version: parsed.version || null,
      missingPackages,
      error: missingPackages.length > 0 ? `Missing Python modules: ${missingPackages.join(', ')}` : undefined,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      binary,
      version: null,
      missingPackages: [...REQUIRED_PYTHON_PACKAGES],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function checkWorkers(baseDir: string): { ok: boolean; present: string[]; missing: string[] } {
  const workersDir = path.join(baseDir, 'src', 'lib', 'satellite');
  const present: string[] = [];
  const missing: string[] = [];
  for (const script of REQUIRED_SATELLITE_WORKERS) {
    const fullPath = path.join(workersDir, script);
    if (fs.existsSync(fullPath)) {
      present.push(script);
    } else {
      missing.push(script);
    }
  }
  return { ok: missing.length === 0, present, missing };
}

function checkCacheWritable(baseDir: string): { ok: boolean; path: string; error?: string } {
  const cacheDir = path.join(baseDir, '.cache');
  const probeFile = path.join(cacheDir, `.health_probe_${process.pid}_${Date.now()}`);
  try {
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(probeFile, 'ok', 'utf-8');
    fs.unlinkSync(probeFile);
    return { ok: true, path: '.cache' };
  } catch (err: unknown) {
    return {
      ok: false,
      path: '.cache',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function evaluateHealthStatus(options: HealthEvaluationOptions = {}) {
  const baseDir = options.baseDir || process.cwd();
  const useCustomProbe = Boolean(options.probePython);
  const now = Date.now();

  let pythonProbe: PythonProbeResult;
  if (useCustomProbe) {
    pythonProbe = await options.probePython!();
  } else if (!options.bypassCache && cachedPythonProbe && cachedPythonProbe.result.ok && now - cachedPythonProbe.timestamp < PYTHON_PROBE_CACHE_MS) {
    pythonProbe = cachedPythonProbe.result;
  } else {
    pythonProbe = await defaultPythonProbe();
    if (pythonProbe.ok) {
      cachedPythonProbe = { timestamp: now, result: pythonProbe };
    } else {
      cachedPythonProbe = null;
    }
  }

  const workersCheck = checkWorkers(baseDir);
  const cacheCheck = checkCacheWritable(baseDir);

  const essentialHealthy = pythonProbe.ok && workersCheck.ok && cacheCheck.ok;
  const httpStatus = essentialHealthy ? 200 : 503;

  return {
    httpStatus,
    body: {
      status: essentialHealthy ? 'serving' : 'degraded',
      scope: 'single-service-runtime',
      platform: 'ORBINEX',
      tagline: 'See the World. Understand the Change.',
      version: '2.0.0-verified',
      uptime_seconds: process.uptime ? Math.round(process.uptime()) : null,
      memory_usage_mb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
      checks: {
        python_runtime: {
          status: pythonProbe.ok ? 'ok' : 'failed',
          binary: pythonProbe.binary,
          version: pythonProbe.version,
          missing_packages: pythonProbe.missingPackages,
          ...(pythonProbe.error ? { error: pythonProbe.error } : {}),
        },
        satellite_workers: {
          status: workersCheck.ok ? 'ok' : 'failed',
          present: workersCheck.present,
          missing: workersCheck.missing,
        },
        cache_storage: {
          status: cacheCheck.ok ? 'ok' : 'failed',
          path: cacheCheck.path,
          ...(cacheCheck.error ? { error: cacheCheck.error } : {}),
        },
      },
      subsystems: {
        open_satellite_engine: workersCheck.ok && cacheCheck.ok ? 'operational' : 'degraded',
        satellite_change_analyzer: pythonProbe.ok && workersCheck.present.includes('analyzer.py') ? 'operational' : 'degraded',
        pdf_report_generator: pythonProbe.ok && workersCheck.present.includes('report_generator.py') ? 'operational' : 'degraded',
        specialist_ai_engine: pythonProbe.ok && workersCheck.present.includes('specialist_ai.py') ? 'operational' : 'degraded',
        entity_intel_resolver: process.env.INTEL_URL ? 'configured_external_sidecar' : 'in_process_fallback',
        recon_scanner_backend: process.env.SCANNER_URL ? 'configured' : 'not_configured',
      },
      nominatim: nominatimStats(),
      event_bus: planetaryEventBus.getStats(),
      timestamp: new Date().toISOString(),
    },
  };
}
