import crypto from 'crypto';
import { NextResponse } from 'next/server';
import {
  buildSessionCookieHeader,
  createLandWatchSessionToken,
  enforceLandWatchRateLimit,
  sanitizeCustomerProfile,
} from '@/lib/landwatch/auth';
import { getFirebaseAdminConfigStatus, verifyFirebaseLandWatchToken } from '@/lib/landwatch/firebase-admin';
import {
  findCustomerByEmail,
  findCustomerByFirebaseUid,
  getLandWatchStorageStatus,
  recordLandWatchAudit,
  upsertCustomer,
} from '@/lib/landwatch/store';
import { type LandWatchCustomer } from '@/lib/landwatch/types';

export const dynamic = 'force-dynamic';

function getServerSideClientConfigStatus() {
  const required: Array<[string, string | undefined]> = [
    ['NEXT_PUBLIC_FIREBASE_API_KEY', process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim()],
    ['NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim()],
    ['NEXT_PUBLIC_FIREBASE_PROJECT_ID', process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim()],
    ['NEXT_PUBLIC_FIREBASE_APP_ID', process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim()],
  ];
  const missingKeys = required.filter(([, val]) => !val).map(([key]) => key);
  return { configured: missingKeys.length === 0, missingKeys };
}

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'customers:firebase-session:get', 60);
  if (rl) return rl;

  const clientStatus = getServerSideClientConfigStatus();
  const adminStatus = getFirebaseAdminConfigStatus();
  const storage = await getLandWatchStorageStatus();

  return NextResponse.json({
    ok: true,
    firebaseClientConfigured: clientStatus.configured,
    missingClientKeys: clientStatus.missingKeys,
    firebaseAdminConfigured: adminStatus.configured,
    missingAdminKeys: adminStatus.missingKeys,
    projectId: adminStatus.projectId,
    storage,
  });
}

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'customers:firebase-session:post', 25);
  if (rl) return rl;

  const adminStatus = getFirebaseAdminConfigStatus();
  if (!adminStatus.configured) {
    return NextResponse.json(
      {
        ok: false,
        code: 'FIREBASE_ADMIN_NOT_CONFIGURED',
        error: `Firebase Admin verification is disabled until server credentials (${adminStatus.missingKeys.join(', ')}) are configured.`,
      },
      { status: 503 },
    );
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const authHeader = request.headers.get('authorization') || '';
    const bearerMatch = /^bearer\s+(.+)$/i.exec(authHeader.trim());
    const idToken = typeof body.idToken === 'string' && body.idToken.trim() ? body.idToken.trim() : bearerMatch?.[1]?.trim() || '';

    if (!idToken) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_INPUT', error: 'Firebase ID token is required.' },
        { status: 400 },
      );
    }

    const decoded = await verifyFirebaseLandWatchToken(idToken);
    if (!decoded) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_FIREBASE_TOKEN', error: 'Invalid, expired, or revoked Firebase ID token.' },
        { status: 401 },
      );
    }

    const now = new Date().toISOString();
    const authProvider: 'firebase_google' | 'firebase_password' =
      decoded.signInProvider === 'google.com' ? 'firebase_google' : 'firebase_password';

    // 1. Lookup strictly by verified Firebase UID (never trust client-submitted IDs)
    let customer = await findCustomerByFirebaseUid(decoded.uid);

    // 2. Careful migration: link verified-email legacy demo accounts without deleting projects/properties;
    // refuse linking or overwriting an existing account when email is unverified!
    if (!customer && decoded.email) {
      const existingByEmail = await findCustomerByEmail(decoded.email);
      if (existingByEmail) {
        if (!decoded.emailVerified) {
          return NextResponse.json(
            {
              ok: false,
              code: 'EMAIL_VERIFICATION_REQUIRED',
              error: 'An account with this email already exists. Please verify your email address before signing in.',
            },
            { status: 409 },
          );
        }
        if (!existingByEmail.firebaseUid || existingByEmail.firebaseUid === decoded.uid) {
          customer = {
            ...existingByEmail,
            firebaseUid: decoded.uid,
            photoURL: decoded.photoURL ?? existingByEmail.photoURL ?? null,
            emailVerified: true,
            authProvider,
            displayName: existingByEmail.displayName || decoded.displayName,
            accountStatus: existingByEmail.active ? 'active' : 'disabled',
            lastLoginAt: now,
            updatedAt: now,
          };
        } else {
          return NextResponse.json(
            {
              ok: false,
              code: 'ACCOUNT_LINK_CONFLICT',
              error: 'This email is already linked to a different Firebase credential.',
            },
            { status: 409 },
          );
        }
      }
    }

    if (customer && (!customer.active || customer.accountStatus === 'disabled')) {
      return NextResponse.json(
        { ok: false, code: 'FORBIDDEN', error: 'Your LandWatch account is currently disabled.' },
        { status: 403 },
      );
    }

    // 3. Provision restricted default LandWatch role (`landwatch_user`, never ADMIN/OWNER)
    if (!customer) {
      customer = {
        userId: `usr_${crypto.randomUUID().slice(0, 12)}`,
        tenantId: `ten_${crypto.randomUUID().slice(0, 12)}`,
        firebaseUid: decoded.uid,
        email: decoded.email,
        displayName: decoded.displayName,
        photoURL: decoded.photoURL,
        emailVerified: decoded.emailVerified,
        authProvider,
        role: 'landwatch_user',
        accountStatus: decoded.emailVerified ? 'active' : 'pending_verification',
        subscriptionTier: 'basic',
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
    } else {
      customer = {
        ...customer,
        firebaseUid: decoded.uid,
        photoURL: decoded.photoURL ?? customer.photoURL ?? null,
        emailVerified: decoded.emailVerified || Boolean(customer.emailVerified),
        authProvider,
        accountStatus:
          !customer.active || customer.accountStatus === 'disabled'
            ? 'disabled'
            : decoded.emailVerified || customer.emailVerified
              ? 'active'
              : 'pending_verification',
        lastLoginAt: now,
        updatedAt: now,
      };
    }

    const saved = await upsertCustomer(customer);
    await recordLandWatchAudit({
      actorId: saved.userId,
      actorRole: saved.role,
      tenantId: saved.tenantId,
      action: 'CUSTOMER_FIREBASE_LOGIN',
      resourceType: 'customer',
      resourceId: saved.userId,
      statusCode: 200,
    });

    const storage = await getLandWatchStorageStatus();
    let sessionToken: string | null = null;
    try {
      sessionToken = createLandWatchSessionToken(saved);
    } catch {
      sessionToken = null;
    }

    const response = NextResponse.json({
      ok: true,
      customer: sanitizeCustomerProfile(saved),
      token: sessionToken ?? idToken,
      authMode: 'firebase',
      storage,
    });
    if (sessionToken) {
      response.headers.set('Set-Cookie', buildSessionCookieHeader(sessionToken));
    }
    return response;
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Firebase session verification failed.' },
      { status: 500 },
    );
  }
}
