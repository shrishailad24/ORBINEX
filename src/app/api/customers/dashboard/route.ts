import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  enforceLandWatchRateLimit,
  sanitizeCustomerProfile,
} from '@/lib/landwatch/auth';
import {
  findCustomerById,
  getLandWatchStorageStatus,
  listAlertsForTenant,
  listAuditLogsForTenant,
  listDocumentsForTenant,
  listNotificationsForTenant,
  listObservationsForTenant,
  listPropertiesByTenant,
} from '@/lib/landwatch/store';
import { LANDWATCH_ALERT_LEGAL_NOTICE } from '@/lib/landwatch/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'customers:dashboard', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const [customer, allProperties, recentObservations, alerts, documents, notifications, auditLogs, storage] = await Promise.all([
    findCustomerById(auth.actor.userId),
    listPropertiesByTenant(auth.actor.tenantId, true),
    listObservationsForTenant(auth.actor.tenantId, 30),
    listAlertsForTenant(auth.actor.tenantId),
    listDocumentsForTenant(auth.actor.tenantId),
    listNotificationsForTenant(auth.actor.tenantId, 50),
    listAuditLogsForTenant(auth.actor.tenantId, 30),
    getLandWatchStorageStatus(),
  ]);

  const activeProperties = allProperties.filter((p) => !p.archived);
  const archivedProperties = allProperties.filter((p) => p.archived);
  const activelyMonitoredCount = activeProperties.filter((p) => p.monitoringConfig?.enabled).length;
  const unresolvedAlerts = alerts.filter(
    (a) => a.verificationStatus !== 'RESOLVED' && a.verificationStatus !== 'FALSE_ALARM',
  );
  const nextCheckDates = activeProperties
    .map((p) => p.nextScheduledCheckAt)
    .filter((d): d is string => Boolean(d))
    .sort();
  const lastObsAt = recentObservations[0]?.acquisitionDate || recentObservations[0]?.createdAt || null;

  return NextResponse.json({
    ok: true,
    tenantId: auth.actor.tenantId,
    customer: customer ? sanitizeCustomerProfile(customer) : null,
    summary: {
      activePropertyCount: activeProperties.length,
      activelyMonitoredCount,
      archivedPropertyCount: archivedProperties.length,
      unsuitableCount: activeProperties.filter((p) => p.latestSuitability === 'UNSUITABLE_FOR_PROPERTY_ANALYSIS').length,
      suitableCount: activeProperties.filter((p) => p.latestSuitability === 'SUITABLE' || p.latestSuitability === 'CONDITIONALLY_SUITABLE').length,
      possibleChangeAlerts: alerts.length,
      unresolvedAlertCount: unresolvedAlerts.length,
      changesDetectedCount: recentObservations.filter((o) => o.lifecycleStatus === 'POSSIBLE_CHANGE').length,
      recentObservationCount: recentObservations.length,
      documentsCount: documents.length,
      unreadNotificationCount: notifications.filter((n) => !n.readAt).length,
      lastSatelliteObservationAt: lastObsAt,
      nextScheduledCheckAt: nextCheckDates[0] || null,
    },
    properties: activeProperties,
    archivedProperties,
    recentObservations,
    alerts,
    documents,
    notifications,
    auditLogs,
    legalNotice: LANDWATCH_ALERT_LEGAL_NOTICE,
    storage,
  });
}
