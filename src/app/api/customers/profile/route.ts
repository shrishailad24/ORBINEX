import { NextResponse } from 'next/server';
import {
  authenticateLandWatchRequest,
  enforceLandWatchRateLimit,
  sanitizeCustomerProfile,
} from '@/lib/landwatch/auth';
import { findCustomerById, getLandWatchStorageStatus, recordLandWatchAudit, upsertCustomer } from '@/lib/landwatch/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'customers:profile:get', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const customer = await findCustomerById(auth.actor.userId);
  if (!customer) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: 'Customer profile not found.' }, { status: 404 });
  }

  return NextResponse.json({
    ok: true,
    customer: sanitizeCustomerProfile(customer),
    storage: await getLandWatchStorageStatus(),
  });
}

export async function PATCH(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'customers:profile:patch', 30);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const customer = await findCustomerById(auth.actor.userId);
  if (!customer) {
    return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: 'Customer profile not found.' }, { status: 404 });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const prefs = (body.preferences || {}) as Record<string, unknown>;
  const updated = {
    ...customer,
    displayName:
      typeof body.displayName === 'string' && body.displayName.trim().length >= 2
        ? body.displayName.trim().slice(0, 80)
        : customer.displayName,
    subscriptionTier:
      body.subscriptionTier === 'plus' || body.subscriptionTier === 'basic'
        ? body.subscriptionTier
        : customer.subscriptionTier,
    preferences: {
      defaultCadence:
        prefs.defaultCadence === 'daily' || prefs.defaultCadence === 'weekly' || prefs.defaultCadence === 'on_new_pass'
          ? prefs.defaultCadence
          : customer.preferences.defaultCadence,
      emailAlerts: typeof prefs.emailAlerts === 'boolean' ? prefs.emailAlerts : customer.preferences.emailAlerts,
      maxCloudCoverPct:
        typeof prefs.maxCloudCoverPct === 'number' && prefs.maxCloudCoverPct >= 0 && prefs.maxCloudCoverPct <= 100
          ? prefs.maxCloudCoverPct
          : customer.preferences.maxCloudCoverPct,
      units: prefs.units === 'imperial' || prefs.units === 'metric' ? prefs.units : customer.preferences.units,
    },
    updatedAt: new Date().toISOString(),
  };

  await upsertCustomer(updated);
  await recordLandWatchAudit({
    actorId: auth.actor.userId,
    actorRole: auth.actor.role,
    tenantId: auth.actor.tenantId,
    action: 'CUSTOMER_PROFILE_UPDATED',
    resourceType: 'customer',
    resourceId: updated.userId,
    statusCode: 200,
  });

  return NextResponse.json({
    ok: true,
    customer: sanitizeCustomerProfile(updated),
    storage: await getLandWatchStorageStatus(),
  });
}
