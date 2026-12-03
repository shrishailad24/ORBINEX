import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { canAccessOwnedResource, type GeeAuthenticatedActor } from './auth';
import { runGeeWorker } from './client';
import { atomicWriteFile, withFileLock } from './storage';
import type { NormalizedAoi } from './validation';

export type GeeExportFormat = 'geotiff' | 'geojson' | 'csv';
export type GeeJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'blocked_unconfigured';

export interface GeeExportJobRecord {
  jobId: string;
  ownerId?: string;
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

async function readJobsUnlocked(): Promise<GeeExportJobRecord[]> {
  try {
    const raw = await fs.readFile(JOB_STORE_PATH(), 'utf-8');
    const parsed = JSON.parse(raw) as GeeExportJobRecord[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function appendJobSerialized(job: GeeExportJobRecord): Promise<void> {
  const storePath = JOB_STORE_PATH();
  await withFileLock(storePath, async () => {
    const all = await readJobsUnlocked();
    all.unshift(job);
    await atomicWriteFile(storePath, JSON.stringify(all.slice(0, 100), null, 2));
  });
}

export async function getGeeJob(jobId: string): Promise<GeeExportJobRecord | null> {
  const jobs = await withFileLock(JOB_STORE_PATH(), readJobsUnlocked);
  return jobs.find((j) => j.jobId === jobId) || null;
}

export async function listGeeJobs(actor?: GeeAuthenticatedActor | null): Promise<GeeExportJobRecord[]> {
  const jobs = await withFileLock(JOB_STORE_PATH(), readJobsUnlocked);
  if (!actor) return [];
  return jobs.filter((j) => canAccessOwnedResource(actor, j.ownerId));
}

export async function createAndExecuteGeeExportJob(params: {
  ownerId: string;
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
    ownerId: params.ownerId,
    status: 'running',
    provider: params.provider,
    format: params.format,
    aoi: params.aoi,
    dateRange: { start: params.startDate, end: params.endDate },
    processingConfig: {
      maxCloudCover: params.maxCloudCover,
      crs: params.aoi.crs,
      cloudOptimized: false,
      exportMechanism: params.format === 'geotiff' ? 'GEE getDownloadURL (GEO_TIFF)' : 'ORBINEX local artifact',
    },
    sourceImagery: `Earth Engine (${params.provider})`,
    outputLocation: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  };

  if (params.format === 'csv' || params.format === 'geojson') {
    const ext = params.format === 'csv' ? 'csv' : 'geojson';
    const outFile = path.join(process.cwd(), '.cache', 'orbinex-data', `${jobId}.${ext}`);
    const content =
      params.format === 'csv'
        ? params.csvPayload || `aoi_bbox,area_km2,provider,start,end\n"${params.aoi.bbox.join(',')}",${params.aoi.areaKm2},${params.provider},${params.startDate},${params.endDate}\n`
        : JSON.stringify(params.geojsonPayload || { type: 'Feature', geometry: params.aoi.geojson, properties: { aoi: params.aoi } }, null, 2);
    await atomicWriteFile(outFile, content);
    job.status = 'completed';
    job.outputLocation = `/api/gee/jobs/${jobId}?download=1`;
    job.updatedAt = new Date().toISOString();
    await appendJobSerialized(job);
    return job;
  }

  try {
    const res = await runGeeWorker('export', {
      provider: params.provider,
      format: 'geotiff',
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
  await appendJobSerialized(job);
  return job;
}
