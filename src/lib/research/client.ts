import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

export type ResearchAction =
  | 'health'
  | 'benchmark'
  | 'datasets_search_stac'
  | 'drift_analyze'
  | 'change_analyze'
  | 'evidence_evaluate'
  | 'spark_health'
  | 'spark_status'
  | 'spark_ingest'
  | 'spark_sql'
  | 'spark_execute_geoshift';

export function resolveResearchPythonBinary(): string | null {
  const override = process.env.GEOSHIFTNET_PYTHON?.trim();
  if (override && fs.existsSync(override)) {
    return override;
  }
  const winVenv = path.join(process.cwd(), '.venv-geoshift', 'Scripts', 'python.exe');
  if (fs.existsSync(winVenv)) return winVenv;
  const nixVenv = path.join(process.cwd(), '.venv-geoshift', 'bin', 'python');
  if (fs.existsSync(nixVenv)) return nixVenv;
  return null;
}

export async function runResearchWorker(
  action: ResearchAction,
  payload: Record<string, unknown> = {},
  timeoutMs = 45_000,
): Promise<Record<string, unknown>> {
  const pyBin = resolveResearchPythonBinary();
  if (!pyBin) {
    return {
      ok: false,
      code: 'RESEARCH_WORKER_UNAVAILABLE',
      error:
        'Isolated GeoShiftNet Python environment (.venv-geoshift) is not provisioned in this runtime. Core ORBINEX web services remain operational.',
    };
  }

  const workerPath = path.join(process.cwd(), 'src', 'geoshiftnet', 'api', 'worker.py');
  if (!fs.existsSync(workerPath)) {
    return {
      ok: false,
      code: 'RESEARCH_WORKER_UNAVAILABLE',
      error: 'GeoShiftNet research worker entrypoint missing from deployment.',
    };
  }

  let tmpInputPath: string | null = null;
  const args = [workerPath, '--action', action];

  if (Object.keys(payload).length > 0) {
    tmpInputPath = path.join(os.tmpdir(), `orbinex_res_${crypto.randomUUID()}.json`);
    await fsp.writeFile(tmpInputPath, JSON.stringify(payload), 'utf-8');
    args.push('--input-json', tmpInputPath);
  }

  try {
    return await new Promise<Record<string, unknown>>((resolve) => {
      const proc = spawn(pyBin, args, { timeout: timeoutMs });
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      proc.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      proc.on('error', (err) => {
        resolve({
          ok: false,
          code: 'RESEARCH_WORKER_EXEC_ERROR',
          error: `Research worker failed to spawn: ${err.message}`,
        });
      });
      proc.on('close', (code) => {
        const trimmed = stdout.trim();
        const lastLine = trimmed.split(/\r?\n/).pop() || '';
        try {
          const parsed = JSON.parse(lastLine) as Record<string, unknown>;
          resolve(parsed);
          return;
        } catch {
          resolve({
            ok: false,
            code: 'RESEARCH_WORKER_PARSE_ERROR',
            error: `Research worker exited (${code}) without valid JSON output.`,
            details: stderr.slice(-300),
          });
        }
      });
    });
  } finally {
    if (tmpInputPath) {
      await fsp.unlink(tmpInputPath).catch(() => undefined);
    }
  }
}

export async function submitBackgroundSparkJob(
  action: 'spark_execute_geoshift' | 'spark_ingest',
  payload: Record<string, unknown>,
): Promise<{ ok: true; jobId: string } | { ok: false; code: string; error: string }> {
  const pyBin = resolveResearchPythonBinary();
  if (!pyBin) {
    return {
      ok: false,
      code: 'RESEARCH_WORKER_UNAVAILABLE',
      error: 'Isolated GeoShiftNet Python environment (.venv-geoshift) is not provisioned in this runtime.',
    };
  }
  const workerPath = path.join(process.cwd(), 'src', 'geoshiftnet', 'api', 'worker.py');
  if (!fs.existsSync(workerPath)) {
    return {
      ok: false,
      code: 'RESEARCH_WORKER_UNAVAILABLE',
      error: 'GeoShiftNet worker entrypoint missing from deployment.',
    };
  }

  const jobId = typeof payload.job_id === 'string' && /^[a-zA-Z0-9._-]{3,64}$/.test(payload.job_id)
    ? payload.job_id
    : `spark-gs-${crypto.randomUUID().slice(0, 8)}`;

  const jobFile = path.join(os.tmpdir(), `orbinex_bg_${jobId}.json`);
  await fsp.writeFile(jobFile, JSON.stringify({ ...payload, job_id: jobId }), 'utf-8');

  try {
    const child = spawn(pyBin, [workerPath, '--action', action, '--input-json', jobFile], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    return { ok: true, jobId };
  } catch (err) {
    await fsp.unlink(jobFile).catch(() => undefined);
    return {
      ok: false,
      code: 'RESEARCH_WORKER_EXEC_ERROR',
      error: `Failed to launch background Spark job: ${(err as Error).message}`,
    };
  }
}

export function httpStatusForResearchResult(result: Record<string, unknown>): number {
  if (result.ok) return 200;
  const code = String(result.code || '');
  if (code === 'RESEARCH_WORKER_UNAVAILABLE' || code === 'STAC_QUERY_FAILED') return 503;
  if (code === 'SPARK_JOB_NOT_FOUND') return 404;
  if (code === 'RESEARCH_WORKER_EXEC_ERROR' || code === 'RESEARCH_WORKER_PARSE_ERROR') return 500;
  return 400;
}
