/**
 * ORBINEX LandWatch — Owner Verification Lifecycle Engine
 *
 * Implements immutable append-only audit trail across:
 *   DETECTED -> QUALITY_CHECK -> PRELIMINARY_ALERT -> OWNER_NOTIFIED
 *   -> OWNER_REVIEW -> EVIDENCE_SUBMITTED -> EXPERT_REVIEW
 *   -> RESOLVED / UNRESOLVED / FALSE_ALARM
 *
 * Strictly separates AI_DETECTION, OWNER_STATEMENT, and EXPERT_FINDING.
 * Never mutates underlying satellite observations or AI detections.
 */

import crypto from 'crypto';
import {
  listVerificationEventsForAlert,
  recordLandWatchAudit,
  saveLandWatchAlert,
  saveVerificationEvent,
} from './store';
import {
  type AlertVerificationStatus,
  type LandWatchAlert,
  type LandWatchVerificationEvent,
  type VerificationActionType,
} from './types';

const ACTION_TO_STATUS: Record<VerificationActionType, AlertVerificationStatus> = {
  DETECTED: 'DETECTED',
  QUALITY_CHECK: 'QUALITY_CHECK',
  PRELIMINARY_ALERT: 'PRELIMINARY_ALERT',
  OWNER_NOTIFIED: 'OWNER_NOTIFIED',
  RECOGNIZED_CHANGE: 'RESOLVED',
  FLAGGED_SUSPICIOUS: 'OWNER_REVIEW',
  MARKED_FALSE_ALARM: 'FALSE_ALARM',
  EVIDENCE_UPLOADED: 'EVIDENCE_SUBMITTED',
  EXPERT_REVIEW_REQUESTED: 'EXPERT_REVIEW',
  EXPERT_FINDING: 'RESOLVED',
  MARKED_RESOLVED: 'RESOLVED',
  MARKED_UNRESOLVED: 'UNRESOLVED',
};

export async function seedInitialAlertVerificationTrail(params: {
  alert: LandWatchAlert;
  imageQuality: string;
  alignmentQuality: string;
  notifiedOwner: boolean;
}): Promise<LandWatchVerificationEvent[]> {
  const baseTs = Date.now();
  const { alert } = params;
  const steps: Array<{
    action: VerificationActionType;
    status: AlertVerificationStatus;
    source: LandWatchVerificationEvent['attributedSource'];
    note: string;
    offsetMs: number;
  }> = [
    {
      action: 'DETECTED',
      status: 'DETECTED',
      source: 'AI_DETECTION',
      note: `Physical surface anomaly flagged (${alert.detectedCategory || 'surface_disturbance'}).`,
      offsetMs: 0,
    },
    {
      action: 'QUALITY_CHECK',
      status: 'QUALITY_CHECK',
      source: 'SYSTEM_GATE',
      note: `Pre-alert quality=${params.imageQuality}, co-registration=${params.alignmentQuality}.`,
      offsetMs: 1,
    },
    {
      action: 'PRELIMINARY_ALERT',
      status: 'PRELIMINARY_ALERT',
      source: 'SYSTEM_GATE',
      note: 'Preliminary alert created; verification required before any ownership/legal conclusions.',
      offsetMs: 2,
    },
  ];

  if (params.notifiedOwner) {
    steps.push({
      action: 'OWNER_NOTIFIED',
      status: 'OWNER_NOTIFIED',
      source: 'SYSTEM_GATE',
      note: 'Owner notification queued/delivered according to consent preferences.',
      offsetMs: 3,
    });
  }

  const saved: LandWatchVerificationEvent[] = [];
  for (const st of steps) {
    const ev: LandWatchVerificationEvent = {
      verificationId: `lwverif_${crypto.randomUUID().slice(0, 12)}`,
      alertId: alert.alertId,
      propertyId: alert.propertyId,
      tenantId: alert.tenantId,
      actorId: 'system:landwatch',
      actorRole: 'system',
      action: st.action,
      resultingStatus: st.status,
      attributedSource: st.source,
      note: st.note,
      attachmentDocumentIds: [],
      createdAt: new Date(baseTs + st.offsetMs).toISOString(),
    };
    await saveVerificationEvent(ev);
    saved.push(ev);
  }
  return saved;
}

export async function applyAlertVerificationAction(params: {
  alert: LandWatchAlert;
  actorId: string;
  actorRole: 'owner' | 'expert';
  action: Exclude<VerificationActionType, 'DETECTED' | 'QUALITY_CHECK' | 'PRELIMINARY_ALERT' | 'OWNER_NOTIFIED'>;
  note?: string | null;
  attachmentDocumentIds?: string[];
  expertRoleAuthorized?: boolean;
}): Promise<{
  alert: LandWatchAlert;
  event: LandWatchVerificationEvent;
  history: LandWatchVerificationEvent[];
}> {
  if (params.action === 'EXPERT_FINDING' && !params.expertRoleAuthorized) {
    throw new Error('EXPERT_AUTHORIZATION_REQUIRED');
  }

  const nextStatus = ACTION_TO_STATUS[params.action];
  const event: LandWatchVerificationEvent = {
    verificationId: `lwverif_${crypto.randomUUID().slice(0, 12)}`,
    alertId: params.alert.alertId,
    propertyId: params.alert.propertyId,
    tenantId: params.alert.tenantId,
    actorId: params.actorId,
    actorRole: params.actorRole,
    action: params.action,
    resultingStatus: nextStatus,
    attributedSource: params.actorRole === 'expert' ? 'EXPERT_FINDING' : 'OWNER_STATEMENT',
    note: params.note ? params.note.trim().slice(0, 1000) : null,
    attachmentDocumentIds: Array.isArray(params.attachmentDocumentIds) ? params.attachmentDocumentIds.slice(0, 10) : [],
    createdAt: new Date().toISOString(),
  };

  await saveVerificationEvent(event);

  const updatedAlert: LandWatchAlert = {
    ...params.alert,
    verificationStatus: nextStatus,
    acknowledged: true,
    lastObservedAt: new Date().toISOString(),
  };
  await saveLandWatchAlert(updatedAlert);

  await recordLandWatchAudit({
    actorId: params.actorId,
    actorRole: params.actorRole,
    tenantId: params.alert.tenantId,
    action: `ALERT_${params.action}`,
    resourceType: 'verification',
    resourceId: params.alert.alertId,
    statusCode: 200,
    metadata: {
      propertyId: params.alert.propertyId,
      resultingStatus: nextStatus,
      attachmentCount: event.attachmentDocumentIds.length,
    },
  });

  const history = await listVerificationEventsForAlert(params.alert.alertId, params.alert.tenantId);
  return { alert: updatedAlert, event, history };
}
