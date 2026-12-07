/**
 * ORBINEX LandWatch — Customer Authentication, Password Hashing & Tenant Isolation
 *
 * Uses scrypt salted password hashing + HMAC-SHA256 bearer/cookie tokens.
 * Client-supplied headers (x-user-id / x-tenant-id / x-orbinex-role) are NEVER trusted.
 */

import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { GEE_SESSION_COOKIE_NAME, MIN_AUTH_SECRET_LENGTH } from '@/lib/gee/auth';
import { getClientIp, isRateLimited } from '@/lib/ssrf-guard';
import { getFirebaseAdminConfigStatus, verifyFirebaseLandWatchToken } from './firebase-admin';
import { findCustomerByFirebaseUid, findCustomerById } from './store';
import { type LandWatchCustomer, type PublicCustomerProfile } from './types';

export interface AuthenticatedLandWatchActor {
  userId: string;
  tenantId: string;
  firebaseUid?: string | null;
  email: string;
  role: 'landwatch_user' | 'viewer' | 'analyst' | 'admin';
  subscriptionTier: 'basic' | 'plus';
  expiresAt: number;
}

export type LandWatchAuthResult =
  | { ok: true; actor: AuthenticatedLandWatchActor }
  | { ok: false; status: 401 | 403; code: 'AUTH_NOT_CONFIGURED' | 'UNAUTHORIZED' | 'FORBIDDEN'; error: string };

interface LandWatchTokenPayload {
  sub: string;
  tenantId: string;
  firebaseUid?: string | null;
  email: string;
  role: 'landwatch_user' | 'viewer' | 'analyst' | 'admin';
  tier: 'basic' | 'plus';
  iat: number;
  exp: number;
}

const globalAuthRef = globalThis as unknown as { orbinexDevEphemeralSecret?: string };

function resolveSigningSecret(): string | null {
  const configured = process.env.ORBINEX_AUTH_SECRET?.trim() || '';
  if (configured.length >= MIN_AUTH_SECRET_LENGTH) return configured;

  // Fail closed in test and production unless ORBINEX_AUTH_SECRET is explicitly configured.
  // In local `next dev` (`NODE_ENV === 'development'`), mint a process-random ephemeral secret so the
  // interactive LandWatch UI can register/sign in locally without storing weak hardcoded literals.
  if (process.env.NODE_ENV === 'development') {
    if (!globalAuthRef.orbinexDevEphemeralSecret) {
      globalAuthRef.orbinexDevEphemeralSecret = crypto.randomBytes(32).toString('hex');
    }
    return globalAuthRef.orbinexDevEphemeralSecret;
  }
  return null;
}

function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(`orbinex-landwatch-auth-v1:${secret}`).digest();
}

export function hashPasswordScrypt(password: string, existingSalt?: string): { salt: string; hash: string } {
  const salt = existingSalt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash: derived };
}

export function verifyPasswordScrypt(password: string, salt?: string, expectedHash?: string): boolean {
  if (!salt || !expectedHash) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHash, 'hex');
  if (derived.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(derived, expectedBuf);
}

export function sanitizeCustomerProfile(customer: LandWatchCustomer): PublicCustomerProfile {
  const { passwordHash: _ph, passwordSalt: _ps, ...publicProfile } = customer;
  return publicProfile;
}

export function createLandWatchSessionToken(customer: LandWatchCustomer, ttlSeconds = 7200): string {
  const secret = resolveSigningSecret();
  if (!secret) {
    throw new Error('ORBINEX_AUTH_SECRET (min 16 chars) is required to issue session tokens.');
  }
  const now = Date.now();
  const payload: LandWatchTokenPayload = {
    sub: customer.userId,
    tenantId: customer.tenantId,
    firebaseUid: customer.firebaseUid ?? null,
    email: customer.email,
    role: customer.role,
    tier: customer.subscriptionTier,
    iat: now,
    exp: now + Math.max(60, Math.min(86_400, ttlSeconds)) * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto.createHmac('sha256', deriveKey(secret)).update(encoded).digest('base64url');
  return `lw1.${encoded}.${sig}`;
}

export function verifyLandWatchSessionToken(token: string): AuthenticatedLandWatchActor | null {
  const secret = resolveSigningSecret();
  if (!secret || typeof token !== 'string') return null;

  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'lw1') return null;
  const [, encoded, providedSig] = parts;
  if (!encoded || !providedSig) return null;

  const expectedSig = crypto.createHmac('sha256', deriveKey(secret)).update(encoded).digest('base64url');
  const a = Buffer.from(providedSig, 'utf-8');
  const b = Buffer.from(expectedSig, 'utf-8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as Partial<LandWatchTokenPayload>;
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.tenantId !== 'string' ||
      typeof payload.email !== 'string' ||
      typeof payload.exp !== 'number' ||
      payload.exp <= Date.now()
    ) {
      return null;
    }
    const role =
      payload.role === 'admin' || payload.role === 'analyst' || payload.role === 'landwatch_user'
        ? payload.role
        : 'viewer';
    return {
      userId: payload.sub,
      tenantId: payload.tenantId,
      firebaseUid: typeof payload.firebaseUid === 'string' ? payload.firebaseUid : null,
      email: payload.email,
      role,
      subscriptionTier: payload.tier === 'plus' ? 'plus' : 'basic',
      expiresAt: payload.exp,
    };
  } catch {
    return null;
  }
}

