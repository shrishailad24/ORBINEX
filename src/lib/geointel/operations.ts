/**
 * ORBINEX — Phase 9–16 Geospatial Operations, Alerts, Analytics & Governance Engine
 *
 * Implements clean, testable local adapters and governance controls where
 * distributed clusters (HDFS, Kafka, Spark, MongoDB, PostGIS) or cloud GPUs
 * are unavailable in the local runtime.
 */

import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { planetaryEventBus, type PlanetaryStreamEvent } from '@/lib/satellite/streaming';
import { continuousLearningRegistry } from '@/lib/satellite/continuous-learning';
import { validateBbox } from '@/lib/satellite/security';

export type OrbinexRole = 'viewer' | 'analyst' | 'admin';
export type AlertSeverity = 'CRITICAL' | 'WARNING' | 'INFO';

export interface AlertRule {
  id: string;
  name: string;
  metric: 'canopy_loss_pct' | 'new_construction_pct' | 'water_inundation_pct' | 'total_change_pct';
  threshold: number;
  severity: AlertSeverity;
  enabled: boolean;
}

export interface IntelligenceAlert {
  id: string;
  timestamp: string;
  ruleId: string;
  ruleName: string;
  severity: AlertSeverity;
  metric: AlertRule['metric'];
  value: number;
  threshold: number;
  aoiName: string;
  bbox?: [number, number, number, number];
  isDemo: boolean;
  summary: string;
}

export interface GovernanceAuditEntry {
  id: string;
  timestamp: string;
  actorRole: OrbinexRole;
  action: string;
  resource: string;
  outcome: 'ALLOWED' | 'DENIED';
  details?: Record<string, unknown>;
}

const OPS_DATA_DIR = path.resolve(process.cwd(), '.cache', 'orbinex-data');
const RULES_PATH = path.join(OPS_DATA_DIR, 'alert-rules.json');
const ALERTS_PATH = path.join(OPS_DATA_DIR, 'alerts.jsonl');
const AUDIT_PATH = path.join(OPS_DATA_DIR, 'audit.jsonl');

const ROLE_WEIGHT: Record<OrbinexRole, number> = {
  viewer: 1,
  analyst: 2,
  admin: 3,
};

export const DEFAULT_ALERT_RULES: AlertRule[] = [
  {
    id: 'rule-forest-loss',
    name: 'Canopy Loss Threshold',
    metric: 'canopy_loss_pct',
    threshold: 5.0,
    severity: 'CRITICAL',
    enabled: true,
  },
  {
    id: 'rule-urban-expansion',
    name: 'Built-Up Expansion Threshold',
    metric: 'new_construction_pct',
    threshold: 3.0,
    severity: 'WARNING',
    enabled: true,
  },
  {
    id: 'rule-water-inundation',
    name: 'Flood / Water Inundation Threshold',
    metric: 'water_inundation_pct',
    threshold: 2.0,
    severity: 'CRITICAL',
    enabled: true,
  },
  {
    id: 'rule-total-change',
    name: 'General Surface Change Threshold',
    metric: 'total_change_pct',
    threshold: 8.0,
    severity: 'INFO',
    enabled: true,
  },
];

function ensureOpsDir(): void {
  if (!fs.existsSync(OPS_DATA_DIR)) {
    fs.mkdirSync(OPS_DATA_DIR, { recursive: true });
  }
}

export function parseRole(rawRole?: string | null): OrbinexRole {
  const norm = (rawRole || '').trim().toLowerCase();
  if (norm === 'admin' || norm === 'analyst' || norm === 'viewer') {
    return norm;
  }
  return 'viewer';
}

export function isAuthorizedRole(actorRole: OrbinexRole, requiredRole: OrbinexRole): boolean {
  return ROLE_WEIGHT[actorRole] >= ROLE_WEIGHT[requiredRole];
}

const SECRET_KEY_RE = /key|token|secret|password|auth|credential/i;

export function sanitizeAuditDetails(details?: Record<string, unknown>): Record<string, unknown> | undefined {
  if (!details) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    if (SECRET_KEY_RE.test(k)) {
      clean[k] = '[REDACTED]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      clean[k] = sanitizeAuditDetails(v as Record<string, unknown>);
    } else {
      clean[k] = v;
    }
  }
  return clean;
}

export async function recordAuditEntry(
  entry: Omit<GovernanceAuditEntry, 'id' | 'timestamp'>
): Promise<GovernanceAuditEntry> {
  ensureOpsDir();
  const full: GovernanceAuditEntry = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    actorRole: entry.actorRole,
    action: entry.action,
    resource: entry.resource,
    outcome: entry.outcome,
    details: sanitizeAuditDetails(entry.details),
  };
  await fsp.appendFile(AUDIT_PATH, JSON.stringify(full) + '\n', 'utf-8');
  return full;
}

