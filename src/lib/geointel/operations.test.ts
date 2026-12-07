import { describe, expect, it } from 'vitest';
import {
  computeBboxAreaKm2,
  evaluateMetricsAgainstRules,
  getLocalStorageSummary,
  getModelRegistrySnapshot,
  isAuthorizedRole,
  parseRole,
  sanitizeAuditDetails,
} from './operations';

describe('Phase 9–16 GeoIntel Operations, Alerts & Governance', () => {
  it('enforces RBAC role hierarchy correctly', () => {
    expect(parseRole('admin')).toBe('admin');
    expect(parseRole('ANALYST')).toBe('analyst');
    expect(parseRole('unknown')).toBe('viewer');

    expect(isAuthorizedRole('viewer', 'analyst')).toBe(false);
    expect(isAuthorizedRole('analyst', 'analyst')).toBe(true);
    expect(isAuthorizedRole('analyst', 'admin')).toBe(false);
    expect(isAuthorizedRole('admin', 'admin')).toBe(true);
  });

  it('redacts secret-like fields from audit log details', () => {
    const clean = sanitizeAuditDetails({
      aoiName: 'Dhubri',
      apiKey: 'sk-secret-123',
      nested: { authToken: 'abc', count: 2 },
    });
    expect(clean?.aoiName).toBe('Dhubri');
    expect(clean?.apiKey).toBe('[REDACTED]');
    expect((clean?.nested as Record<string, unknown>)?.authToken).toBe('[REDACTED]');
    expect((clean?.nested as Record<string, unknown>)?.count).toBe(2);
  });

  it('computes geodesic bounding box area honestly and rejects invalid boxes', () => {
    const area = computeBboxAreaKm2([89.93, 25.975, 90.03, 26.065]);
    expect(area).toBeGreaterThan(80);
    expect(area).toBeLessThan(120);
    expect(computeBboxAreaKm2([100, 10, 90, 20])).toBe(0);
  });

  it('evaluates metric thresholds against alert rules and tags demo triggers', async () => {
    const triggered = await evaluateMetricsAgainstRules({
      aoiName: 'Unit Test AOI',
      bbox: [77.5, 12.9, 77.6, 13.0],
      metrics: {
        canopy_loss_pct: 6.4,
        new_construction_pct: 1.2,
        water_inundation_pct: 3.1,
      },
      isDemo: true,
    });
    expect(triggered.length).toBeGreaterThanOrEqual(2);
    expect(triggered.every((a) => a.isDemo)).toBe(true);
    expect(triggered.some((a) => a.metric === 'canopy_loss_pct' && a.severity === 'CRITICAL')).toBe(true);
  });

  it('reports local storage adapter and honest AI-08C blocked model status', () => {
    const storage = getLocalStorageSummary();
    expect(storage.adapterMode).toBe('local-filesystem-adapter');
    expect(storage.distributedClusterAvailable).toBe(false);

    const models = getModelRegistrySnapshot();
    const prithvi = models.find((m) => m.id === 'prithvi-eo-2.0-300m');
    expect(prithvi).toBeDefined();
    expect(prithvi?.status).toBe('BLOCKED_MISSING_ASSETS_AND_GPU');
  });
});
