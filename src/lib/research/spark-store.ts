import fs from 'fs/promises';
import path from 'path';

export function getSparkLakeRoot(): string {
  return process.env.GEOSHIFT_LAKE_ROOT?.trim() || path.join(process.cwd(), '.cache', 'geoshiftnet', 'lake');
}

async function readJsonSafe<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function listSparkJobRecords(): Promise<Array<Record<string, unknown>>> {
  const jobsDir = path.join(getSparkLakeRoot(), 'jobs');
  try {
    const entries = await fs.readdir(jobsDir);
    const jsonFiles = entries.filter((f) => f.endsWith('.json') && !f.startsWith('.tmp_'));
    const stats = await Promise.all(
      jsonFiles.map(async (f) => {
        const full = path.join(jobsDir, f);
        const st = await fs.stat(full).catch(() => null);
        return { full, mtime: st?.mtimeMs || 0 };
      }),
    );
    stats.sort((a, b) => b.mtime - a.mtime);
    const out: Array<Record<string, unknown>> = [];
    for (const item of stats.slice(0, 30)) {
      const rec = await readJsonSafe<Record<string, unknown>>(item.full);
      if (rec) out.push(rec);
    }
    return out;
  } catch {
    return [];
  }
}

export async function getSparkJobRecord(jobId: string): Promise<Record<string, unknown> | null> {
  const p = path.join(getSparkLakeRoot(), 'jobs', `${jobId}.json`);
  return readJsonSafe<Record<string, unknown>>(p);
}

export async function getLatestSparkGeoShiftResult(): Promise<Record<string, unknown> | null> {
  const p = path.join(getSparkLakeRoot(), 'experiments', 'metrics', 'latest_spark_geoshift_result.json');
  return readJsonSafe<Record<string, unknown>>(p);
}

export async function checkSparkLakeArtifacts(): Promise<Record<string, boolean>> {
  const root = getSparkLakeRoot();
  const exists = async (rel: string) => {
    try {
      await fs.access(path.join(root, rel));
      return true;
    } catch {
      return false;
    }
  };
  return {
    sceneRegistryParquet: await exists(path.join('metadata', 'satellite_scenes', 'satellite_scene_registry.parquet')),
    tileManifestParquet: await exists(path.join('manifests', 'tiles', 'satellite_tile_manifest.parquet')),
    regionSummaryParquet: await exists(path.join('experiments', 'metrics', 'spark_sql_region_summary.parquet')),
    experimentsParquet: await exists(path.join('experiments', 'metrics', 'spark_geoshift_experiments.parquet')),
    latestResultJson: await exists(path.join('experiments', 'metrics', 'latest_spark_geoshift_result.json')),
  };
}
