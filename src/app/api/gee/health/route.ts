import { NextResponse } from 'next/server';
import { runGeeWorker } from '@/lib/gee/client';
import { getDhubriPilotAoi } from '@/lib/gee/dhubri-pilot';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const health = await runGeeWorker('health', {}, 15_000);
    const pilotAoi = getDhubriPilotAoi();
    const statusCode = health.ok ? 200 : 200; // Health returns 200 JSON describing optional GEE readiness cleanly
    return NextResponse.json(
      {
        ...health,
        dhubri_pilot_aoi: {
          id: pilotAoi.id,
          name: pilotAoi.name,
          crs: pilotAoi.crs,
          source: pilotAoi.source,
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
