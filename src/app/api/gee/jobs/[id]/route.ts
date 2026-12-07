import fs from 'fs/promises';
import path from 'path';
import { NextResponse } from 'next/server';
import { authenticateGeeRequest, canAccessOwnedResource, checkGeeRateLimit } from '@/lib/gee/auth';
import { getGeeJob } from '@/lib/gee/jobs';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const rateLimited = checkGeeRateLimit(request, 'jobs', 30);
  if (rateLimited) return rateLimited;

  const auth = authenticateGeeRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { id } = await context.params;
  if (!/^gee-job-[a-z0-9-]+$/i.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid GEE job identifier.' }, { status: 400 });
  }

  const job = await getGeeJob(id);
  if (!job) {
    return NextResponse.json({ ok: false, error: `GEE export job '${id}' not found.` }, { status: 404 });
  }

  if (!canAccessOwnedResource(auth.actor, job.ownerId)) {
    return NextResponse.json(
      { ok: false, code: 'FORBIDDEN', error: 'Forbidden: you do not own this export job.' },
      { status: 403 },
    );
  }

  const download = new URL(request.url).searchParams.get('download') === '1';
  if (download && (job.format === 'csv' || job.format === 'geojson')) {
    const ext = job.format === 'csv' ? 'csv' : 'geojson';
    const dataDir = path.resolve(process.cwd(), '.cache', 'orbinex-data');
    const filePath = path.resolve(dataDir, `${id}.${ext}`);
    if (!filePath.startsWith(dataDir + path.sep)) {
      return NextResponse.json({ ok: false, error: 'Invalid export path.' }, { status: 400 });
    }
    try {
      const data = await fs.readFile(filePath, 'utf-8');
      return new Response(data, {
        status: 200,
        headers: {
          'Content-Type': ext === 'csv' ? 'text/csv; charset=utf-8' : 'application/geo+json',
          'Content-Disposition': `attachment; filename="${id}.${ext}"`,
        },
      });
    } catch {
      return NextResponse.json({ ok: false, error: 'Export artifact file missing from cache.' }, { status: 404 });
    }
  }

  return NextResponse.json({ ok: true, job });
}
