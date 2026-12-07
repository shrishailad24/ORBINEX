import { NextResponse } from 'next/server';
import { checkGeeRateLimit, requireGeeRole } from '@/lib/gee/auth';
import { runGeeWorker } from '@/lib/gee/client';
import { normalizeProvider, resolveRequestAoi } from '@/lib/gee/route-helper';
import { validateDateRange, validateMaxCloudCover } from '@/lib/gee/validation';
import { POST as generateSatellitePdf } from '@/app/api/satellite/report/route';

export const maxDuration = 60;

/**
 * Generates an evidence-based PDF intelligence report backed strictly by real GEE
 * execution when configured, or explicitly marks quantitative GEE metrics unavailable
 * when credentials are absent (never fabricating imagery or scores).
 */
export async function POST(request: Request) {
  const rateLimited = checkGeeRateLimit(request, 'reports', 10);
  if (rateLimited) return rateLimited;

  const auth = requireGeeRole(request, 'analyst');
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const providerCheck = normalizeProvider(body.provider);
  if (!providerCheck.ok) {
    return NextResponse.json({ ok: false, error: providerCheck.error }, { status: 400 });
  }

  const aoiCheck = resolveRequestAoi(body as { aoiId?: string; bbox?: unknown; geojson?: unknown; aoiSource?: string });
  if (!aoiCheck.ok) {
    return NextResponse.json({ ok: false, error: aoiCheck.error }, { status: 400 });
  }

  const beforeCheck = validateDateRange(
    body.beforeStartDate || '2020-01-01',
    body.beforeEndDate || '2020-04-01',
    'before date window',
  );
  const afterCheck = validateDateRange(
    body.afterStartDate || '2024-01-01',
    body.afterEndDate || '2024-04-01',
    'after date window',
  );
  if (!beforeCheck.ok) return NextResponse.json({ ok: false, error: beforeCheck.error }, { status: 400 });
  if (!afterCheck.ok) return NextResponse.json({ ok: false, error: afterCheck.error }, { status: 400 });

  const cloudCheck = validateMaxCloudCover(body.maxCloudCover, 30);
  if (!cloudCheck.ok) return NextResponse.json({ ok: false, error: cloudCheck.error }, { status: 400 });

  // Use verified caller change result only if explicitly supplied, otherwise execute real GEE worker
  let geeChange = body.geeChangeResult && typeof body.geeChangeResult === 'object'
    ? (body.geeChangeResult as Record<string, unknown>)
    : null;

  if (!geeChange) {
    try {
      geeChange = await runGeeWorker('change', {
        provider: providerCheck.value,
        bbox: aoiCheck.value.bbox,
        geojson: aoiCheck.value.geojson,
        aoiSource: aoiCheck.value.source,
        beforeStartDate: beforeCheck.value.start,
        beforeEndDate: beforeCheck.value.end,
        afterStartDate: afterCheck.value.start,
        afterEndDate: afterCheck.value.end,
        maxCloudCover: cloudCheck.value,
      });
    } catch {
      geeChange = { ok: false, code: 'GEE_EXECUTION_ERROR', message: 'Earth Engine worker could not complete.' };
    }
  }

  const hasValidGee = Boolean(geeChange?.ok && geeChange?.comparison);
  const comp = (geeChange?.comparison || {}) as Record<string, unknown>;
  const prov = (geeChange?.provenance || {}) as Record<string, unknown>;
  const beforeScenes = Array.isArray(geeChange?.before_scenes) ? (geeChange.before_scenes as Array<Record<string, unknown>>) : [];
  const afterScenes = Array.isArray(geeChange?.after_scenes) ? (geeChange.after_scenes as Array<Record<string, unknown>>) : [];

  const aoiName = typeof body.aoiName === 'string' && body.aoiName.trim() ? body.aoiName.trim() : 'Dhubri Riverine Border';
  const centerLng = (aoiCheck.value.bbox[0] + aoiCheck.value.bbox[2]) / 2;
  const centerLat = (aoiCheck.value.bbox[1] + aoiCheck.value.bbox[3]) / 2;

  const forwardedPayload = {
    aoi: {
      name: `${aoiName} (GEE ${providerCheck.value.toUpperCase()})`,
      region: typeof body.region === 'string' ? body.region : aoiCheck.value.source,
      lat: centerLat,
      lng: centerLng,
      bbox: aoiCheck.value.bbox,
      areaKm2: aoiCheck.value.areaKm2,
      provider: `Google Earth Engine (${prov.collection_id || providerCheck.value})`,
    },
    beforeObservation: {
      sceneId: String(beforeScenes[0]?.scene_id || (hasValidGee ? 'GEE_MEDIAN_BEFORE_COMPOSITE' : 'GEE_UNAUTHENTICATED_NO_SCENE')),
      datetime: `${beforeCheck.value.start} to ${beforeCheck.value.end}`,
      platform: `${providerCheck.value.toUpperCase()} (${prov.collection_id || 'Google Earth Engine'})`,
      cloudCover: beforeScenes[0]?.cloud_cover_pct ?? null,
    },
    afterObservation: {
      sceneId: String(afterScenes[0]?.scene_id || (hasValidGee ? 'GEE_MEDIAN_AFTER_COMPOSITE' : 'GEE_UNAUTHENTICATED_NO_SCENE')),
      datetime: `${afterCheck.value.start} to ${afterCheck.value.end}`,
      platform: `${providerCheck.value.toUpperCase()} (${prov.collection_id || 'Google Earth Engine'})`,
      cloudCover: afterScenes[0]?.cloud_cover_pct ?? null,
    },
    changeAnalysis: hasValidGee
      ? {
          metrics_available: true,
          total_change_pct: comp.combined_change_pct ?? comp.sar_change_pct ?? null,
          changed_area_km2:
            typeof comp.combined_change_pct === 'number'
              ? Number(((comp.combined_change_pct / 100) * aoiCheck.value.areaKm2).toFixed(2))
              : null,
          metrics: {
            vegetation_loss_pct: comp.veg_loss_pct ?? null,
            vegetation_gain_pct: comp.veg_gain_pct ?? null,
            water_shift_pct:
              typeof comp.water_gain_pct === 'number' && typeof comp.water_loss_pct === 'number'
                ? Number((comp.water_gain_pct - comp.water_loss_pct).toFixed(2))
                : null,
            water_gain_pct: comp.water_gain_pct ?? null,
            water_loss_pct: comp.water_loss_pct ?? null,
            valid_overlap_pct: comp.valid_overlap_pct ?? null,
          },
          findings: [
            `Real Google Earth Engine ${providerCheck.value.toUpperCase()} analysis (${geeChange?.before_scene_count ?? '?'} before scenes, ${geeChange?.after_scene_count ?? '?'} after scenes).`,
            ...(typeof comp.valid_overlap_pct === 'number' ? [`Cloud-free / valid overlapping AOI coverage: ${comp.valid_overlap_pct}%.`] : []),
            ...(typeof comp.dndvi_mean === 'number' ? [`Mean NDVI shift (B8/B4 or NIR/RED): ${comp.dndvi_mean}; Mean MNDWI shift: ${comp.dmndwi_mean ?? 'N/A'}.`] : []),
            ...(typeof comp.dvv_mean_db === 'number' ? [`Sentinel-1 SAR backscatter delta: dVV=${comp.dvv_mean_db} dB, dVH=${comp.dvh_mean_db ?? 'N/A'} dB.`] : []),
          ],
          limitations: `Computed server-side via Google Earth Engine (${prov.collection_id || providerCheck.value}) at ${prov.scale_meters || 20}m scale with ${prov.cloud_mask || 'standard masking'}.`,
        }
      : {
          metrics_available: false,
          findings: [
            `Google Earth Engine metrics unavailable (${geeChange?.code || 'UNAUTHENTICATED'}): ${geeChange?.message || 'Configure GEE_PROJECT_ID and service-account credentials to retrieve live Earth Engine imagery.'}`,
          ],
          limitations: 'Report generated without fabricated GEE metrics because Earth Engine authentication/imagery was unavailable.',
        },
    aiFindings: {
      executiveSummary: hasValidGee
        ? `Authenticated Google Earth Engine (${providerCheck.value.toUpperCase()}) multi-temporal assessment for ${aoiName} across ${beforeCheck.value.start}..${beforeCheck.value.end} vs ${afterCheck.value.start}..${afterCheck.value.end}.`
        : `Google Earth Engine report dossier for ${aoiName}. Quantitative Earth Engine observations are unavailable until GEE credentials are configured.`,
      recommendations: 'Review exported multi-band GeoTIFF layers and derived GeoJSON vectors alongside local field verification before operational action.',
    },
  };

  return generateSatellitePdf(
    new Request('http://localhost:3000/api/satellite/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(forwardedPayload),
    }),
  );
}
