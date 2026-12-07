import { NextResponse } from 'next/server';
import { checkGeeRateLimit, GEE_AUTH_LIMITATION_NOTE, isServerAuthConfigured } from '@/lib/gee/auth';
import { runGeeWorker } from '@/lib/gee/client';
import { getDhubriPilotAoi } from '@/lib/gee/dhubri-pilot';
import { LOCAL_STORAGE_LIMITATION_NOTE } from '@/lib/gee/storage';

export const dynamic = 'force-dynamic';

export async function GET(request?: Request) {
  if (request) {
    const rateLimited = checkGeeRateLimit(request, 'health', 60);
    if (rateLimited) return rateLimited;
  }

  try {
    const health = await runGeeWorker('health', {}, 30_000);
    const pilotAoi = getDhubriPilotAoi();
    const statusCode = health.ok ? 200 : 200; // Health returns 200 JSON describing optional GEE readiness cleanly
    return NextResponse.json(
      {
        ...health,
        auth_configured: isServerAuthConfigured(),
        auth_note: GEE_AUTH_LIMITATION_NOTE,
        persistence_note: LOCAL_STORAGE_LIMITATION_NOTE,
        dhubri_pilot_aoi: {
          id: pilotAoi.id,
          name: pilotAoi.name,
          crs: pilotAoi.crs,
          source: pilotAoi.source,
          verified: pilotAoi.verified,
          isApproximate: pilotAoi.isApproximate,
          boundaryNote: pilotAoi.boundaryNote,
          bbox: pilotAoi.bbox,
          areaKm2: pilotAoi.areaKm2,
        },
      },
      { status: statusCode },
    );
  } catch (err: unknown) {
    console.error('[ORBINEX][GEE:health] Probe error:', err instanceof Error ? err.message : err);
    return NextResponse.json(
      {
        ok: false,
        configured: false,
        code: 'GEE_HEALTH_PROBE_ERROR',
        message: 'Failed to inspect local Earth Engine runtime.',
      },
      { status: 500 },
    );
  }
}
