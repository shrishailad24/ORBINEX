import { NextResponse } from 'next/server';
import { authenticateLandWatchRequest, enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import { retryNotificationDelivery } from '@/lib/landwatch/notifications';
import {
  getLandWatchStorageStatus,
  getPropertyById,
  listNotificationsForTenant,
  markNotificationRead,
} from '@/lib/landwatch/store';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'notifications:list', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const [notifications, storage] = await Promise.all([
    listNotificationsForTenant(auth.actor.tenantId, 100),
    getLandWatchStorageStatus(),
  ]);
  const unreadCount = notifications.filter((n) => !n.readAt).length;

  return NextResponse.json({
    ok: true,
    count: notifications.length,
    unreadCount,
    notifications,
    storage,
  });
}

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'notifications:action', 30);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || 'mark_read');
  const notificationId = typeof body.notificationId === 'string' ? body.notificationId.trim() : '';
  if (!notificationId) {
    return NextResponse.json({ ok: false, code: 'INVALID_ID', error: 'notificationId is required.' }, { status: 400 });
  }

  if (action === 'mark_read') {
    const updated = await markNotificationRead(notificationId, auth.actor.tenantId);
    if (!updated) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: 'Notification not found.' }, { status: 404 });
    }
    return NextResponse.json({ ok: true, notification: updated });
  }

  if (action === 'retry') {
    const all = await listNotificationsForTenant(auth.actor.tenantId, 100);
    const existing = all.find((n) => n.notificationId === notificationId);
    if (!existing) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: 'Notification not found.' }, { status: 404 });
    }
    const prop = await getPropertyById(existing.propertyId);
    if (!prop || prop.tenantId !== auth.actor.tenantId) {
      return NextResponse.json({ ok: false, code: 'NOT_FOUND', error: 'Property not found.' }, { status: 404 });
    }
    const retried = await retryNotificationDelivery(existing, prop);
    return NextResponse.json({ ok: true, notification: retried });
  }

  return NextResponse.json({ ok: false, code: 'INVALID_ACTION', error: `Unsupported action '${action}'.` }, { status: 400 });
}
