/**
 * ORBINEX LandWatch — Consent-Gated Multi-Channel Notification Adapter Service
 *
 * Supports:
 * - In-App Notifications (stored per owner in landwatch_notifications)
 * - Firebase Cloud Messaging Push (via firebase-admin messaging when configured + owner consent + token)
 * - Email (via HTTP webhook/Resend API env when configured + owner preference)
 * - SMS (via Twilio REST API env when configured + explicit consent + phoneE164)
 * - WhatsApp Business API (via Meta Graph REST API env when configured + explicit consent + phoneE164)
 *
 * NEVER fabricates external delivery when credentials are absent: returns NOT_CONFIGURED / CONSENT_REQUIRED
 * cleanly while still logging every delivery attempt for full auditability.
 */

import crypto from 'crypto';
import { getFirebaseAdminConfigStatus, getLandWatchAdminApp } from './firebase-admin';
import { recordLandWatchAudit, saveNotificationRecord } from './store';
import {
  type LandWatchAlert,
  type LandWatchNotification,
  type LandWatchProperty,
  type NotificationChannel,
  type NotificationDeliveryStatus,
} from './types';

export interface NotificationContent {
  title: string;
  body: string;
  secureLinkPath: string;
}

export function buildSafeAlertNotificationContent(
  alert: LandWatchAlert,
  property: LandWatchProperty,
): NotificationContent {
  const obsDate = (alert.observationDate || alert.triggeredAt).slice(0, 10);
  const areaStr =
    typeof alert.estimatedAffectedAreaM2 === 'number' && alert.estimatedAffectedAreaM2 > 0
      ? `~${Math.round(alert.estimatedAffectedAreaM2)} m²`
      : 'Area under review';
  const categoryLabel = (alert.detectedCategory || 'surface_disturbance').replace(/_/g, ' ');
  return {
    title: 'ORBINEX LandWatch Alert — Possible Encroachment / Activity Detected',
    body:
      `Possible ${categoryLabel} signal detected for "${property.name}". ` +
      `Estimated affected area: ${areaStr}. Observation date: ${obsDate}. ` +
      `Status: Requires verification. Open ORBINEX LandWatch to inspect before/after satellite evidence.`,
    secureLinkPath: `/landwatch/alerts/${alert.alertId}`,
  };
}

async function deliverViaFcm(
  token: string | null | undefined,
  content: NotificationContent,
  alert: LandWatchAlert,
): Promise<{ status: NotificationDeliveryStatus; providerName: string; providerMessageId: string | null; errorReason: string | null }> {
  const fbStatus = getFirebaseAdminConfigStatus();
  if (!fbStatus.configured) {
    return {
      status: 'NOT_CONFIGURED',
      providerName: 'firebase-fcm',
      providerMessageId: null,
      errorReason: 'Firebase Admin credentials are not configured for FCM push delivery.',
    };
  }
  if (!token) {
    return {
      status: 'NOT_CONFIGURED',
      providerName: 'firebase-fcm',
      providerMessageId: null,
      errorReason: 'No registered FCM device token for this property owner.',
    };
  }
  try {
    const app = getLandWatchAdminApp();
    const { getMessaging } = await import('firebase-admin/messaging');
    const msgId = await getMessaging(app).send({
      token,
      notification: { title: content.title, body: content.body },
      data: { alertId: alert.alertId, propertyId: alert.propertyId, link: content.secureLinkPath },
    });
    return { status: 'SENT', providerName: 'firebase-fcm', providerMessageId: msgId, errorReason: null };
  } catch (err) {
    return {
      status: 'QUEUED_RETRY',
      providerName: 'firebase-fcm',
      providerMessageId: null,
      errorReason: err instanceof Error ? err.message : 'FCM delivery error',
    };
  }
}

async function deliverViaEmailRest(
  toEmail: string | null | undefined,
  content: NotificationContent,
): Promise<{ status: NotificationDeliveryStatus; providerName: string; providerMessageId: string | null; errorReason: string | null }> {
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const webhookUrl = process.env.ORBINEX_EMAIL_WEBHOOK_URL?.trim();
  if (!toEmail) {
    return { status: 'NOT_CONFIGURED', providerName: 'email-rest', providerMessageId: null, errorReason: 'No recipient email configured.' };
  }
  if (!resendKey && !webhookUrl) {
    return {
      status: 'NOT_CONFIGURED',
      providerName: 'email-rest',
      providerMessageId: null,
      errorReason: 'RESEND_API_KEY or ORBINEX_EMAIL_WEBHOOK_URL is not configured.',
    };
  }
  try {
    const endpoint = webhookUrl || 'https://api.resend.com/emails';
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(resendKey ? { Authorization: `Bearer ${resendKey}` } : {}),
      },
      body: JSON.stringify({
        from: process.env.RESEND_FROM_EMAIL || 'alerts@orbinex.local',
        to: [toEmail],
        subject: content.title,
        text: `${content.body}\n\nInspect evidence: ${content.secureLinkPath}`,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        status: 'QUEUED_RETRY',
        providerName: webhookUrl ? 'email-webhook' : 'resend-api',
        providerMessageId: null,
        errorReason: `HTTP ${res.status}`,
      };
    }
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    return {
      status: 'SENT',
      providerName: webhookUrl ? 'email-webhook' : 'resend-api',
      providerMessageId: json.id || null,
      errorReason: null,
    };
  } catch (err) {
    return {
      status: 'QUEUED_RETRY',
      providerName: webhookUrl ? 'email-webhook' : 'resend-api',
      providerMessageId: null,
      errorReason: err instanceof Error ? err.message : 'Email dispatch error',
    };
  }
}

