import { NextResponse } from 'next/server';
import {
  buildSessionCookieHeader,
  createLandWatchSessionToken,
  enforceLandWatchRateLimit,
  sanitizeCustomerProfile,
  verifyPasswordScrypt,
} from '@/lib/landwatch/auth';
import { findCustomerByEmail, getLandWatchStorageStatus, recordLandWatchAudit, upsertCustomer } from '@/lib/landwatch/store';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'customers:login', 20);
  if (rl) return rl;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');

    if (!email || !password) {
      return NextResponse.json({ ok: false, code: 'INVALID_INPUT', error: 'Email and password are required.' }, { status: 400 });
    }

    const customer = await findCustomerByEmail(email);
    if (!customer) {
      return NextResponse.json({ ok: false, code: 'INVALID_CREDENTIALS', error: 'Invalid email or password.' }, { status: 401 });
    }
    if (!customer.passwordHash || !customer.passwordSalt) {
      return NextResponse.json(
        {
          ok: false,
          code: 'FIREBASE_AUTH_REQUIRED',
          error: 'This account uses Firebase Sign-In. Please continue with Google or Firebase Email sign-in.',
        },
        { status: 401 },
      );
    }
    if (!verifyPasswordScrypt(password, customer.passwordSalt, customer.passwordHash)) {
      return NextResponse.json({ ok: false, code: 'INVALID_CREDENTIALS', error: 'Invalid email or password.' }, { status: 401 });
    }

    if (!customer.active) {
      return NextResponse.json({ ok: false, code: 'FORBIDDEN', error: 'Account is disabled.' }, { status: 403 });
    }

    let token: string;
    try {
      token = createLandWatchSessionToken(customer);
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          code: 'AUTH_NOT_CONFIGURED',
          error: err instanceof Error ? err.message : 'Server authentication secret not configured.',
        },
        { status: 401 },
      );
    }

    const updated = { ...customer, lastLoginAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    await upsertCustomer(updated);
    await recordLandWatchAudit({
      actorId: updated.userId,
      actorRole: updated.role,
      tenantId: updated.tenantId,
      action: 'CUSTOMER_LOGIN',
      resourceType: 'customer',
      resourceId: updated.userId,
      statusCode: 200,
    });

    const storage = await getLandWatchStorageStatus();
    const response = NextResponse.json({
      ok: true,
      customer: sanitizeCustomerProfile(updated),
      token,
      storage,
    });
    response.headers.set('Set-Cookie', buildSessionCookieHeader(token));
    return response;
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Customer login failed.' },
      { status: 500 },
    );
  }
}
