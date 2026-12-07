import { NextResponse } from 'next/server';
import {
  authenticateGeeRequest,
  canAccessOwnedResource,
  checkGeeRateLimit,
  requireGeeRole,
  type GeeAuthenticatedActor,
} from '@/lib/gee/auth';
import type { OrbinexRole } from '@/lib/geointel/operations';

export const ID_PATTERN = /^[a-zA-Z0-9_-]{3,80}$/;

export function authFailResponse(auth: { status: 401 | 403; code: string; error: string }): NextResponse {
  return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
}

export function enforceResearchAuth(
  request: Request,
  bucket: string,
  limit: number,
  requiredRole: OrbinexRole = 'viewer',
): { ok: true; actor: GeeAuthenticatedActor } | { ok: false; response: NextResponse } {
  const rl = checkGeeRateLimit(request, `research:${bucket}`, limit);
  if (rl) return { ok: false, response: rl };

  const auth = requiredRole === 'viewer' ? authenticateGeeRequest(request) : requireGeeRole(request, requiredRole);
  if (!auth.ok) {
    return { ok: false, response: authFailResponse(auth) };
  }
  return { ok: true, actor: auth.actor };
}

export function checkOwnerOrForbidden(actor: GeeAuthenticatedActor, ownerId?: string | null): NextResponse | null {
  if (!canAccessOwnedResource(actor, ownerId)) {
    return NextResponse.json(
      { ok: false, code: 'FORBIDDEN', error: 'Forbidden: you do not own this research resource.' },
      { status: 403 },
    );
  }
  return null;
}
