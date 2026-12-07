import { NextResponse } from 'next/server';
import { checkMongoHealth } from '@/lib/db/mongo';

export const dynamic = 'force-dynamic';

/**
 * GET /api/database/health
 * Reports real MongoDB Atlas / MongoDB Server connectivity, configured database, and schema readiness.
 */
export async function GET() {
  const status = await checkMongoHealth();
  return NextResponse.json(status, { status: status.ok ? 200 : 503 });
}
