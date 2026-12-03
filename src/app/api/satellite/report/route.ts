import { NextResponse } from 'next/server';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs/promises';
import os from 'os';
import crypto from 'crypto';
import { getPythonBinary, resolveSatelliteInputToPath } from '@/lib/satellite/image-processor';
import { calculateGeodesicArea } from '@/lib/satellite/providers/small-area-evaluator';

export const maxDuration = 60;

function finiteNumberOrNull(val: unknown): number | null {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

interface ReportChangeAnalysis {
  [key: string]: unknown;
  metrics?: Record<string, unknown>;
  findings?: string[];
  heatmapBase64?: string;
  heatmapUrl?: string;
  heatmap_image_path?: string;
  heatmap_path?: string;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function resolveImageSafely(inputUrl: string | null): Promise<string | null> {
  if (!inputUrl || typeof inputUrl !== 'string') return null;
  try {
    return await resolveSatelliteInputToPath(inputUrl);
  } catch (err: unknown) {
    console.warn('[ORBINEX][report] Image cache resolution fallback:', errorMessage(err));
    return inputUrl;
  }
}

async function runServerChangeAnalysis(params: {
  beforePathOrUrl: string;
  afterPathOrUrl: string;
  areaKm2: number;
  beforeDate?: string | null;
  afterDate?: string | null;
  tempDir: string;
  reportId: string;
}): Promise<{ analysis: ReportChangeAnalysis; heatmapPath: string | null }> {
  const scriptPath = path.join(process.cwd(), 'src', 'lib', 'satellite', 'analyzer.py');
  const outJson = path.join(params.tempDir, `analysis_${params.reportId}.json`);
  const outHeatmap = path.join(params.tempDir, `heatmap_${params.reportId}.png`);

  const pyArgs = [
    scriptPath,
    '--before', params.beforePathOrUrl,
    '--after', params.afterPathOrUrl,
    '--output-json', outJson,
    '--output-heatmap', outHeatmap,
    '--area-km2', String(params.areaKm2),
  ];
  if (params.beforeDate) pyArgs.push('--before-date', params.beforeDate);
  if (params.afterDate) pyArgs.push('--after-date', params.afterDate);

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(getPythonBinary(), pyArgs);
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Analyzer exited with code ${code}: ${stderr}`));
    });
    proc.on('error', reject);
  });

  const raw = await fs.readFile(outJson, 'utf-8');
  const analysis = JSON.parse(raw);
  let heatmapPath: string | null = outHeatmap;
  try {
    const st = await fs.stat(outHeatmap);
    if (st.size < 100) heatmapPath = null;
  } catch {
    heatmapPath = null;
  }
  return { analysis, heatmapPath };
}

export async function POST(request: Request) {
  let configPath = '';
  let outputPdfPath = '';
  let generatedHeatmapPath: string | null = null;
  let generatedAnalysisJsonPath: string | null = null;

  try {
    const body = await request.json();
    const {
      aoi = {},
      beforeObservation = {},
      afterObservation = {},
      changeAnalysis = {},
      aiFindings = {},
    } = body;

    const reportId = crypto.randomUUID();
    const tempDir = path.join(os.tmpdir(), 'orbinex_reports');
    await fs.mkdir(tempDir, { recursive: true });

    configPath = path.join(tempDir, `config_${reportId}.json`);
    outputPdfPath = path.join(tempDir, `report_${reportId}.pdf`);

    const aoiLat = Number(aoi.lat) || 0;
    const aoiLng = Number(aoi.lng) || 0;
    const rawBbox: [number, number, number, number] =
      Array.isArray(aoi.bbox) && aoi.bbox.length === 4
        ? [Number(aoi.bbox[0]), Number(aoi.bbox[1]), Number(aoi.bbox[2]), Number(aoi.bbox[3])]
        : [aoiLng - 0.05, aoiLat - 0.05, aoiLng + 0.05, aoiLat + 0.05];

    const computedAreaKm2 = Number(calculateGeodesicArea(rawBbox).areaKm2.toFixed(2));
    const resolvedAreaKm2 = finiteNumberOrNull(aoi.areaKm2 ?? aoi.area_km2) ?? computedAreaKm2;

    const beforeInputUrl: string | null =
      beforeObservation.processedImageUrl ||
      beforeObservation.imageUrl ||
      beforeObservation.thumbnailUrl ||
      beforeObservation.thumbnail ||
      beforeObservation.image_path_or_url ||
      null;

    const afterInputUrl: string | null =
      afterObservation.processedImageUrl ||
      afterObservation.imageUrl ||
      afterObservation.thumbnailUrl ||
      afterObservation.thumbnail ||
      afterObservation.image_path_or_url ||
      null;

    const [resolvedBeforeImg, resolvedAfterImg] = await Promise.all([
      resolveImageSafely(beforeInputUrl),
      resolveImageSafely(afterInputUrl),
    ]);

    const beforeDt = beforeObservation.datetime || beforeObservation.date || null;
    const afterDt = afterObservation.datetime || afterObservation.date || null;
    const beforePlatform = beforeObservation.platform || 'Optical Satellite Sensor (Unspecified)';
    const afterPlatform = afterObservation.platform || 'Optical Satellite Sensor (Unspecified)';

    let effectiveAnalysis: ReportChangeAnalysis | null =
      changeAnalysis && Object.keys(changeAnalysis).length > 0 ? { ...changeAnalysis } : null;
    const hasCallerMetrics = Boolean(
      effectiveAnalysis?.metrics &&
      finiteNumberOrNull(effectiveAnalysis.total_change_pct ?? effectiveAnalysis.totalChangePct) !== null
    );

    if (!hasCallerMetrics && resolvedBeforeImg && resolvedAfterImg) {
      try {
        const autoRes = await runServerChangeAnalysis({
          beforePathOrUrl: resolvedBeforeImg,
          afterPathOrUrl: resolvedAfterImg,
          areaKm2: resolvedAreaKm2,
          beforeDate: beforeDt,
          afterDate: afterDt,
          tempDir,
          reportId,
        });
        effectiveAnalysis = autoRes.analysis;
        generatedHeatmapPath = autoRes.heatmapPath;
        generatedAnalysisJsonPath = path.join(tempDir, `analysis_${reportId}.json`);
      } catch (err: unknown) {
        console.warn('[ORBINEX][report] Server-side auto change analysis unavailable:', errorMessage(err));
      }
    }

    const totalChangePct = finiteNumberOrNull(effectiveAnalysis?.total_change_pct ?? effectiveAnalysis?.totalChangePct);
    const changedAreaKm2 = finiteNumberOrNull(effectiveAnalysis?.changed_area_km2 ?? effectiveAnalysis?.changedAreaKm2);
    const confidencePct = finiteNumberOrNull(effectiveAnalysis?.confidence_pct ?? effectiveAnalysis?.confidencePct);
    const validOverlapPct = finiteNumberOrNull(effectiveAnalysis?.valid_overlap_pct ?? effectiveAnalysis?.validOverlapPct);

    const rawMetrics = effectiveAnalysis?.metrics || {};
    const metricsAvailable = totalChangePct !== null && Object.keys(rawMetrics).length > 0 && effectiveAnalysis?.metrics_available !== false;

    const normalizedMetrics = metricsAvailable
      ? {
          vegetation_loss_pct: finiteNumberOrNull(rawMetrics.vegetation_loss_pct),
          vegetation_loss_km2: finiteNumberOrNull(rawMetrics.vegetation_loss_km2),
          vegetation_gain_pct: finiteNumberOrNull(rawMetrics.vegetation_gain_pct),
          vegetation_gain_km2: finiteNumberOrNull(rawMetrics.vegetation_gain_km2),
          water_shift_pct: finiteNumberOrNull(rawMetrics.water_shift_pct),
          water_shift_km2: finiteNumberOrNull(rawMetrics.water_shift_km2),
          water_gain_pct: finiteNumberOrNull(rawMetrics.water_gain_pct),
          water_gain_km2: finiteNumberOrNull(rawMetrics.water_gain_km2),
          water_loss_pct: finiteNumberOrNull(rawMetrics.water_loss_pct),
          water_loss_km2: finiteNumberOrNull(rawMetrics.water_loss_km2),
          builtup_disturbance_pct: finiteNumberOrNull(rawMetrics.builtup_disturbance_pct),
          builtup_disturbance_km2: finiteNumberOrNull(rawMetrics.builtup_disturbance_km2),
        }
      : null;

    const heatmapSource =
      effectiveAnalysis?.heatmapBase64 ||
      effectiveAnalysis?.heatmapUrl ||
      effectiveAnalysis?.heatmap_image_path ||
      effectiveAnalysis?.heatmap_path ||
      generatedHeatmapPath ||
      null;

    const findingsList: string[] = Array.isArray(effectiveAnalysis?.findings) && effectiveAnalysis.findings.length > 0
      ? effectiveAnalysis.findings
      : metricsAvailable
        ? ['Quantitative spectral proxy differencing executed on overlapping surface pixels; see metrics table below.']
        : ['Automated change metrics were not supplied or imagery could not be differenced on the server; visual/metadata records only.'];

    const usedPlatforms = Array.from(new Set([beforePlatform, afterPlatform].filter(Boolean)));
    const analysisExecuted = Boolean(metricsAvailable);

    const baseConfig = {
      aoi: {
        name: aoi.name || 'Custom AOI Monitoring Zone',
        region: aoi.region || aoi.focus || 'Earth Observation Grid',
        lat: aoiLat,
        lng: aoiLng,
        bbox: rawBbox,
        area_km2: resolvedAreaKm2,
        geodesic_bbox_area_km2: computedAreaKm2,
        provider: aoi.provider || 'European Space Agency (ESA) Copernicus Programme',
      },
      before_observation: {
        scene_id: beforeObservation.sceneId || beforeObservation.scene_id || 'UNSPECIFIED_BEFORE_SCENE',
        datetime: beforeDt || 'N/A',
        platform: beforePlatform,
        cloud_cover: finiteNumberOrNull(beforeObservation.cloudCover ?? beforeObservation.cloud_cover),
        image_path_or_url: resolvedBeforeImg || beforeInputUrl,
      },
      after_observation: {
        scene_id: afterObservation.sceneId || afterObservation.scene_id || 'UNSPECIFIED_AFTER_SCENE',
        datetime: afterDt || 'N/A',
        platform: afterPlatform,
        cloud_cover: finiteNumberOrNull(afterObservation.cloudCover ?? afterObservation.cloud_cover),
        image_path_or_url: resolvedAfterImg || afterInputUrl,
      },
      change_analysis: {
        metrics_available: metricsAvailable,
        valid_overlap_pct: validOverlapPct,
        temporal_gap_days: effectiveAnalysis?.temporal_gap_days ?? null,
        seasonal_offset_months: effectiveAnalysis?.seasonal_offset_months ?? null,
        total_change_pct: totalChangePct,
        changed_area_km2: changedAreaKm2,
        confidence_pct: confidencePct,
        quality_note:
          effectiveAnalysis?.quality_note ||
          'Heuristic coverage/phenology confidence indicator where provided; does not represent field-validated classification accuracy.',
        metrics: normalizedMetrics,
        pixel_accounting: effectiveAnalysis?.pixel_accounting || null,
        gross_vs_net: effectiveAnalysis?.gross_vs_net || null,
        methodology: effectiveAnalysis?.methodology || {
          mode: 'Visible RGB Multi-Temporal Proxy Analysis (Preview/Composite Raster)',
          nir_swir_bands_used: false,
          indices: {
            vegetation_proxy: 'Visible Green-Red Ratio (VGRR) = (G - R) / (G + R + 1e-4)',
            water_proxy: 'Visible Green-Blue Ratio (VGBR) = (G - B) / (G + B + 1e-4)',
            brightness_proxy: 'Mean Visible Brightness (Bri) = (R + G + B) / 3',
          },
        },
        heatmap_image_path: heatmapSource,
        summary: effectiveAnalysis?.summary || null,
        findings: findingsList,
        limitations:
          effectiveAnalysis?.limitations ||
          'Visible RGB spectral proxy ratios (VGRR/VGBR/Brightness) differ from NIR/SWIR indices; alluvial sediment, seasonal phenology, and solar geometry can overlap reflectance shifts.',
      },
      ai_findings: {
        executive_summary:
          aiFindings.executive_summary ||
          aiFindings.executiveSummary ||
          effectiveAnalysis?.summary ||
          (metricsAvailable
            ? `Multi-temporal visible-band comparison over ${aoi.name || 'the AOI'} (${resolvedAreaKm2.toFixed(2)} km²) identified spectral differences across ${totalChangePct}% (${changedAreaKm2 ?? 'N/A'} km²) of valid overlapping pixels.`
            : `Satellite observation dossier generated for ${aoi.name || 'the AOI'}. Quantitative change metrics were unavailable for this request.`),
        implications:
          aiFindings.implications ||
          aiFindings.strategicImplications ||
          (metricsAvailable
            ? 'Detected shifts reflect visible RGB reflectance changes (VGRR, VGBR, and brightness). Distinction between vegetation stress, seasonal moisture/alluvial change, and built-up disturbance requires multispectral NIR/SWIR bands or local verification.'
            : 'No quantitative interpretation inferred without executed pixel-differencing output.'),
        recommendations:
          aiFindings.recommendations ||
          'Review both observation scenes alongside full-band NIR/SWIR Level-2A GeoTIFFs or ground-truth records before operational enforcement actions.',
      },
      provenance: {
        report_id: reportId,
        generated_at_utc: new Date().toISOString(),
        platforms_used: usedPlatforms,
        analysis_executed: analysisExecuted,
        raster_engine: 'ORBINEX Python Engine (NumPy + Pillow; ReportLab PDF)',
        data_gateway: 'AWS Earth Search v1 STAC (Element84) / Sentinel-2 L2A Cloud-Optimized GeoTIFF previews',
        hashed_payload_scope: 'Canonical JSON of aoi, before_observation, after_observation, normalized change_analysis metrics & metadata (excluding temporary output paths)',
      },
    };

    const canonicalForHash = JSON.stringify({
      aoi: baseConfig.aoi,
      before_observation: baseConfig.before_observation,
      after_observation: baseConfig.after_observation,
      change_analysis: {
        ...baseConfig.change_analysis,
        heatmap_image_path: heatmapSource ? (typeof heatmapSource === 'string' && heatmapSource.startsWith('data:') ? `data_uri_sha256:${crypto.createHash('sha256').update(heatmapSource).digest('hex')}` : path.basename(String(heatmapSource))) : null,
      },
      provenance: baseConfig.provenance,
    });
    const configSha256 = crypto.createHash('sha256').update(canonicalForHash, 'utf-8').digest('hex');

    const config = {
      ...baseConfig,
      provenance: {
        ...baseConfig.provenance,
        config_sha256: configSha256,
      },
    };

    await fs.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');

    const scriptPath = path.join(process.cwd(), 'src', 'lib', 'satellite', 'report_generator.py');

    await new Promise<void>((resolve, reject) => {
      const proc = spawn(getPythonBinary(), [
        scriptPath,
        '--config-json', configPath,
        '--output-pdf', outputPdfPath,
      ]);

      let stderr = '';
      let stdout = '';
      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });

      proc.on('close', (code) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(`PDF Report Generator failed (code ${code}): ${stderr || stdout}`));
        }
      });
      proc.on('error', reject);
    });

    const pdfBuffer = await fs.readFile(outputPdfPath);

    // Clean up temporary config and output asynchronously
    fs.unlink(configPath).catch(() => {});
    fs.unlink(outputPdfPath).catch(() => {});
    if (generatedHeatmapPath) fs.unlink(generatedHeatmapPath).catch(() => {});
    if (generatedAnalysisJsonPath) fs.unlink(generatedAnalysisJsonPath).catch(() => {});

    const safeAoiName = (aoi.name || 'Area-of-Interest')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40);
    const filename = `ORBINEX-Satellite-Report-${safeAoiName}-${new Date().toISOString().slice(0, 10)}.pdf`;

    return new Response(pdfBuffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Content-Length': String(pdfBuffer.byteLength),
      },
    });
  } catch (err: unknown) {
    const msg = errorMessage(err);
    console.error('[ORBINEX] Satellite Report Generation Error:', msg);
    return NextResponse.json(
      {
        error: 'Failed to generate satellite intelligence report',
        details: msg,
      },
      { status: 500 }
    );
  }
}
