import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

function readJsonIfExists(filePath: string): unknown | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

export async function GET() {
  const root = process.cwd();
  const manifestPath = path.join(root, '.cache', 'orbinex-multimodal', 'multimodal_dataset_manifest.json');
  const sparkInvPath = path.join(root, '.cache', 'geoshiftnet', 'lake', 'experiments', 'metrics', 'spark_multimodal_inventory.json');
  const expResultsPath = path.join(root, '.cache', 'geoshiftnet', 'lake', 'experiments', 'metrics', 'multimodal_experiment_results.json');
  const sparkBaselinePath = path.join(root, '.cache', 'geoshiftnet', 'lake', 'experiments', 'metrics', 'latest_spark_geoshift_result.json');
  const v2MissionPath = path.join(root, '.cache', 'geoshiftnet', 'lake', 'experiments', 'v2_95_mission', 'v2_95_mission_results.json');
  const v2LedgerPath = path.join(root, '.cache', 'geoshiftnet', 'lake', 'experiments', 'v2_95_mission', 'spark_v2_ledger_summary.json');

  const manifest = readJsonIfExists(manifestPath);
  const sparkInventory = readJsonIfExists(sparkInvPath);
  const multimodalExperiments = readJsonIfExists(expResultsPath);
  const sparkBaseline = readJsonIfExists(sparkBaselinePath);
  const v2Mission = readJsonIfExists(v2MissionPath);
  const v2Ledger = readJsonIfExists(v2LedgerPath);

  return NextResponse.json({
    ok: true,
    hasManifest: Boolean(manifest),
    hasSparkInventory: Boolean(sparkInventory),
    hasMultimodalExperiments: Boolean(multimodalExperiments),
    hasV2Mission: Boolean(v2Mission),
    manifest,
    sparkInventory,
    multimodalExperiments,
    v2Mission,
    v2Ledger,
    sparkBaselineSummary: sparkBaseline
      ? {
          jobId: (sparkBaseline as Record<string, unknown>).job_id,
          status: (sparkBaseline as Record<string, unknown>).status,
          benchmarkSummary: (sparkBaseline as Record<string, unknown>).benchmark_summary,
        }
      : null,
    timestamp: new Date().toISOString(),
  });
}
