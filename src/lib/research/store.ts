import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { canAccessOwnedResource, type GeeAuthenticatedActor } from '@/lib/gee/auth';
import { atomicWriteFile, withFileLock } from '@/lib/gee/storage';

const STORE_DIR = () => path.join(process.cwd(), '.cache', 'orbinex-data');
const DATASETS_PATH = () => path.join(STORE_DIR(), 'research-datasets.json');
const EXPERIMENTS_PATH = () => path.join(STORE_DIR(), 'research-experiments.json');
const VALIDATIONS_PATH = () => path.join(STORE_DIR(), 'research-validations.json');
const EVIDENCE_PATH = () => path.join(STORE_DIR(), 'research-evidence.json');

export interface ResearchDatasetRecord {
  datasetId: string;
  version: string;
  ownerId: string;
  name: string;
  source: string;
  sourceType: 'real_stac' | 'real_gee' | 'synthetic_test_fixture';
  geography: string;
  bands: string[];
  resolutionM: number;
  license: string;
  referenceLimitations: string;
  sha256: string;
  createdAt: string;
}

export interface ResearchExperimentRecord {
  experimentId: string;
  ownerId: string;
  title: string;
  hypothesis: string;
  datasetId: string;
  modelArchitecture: string;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';
  seed: number;
  epochs: number;
  results: Record<string, unknown> | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ResearchValidationRecord {
  validationId: string;
  ownerId: string;
  experimentId: string;
  status: string;
  passed: boolean;
  reasons: string[];
  outcome: Record<string, unknown>;
  createdAt: string;
}

export interface ResearchEvidenceRecord {
  evidenceId: string;
  ownerId: string;
  lat: number;
  lng: number;
  observedAt: string;
  category: string;
  summary: string;
  source: string;
  status: 'PENDING_REVIEW' | 'CONFIRMED' | 'REJECTED' | 'CONFLICT_FLAGGED';
  relations: Array<Record<string, unknown>>;
  reviewerHistory: Array<{ reviewerId: string; decision: string; comment?: string; timestamp: string }>;
  createdAt: string;
}

async function readArrayUnlocked<T>(filePath: string): Promise<T[]> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as T[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function listOwned<T extends { ownerId?: string }>(filePath: string, actor: GeeAuthenticatedActor): Promise<T[]> {
  const items = await withFileLock(filePath, () => readArrayUnlocked<T>(filePath));
  return items.filter((item) => canAccessOwnedResource(actor, item.ownerId));
}

export async function listDatasets(actor: GeeAuthenticatedActor): Promise<ResearchDatasetRecord[]> {
  return listOwned<ResearchDatasetRecord>(DATASETS_PATH(), actor);
}

export async function getDatasetById(datasetId: string): Promise<ResearchDatasetRecord | null> {
  const all = await withFileLock(DATASETS_PATH(), () => readArrayUnlocked<ResearchDatasetRecord>(DATASETS_PATH()));
  return all.find((d) => d.datasetId === datasetId) || null;
}

export async function registerDataset(
  input: Omit<ResearchDatasetRecord, 'datasetId' | 'ownerId' | 'sha256' | 'createdAt'> & { datasetId?: string },
  actor: GeeAuthenticatedActor,
): Promise<{ ok: true; dataset: ResearchDatasetRecord } | { ok: false; status: number; error: string }> {
  const p = DATASETS_PATH();
  const id = input.datasetId?.trim() || `ds-${crypto.randomUUID().slice(0, 8)}`;
  if (!/^[a-zA-Z0-9_-]{3,80}$/.test(id)) {
    return { ok: false, status: 400, error: 'Invalid datasetId format.' };
  }
  const sha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ id, version: input.version, bands: input.bands, source: input.source, geography: input.geography }))
    .digest('hex');

  return withFileLock(p, async () => {
    const all = await readArrayUnlocked<ResearchDatasetRecord>(p);
    const duplicate = all.find((d) => d.datasetId === id && d.version === input.version);
    if (duplicate) {
      if (duplicate.sha256 !== sha256) {
        return { ok: false, status: 409, error: `Dataset '${id}@${input.version}' is immutable and already registered.` };
      }
      return { ok: true, dataset: duplicate };
    }
    const rec: ResearchDatasetRecord = {
      datasetId: id,
      version: input.version,
      ownerId: actor.userId,
      name: input.name,
      source: input.source,
      sourceType: input.sourceType,
      geography: input.geography,
      bands: input.bands,
      resolutionM: input.resolutionM,
      license: input.license,
      referenceLimitations: input.referenceLimitations,
      sha256,
      createdAt: new Date().toISOString(),
    };
    all.unshift(rec);
    await atomicWriteFile(p, JSON.stringify(all.slice(0, 200), null, 2));
    return { ok: true, dataset: rec };
  });
}

export async function listExperiments(actor: GeeAuthenticatedActor): Promise<ResearchExperimentRecord[]> {
  return listOwned<ResearchExperimentRecord>(EXPERIMENTS_PATH(), actor);
}

export async function getExperimentById(experimentId: string): Promise<ResearchExperimentRecord | null> {
  const all = await withFileLock(EXPERIMENTS_PATH(), () => readArrayUnlocked<ResearchExperimentRecord>(EXPERIMENTS_PATH()));
  return all.find((e) => e.experimentId === experimentId) || null;
}

export async function saveExperiment(rec: ResearchExperimentRecord): Promise<ResearchExperimentRecord> {
  const p = EXPERIMENTS_PATH();
  return withFileLock(p, async () => {
    const all = await readArrayUnlocked<ResearchExperimentRecord>(p);
    const idx = all.findIndex((x) => x.experimentId === rec.experimentId);
    if (idx >= 0) all[idx] = rec;
    else all.unshift(rec);
    await atomicWriteFile(p, JSON.stringify(all.slice(0, 200), null, 2));
    return rec;
  });
}

export async function saveValidationRecord(rec: ResearchValidationRecord): Promise<ResearchValidationRecord> {
  const p = VALIDATIONS_PATH();
  return withFileLock(p, async () => {
    const all = await readArrayUnlocked<ResearchValidationRecord>(p);
    all.unshift(rec);
    await atomicWriteFile(p, JSON.stringify(all.slice(0, 200), null, 2));
    return rec;
  });
}

export async function getValidationById(validationId: string): Promise<ResearchValidationRecord | null> {
  const all = await withFileLock(VALIDATIONS_PATH(), () => readArrayUnlocked<ResearchValidationRecord>(VALIDATIONS_PATH()));
  return all.find((v) => v.validationId === validationId) || null;
}

export async function listEvidence(actor: GeeAuthenticatedActor): Promise<ResearchEvidenceRecord[]> {
  return listOwned<ResearchEvidenceRecord>(EVIDENCE_PATH(), actor);
}

export async function saveEvidenceRecord(rec: ResearchEvidenceRecord): Promise<ResearchEvidenceRecord> {
  const p = EVIDENCE_PATH();
  return withFileLock(p, async () => {
    const all = await readArrayUnlocked<ResearchEvidenceRecord>(p);
    const idx = all.findIndex((e) => e.evidenceId === rec.evidenceId);
    if (idx >= 0) all[idx] = rec;
    else all.unshift(rec);
    await atomicWriteFile(p, JSON.stringify(all.slice(0, 500), null, 2));
    return rec;
  });
}