function extractToken(request: Request): string | null {
  const auth = request.headers.get('authorization') || '';
  const m = /^bearer\s+(.+)$/i.exec(auth.trim());
  if (m?.[1]) return m[1].trim();

  const cookie = request.headers.get('cookie') || '';
  for (const part of cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name === GEE_SESSION_COOKIE_NAME) {
      const val = part.slice(idx + 1).trim();
      if (val) {
        try {
          return decodeURIComponent(val);
        } catch {
          return val;
        }
      }
    }
  }
  return null;
}

export async function authenticateLandWatchRequest(request: Request): Promise<LandWatchAuthResult> {
  const token = extractToken(request);
  const firebaseAdminStatus = getFirebaseAdminConfigStatus();

  if (!resolveSigningSecret() && !firebaseAdminStatus.configured) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_NOT_CONFIGURED',
      error: 'Authentication is disabled because neither ORBINEX_AUTH_SECRET nor Firebase Admin is configured.',
    };
  }
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Authentication required. Sign in to LandWatch or send a valid Bearer token.',
    };
  }

  // 1. Direct Firebase ID Token Bearer authentication (server-verified via Firebase Admin SDK)
  if (!token.startsWith('lw1.')) {
    if (!firebaseAdminStatus.configured) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        error: 'Invalid LandWatch session token; Firebase Admin is not configured to accept Firebase ID tokens.',
      };
    }
    const decoded = await verifyFirebaseLandWatchToken(token);
    if (!decoded) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        error: 'Invalid or expired Firebase ID token.',
      };
    }
    const record = await findCustomerByFirebaseUid(decoded.uid);
    if (!record) {
      return {
        ok: false,
        status: 401,
        code: 'UNAUTHORIZED',
        error: 'No LandWatch profile linked to this Firebase user. Initialize session via /api/customers/firebase-session first.',
      };
    }
    if (!record.active || record.accountStatus === 'disabled') {
      return {
        ok: false,
        status: 403,
        code: 'FORBIDDEN',
        error: 'Customer account is inactive or disabled.',
      };
    }
    return {
      ok: true,
      actor: {
        userId: record.userId,
        tenantId: record.tenantId,
        firebaseUid: record.firebaseUid ?? decoded.uid,
        email: record.email,
        role: record.role,
        subscriptionTier: record.subscriptionTier,
        expiresAt: Date.now() + 3_600_000,
      },
    };
  }

  // 2. HTTP-only server-signed session token (`lw1.*`) minted after Firebase or local login
  const verified = verifyLandWatchSessionToken(token);
  if (!verified) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Invalid or expired LandWatch session token.',
    };
  }

  const record = await findCustomerById(verified.userId);
  if (record && (!record.active || record.accountStatus === 'disabled')) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Customer account is inactive.',
    };
  }

  return { ok: true, actor: verified };
}

export function enforceLandWatchRateLimit(
  request: Request,
  bucket: string,
  limit: number,
  windowMs = 60_000,
): NextResponse | null {
  const ip = getClientIp(request);
  if (isRateLimited(`landwatch:${bucket}:${ip}`, limit, windowMs)) {
    return NextResponse.json(
      { ok: false, code: 'RATE_LIMITED', error: `Rate limit exceeded on ${bucket}. Please retry later.` },
      { status: 429 },
    );
  }
  return null;
}

export function checkTenantOwnership(actor: AuthenticatedLandWatchActor, resourceTenantId?: string | null): NextResponse | null {
  if (actor.role === 'admin') return null;
  if (!resourceTenantId || resourceTenantId !== actor.tenantId) {
    return NextResponse.json(
      {
        ok: false,
        code: 'FORBIDDEN',
        error: 'Tenant isolation violation blocked: you do not have permission to access this property.',
      },
      { status: 403 },
    );
  }
  return null;
}

export function buildSessionCookieHeader(token: string, maxAgeSec = 7200): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${GEE_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

export function buildClearSessionCookieHeader(): string {
  return `${GEE_SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}