async function deliverViaTwilioSms(
  phoneE164: string | null | undefined,
  content: NotificationContent,
): Promise<{ status: NotificationDeliveryStatus; providerName: string; providerMessageId: string | null; errorReason: string | null }> {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
  const tok = process.env.TWILIO_AUTH_TOKEN?.trim();
  const from = process.env.TWILIO_FROM_NUMBER?.trim();
  if (!sid || !tok || !from || !phoneE164) {
    return {
      status: 'NOT_CONFIGURED',
      providerName: 'twilio-sms',
      providerMessageId: null,
      errorReason: !phoneE164 ? 'Owner phone number not provided.' : 'Twilio SMS credentials are not configured.',
    };
  }
  try {
    const authHeader = `Basic ${Buffer.from(`${sid}:${tok}`).toString('base64')}`;
    const body = new URLSearchParams({ To: phoneE164, From: from, Body: content.body.slice(0, 320) });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: 'POST',
      headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { status: 'QUEUED_RETRY', providerName: 'twilio-sms', providerMessageId: null, errorReason: `HTTP ${res.status}` };
    }
    const json = (await res.json().catch(() => ({}))) as { sid?: string };
    return { status: 'SENT', providerName: 'twilio-sms', providerMessageId: json.sid || null, errorReason: null };
  } catch (err) {
    return {
      status: 'QUEUED_RETRY',
      providerName: 'twilio-sms',
      providerMessageId: null,
      errorReason: err instanceof Error ? err.message : 'Twilio dispatch failed',
    };
  }
}

async function deliverViaWhatsApp(
  phoneE164: string | null | undefined,
  content: NotificationContent,
): Promise<{ status: NotificationDeliveryStatus; providerName: string; providerMessageId: string | null; errorReason: string | null }> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneId || !phoneE164) {
    return {
      status: 'NOT_CONFIGURED',
      providerName: 'whatsapp-business',
      providerMessageId: null,
      errorReason: !phoneE164 ? 'Owner WhatsApp number not provided.' : 'WhatsApp Business API credentials not configured.',
    };
  }
  try {
    const res = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phoneE164.replace(/^\+/, ''),
        type: 'text',
        text: { body: content.body },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return { status: 'QUEUED_RETRY', providerName: 'whatsapp-business', providerMessageId: null, errorReason: `HTTP ${res.status}` };
    }
    const json = (await res.json().catch(() => ({}))) as { messages?: Array<{ id?: string }> };
    return {
      status: 'SENT',
      providerName: 'whatsapp-business',
      providerMessageId: json.messages?.[0]?.id || null,
      errorReason: null,
    };
  } catch (err) {
    return {
      status: 'QUEUED_RETRY',
      providerName: 'whatsapp-business',
      providerMessageId: null,
      errorReason: err instanceof Error ? err.message : 'WhatsApp API dispatch failed',
    };
  }
}

