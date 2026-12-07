import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  buildSessionCookieHeader,
  createLandWatchSessionToken,
  enforceLandWatchRateLimit,
  hashPasswordScrypt,
  sanitizeCustomerProfile,
} from '@/lib/landwatch/auth';
import { findCustomerByEmail, getLandWatchStorageStatus, recordLandWatchAudit, upsertCustomer } from '@/lib/landwatch/store';
import { type LandWatchCustomer } from '@/lib/landwatch/types';

export const dynamic = 'force-dynamic';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'customers:register', 15);
  if (rl) return rl;

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const email = String(body.email || '').trim().toLowerCase();
    const password = String(body.password || '');
    const displayName = String(body.displayName || body.name || '').trim();
    const subscriptionTier = body.subscriptionTier === 'plus' ? 'plus' : 'basic';

    if (!EMAIL_RE.test(email)) {
      return NextResponse.json({ ok: false, code: 'INVALID_INPUT', error: 'A valid email address is required.' }, { status: 400 });
    }
    if (password.length < 8 || password.length > 128) {
      return NextResponse.json(
        { ok: false, code: 'WEAK_PASSWORD', error: 'Password must be between 8 and 128 characters.' },
        { status: 400 },
      );
    }
    if (displayName.length < 2 || displayName.length > 80) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_INPUT', error: 'Display name must be 2 to 80 characters.' },
        { status: 400 },
      );
    }

    const existing = await findCustomerByEmail(email);
    if (existing) {
      return NextResponse.json(
        { ok: false, code: 'EMAIL_ALREADY_REGISTERED', error: 'An account with this email already exists.' },
        { status: 409 },
      );
    }

    const { salt, hash } = hashPasswordScrypt(password);
    const now = new Date().toISOString();
    const customer: LandWatchCustomer = {
      userId: `usr_${crypto.randomUUID().slice(0, 12)}`,
      tenantId: `ten_${crypto.randomUUID().slice(0, 12)}`,
      email,
      displayName,
      role: 'analyst',
      subscriptionTier,
      passwordHash: hash,
      passwordSalt: salt,
      preferences: {
        defaultCadence: 'weekly',
        emailAlerts: true,
        maxCloudCoverPct: 20,
        units: 'metric',
      },
      active: true,
      createdAt: now,
      updatedAt: now,
      lastLoginAt: now,
    };

    let token: string;
    try {
      token = createLandWatchSessionToken(customer);
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          code: 'AUTH_NOT_CONFIGURED',
          error: err instanceof Error ? err.message : 'Authentication secret not configured.',
        },
        { status: 401 },
      );
    }

    await upsertCustomer(customer);
    await recordLandWatchAudit({
      actorId: customer.userId,
      actorRole: customer.role,
      tenantId: customer.tenantId,
      action: 'CUSTOMER_REGISTERED',
      resourceType: 'customer',
      resourceId: customer.userId,
      statusCode: 201,
      metadata: { subscriptionTier },
    });

    const storage = await getLandWatchStorageStatus();
    const response = NextResponse.json(
      {
        ok: true,
        customer: sanitizeCustomerProfile(customer),
        token,
        storage,
      },
      { status: 201 },
    );
    response.headers.set('Set-Cookie', buildSessionCookieHeader(token));
    return response;
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Customer registration failed.' },
      { status: 500 },
    );
  }
}
