import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { getPythonBinary } from '@/lib/satellite/image-processor';

export type GeeAction = 'health' | 'search' | 'composite' | 'indices' | 'change' | 'export';

export interface GeeWorkerResponse {
  ok: boolean;
  code?: string;
  configured?: boolean;
  message?: string;
  [key: string]: unknown;
}

export async function runGeeWorker(
  action: GeeAction,
  payload: Record<string, unknown> = {},
  timeoutMs = 35_000,
): Promise<GeeWorkerResponse> {
  const scriptPath = path.join(process.cwd(), 'src', 'lib', 'gee', 'gee_service.py');
  const tempDir = path.join(os.tmpdir(), 'orbinex_gee');
  await fs.mkdir(tempDir, { recursive: true });
  const inputPath = path.join(tempDir, `gee_${action}_${crypto.randomUUID()}.json`);

  try {
    await fs.writeFile(inputPath, JSON.stringify(payload), 'utf-8');

    const stdout = await new Promise<string>((resolve, reject) => {
      const proc = spawn(getPythonBinary(), [scriptPath, '--action', action, '--input-json', inputPath], {
        timeout: timeoutMs,
      });

      let out = '';
      let err = '';
      proc.stdout.on('data', (chunk) => {
        out += chunk.toString();
      });
      proc.stderr.on('data', (chunk) => {
        err += chunk.toString();
      });
      proc.on('error', (e) => reject(e));
      proc.on('close', (code) => {
        if (code === 0 && out.trim()) {
          resolve(out.trim());
        } else {
          reject(new Error(`GEE worker exited with code ${code}: ${err || 'empty output'}`));
        }
      });
    });

    const parsed = JSON.parse(stdout) as GeeWorkerResponse;
    return parsed;
  } finally {
    fs.unlink(inputPath).catch(() => {});
  }
}

export function httpStatusForGeeResult(res: GeeWorkerResponse): number {
  if (res.ok) return 200;
  if (res.code === 'NO_IMAGERY_FOUND' || res.code === 'NO_VALID_PIXELS' || res.code === 'NO_VALID_OVERLAP') {
    return 404;
  }
  if (res.code === 'GEE_NOT_CONFIGURED' || res.code === 'EE_NOT_INSTALLED' || res.code === 'GEE_AUTH_FAILED' || res.code === 'GEE_CONNECTION_ERROR') {
    return 503;
  }
  return 500;
}