export async function dispatchAlertNotifications(params: {
  alert: LandWatchAlert;
  property: LandWatchProperty;
  suppressDuplicates?: boolean;
}): Promise<{
  records: LandWatchNotification[];
  summary: Partial<Record<NotificationChannel, NotificationDeliveryStatus>>;
}> {
  const { alert, property } = params;
  const prefs = property.notificationPreferences;
  const content = buildSafeAlertNotificationContent(alert, property);
  const now = new Date().toISOString();

  const channelsToAttempt: Array<{ channel: NotificationChannel; enabled: boolean; requiresConsent: boolean }> = [
    { channel: 'in_app', enabled: prefs ? prefs.inApp !== false : true, requiresConsent: false },
    { channel: 'email', enabled: prefs ? prefs.email : property.monitoringConfig.emailAlertsEnabled, requiresConsent: false },
    { channel: 'push_fcm', enabled: Boolean(prefs?.pushFcm), requiresConsent: true },
    { channel: 'sms', enabled: Boolean(prefs?.sms), requiresConsent: true },
    { channel: 'whatsapp', enabled: Boolean(prefs?.whatsapp), requiresConsent: true },
  ];

  const records: LandWatchNotification[] = [];
  const summary: Partial<Record<NotificationChannel, NotificationDeliveryStatus>> = {};

  for (const item of channelsToAttempt) {
    if (!item.enabled) continue;
    const consentOk = !item.requiresConsent || Boolean(prefs?.consentGranted);

    let outcome: {
      status: NotificationDeliveryStatus;
      providerName: string;
      providerMessageId: string | null;
      errorReason: string | null;
    };

    if (!consentOk) {
      outcome = {
        status: 'CONSENT_REQUIRED',
        providerName: item.channel,
        providerMessageId: null,
        errorReason: 'Explicit owner notification consent has not been granted for this channel.',
      };
    } else if (item.channel === 'in_app') {
      outcome = { status: 'DELIVERED', providerName: 'orbinex-in-app', providerMessageId: alert.alertId, errorReason: null };
    } else if (item.channel === 'push_fcm') {
      outcome = await deliverViaFcm(prefs?.fcmToken, content, alert);
    } else if (item.channel === 'email') {
      outcome = await deliverViaEmailRest(prefs?.emailAddress, content);
    } else if (item.channel === 'sms') {
      outcome = await deliverViaSmsChecked(prefs?.phoneE164, content);
    } else {
      outcome = await deliverViaWhatsApp(prefs?.whatsappE164, content);
    }

    const notif: LandWatchNotification = {
      notificationId: `lwnotif_${crypto.randomUUID().slice(0, 12)}`,
      alertId: alert.alertId,
      propertyId: property.propertyId,
      tenantId: property.tenantId,
      ownerId: property.ownerId,
      channel: item.channel,
      status: outcome.status,
      title: content.title,
      body: content.body,
      secureLinkPath: content.secureLinkPath,
      providerName: outcome.providerName,
      providerMessageId: outcome.providerMessageId,
      errorReason: outcome.errorReason,
      attempts: 1,
      lastAttemptAt: now,
      consentVerified: consentOk,
      readAt: null,
      createdAt: now,
    };

    await saveNotificationRecord(notif);
    records.push(notif);
    summary[item.channel] = notif.status;
  }

  await recordLandWatchAudit({
    actorId: 'system:landwatch_notifier',
    actorRole: 'system',
    tenantId: property.tenantId,
    action: 'ALERT_NOTIFICATIONS_DISPATCHED',
    resourceType: 'notification',
    resourceId: alert.alertId,
    statusCode: 200,
    metadata: { propertyId: property.propertyId, summary },
  });

  return { records, summary };
}

async function deliverViaSmsChecked(
  phoneE164: string | null | undefined,
  content: NotificationContent,
) {
  return deliverViaTwilioSms(phoneE164, content);
}

export async function retryNotificationDelivery(
  existing: LandWatchNotification,
  property: LandWatchProperty,
): Promise<LandWatchNotification> {
  const now = new Date().toISOString();
  if (!existing.consentVerified) {
    return existing;
  }
  const content: NotificationContent = {
    title: existing.title,
    body: existing.body,
    secureLinkPath: existing.secureLinkPath,
  };
  let outcome: { status: NotificationDeliveryStatus; providerName: string; providerMessageId: string | null; errorReason: string | null } = {
    status: existing.status,
    providerName: existing.providerName,
    providerMessageId: existing.providerMessageId,
    errorReason: existing.errorReason,
  };
  if (existing.channel === 'email') {
    outcome = await deliverViaEmailRest(property.notificationPreferences?.emailAddress, content);
  } else if (existing.channel === 'sms') {
    outcome = await deliverViaTwilioSms(property.notificationPreferences?.phoneE164, content);
  } else if (existing.channel === 'whatsapp') {
    outcome = await deliverViaWhatsApp(property.notificationPreferences?.whatsappE164, content);
  } else if (existing.channel === 'push_fcm') {
    outcome = await deliverViaFcm(property.notificationPreferences?.fcmToken, content, {
      alertId: existing.alertId,
      propertyId: existing.propertyId,
      tenantId: existing.tenantId,
      ownerId: existing.ownerId,
      observationId: '',
      severity: 'info',
      eventType: 'POSSIBLE_SURFACE_CHANGE',
      title: existing.title,
      message: existing.body,
      confidence: 0,
      uncertainty: 1,
      acknowledged: false,
      triggeredAt: existing.createdAt,
    });
  }

  const updated: LandWatchNotification = {
    ...existing,
    status: outcome.status,
    providerMessageId: outcome.providerMessageId,
    errorReason: outcome.errorReason,
    attempts: existing.attempts + 1,
    lastAttemptAt: now,
  };
  return saveNotificationRecord(updated);
}
