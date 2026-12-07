import { NextResponse } from 'next/server';
import { buildHistoricalComparison, STRATEGIC_PRESETS } from '@/lib/satellite/historical-providers';
import { validateAndNormalizeAoi } from '@/lib/satellite/aoi';

export const maxDuration = 30;

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const lat = parseFloat(searchParams.get('lat') || '');
    const lng = parseFloat(searchParams.get('lng') || '');
    const beforeDate = searchParams.get('before') || '2020-01-15';
    const afterDate = searchParams.get('after') || '2024-01-15';
    const platform = (searchParams.get('platform') || 'Sentinel-2') as Parameters<typeof buildHistoricalComparison>[4];
    const radiusKm = parseFloat(searchParams.get('radiusKm') || '10');
    const windowDays = searchParams.has('windowDays') ? parseInt(searchParams.get('windowDays')!, 10) : 30;
    const maxCloudCover = searchParams.has('maxCloud') ? parseFloat(searchParams.get('maxCloud')!) : 35;
    const minCoveragePct = searchParams.has('minCoverage') ? parseFloat(searchParams.get('minCoverage')!) : 0;
    const bboxParam = searchParams.get('bbox');
    const bbox = bboxParam ? (bboxParam.split(',').map(Number) as [number, number, number, number]) : undefined;

    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
      return NextResponse.json({
        errorCode: 'INVALID_AOI',
        error: 'Valid lat and lng required',
        presets: STRATEGIC_PRESETS,
      }, { status: 400 });
    }

    if (bbox) {
      const aoiCheck = validateAndNormalizeAoi({ bbox });
      if (!aoiCheck.valid) {
        return NextResponse.json({
          errorCode: aoiCheck.code || 'INVALID_AOI',
          error: aoiCheck.errors.join(' '),
          presets: STRATEGIC_PRESETS,
        }, { status: 400 });
      }
    }

    const comparison = await buildHistoricalComparison(lat, lng, beforeDate, afterDate, platform, radiusKm, bbox, {
      windowDays: Number.isFinite(windowDays) ? windowDays : 30,
      maxCloudCover: Number.isFinite(maxCloudCover) ? maxCloudCover : 35,
      minCoveragePct: Number.isFinite(minCoveragePct) ? minCoveragePct : 0,
    });

    return NextResponse.json({
      success: true,
      comparison,
      presets: STRATEGIC_PRESETS,
      timestamp: new Date().toISOString(),
    }, {
      headers: { 'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=86400' },
    });
  } catch (error) {
    console.error('[ORBINEX] Satellite comparison error:', error);
    return NextResponse.json(
      { errorCode: 'PROVIDER_UNREACHABLE', error: 'Failed to build historical comparison', presets: STRATEGIC_PRESETS },
      { status: 500 }
    );
  }
}
