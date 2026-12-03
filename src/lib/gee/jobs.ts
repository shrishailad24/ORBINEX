import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { runGeeWorker } from './client';
import type { NormalizedAoi } from './validation';

export type GeeExportFormat = 'geotiff' | 'cog' | 'geojson' | 'csv';
export type GeeJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'blocked_unconfigured';

export interface GeeExportJobRecord {
  jobId: string;
  status: GeeJobStatus;
  provider: string;
  format: GeeExportFormat;
  aoi: NormalizedAoi;
  dateRange: { start: string; end: string };
  processingConfig: Record<string, unknown>;
  sourceImagery: string;
  outputLocation: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

const JOB_STORE_PATH = () => path.join(process.cwd(), '.cache', 'orbinex-data', 'gee-jobs.json');

async function readJobs(): Promise<GeeExportJobRecord[]> {
  try {
    const raw = await fs.readFile(JOB_STORE_PATH(), 'utf-8');
    const parsed = JSON.parse(raw) as GeeExportJobRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeJobs(jobs: GeeExportJobRecord[]): Promise<void> {
  const storePath = JOB_STORE_PATH();
  await fs.mkdir(path.dirname(storePath), { recursive: true });
  await fs.writeFile(storePath, JSON.stringify(jobs.slice(0, 100), null, 2), 'utf-8');
}

export async function getGeeJob(jobId: string): Promise<GeeExportJobRecord | null> {
  const jobs = await readJobs();
  return jobs.find((j) => j.jobId === jobId) || null;
}

export async function listGeeJobs(): Promise<GeeExportJobRecord[]> {
  return readJobs();
}

export async function createAndExecuteGeeExportJob(params: {
  provider: string;
  format: GeeExportFormat;
  aoi: NormalizedAoi;
  startDate: string;
  endDate: string;
  maxCloudCover: number;
  csvPayload?: string;
  geojsonPayload?: Record<string, unknown>;
}): Promise<GeeExportJobRecord> {
  const jobId = `gee-job-${crypto.randomUUID().slice(0, 10)}`;
  const now = new Date().toISOString();

  const job: GeeExportJobRecord = {
    jobId,
    status: 'running',
    provider: params.provider,
    format: params.format,
    aoi: params.aoi,
    dateRange: { start: params.startDate, end: params.endDate },
    processingConfig: { maxCloudCover: params.maxCloudCover, crs: params.aoi.crs },
    sourceImagery: `Earth Engine (${params.provider})`,
    outputLocation: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };

  if (params.format === 'csv' || params.format === 'geojson') {
    const ext = params.format === 'csv' ? 'csv' : 'geojson';
    const outFile = path.join(process.cwd(), '.cache', 'orbinex-data', `${jobId}.${ext}`);
    await fs.mkdir(path.dirname(outFile), { recursive: true });
    const content =
      params.format === 'csv'
        ? params.csvPayload || `aoi_bbox,area_km2,provider,start,end\n"${params.aoi.bbox.join(',')}",${params.aoi.areaKm2},${params.provider},${params.startDate},${params.endDate}\n`
        : JSON.stringify(params.geojsonPayload || { type: 'Feature', geometry: params.aoi.geojson, properties: { aoi: params.aoi } }, null, 2);
    await fs.writeFile(outFile, content, 'utf-8');
    job.status = 'completed';
    job.outputLocation = `/api/gee/jobs/${jobId}?download=1`;
    job.updatedAt = new Date().toISOString();
    const all = await readJobs();
    all.unshift(job);
    await writeJobs(all);
    return job;
  }

  try {
    const res = await runGeeWorker('export', {
      provider: params.provider,
      format: params.format,
      bbox: params.aoi.bbox,
      geojson: params.aoi.geojson,
      aoiSource: params.aoi.source,
      startDate: params.startDate,
      endDate: params.endDate,
      maxCloudCover: params.maxCloudCover,
    });

    if (res.ok && typeof res.output_url === 'string') {
      job.status = 'completed';
      job.outputLocation = res.output_url;
    } else if (res.code === 'GEE_NOT_CONFIGURED' || res.code === 'EE_NOT_INSTALLED' || res.code === 'GEE_AUTH_FAILED') {
      job.status = 'blocked_unconfigured';
      job.error = String(res.message || 'Earth Engine credentials not configured.');
    } else {
      job.status = 'failed';
      job.error = String(res.message || 'Export failed.');
    }
  } catch (err: unknown) {
    job.status = 'failed';
    job.error = err instanceof Error ? err.message : String(err);
  }

  job.updatedAt = new Date().toISOString();
  const all = await readJobs();
  all.unshift(job);
  await writeJobs(all);
  return job;
}
