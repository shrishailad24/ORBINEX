import { NextResponse } from 'next/server';
import { authenticateLandWatchRequest, enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import { getLandWatchStorageStatus, listAlertsForTenant, listPropertiesByTenant } from '@/lib/landwatch/store';
import { LANDWATCH_ALERT_LEGAL_NOTICE } from '@/lib/landwatch/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'alerts:list', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const propertyId = searchParams.get('propertyId');
  const statusFilter = searchParams.get('status');
  const severityFilter = searchParams.get('severity');

  const [allAlerts, properties, storage] = await Promise.all([
    listAlertsForTenant(auth.actor.tenantId),
    listPropertiesByTenant(auth.actor.tenantId, true),
    getLandWatchStorageStatus(),
  ]);

  const propById = new Map(properties.map((p) => [p.propertyId, p]));
  let filtered = allAlerts;
  if (propertyId) filtered = filtered.filter((a) => a.propertyId === propertyId);
  if (statusFilter) {
    if (statusFilter === 'OPEN') {
      filtered = filtered.filter(
        (a) => a.verificationStatus !== 'RESOLVED' && a.verificationStatus !== 'FALSE_ALARM',
      );
    } else {
      filtered = filtered.filter((a) => (a.verificationStatus || 'PRELIMINARY_ALERT') === statusFilter);
    }
  }
  if (severityFilter) {
    filtered = filtered.filter(
      (a) => a.prioritySeverity === severityFilter || a.severity === severityFilter,
    );
  }

  const enriched = filtered.map((a) => ({
    ...a,
    propertyName: propById.get(a.propertyId)?.name || 'Registered Property',
    propertyCenter: propById.get(a.propertyId)?.metrics.center || null,
  }));

  const unresolvedCount = allAlerts.filter(
    (a) => a.verificationStatus !== 'RESOLVED' && a.verificationStatus !== 'FALSE_ALARM',
  ).length;

  return NextResponse.json({
    ok: true,
    count: enriched.length,
    unresolvedCount,
    alerts: enriched,
    legalNotice: LANDWATCH_ALERT_LEGAL_NOTICE,
    storage,
  });
}
