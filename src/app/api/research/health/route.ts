import { NextResponse } from 'next/server';
import { checkGeeRateLimit, GEE_AUTH_LIMITATION_NOTE, isServerAuthConfigured } from '@/lib/gee/auth';
import { LOCAL_STORAGE_LIMITATION_NOTE } from '@/lib/gee/storage';
import { runResearchWorker } from '@/lib/research/client';

export const dynamic = 'force-dynamic';

export async function GET(request?: Request) {
  if (request) {
    const rl = checkGeeRateLimit(request, 'research:health', 60);
    if (rl) return rl;
  }

  const workerHealth = await runResearchWorker('health', {}, 30_000);
  const status = workerHealth.ok ? 200 : 200; // Health endpoint exposes honest readiness without crashing app
  return NextResponse.json(
    {
      ...workerHealth,
      auth_configured: isServerAuthConfigured(),
      auth_note: GEE_AUTH_LIMITATION_NOTE,
      persistence_note: LOCAL_STORAGE_LIMITATION_NOTE,
    },
    { status },
  );
}
