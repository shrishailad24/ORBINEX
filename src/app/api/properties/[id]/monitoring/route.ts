import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  checkTenantOwnership,
  enforceLandWatchRateLimit,
} from '@/lib/landwatch/auth';
import { getLandWatchStorageStatus, getPropertyById, listJobsForProperty, listObservationsForProperty, recordLandWatchAudit, upsertProperty } from '@/lib/landwatch/store';
import { runPropertyMonitoringCheck } from '@/lib/landwatch/workflow';
import {
  type IntendedChangeType,
  type MonitoringCadence,
  type MonitoringFocusCategory,
  type NotificationPreferences,
  type SuitabilityPolicyConfig,
} from '@/lib/landwatch/types';
import { ID_PATTERN } from '@/lib/research/route-utils';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const rl = enforceLandWatchRateLimit(request, 'properties:monitoring:get', 60);
    if (rl) return rl;

    const auth = await authenticateLandWatchRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!ID_PATTERN.test(id)) {
      return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 });
    }

    const property = await getPropertyById(id);
    if (!property) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
    }

    const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
    if (forbidden) return forbidden;

    const [jobs, observations, storage] = await Promise.all([
      listJobsForProperty(id),
      listObservationsForProperty(id),
      getLandWatchStorageStatus(),
    ]);
    return NextResponse.json({
      ok: true,
      propertyId: id,
      archived: property.archived,
      monitoringConfig: property.monitoringConfig,
      latestStatus: property.latestStatus || null,
      latestSuitability: property.latestSuitability || null,
      latestObservation: observations[0] || null,
      activeJobs: jobs.filter((j) => j.status === 'queued' || j.status === 'running'),
      recentJobs: jobs.slice(0, 10),
      observations: observations.slice(0, 10),
      storage,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        code: 'BACKEND_UNAVAILABLE',
        error: err instanceof Error ? err.message : 'Unable to fetch monitoring status.',
        remediation: 'Verify backend and database health, then retry.',
      },
      { status: 503 },
    );
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const rl = enforceLandWatchRateLimit(request, 'properties:monitoring:post', 20);
    if (rl) return rl;

    const auth = await authenticateLandWatchRequest(request);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
    }

    const { id } = await context.params;
    if (!ID_PATTERN.test(id)) {
      return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'Invalid property identifier.' }, { status: 400 });
    }

    const property = await getPropertyById(id);
    if (!property) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: `Property '${id}' not found.` }, { status: 404 });
    }

    const forbidden = checkTenantOwnership(auth.actor, property.tenantId);
    if (forbidden) return forbidden;

    if (property.archived) {
      return NextResponse.json(
        { ok: false, code: 'PROPERTY_ARCHIVED', error: 'Archived properties cannot enable or run monitoring.' },
        { status: 409 },
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const cfg = property.monitoringConfig;
    const updatedConfig = {
      ...cfg,
      enabled: typeof body.enabled === 'boolean' ? body.enabled : cfg.enabled,
      cadence:
        body.cadence === 'daily' || body.cadence === 'weekly' || body.cadence === 'on_new_pass'
          ? (body.cadence as MonitoringCadence)
          : cfg.cadence,
      preferredSensor:
        body.preferredSensor === 'Sentinel-1' || body.preferredSensor === 'Sentinel-2' || body.preferredSensor === 'Commercial-VHR'
          ? body.preferredSensor
          : cfg.preferredSensor,
      maxCloudCoverPct:
        typeof body.maxCloudCoverPct === 'number' && body.maxCloudCoverPct >= 0 && body.maxCloudCoverPct <= 100
          ? body.maxCloudCoverPct
          : cfg.maxCloudCoverPct,
      intendedChangeType:
        typeof body.intendedChangeType === 'string'
          ? (body.intendedChangeType as IntendedChangeType)
          : cfg.intendedChangeType,
      alertMinConfidence:
        typeof body.alertMinConfidence === 'number' && body.alertMinConfidence >= 0.1 && body.alertMinConfidence <= 0.99
          ? body.alertMinConfidence
          : cfg.alertMinConfidence,
      emailAlertsEnabled: typeof body.emailAlertsEnabled === 'boolean' ? body.emailAlertsEnabled : cfg.emailAlertsEnabled,
    };

    const nowIso = new Date().toISOString();
    const notifRaw = (body.notificationPreferences || undefined) as Record<string, unknown> | undefined;
    const existingNotif = property.notificationPreferences;
    const updatedNotifPrefs: NotificationPreferences | undefined = notifRaw
      ? {
          consentGranted: typeof notifRaw.consentGranted === 'boolean' ? notifRaw.consentGranted : Boolean(existingNotif?.consentGranted),
          consentTimestamp:
            notifRaw.consentGranted === true
              ? existingNotif?.consentTimestamp || nowIso
              : notifRaw.consentGranted === false
                ? null
                : existingNotif?.consentTimestamp || null,
          inApp: typeof notifRaw.inApp === 'boolean' ? notifRaw.inApp : existingNotif?.inApp !== false,
          pushFcm: Boolean(notifRaw.pushFcm) && (typeof notifRaw.consentGranted === 'boolean' ? notifRaw.consentGranted : Boolean(existingNotif?.consentGranted)),
          fcmToken: typeof notifRaw.fcmToken === 'string' ? notifRaw.fcmToken.trim().slice(0, 300) : existingNotif?.fcmToken || null,
          email: typeof notifRaw.email === 'boolean' ? notifRaw.email : updatedConfig.emailAlertsEnabled,
          emailAddress: typeof notifRaw.emailAddress === 'string' ? notifRaw.emailAddress.trim().slice(0, 120) : existingNotif?.emailAddress || auth.actor.email,
          sms: Boolean(notifRaw.sms) && (typeof notifRaw.consentGranted === 'boolean' ? notifRaw.consentGranted : Boolean(existingNotif?.consentGranted)),
          phoneE164: typeof notifRaw.phoneE164 === 'string' ? notifRaw.phoneE164.trim().slice(0, 24) : existingNotif?.phoneE164 || null,
          whatsapp: Boolean(notifRaw.whatsapp) && (typeof notifRaw.consentGranted === 'boolean' ? notifRaw.consentGranted : Boolean(existingNotif?.consentGranted)),
          whatsappE164: typeof notifRaw.whatsappE164 === 'string' ? notifRaw.whatsappE164.trim().slice(0, 24) : existingNotif?.whatsappE164 || null,
        }
      : existingNotif;

    const monitoringFocus = Array.isArray(body.monitoringFocus)
      ? (body.monitoringFocus.filter((x) => typeof x === 'string') as MonitoringFocusCategory[])
      : property.monitoringFocus;

    const cadenceMs = updatedConfig.cadence === 'daily' ? 24 * 3600_000 : updatedConfig.cadence === 'on_new_pass' ? 3 * 24 * 3600_000 : 7 * 24 * 3600_000;
    const updatedProp = {
      ...property,
      monitoringConfig: {
        ...updatedConfig,
        emailAlertsEnabled: updatedNotifPrefs ? updatedNotifPrefs.email : updatedConfig.emailAlertsEnabled,
      },
      monitoringFocus,
      notificationPreferences: updatedNotifPrefs,
      nextScheduledCheckAt: updatedConfig.enabled ? property.nextScheduledCheckAt || new Date(Date.now() + cadenceMs).toISOString() : null,
      updatedAt: nowIso,
    };

    const configChanged =
      JSON.stringify(updatedProp.monitoringConfig) !== JSON.stringify(property.monitoringConfig) ||
      JSON.stringify(updatedProp.monitoringFocus) !== JSON.stringify(property.monitoringFocus) ||
      JSON.stringify(updatedProp.notificationPreferences) !== JSON.stringify(property.notificationPreferences);

    if (configChanged || body.runCheck !== true) {
      await upsertProperty(updatedProp);
      await recordLandWatchAudit({
        actorId: auth.actor.userId,
        actorRole: auth.actor.role,
        tenantId: auth.actor.tenantId,
        action: 'PROPERTY_MONITORING_CONFIGURED',
        resourceType: 'monitoring',
        resourceId: id,
        statusCode: 200,
        metadata: {
          enabled: updatedConfig.enabled,
          preferredSensor: updatedConfig.preferredSensor,
          cadence: updatedConfig.cadence,
          runCheck: body.runCheck === true,
        },
      });
    }

    if (body.runCheck === true) {
      const checkOutcome = await runPropertyMonitoringCheck({
        property: updatedProp,
        actorId: auth.actor.userId,
        actorRole: auth.actor.role,
        requestedModel: typeof body.requestedModel === 'string' ? body.requestedModel : undefined,
        beforeDate: typeof body.beforeDate === 'string' ? body.beforeDate : undefined,
        afterDate: typeof body.afterDate === 'string' ? body.afterDate : undefined,
        windowDays: typeof body.windowDays === 'number' ? body.windowDays : undefined,
        policyOverrides: (body.policyOverrides || undefined) as Partial<SuitabilityPolicyConfig> | undefined,
        allowConditionalScreening: body.allowConditionalScreening !== false,
      });

      const okFlag = checkOutcome.httpStatus === 200 || checkOutcome.httpStatus === 202;
      return NextResponse.json(
        {
          ok: okFlag,
          code: checkOutcome.observation.failureCode || (okFlag ? 'OK' : 'MONITORING_CHECK_FAILED'),
          error: checkOutcome.validationError || (!okFlag ? checkOutcome.observation.errorDetail : undefined),
          remediation: checkOutcome.observation.errorRemediation || undefined,
          monitoringConfig: updatedProp.monitoringConfig,
          notificationPreferences: updatedProp.notificationPreferences || null,
          observation: checkOutcome.observation,
          job: checkOutcome.job,
          deduplicatedJob: checkOutcome.deduplicatedJob,
          storage: await getLandWatchStorageStatus(),
        },
        { status: checkOutcome.httpStatus },
      );
    }

    return NextResponse.json({
      ok: true,
      propertyId: id,
      monitoringConfig: updatedProp.monitoringConfig,
      notificationPreferences: updatedProp.notificationPreferences || null,
      storage: await getLandWatchStorageStatus(),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Monitoring service temporarily unavailable.';
    const isDbErr = /mongo|tls|ssl|database|schema/i.test(msg);
    return NextResponse.json(
      {
        ok: false,
        code: isDbErr ? 'DATABASE_WRITE_FAILED' : 'BACKEND_UNAVAILABLE',
        error: msg,
        remediation: isDbErr
          ? 'Verify database connectivity and retry the monitoring check.'
          : 'The monitoring backend hit an unexpected error. Wait a moment and retry.',
      },
      { status: 503 },
    );
  }
}