export async function getRecentAuditEntries(limit = 25): Promise<GovernanceAuditEntry[]> {
  if (!fs.existsSync(AUDIT_PATH)) return [];
  const raw = await fsp.readFile(AUDIT_PATH, 'utf-8');
  const lines = raw.trim().split('\n').filter(Boolean);
  return lines
    .slice(-limit)
    .reverse()
    .map((l) => {
      try {
        return JSON.parse(l) as GovernanceAuditEntry;
      } catch {
        return null;
      }
    })
    .filter((x): x is GovernanceAuditEntry => x !== null);
}

export async function getAlertRules(): Promise<AlertRule[]> {
  ensureOpsDir();
  if (!fs.existsSync(RULES_PATH)) {
    return DEFAULT_ALERT_RULES;
  }
  try {
    const parsed = JSON.parse(await fsp.readFile(RULES_PATH, 'utf-8'));
    if (Array.isArray(parsed) && parsed.length > 0) return parsed as AlertRule[];
  } catch {
    // Fall back to defaults on corrupt JSON
  }
  return DEFAULT_ALERT_RULES;
}

export async function updateAlertRule(ruleId: string, patch: { threshold?: number; enabled?: boolean }): Promise<AlertRule[]> {
  const rules = await getAlertRules();
  const updated = rules.map((r) => {
    if (r.id !== ruleId) return r;
    return {
      ...r,
      threshold:
        typeof patch.threshold === 'number' && Number.isFinite(patch.threshold)
          ? Math.max(0.1, Math.min(100, patch.threshold))
          : r.threshold,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : r.enabled,
    };
  });
  ensureOpsDir();
  await fsp.writeFile(RULES_PATH, JSON.stringify(updated, null, 2), 'utf-8');
  return updated;
}

export async function listAlerts(limit = 40): Promise<IntelligenceAlert[]> {
  if (!fs.existsSync(ALERTS_PATH)) return [];
  const raw = await fsp.readFile(ALERTS_PATH, 'utf-8');
  const lines = raw.trim().split('\n').filter(Boolean);
  return lines
    .slice(-limit)
    .reverse()
    .map((l) => {
      try {
        return JSON.parse(l) as IntelligenceAlert;
      } catch {
        return null;
      }
    })
    .filter((x): x is IntelligenceAlert => x !== null);
}

