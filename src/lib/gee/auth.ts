import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { isAuthorizedRole, type OrbinexRole } from '@/lib/geointel/operations';
import { getClientIp, isRateLimited } from '@/lib/ssrf-guard';

export const GEE_SESSION_COOKIE_NAME = 'orbinex_session';
export const MIN_AUTH_SECRET_LENGTH = 16;

export const GEE_AUTH_LIMITATION_NOTE =
  'ORBINEX does not ship an interactive user login/IdP system yet. Protected GEE endpoints fail closed and require server-signed HMAC-SHA256 bearer/cookie session tokens verified against ORBINEX_AUTH_SECRET.';

export interface GeeAuthenticatedActor {
  userId: string;
  role: OrbinexRole;
  expiresAt: number;
}

export type GeeAuthResult =
  | { ok: true; actor: GeeAuthenticatedActor }
  | { ok: false; status: 401 | 403; code: 'AUTH_NOT_CONFIGURED' | 'UNAUTHORIZED' | 'FORBIDDEN'; error: string };

interface TokenPayload {
  sub: string;
  role: OrbinexRole;
  iat: number;
  exp: number;
}

const VALID_ROLES = new Set<OrbinexRole>(['viewer', 'analyst', 'admin']);
const VALID_SUB_RE = /^[a-zA-Z0-9._:@-]{1,128}$/;

function getAuthSecret(): string | null {
  const raw = process.env.ORBINEX_AUTH_SECRET?.trim() || '';
  return raw.length >= MIN_AUTH_SECRET_LENGTH ? raw : null;
}

export function isServerAuthConfigured(): boolean {
  return getAuthSecret() !== null;
}

function deriveSigningKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(`orbinex-gee-auth-v1:${secret}`).digest();
}

/**
 * Mints a server-signed HMAC-SHA256 session token for verified callers or tests.
 * Fails closed if ORBINEX_AUTH_SECRET is missing or shorter than 16 characters.
 */
export function createSignedAuthToken(params: {
  userId: string;
  role: OrbinexRole;
  ttlSeconds?: number;
}): string {
  const secret = getAuthSecret();
  if (!secret) {
    throw new Error('ORBINEX_AUTH_SECRET (min 16 chars) is required to mint auth tokens.');
  }
  const cleanSub = params.userId.trim();
  if (!VALID_SUB_RE.test(cleanSub)) {
    throw new Error('Invalid userId for auth token.');
  }
  if (!VALID_ROLES.has(params.role)) {
    throw new Error('Invalid role for auth token.');
  }
  const ttlMs = Math.max(60, Math.min(86_400, Number(params.ttlSeconds) || 3600)) * 1000;
  const now = Date.now();
  const payload: TokenPayload = {
    sub: cleanSub,
    role: params.role,
    iat: now,
    exp: now + ttlMs,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', deriveSigningKey(secret))
    .update(encodedPayload)
    .digest('base64url');
  return `v1.${encodedPayload}.${sig}`;
}

/**
 * Verifies a server-signed HMAC-SHA256 token in constant time.
 */
export function verifySignedAuthToken(token: string): GeeAuthenticatedActor | null {
  const secret = getAuthSecret();
  if (!secret || typeof token !== 'string') return null;

  const parts = token.trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') return null;
  const [, encodedPayload, providedSig] = parts;
  if (!encodedPayload || !providedSig) return null;

  const expectedSig = crypto
    .createHmac('sha256', deriveSigningKey(secret))
    .update(encodedPayload)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf-8');
  const expectedBuf = Buffer.from(expectedSig, 'utf-8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf-8')) as Partial<TokenPayload>;
    if (
      typeof decoded.sub !== 'string' ||
      !VALID_SUB_RE.test(decoded.sub) ||
      typeof decoded.role !== 'string' ||
      !VALID_ROLES.has(decoded.role as OrbinexRole) ||
      typeof decoded.exp !== 'number' ||
      !Number.isFinite(decoded.exp) ||
      decoded.exp <= Date.now()
    ) {
      return null;
    }
    return {
      userId: decoded.sub,
      role: decoded.role as OrbinexRole,
      expiresAt: decoded.exp,
    };
  } catch {
    return null;
  }
}

function extractTokenFromRequest(request: Request): string | null {
  const authHeader = request.headers.get('authorization') || '';
  const bearerMatch = /^bearer\s+(.+)$/i.exec(authHeader.trim());
  if (bearerMatch?.[1]) {
    return bearerMatch[1].trim();
  }

  const cookieHeader = request.headers.get('cookie') || '';
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name === GEE_SESSION_COOKIE_NAME) {
      const value = part.slice(eqIdx + 1).trim();
      if (value) {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      }
    }
  }
  return null;
}

/**
 * Authenticates a caller strictly from verified server-signed bearer/cookie tokens.
 * Client-supplied headers such as `x-orbinex-role` or `x-user-id` are NEVER trusted.
 */
export function authenticateGeeRequest(request: Request): GeeAuthResult {
  if (!isServerAuthConfigured()) {
    return {
      ok: false,
      status: 401,
      code: 'AUTH_NOT_CONFIGURED',
      error: 'Authentication required. Server authentication (ORBINEX_AUTH_SECRET) is not configured, so protected GEE endpoints remain locked.',
    };
  }

  const token = extractTokenFromRequest(request);
  if (!token) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Authentication required. Provide a valid server-signed Bearer token or session cookie.',
    };
  }

  const actor = verifySignedAuthToken(token);
  if (!actor) {
    return {
      ok: false,
      status: 401,
      code: 'UNAUTHORIZED',
      error: 'Invalid or expired authentication token.',
    };
  }

  return { ok: true, actor };
}

/**
 * Enforces both authentication and RBAC minimum role (`viewer` < `analyst` < `admin`).
 */
export function requireGeeRole(request: Request, requiredRole: OrbinexRole): GeeAuthResult {
  const auth = authenticateGeeRequest(request);
  if (!auth.ok) return auth;

  if (!isAuthorizedRole(auth.actor.role, requiredRole)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: `Forbidden: '${requiredRole}' role required; authenticated role is '${auth.actor.role}'.`,
    };
  }

  return auth;
}

/**
 * Enforces per-resource ownership checks. Fails closed if `ownerId` is absent
 * unless the authenticated actor is an `admin`.
 */
export function canAccessOwnedResource(actor: GeeAuthenticatedActor, ownerId?: string | null): boolean {
  if (actor.role === 'admin') return true;
  return typeof ownerId === 'string' && ownerId.length > 0 && ownerId === actor.userId;
}

/**
 * Enforces ORBINEX's sliding-window rate limiter on GEE endpoints.
 */
export function checkGeeRateLimit(
  request: Request,
  bucket: string,
  limit: number,
  windowMs = 60_000,
  actorUserId?: string,
): NextResponse | null {
  const clientIp = getClientIp(request);
  const key = actorUserId ? `gee:${bucket}:${actorUserId}:${clientIp}` : `gee:${bucket}:${clientIp}`;
  if (isRateLimited(key, limit, windowMs)) {
    return NextResponse.json(
      { ok: false, code: 'RATE_LIMITED', error: `Rate limit exceeded for ${bucket}. Please retry later.` },
      { status: 429 },
    );
  }
  return null;
}
