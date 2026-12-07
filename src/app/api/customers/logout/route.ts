import { NextResponse } from 'next/server';
import { buildClearSessionCookieHeader } from '@/lib/landwatch/auth';

export const dynamic = 'force-dynamic';

export async function POST() {
  const response = NextResponse.json({ ok: true, signedOut: true });
  response.headers.set('Set-Cookie', buildClearSessionCookieHeader());
  return response;
}
