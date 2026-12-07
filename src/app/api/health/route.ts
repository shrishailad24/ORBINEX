import { NextResponse } from 'next/server';
import { evaluateHealthStatus } from '@/lib/health-check';

export const dynamic = 'force-dynamic';

/**
 * ORBINEX — Real Dependency Health & Readiness Probe
 * Verifies Python runtime, required scientific packages, geospatial workers, and cache writability.
 */
export async function GET(req?: Request) {
  const fresh = req ? new URL(req.url).searchParams.get('fresh') === '1' : false;
  const result = await evaluateHealthStatus({ bypassCache: fresh });
  return NextResponse.json(result.body, { status: result.httpStatus });
}
