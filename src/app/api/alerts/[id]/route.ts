import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { buildGlobalEvidenceAssessment } from '@/lib/landwatch/global-evidence';
import {
  getAlertById,
  getLandWatchStorageStatus,
  getPropertyById,
  listAuditLogsForTenant,
  listChangeDetectionsForProperty,
  listDocumentsForProperty,
  listNotificationsForTenant,
  listObservationsForProperty,
  listVerificationEventsForAlert,
} from '@/lib/landwatch/store';
import { LANDWATCH_ALERT_LEGAL_NOTICE } from '@/lib/landwatch/types';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const rl = enforceLandWatchRateLimit(request, 'alerts:detail', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!ID_PATTERN.test(id)) {
    return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid alert identifier.' }, { status: 400 });
  }

  const alert = await getAlertById(id);
  if (!alert) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Alert '${id}' not found.` }, { status: 404 });
  }

  const forbidden = checkTenantOwnership(auth.actor, alert.tenantId);
  if (forbidden) return forbidden;

  const [property, observations, detections, verifications, documents, allNotifications, auditLogs, storage] =
    await Promise.all([
      getPropertyById(alert.propertyId),
      listObservationsForProperty(alert.propertyId),
      listChangeDetectionsForProperty(alert.propertyId, auth.actor.tenantId),
      listVerificationEventsForAlert(alert.alertId, auth.actor.tenantId),
      listDocumentsForProperty(alert.propertyId, auth.actor.tenantId),
      listNotificationsForTenant(auth.actor.tenantId, 100),
      listAuditLogsForTenant(auth.actor.tenantId, 60),
      getLandWatchStorageStatus(),
    ]);

  const observation = observations.find((o) => o.observationId === alert.observationId) || observations[0] || null;
  const detection =
    detections.find((d) => d.detectionId === alert.detectionId) ||
    detections.find((d) => d.observationId === alert.observationId) ||
    null;
  const globalEvidence = property ? buildGlobalEvidenceAssessment(property, observation) : null;
  const linkedNotifications = allNotifications.filter((n) => n.alertId === alert.alertId);
  const linkedDocuments = documents.filter(
    (d) => d.alertId === alert.alertId || verifications.some((v) => v.attachmentDocumentIds.includes(d.documentId)),
  );
  const propertyDocuments = documents.filter((d) => !d.alertId);
  const auditTrail = auditLogs.filter(
    (l) => l.resourceId === alert.alertId || (l.metadata?.propertyId === alert.propertyId && l.resourceType === 'verification'),
  );

  return NextResponse.json({
    ok: true,
    alert,
    property,
    observation,
    detection,
    globalEvidence,
    verificationHistory: verifications,
    evidenceDocuments: linkedDocuments,
    propertyDocuments,
    notifications: linkedNotifications,
    auditTrail,
    legalNotice: LANDWATCH_ALERT_LEGAL_NOTICE,
    storage,
  });
}
