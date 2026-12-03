import fs from 'fs/promises';
import path from 'path';
import { NextResponse } from 'next/server';
import { getGeeJob } from '@/lib/gee/jobs';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!/^gee-job-[a-z0-9-]+$/i.test(id)) {
    return NextResponse.json({ ok: false, error: 'Invalid GEE job identifier.' }, { status: 400 });
  }

  const job = await getGeeJob(id);
  if (!job) {
    return NextResponse.json({ ok: false, error: `GEE export job '${id}' not found.` }, { status: 404 });
  }

  const download = new URL(request.url).searchParams.get('download') === '1';
  if (download && (job.format === 'csv' || job.format === 'geojson')) {
    const ext = job.format === 'csv' ? 'csv' : 'geojson';
    const filePath = path.join(process.cwd(), '.cache', 'orbinex-data', `${id}.${ext}`);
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