export async function evaluateMetricsAgainstRules(input: {
  aoiName: string;
  bbox?: number[];
  metrics: Partial<Record<AlertRule['metric'], number>>;
  isDemo?: boolean;
}): Promise<IntelligenceAlert[]> {
  ensureOpsDir();
  const rules = await getAlertRules();
  const validBbox = input.bbox ? validateBbox(input.bbox) || undefined : undefined;
  const triggered: IntelligenceAlert[] = [];

  for (const rule of rules) {
    if (!rule.enabled) continue;
    const rawVal = input.metrics[rule.metric];
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) continue;
    if (rawVal >= rule.threshold) {
      const alert: IntelligenceAlert = {
        id: `alt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toISOString(),
        ruleId: rule.id,
        ruleName: rule.name,
        severity: rule.severity,
        metric: rule.metric,
        value: Number(rawVal.toFixed(2)),
        threshold: rule.threshold,
        aoiName: input.aoiName || 'Unspecified AOI',
        bbox: validBbox,
        isDemo: Boolean(input.isDemo),
        summary: `${rule.name}: observed ${rawVal.toFixed(2)}% >= threshold ${rule.threshold}%${input.isDemo ? ' [DEMO]' : ''}`,
      };
      triggered.push(alert);
      await fsp.appendFile(ALERTS_PATH, JSON.stringify(alert) + '\n', 'utf-8');

      planetaryEventBus.publish(
        'geointel.change_detected',
        {
          alertId: alert.id,
          severity: alert.severity,
          metric: alert.metric,
          value: alert.value,
          threshold: alert.threshold,
          isDemo: alert.isDemo,
        },
        { name: alert.aoiName, bbox: validBbox }
      );
    }
  }

  return triggered;
}

export function computeBboxAreaKm2(bbox: [number, number, number, number]): number {
  const valid = validateBbox(bbox);
  if (!valid) return 0;
  const [minLng, minLat, maxLng, maxLat] = valid;
  const midLatRad = (((minLat + maxLat) / 2) * Math.PI) / 180;
  const heightKm = (maxLat - minLat) * 111.32;
  const widthKm = (maxLng - minLng) * 111.32 * Math.max(0.01, Math.cos(midLatRad));
  return Number((heightKm * widthKm).toFixed(2));
}

function summarizeDirectory(dirPath: string): { fileCount: number; totalBytes: number } {
  if (!fs.existsSync(dirPath)) return { fileCount: 0, totalBytes: 0 };
  let fileCount = 0;
  let totalBytes = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = summarizeDirectory(full);
      fileCount += sub.fileCount;
      totalBytes += sub.totalBytes;
    } else if (entry.isFile()) {
      fileCount += 1;
      totalBytes += fs.statSync(full).size;
    }
  }
  return { fileCount, totalBytes };
}

export function getLocalStorageSummary() {
  const cacheRoot = path.resolve(process.cwd(), '.cache');
  const orbinexData = summarizeDirectory(path.join(cacheRoot, 'orbinex-data'));
  const processedRasters = summarizeDirectory(path.join(cacheRoot, 'satellite-processed'));
  const alignedRasters = summarizeDirectory(path.join(cacheRoot, 'satellite-aligned'));

  return {
    adapterMode: 'local-filesystem-adapter',
    distributedClusterAvailable: false,
    note: 'HDFS, MongoDB, and PostGIS clusters are not provisioned locally; data is stored with SHA-256 manifests under .cache/.',
    partitions: {
      orbinexData,
      processedRasters,
      alignedRasters,
    },
    totalCachedFiles: orbinexData.fileCount + processedRasters.fileCount + alignedRasters.fileCount,
    totalCachedMb: Number(
      ((orbinexData.totalBytes + processedRasters.totalBytes + alignedRasters.totalBytes) / (1024 * 1024)).toFixed(2)
    ),
  };
}

export function getModelRegistrySnapshot() {
  const checkpointExists = fs.existsSync(
    path.resolve(process.cwd(), '.cache', 'models', 'prithvi-eo-2.0-300m', 'Prithvi_EO_V2_300M.pt')
  );
  return [
    {
      id: 'orbinex-spectral-analyzer',
      name: 'Pixel & NDVI Change Analyzer',
      script: 'src/lib/satellite/analyzer.py',
      phase: 'Phase 5',
      status: 'OPERATIONAL_LOCAL',
      requiresGpu: false,
      notes: 'Computes pixel deltas, NDVI proxy shifts, and nodata-aware valid pixel overlap.',
    },
    {
      id: 'orbinex-phase-aligner',
      name: 'FFT Sub-Pixel Co-Registration Engine',
      script: 'src/lib/satellite/aligner.py',
      phase: 'Phase 3 / AI-05',
      status: 'OPERATIONAL_LOCAL',
      requiresGpu: false,
      notes: 'Sub-pixel phase cross-correlation, UTM/WGS84 reprojection, and tie-point RMSE scoring.',
    },
    {
      id: 'orbinex-specialist-suite',
      name: 'Multi-Specialist Proxy Suite (Forest/Building/Water/Land)',
      script: 'src/lib/satellite/specialist_ai.py',
      phase: 'Phase 11 / AI-08..AI-13',
      status: 'OPERATIONAL_LOCAL',
      requiresGpu: false,
      notes: 'Heuristic/spectral local inference proxy; not fine-tuned weights.',
    },
    {
      id: 'prithvi-eo-2.0-300m',
      name: 'NASA-IBM Prithvi-EO-2.0-300M + Change-UperNet',
      script: 'src/lib/satellite/prithvi_cloud/prithvi_model.py',
      phase: 'Phase 8 / AI-08C',
      status: checkpointExists ? 'CHECKPOINT_PRESENT' : 'BLOCKED_MISSING_ASSETS_AND_GPU',
      requiresGpu: true,
      notes: checkpointExists
        ? 'Checkpoint present locally.'
        : 'Training and GPU preflight blocked: checkpoint, 103-chip dataset archive, Step 5Q/Rev 7.1.0 scripts, and CUDA GPU are absent.',
    },
  ];
}

export async function getOperationalSnapshot(actorRole: OrbinexRole) {
  const [rules, alerts, auditLog, feedbackStats] = await Promise.all([
    getAlertRules(),
    listAlerts(30),
    getRecentAuditEntries(20),
    continuousLearningRegistry.getFeedbackStats(),
  ]);

  const busStats = planetaryEventBus.getStats();
  const recentEvents: PlanetaryStreamEvent[] = planetaryEventBus.getEventsSince(0, 25).slice(-25).reverse();

  const severityBreakdown = alerts.reduce<Record<AlertSeverity, number>>(
    (acc, a) => {
      acc[a.severity] = (acc[a.severity] || 0) + 1;
      return acc;
    },
    { CRITICAL: 0, WARNING: 0, INFO: 0 }
  );

  return {
    status: 'operational_local',
    actorRole,
    timestamp: new Date().toISOString(),
    storage: getLocalStorageSummary(),
    streaming: {
      adapterMode: 'in-memory-event-bus',
      kafkaAvailable: false,
      sparkAvailable: false,
      note: 'Using local in-memory pub/sub PlanetaryEventBus + SSE (/api/satellite/stream); external Kafka/Spark clusters are not running.',
      stats: busStats,
      recentEvents,
    },
    models: getModelRegistrySnapshot(),
    continuousLearning: feedbackStats,
    alerts: {
      rules,
      recent: alerts,
      severityBreakdown,
    },
    governance: {
      rbacEnabled: true,
      roles: ['viewer', 'analyst', 'admin'],
      recentAudit: auditLog,
    },
  };
}
