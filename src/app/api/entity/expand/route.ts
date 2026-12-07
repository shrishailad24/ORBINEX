import { NextResponse } from 'next/server';
import { isRateLimited, getClientIp } from '@/lib/ssrf-guard';
import { resolveEntityFallback, type EntityType } from '@/lib/intel-fallback';

export const dynamic = 'force-dynamic';

/**
 * Intelligence entity resolver with optional external `INTEL_URL` sidecar proxy
 * and built-in single-service fallback (`resolveEntityFallback`) when `INTEL_URL`
 * is unset (e.g. unified Render Web Service deployment).
 */
const EXPLICIT_INTEL_URL = process.env.INTEL_URL?.trim() || '';

const ALLOWED_TYPES = new Set<EntityType>(['aircraft', 'vessel', 'company', 'person', 'ip', 'country']);

export async function GET(req: Request) {
  const clientIp = getClientIp(req);
  if (isRateLimited(clientIp, 30, 60_000)) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }

  const { searchParams } = new URL(req.url);
  const type = (searchParams.get('type') || '').toLowerCase().trim() as EntityType;
  const id = (searchParams.get('id') || '').trim();

  if (!type || !ALLOWED_TYPES.has(type)) {
    return NextResponse.json(
      { error: `Invalid type. Allowed: ${[...ALLOWED_TYPES].join(', ')}` },
      { status: 400 },
    );
  }
  if (!id || id.length < 2 || id.length > 200) {
    return NextResponse.json({ error: 'Invalid id (2-200 chars)' }, { status: 400 });
  }

  const extraProps = {
    registration: searchParams.get('registration') || undefined,
    model: searchParams.get('model') || undefined,
    icao24: searchParams.get('icao24') || undefined,
  };

  // Use external intel sidecar only when explicitly configured via INTEL_URL
  // (or optional localhost:4000 listener in development), otherwise serve in-process fallback.
  const targetIntelUrl =
    EXPLICIT_INTEL_URL ||
    (process.env.NODE_ENV !== 'production' ? 'http://localhost:4000' : '');

  if (targetIntelUrl) {
    try {
      const params = new URLSearchParams({ type, id });
      for (const [key, val] of Object.entries(extraProps)) {
        if (val) params.set(key, val);
      }
      const timeoutMs = EXPLICIT_INTEL_URL ? 15000 : 1200;
      const res = await fetch(`${targetIntelUrl}/resolve?${params}`, {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'X-Forwarded-For': clientIp },
      });

      if (res.ok) {
        const data = await res.json();
        return NextResponse.json(data, {
          headers: {
            'Cache-Control': data.degraded ? 'no-store' : 'public, s-maxage=3600, stale-while-revalidate=7200',
          },
        });
      }
      if (EXPLICIT_INTEL_URL) {
        const body = await res.json().catch(() => ({}));
        return NextResponse.json(
          { error: body.error || `Intel layer returned ${res.status}`, nodes: [], links: [] },
          { status: res.status },
        );
      }
    } catch (e) {
      if (EXPLICIT_INTEL_URL) {
        console.warn('[ORBINEX] External INTEL_URL unavailable, falling back to in-process resolver:', e instanceof Error ? e.message : e);
      }
    }
  }

  const fallbackResult = await resolveEntityFallback(type, id, extraProps);
  return NextResponse.json(fallbackResult, {
    headers: {
      'Cache-Control': fallbackResult.degraded ? 'no-store' : 'public, s-maxage=3600, stale-while-revalidate=7200',
    },
  });
}
