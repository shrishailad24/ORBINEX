import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';
import crypto from 'crypto';
import { getPythonBinary, resolveSatelliteInputToPath } from '@/lib/satellite/image-processor';

export const maxDuration = 30;

async function resolveAssetToFile(inputUrl: string): Promise<string> {
  return resolveSatelliteInputToPath(inputUrl);
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const { beforeUrl, afterUrl, areaKm2 = 100.0, beforeDate, afterDate } = body;

    if (!beforeUrl || !afterUrl) {
      return NextResponse.json(
        { errorCode: 'CHANGE_DETECTION_NOT_READY', error: 'Both valid beforeUrl and afterUrl observations are required before change detection.' },
        { status: 400 }
      );
    }

    if (beforeDate && afterDate && Date.parse(afterDate) <= Date.parse(beforeDate)) {
      return NextResponse.json(
        { errorCode: 'INVALID_DATE_RANGE', error: 'Comparison date must be strictly later than historical date.' },
        { status: 400 }
      );
    }

    if (beforeUrl === afterUrl) {
      return NextResponse.json(
        { errorCode: 'IDENTICAL_OBSERVATIONS', error: 'Before and after asset URLs are identical; genuine temporal comparison blocked.' },
        { status: 400 }
      );
    }

    // SSRF protection
    const isAllowed = (u: string) => {
      if (typeof u !== 'string') return false;
      if (u.startsWith('/api/satellite/')) return true;
      try {
        const parsed = new URL(u);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
      } catch {
        return false;
      }
    };

    if (!isAllowed(beforeUrl) || !isAllowed(afterUrl)) {
      return NextResponse.json({ error: 'Invalid URL format' }, { status: 400 });
    }

    const scriptPath = path.join(process.cwd(), 'src', 'lib', 'satellite', 'analyzer.py');
    const hash = crypto.createHash('sha256').update(`${beforeUrl}:${afterUrl}:${areaKm2}:${beforeDate || ''}:${afterDate || ''}`).digest('hex').slice(0, 16);
    const tempDir = path.join(os.tmpdir(), 'orbinex_analysis');
    await fs.mkdir(tempDir, { recursive: true });

    const outputJson = path.join(tempDir, `analysis_${hash}.json`);
    const outputHeatmap = path.join(tempDir, `heatmap_${hash}.png`);

    // Check disk cache
    try {
      const cached = await fs.readFile(outputJson, 'utf-8');
      const data = JSON.parse(cached);
      return NextResponse.json({
        ...data,
        cached: true,
      });
    } catch {
      // Run analysis
    }

    // Resolve URLs directly to local disk paths to bypass Windows socket loopback restriction
    const resolvedBefore = await resolveAssetToFile(beforeUrl);
    const resolvedAfter = await resolveAssetToFile(afterUrl);

    const pyArgs = [
      scriptPath,
      '--before', resolvedBefore,
      '--after', resolvedAfter,
      '--output-json', outputJson,
      '--output-heatmap', outputHeatmap,
      '--area-km2', String(areaKm2),
    ];

    if (beforeDate) {
      pyArgs.push('--before-date', beforeDate);
    }
    if (afterDate) {
      pyArgs.push('--after-date', afterDate);
    }

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(getPythonBinary(), pyArgs);
      let stderr = '';

      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Analyzer exited with code ${code}: ${stderr}`));
      });
      proc.on('error', reject);
    });

    const resultRaw = await fs.readFile(outputJson, 'utf-8');
    const result = JSON.parse(resultRaw);

    // Read heatmap as base64 preview
    try {
      const heatmapBuf = await fs.readFile(outputHeatmap);
      result.heatmapBase64 = `data:image/png;base64,${heatmapBuf.toString('base64')}`;
    } catch {}

    return NextResponse.json(result);
  } catch (err: unknown) {
    const details = err instanceof Error ? err.message : String(err);
    console.error('[ORBINEX] Satellite change analysis error:', details);
    return NextResponse.json(
      { error: 'Failed to analyze satellite scenes', details },
      { status: 500 }
    );
  }
}
