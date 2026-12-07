import { NextResponse } from 'next/server';
import {
  searchSatelliteScenesWithDiagnostics,
  PUBLIC_STAC_PROVIDERS,
} from '@/lib/satellite/stac-client';
import { type SatellitePlatform } from '@/lib/satellite/types';
import { satelliteRegistry } from '@/lib/satellite/providers';
import { pointToBbox } from '@/lib/satellite/security';
import { validateAndNormalizeAoi, buildLargeAoiSubdivision } from '@/lib/satellite/aoi';

export const maxDuration = 30;

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const lat = parseFloat(searchParams.get('lat') || '');
    const lng = parseFloat(searchParams.get('lng') || '');
    const radiusKm = parseFloat(searchParams.get('radius') || '15');
    const targetDate = searchParams.get('targetDate') || undefined;
    const startDate = searchParams.get('startDate') || undefined;
    const endDate = searchParams.get('endDate') || undefined;
    const windowDays = searchParams.has('windowDays') ? parseInt(searchParams.get('windowDays')!, 10) : 30;
    const platform = (searchParams.get('platform') as SatellitePlatform) || 'Sentinel-2';
    const maxCloudCover = searchParams.has('maxCloud') ? parseFloat(searchParams.get('maxCloud')!) : 25;
    const minCoveragePct = searchParams.has('minCoverage') ? parseFloat(searchParams.get('minCoverage')!) : 0;
    const limit = parseInt(searchParams.get('limit') || '25');
    const isMultiMode = searchParams.get('mode') === 'multi' || searchParams.get('multi') === 'true';

    const bboxParam = searchParams.get('bbox');
    const bbox: [number, number, number, number] | undefined = bboxParam
      ? (bboxParam.split(',').map(Number) as [number, number, number, number])
      : Number.isFinite(lat) && Number.isFinite(lng)
        ? pointToBbox(lat, lng, radiusKm)
        : undefined;

    if (!bbox && (!Number.isFinite(lat) || !Number.isFinite(lng))) {
      return NextResponse.json(
        { errorCode: 'INVALID_AOI', error: 'Valid lat/lng or bbox parameters are required' },
        { status: 400 }
      );
    }

    if (bbox) {
      const v = validateAndNormalizeAoi({ bbox });
      if (!v.valid) {
        return NextResponse.json(
          { errorCode: v.code || 'INVALID_AOI', error: v.errors.join(' ') },
          { status: 400 }
        );
      }
    }

    if (isMultiMode) {
      const multiResult = await satelliteRegistry.searchAll({
        lat,
        lng,
        bbox,
        radiusKm,
        targetDate,
        startDate,
        endDate,
        maxCloudCover,
        platform,
        limit,
      });

      return NextResponse.json({
        ...multiResult,
        scenes: multiResult.observations.map((obs) => ({
          id: obs.id,
          platform: obs.satellite,
          modality: obs.modality,
          collection: obs.productLevel,
          datetime: obs.acquisitionDate,
          cloudCover: obs.cloudCover,
          bbox: obs.bbox,
          thumbnailUrl: obs.thumbnailUrl,
          visualUrl: obs.visualUrl,
          metadata: {
            resolutionMeters: obs.gsdMeters,
            instrument: obs.sensor,
          },
        })),
      }, {
        headers: { 'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=86400' },
      });
    }

    const searchRes = await searchSatelliteScenesWithDiagnostics({
      lat,
      lng,
      bbox,
      radiusKm,
      targetDate,
      startDate,
      endDate,
      windowDays: Number.isFinite(windowDays) ? windowDays : 30,
      platform,
      maxCloudCover,
      minCoveragePct: Number.isFinite(minCoveragePct) ? minCoveragePct : 0,
      limit,
    });

    const providers = await satelliteRegistry.listProviders();
    const subdivision = bbox ? buildLargeAoiSubdivision(bbox, searchRes.scenes, []) : undefined;

    return NextResponse.json({
      success: searchRes.scenes.length > 0 || !searchRes.errorCode,
      query: { lat, lng, bbox, radiusKm, targetDate, windowDays, platform, maxCloudCover, minCoveragePct },
      count: searchRes.scenes.length,
      scenes: searchRes.scenes,
      errorCode: searchRes.errorCode,
      errorDetail: searchRes.errorDetail,
      retryable: searchRes.retryable,
      providersQueried: searchRes.providersQueried,
      searchWindowUsed: searchRes.searchWindowUsed,
      publicProviders: PUBLIC_STAC_PROVIDERS,
      aoiSubdivision: subdivision,
      providers,
      timestamp: new Date().toISOString(),
    }, {
      headers: { 'Cache-Control': 'public, s-maxage=1800, stale-while-revalidate=86400' },
    });
  } catch (error) {
    console.error('[ORBINEX] Satellite search error:', error);
    return NextResponse.json(
      { errorCode: 'PROVIDER_UNREACHABLE', error: 'Internal satellite search error', scenes: [] },
      { status: 500 }
    );
  }
}
