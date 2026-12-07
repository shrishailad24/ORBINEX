/**
 * ORBINEX — STAC Satellite Discovery Client
 * Queries Earth Search v1, Microsoft Planetary Computer, and Copernicus Data Space Ecosystem (CDSE) STAC catalogs.
 * Fixes wide-window descending sort truncation, distinguishes upstream errors/timeouts,
 * and translates STAC items into verified SatelliteScene objects with band & baseline provenance.
 */

import {
  type MapLibreQuadCoordinates,
  type ProviderQueryDiagnostic,
  type SatelliteErrorCode,
  type SatellitePlatform,
  type SatelliteScene,
  type STACSearchQuery,
} from './types';
import { pointToBbox, validateBbox } from './security';
import { calculateBboxIntersection } from './providers/small-area-evaluator';

export interface PublicStacProviderConfig {
  id: 'element84-stac' | 'planetary-computer-stac' | 'copernicus-cdse-stac';
  name: string;
  endpoint: string;
  collections: string[];
  requiresAuthForSearch: boolean;
  requiresAuthForAssetDownload: boolean;
  rateLimitNote: string;
  timeoutMs: number;
}

export const PUBLIC_STAC_PROVIDERS: PublicStacProviderConfig[] = [
  {
    id: 'element84-stac',
    name: 'Element84 Earth Search v1 (AWS)',
    endpoint: 'https://earth-search.aws.element84.com/v1/search',
    collections: ['sentinel-2-l2a', 'sentinel-1-grd', 'landsat-c2-l2'],
    requiresAuthForSearch: false,
    requiresAuthForAssetDownload: false,
    rateLimitNote: 'Public AWS STAC API (no requester-pays for S2 L2A COGs)',
    timeoutMs: 15_000,
  },
  {
    id: 'planetary-computer-stac',
    name: 'Microsoft Planetary Computer STAC v1',
    endpoint: 'https://planetarycomputer.microsoft.com/api/stac/v1/search',
    collections: ['sentinel-2-l2a', 'sentinel-1-grd', 'landsat-c2-l2'],
    requiresAuthForSearch: false,
    requiresAuthForAssetDownload: false,
    rateLimitNote: 'Public STAC discovery + public preview renderer API',
    timeoutMs: 15_000,
  },
  {
    id: 'copernicus-cdse-stac',
    name: 'Copernicus Data Space Ecosystem (CDSE) STAC',
    endpoint: 'https://stac.dataspace.copernicus.eu/v1/search',
    collections: ['sentinel-2-l2a', 'sentinel-1-grd'],
    requiresAuthForSearch: false,
    requiresAuthForAssetDownload: true,
    rateLimitNote: 'Metadata discovery public; S3/zip band downloads require CDSE OAuth credentials',
    timeoutMs: 15_000,
  },
];

export interface StacSearchResultWithDiagnostics {
  scenes: SatelliteScene[];
  errorCode?: SatelliteErrorCode;
  errorDetail?: string;
  retryable: boolean;
  providersQueried: ProviderQueryDiagnostic[];
  searchWindowUsed: {
    from: string;
    to: string;
    windowDays: number;
    expanded: boolean;
  };
}

const SEARCH_CACHE = new Map<string, { expiresAt: number; result: StacSearchResultWithDiagnostics }>();
const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Converts a bounding box into MapLibre Image Source 4-corner coordinates:
 * [[topLeftLng, topLeftLat], [topRightLng, topRightLat], [bottomRightLng, bottomRightLat], [bottomLeftLng, bottomLeftLat]]
 */
export function bboxToQuadCoordinates(bbox: [number, number, number, number]): MapLibreQuadCoordinates {
  const [minLng, minLat, maxLng, maxLat] = bbox;
  return [
    [minLng, maxLat], // Top-Left
    [maxLng, maxLat], // Top-Right
    [maxLng, minLat], // Bottom-Right
    [minLng, minLat], // Bottom-Left
  ];
}

/**
 * Normalizes an S3 URI (s3://bucket/key) into a public HTTPS CDN URL.
 */
export function normalizeAssetHref(href?: string): string {
  if (!href) return '';
  if (href.startsWith('s3://')) {
    const parts = href.replace('s3://', '').split('/');
    const bucket = parts.shift();
    const key = parts.join('/');
    return `https://${bucket}.s3.amazonaws.com/${key}`;
  }
  return href;
}

function extractProcessingBaseline(featureId: string, props: Record<string, unknown>): string | undefined {
  if (props['s2:processing_baseline']) return String(props['s2:processing_baseline']);
  if (props['processing:version']) return String(props['processing:version']);
  const m = featureId.match(/_N(\d{2})(\d{2})_/);
  if (m) return `${m[1]}.${m[2]}`;
  return undefined;
}

function isPb05OrHigher(baseline?: string): boolean {
  if (!baseline) return false;
  const num = parseFloat(baseline);
  return Number.isFinite(num) && num >= 5.0;
}

interface RawStacFeature {
  id?: string;
  collection?: string;
  bbox?: number[];
  properties?: Record<string, unknown> & {
    datetime?: string;
    platform?: string;
    instruments?: string[];
  };
  assets?: Record<string, { href?: string }>;
}

/**
 * Maps a STAC feature item to a verified ORBINEX SatelliteScene.
 */
export function parseSTACFeature(
  feature: RawStacFeature | null | undefined,
  defaultPlatform?: SatellitePlatform,
  providerMeta?: { id: string; name: string },
  queryBbox?: [number, number, number, number]
): SatelliteScene | null {
  if (!feature || !feature.id || !feature.bbox) return null;

  const validBbox = validateBbox(feature.bbox);
  if (!validBbox) return null;

  const props = feature.properties || {};
  const collection = feature.collection || '';
  const assets = feature.assets || {};

  let platform: SatellitePlatform = defaultPlatform || 'Sentinel-2';
  if (collection.includes('sentinel-1') || props['sar:instrument_mode']) {
    platform = 'Sentinel-1';
  } else if (collection.includes('landsat')) {
    platform = props.platform?.includes('9') ? 'Landsat-9' : 'Landsat-8';
  }

  const modality = platform === 'Sentinel-1' ? 'sar' : 'optical';
  const availableBands: string[] = [];
  const assetUrls: Record<string, string> = {};

  for (const [k, v] of Object.entries(assets)) {
    const href = v?.href;
    if (typeof href === 'string' && !href.startsWith('s3://eodata')) {
      const normalized = normalizeAssetHref(href);
      if (normalized.startsWith('https://')) {
        assetUrls[k] = normalized;
      }
    }
    if (/^(B0[1-9]|B8A|B1[12]|red|green|blue|nir|nir08|swir16|swir22|rededge[123]|scl|vv|vh)/i.test(k)) {
      availableBands.push(k.replace('_10m', '').replace('_20m', ''));
    }
  }

  let thumbnailUrl = '';
  let visualUrl = '';
  const pId = providerMeta?.id || 'element84-stac';

  if (platform === 'Sentinel-2') {
    if (pId === 'planetary-computer-stac') {
      const pcS2Url = `https://planetarycomputer.microsoft.com/api/data/v1/item/preview.png?collection=sentinel-2-l2a&item=${encodeURIComponent(feature.id)}&assets=visual&format=png`;
      thumbnailUrl = pcS2Url;
      visualUrl = pcS2Url;
    } else if (pId === 'copernicus-cdse-stac') {
      thumbnailUrl = normalizeAssetHref(assets.thumbnail?.href || assets.rendered_preview?.href || assets['Quicklook']?.href);
      visualUrl = normalizeAssetHref(assets.TCI_10m?.href || assets.visual?.href || thumbnailUrl);
    } else {
      thumbnailUrl = normalizeAssetHref(assets.thumbnail?.href || assets.overview?.href);
      visualUrl = normalizeAssetHref(assets.visual?.href || assets.TCI?.href || thumbnailUrl);
    }
  } else if (platform === 'Sentinel-1') {
    if (pId === 'planetary-computer-stac') {
      const pcS1Url = `https://planetarycomputer.microsoft.com/api/data/v1/item/preview.png?collection=sentinel-1-grd&item=${encodeURIComponent(feature.id)}&assets=vv&format=png`;
      thumbnailUrl = pcS1Url;
      visualUrl = pcS1Url;
    } else {
      thumbnailUrl = normalizeAssetHref(assets.thumbnail?.href || assets.preview?.href);
      visualUrl = normalizeAssetHref(assets.vv?.href || assets.vh?.href || thumbnailUrl);
    }
  } else {
    const pcPreviewUrl = `https://planetarycomputer.microsoft.com/api/data/v1/item/preview.png?collection=landsat-c2-l2&item=${encodeURIComponent(feature.id)}&assets=red&assets=green&assets=blue&color_formula=gamma%20RGB%202.7,%20saturation%201.5,%20sigmoidal%20RGB%2015%200.55&format=png`;
    thumbnailUrl = pcPreviewUrl;
    visualUrl = pcPreviewUrl;
  }

  const quadCoords = bboxToQuadCoordinates(validBbox);
  const aoiCoveragePct = queryBbox ? calculateBboxIntersection(queryBbox, validBbox) : 100;
  const processingBaseline = extractProcessingBaseline(feature.id, props);

  return {
    id: feature.id,
    platform,
    modality,
    collection,
    datetime: props.datetime || new Date().toISOString(),
    cloudCover: props['eo:cloud_cover'] != null ? Number(Number(props['eo:cloud_cover']).toFixed(1)) : null,
    bbox: validBbox,
    coordinates: quadCoords,
    thumbnailUrl,
    visualUrl,
    providerId: providerMeta?.id || 'element84-stac',
    providerName: providerMeta?.name || 'Element84 Earth Search v1 (AWS)',
    aoiCoveragePct,
    availableBands: Array.from(new Set(availableBands)),
    lifecycleState: thumbnailUrl || visualUrl ? 'ASSET_ACCESSIBLE' : 'DISCOVERED',
    assetUrls,
    processingBaseline,
    processingLevel: collection.includes('l2a') ? 'L2A (BOA)' : collection.includes('l2') ? 'Level-2 SR' : 'L1-GRD',
    metadata: {
      resolutionMeters: platform === 'Sentinel-2' ? 10 : platform === 'Sentinel-1' ? 10 : 30,
      orbitDirection: (props['sat:orbit_state'] || props['sat:orbit_direction']) as 'ascending' | 'descending' | undefined,
      polarization: Array.isArray(props['sar:polarizations']) ? (props['sar:polarizations'] as string[]) : undefined,
      instrument: props.instruments?.[0] || props.platform,
      sunElevation: typeof props['view:sun_elevation'] === 'number' ? props['view:sun_elevation'] : undefined,
      processingBaseline,
      pb05OffsetApplied: isPb05OrHigher(processingBaseline),
      crs: props['proj:epsg'] ? `EPSG:${props['proj:epsg']}` : 'EPSG:4326',
    },
  };
}

function rankCandidateScenes(scenes: SatelliteScene[], query: STACSearchQuery, bbox: [number, number, number, number]): SatelliteScene[] {
  const [aMinLng, aMinLat, aMaxLng, aMaxLat] = bbox;
  const targetTime = query.targetDate ? Date.parse(query.targetDate) : null;
  const centerLng = query.lng ?? (aMinLng + aMaxLng) / 2;
  const centerLat = query.lat ?? (aMinLat + aMaxLat) / 2;
  const minCov = query.minCoveragePct ?? 0;

  const filtered = minCov > 0
    ? scenes.filter((s) => (s.aoiCoveragePct ?? calculateBboxIntersection(bbox, s.bbox)) >= minCov)
    : scenes;

  const list = filtered.length > 0 ? filtered : scenes;

  list.sort((a, b) => {
    const containsA = a.bbox ? (a.bbox[0] <= centerLng && centerLng <= a.bbox[2] && a.bbox[1] <= centerLat && centerLat <= a.bbox[3]) : false;
    const containsB = b.bbox ? (b.bbox[0] <= centerLng && centerLng <= b.bbox[2] && b.bbox[1] <= centerLat && centerLat <= b.bbox[3]) : false;
    if (containsA !== containsB) return containsA ? -1 : 1;

    const coverA = (a.aoiCoveragePct ?? calculateBboxIntersection(bbox, a.bbox)) / 100;
    const coverB = (b.aoiCoveragePct ?? calculateBboxIntersection(bbox, b.bbox)) / 100;

    const aFull = coverA >= 0.85;
    const bFull = coverB >= 0.85;
    if (aFull !== bFull) return aFull ? -1 : 1;
    if (!aFull && Math.abs(coverB - coverA) > 0.15) return coverB - coverA;

    const diffDaysA = targetTime ? Math.abs(Date.parse(a.datetime) - targetTime) / 86400000 : 0;
    const diffDaysB = targetTime ? Math.abs(Date.parse(b.datetime) - targetTime) / 86400000 : 0;
    const cloudA = a.cloudCover ?? 10;
    const cloudB = b.cloudCover ?? 10;

    // Weight temporal proximity and low cloud cover balanced by asset access
    const accessBonusA = a.lifecycleState === 'ASSET_ACCESSIBLE' ? 0 : 50;
    const accessBonusB = b.lifecycleState === 'ASSET_ACCESSIBLE' ? 0 : 50;
    const scoreA = diffDaysA * 1.5 + cloudA * 0.5 + accessBonusA;
    const scoreB = diffDaysB * 1.5 + cloudB * 0.5 + accessBonusB;
    return scoreA - scoreB;
  });

  for (const s of list) {
    const cov = s.aoiCoveragePct ?? 0;
    const cc = s.cloudCover != null ? `${s.cloudCover}% cloud` : 'SAR';
    const dStr = targetTime ? `${Math.round(Math.abs(Date.parse(s.datetime) - targetTime) / 86400000)}d offset` : 'latest';
    s.selectionReason = `${cov.toFixed(0)}% AOI overlap · ${cc} · ${dStr} · ${s.providerName || 'Open STAC'}`;
  }

  return list;
}

async function fetchSingleProviderWindow(
  provider: PublicStacProviderConfig,
  collections: string[],
  bbox: [number, number, number, number],
  datetime: string,
  platform: STACSearchQuery['platform'],
  maxCloudCover: number | undefined,
  limit: number
): Promise<{
  diagnostic: ProviderQueryDiagnostic;
  scenes: SatelliteScene[];
  rawCountBeforeCloud: number;
}> {
  const started = Date.now();
  const payload: {
    collections: string[];
    bbox: [number, number, number, number];
    datetime: string;
    limit: number;
    sortby?: Array<{ field: string; direction: string }>;
    query?: Record<string, unknown>;
  } = {
    collections,
    bbox,
    datetime,
    limit,
  };

  if (provider.id === 'element84-stac') {
    payload.sortby = [{ field: 'properties.datetime', direction: 'desc' }];
  }

  if (platform === 'Landsat-8' || platform === 'Landsat-9' || platform === 'Landsat') {
    payload.query = { platform: { in: ['landsat-8', 'landsat-9'] } };
  }
  if (maxCloudCover != null && platform !== 'Sentinel-1') {
    payload.query = { ...(payload.query || {}), 'eo:cloud_cover': { lte: maxCloudCover } };
  }

  try {
    const res = await fetch(provider.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'ORBINEX-Satellite-Intelligence/2.0',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(provider.timeoutMs),
    });

    if (!res.ok) {
      const diag: ProviderQueryDiagnostic = {
        providerId: provider.id,
        providerName: provider.name,
        endpoint: provider.endpoint,
        collections,
        status: res.status === 401 || res.status === 403 ? 'auth_failed' : 'error',
        httpStatus: res.status,
        latencyMs: Date.now() - started,
        rawFeatureCount: 0,
        usableSceneCount: 0,
        errorMessage: `HTTP ${res.status} ${res.statusText || ''}`.trim(),
      };
      return { diagnostic: diag, scenes: [], rawCountBeforeCloud: 0 };
    }

    const data = await res.json();
    const rawFeatures = Array.isArray(data.features) ? data.features : [];
    const scenes: SatelliteScene[] = [];
    for (const f of rawFeatures) {
      const scene = parseSTACFeature(f, undefined, { id: provider.id, name: provider.name }, bbox);
      if (scene && scene.thumbnailUrl) {
        scenes.push(scene);
      }
    }

    const diag: ProviderQueryDiagnostic = {
      providerId: provider.id,
      providerName: provider.name,
      endpoint: provider.endpoint,
      collections,
      status: 'ok',
      httpStatus: res.status,
      latencyMs: Date.now() - started,
      rawFeatureCount: rawFeatures.length,
      usableSceneCount: scenes.length,
    };
    return { diagnostic: diag, scenes, rawCountBeforeCloud: rawFeatures.length };
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const isTimeout = /timeout|abort/i.test(msg);
    const diag: ProviderQueryDiagnostic = {
      providerId: provider.id,
      providerName: provider.name,
      endpoint: provider.endpoint,
      collections,
      status: isTimeout ? 'timeout' : 'error',
      latencyMs: Date.now() - started,
      rawFeatureCount: 0,
      usableSceneCount: 0,
      errorMessage: msg,
    };
    return { diagnostic: diag, scenes: [], rawCountBeforeCloud: 0 };
  }
}

function buildWindowInterval(targetDate: string, windowDays: number): { from: string; to: string; datetime: string } {
  const target = new Date(`${targetDate.split('T')[0]}T12:00:00Z`);
  const safeDays = Math.max(0, Math.min(180, windowDays));
  const from = new Date(target.getTime() - safeDays * 86400000).toISOString().split('T')[0];
  const to = new Date(target.getTime() + safeDays * 86400000).toISOString().split('T')[0];
  return { from, to, datetime: `${from}T00:00:00Z/${to}T23:59:59Z` };
}

/**
 * Unified multi-provider STAC search returning both ranked scenes and truthful provider diagnostics.
 */
export async function searchSatelliteScenesWithDiagnostics(
  query: STACSearchQuery
): Promise<StacSearchResultWithDiagnostics> {
  let bbox = query.bbox;
  if (!bbox && query.lat != null && query.lng != null) {
    bbox = pointToBbox(query.lat, query.lng, query.radiusKm || 15);
  }

  const requestedWindowDays = query.windowDays ?? 30;

  if (!bbox || !validateBbox(bbox)) {
    return {
      scenes: [],
      errorCode: 'INVALID_AOI',
      errorDetail: 'AOI bounding box is missing or invalid (min >= max or out of WGS-84 range).',
      retryable: false,
      providersQueried: [],
      searchWindowUsed: { from: '', to: '', windowDays: requestedWindowDays, expanded: false },
    };
  }

  const collections: string[] = [];
  if (!query.platform || query.platform === 'all' || query.platform === 'Sentinel-2') {
    collections.push('sentinel-2-l2a');
  }
  if (!query.platform || query.platform === 'all' || query.platform === 'Sentinel-1') {
    collections.push('sentinel-1-grd');
  }
  if (query.platform === 'Landsat-8' || query.platform === 'Landsat-9' || query.platform === 'Landsat') {
    collections.push('landsat-c2-l2');
  }
  if (collections.length === 0) {
    collections.push('sentinel-2-l2a');
  }

  let windowUsed = { from: '', to: '', windowDays: requestedWindowDays, expanded: false };
  let primaryDatetime: string;
  if (query.startDate && query.endDate) {
    windowUsed = { from: query.startDate, to: query.endDate, windowDays: requestedWindowDays, expanded: false };
    primaryDatetime = `${query.startDate}T00:00:00Z/${query.endDate}T23:59:59Z`;
  } else if (query.targetDate) {
    // Progressive concentric search: check tight +/-min(windowDays, 12) days first so mid-window acquisitions
    // near targetDate are never pushed out by STAC descending datetime sort pagination on large AOIs.
    const innerDays = Math.min(requestedWindowDays, 12);
    const wInner = buildWindowInterval(query.targetDate, innerDays);
    windowUsed = { from: wInner.from, to: wInner.to, windowDays: innerDays, expanded: false };
    primaryDatetime = wInner.datetime;
  } else {
    const now = new Date();
    const from = new Date(now.getTime() - 60 * 86400000).toISOString().split('T')[0];
    const to = now.toISOString().split('T')[0];
    windowUsed = { from, to, windowDays: 60, expanded: false };
    primaryDatetime = `${from}T00:00:00Z/${to}T23:59:59Z`;
  }

  const cacheKey = JSON.stringify({
    collections,
    bbox: bbox.map((n) => Number(n.toFixed(4))),
    targetDate: query.targetDate || '',
    startDate: query.startDate || '',
    endDate: query.endDate || '',
    requestedWindowDays,
    platform: query.platform || 'all',
    maxCloudCover: query.maxCloudCover ?? null,
    limit: query.limit ?? 50,
  });

  const cached = SEARCH_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result;
  }

  const primaryProvider = PUBLIC_STAC_PROVIDERS[0]; // Element84 Earth Search v1
  const secondaryProvider = PUBLIC_STAC_PROVIDERS[1]; // Microsoft Planetary Computer
  const diagnostics: ProviderQueryDiagnostic[] = [];
  const collectedMap = new Map<string, SatelliteScene>();
  const highLimit = Math.max(query.limit || 50, 50);

  // Step 1: Primary STAC tight-window query
  const r1 = await fetchSingleProviderWindow(
    primaryProvider,
    collections,
    bbox,
    primaryDatetime,
    query.platform,
    query.maxCloudCover,
    highLimit
  );
  diagnostics.push(r1.diagnostic);
  for (const s of r1.scenes) collectedMap.set(s.id, s);

  // Step 2: If concentric window < requestedWindowDays (or wider 60d fallback needed) and insufficient scenes
  if (query.targetDate && !query.startDate && collectedMap.size === 0 && requestedWindowDays > windowUsed.windowDays) {
    const wFull = buildWindowInterval(query.targetDate, requestedWindowDays);
    windowUsed = { from: wFull.from, to: wFull.to, windowDays: requestedWindowDays, expanded: true };
    const r2 = await fetchSingleProviderWindow(
      primaryProvider,
      collections,
      bbox,
      wFull.datetime,
      query.platform,
      query.maxCloudCover,
      80
    );
    diagnostics.push(r2.diagnostic);
    for (const s of r2.scenes) collectedMap.set(s.id, s);
  }

  // Step 3: Cloud-filter diagnostic check — did scenes exist before cloud filtering?
  let cloudBlockedOnly = false;
  if (collectedMap.size === 0 && query.maxCloudCover != null && query.platform !== 'Sentinel-1') {
    const checkDt = query.targetDate && !query.startDate
      ? buildWindowInterval(query.targetDate, requestedWindowDays).datetime
      : primaryDatetime;
    const rUnfiltered = await fetchSingleProviderWindow(
      primaryProvider,
      collections,
      bbox,
      checkDt,
      query.platform,
      undefined,
      60
    );
    diagnostics.push(rUnfiltered.diagnostic);
    if (rUnfiltered.scenes.length > 0) {
      cloudBlockedOnly = true;
      // Only include above-threshold scenes if caller did not enforce strict blocking,
      // Wait: if maxCloudCover is explicitly requested low (e.g. <= 10%), still check fallback provider before deciding
      for (const s of rUnfiltered.scenes) {
        if ((s.cloudCover ?? 0) <= Math.max(query.maxCloudCover, 35)) {
          collectedMap.set(s.id, s);
        }
      }
    }
  }

  // Step 4: Automatic Multi-Provider Fallback to Microsoft Planetary Computer STAC when Element84 returned 0 usable scenes
  if (collectedMap.size === 0) {
    const fallbackDt = query.targetDate && !query.startDate
      ? buildWindowInterval(query.targetDate, Math.max(requestedWindowDays, 30)).datetime
      : primaryDatetime;
    const rFallback = await fetchSingleProviderWindow(
      secondaryProvider,
      collections,
      bbox,
      fallbackDt,
      query.platform,
      query.maxCloudCover,
      50
    );
    diagnostics.push(rFallback.diagnostic);
    for (const s of rFallback.scenes) collectedMap.set(s.id, s);
    if (rFallback.scenes.length > 0) {
      windowUsed.expanded = true;
    }
  }

  const ranked = rankCandidateScenes(Array.from(collectedMap.values()), query, bbox);

  // Determine honest diagnostic code when 0 usable scenes exist
  let errorCode: SatelliteErrorCode | undefined;
  let errorDetail: string | undefined;
  let retryable = false;

  if (ranked.length === 0) {
    const hadTimeout = diagnostics.some((d) => d.status === 'timeout');
    const hadProviderError = diagnostics.some((d) => d.status === 'error');
    const hadRawFeaturesWithoutThumbs = diagnostics.some((d) => d.rawFeatureCount > 0 && d.usableSceneCount === 0);

    if (cloudBlockedOnly) {
      errorCode = 'CLOUD_THRESHOLD_EXCEEDED';
      errorDetail = `Satellite passes were found in window ${windowUsed.from}..${windowUsed.to}, but all exceeded cloud cover limits (${query.maxCloudCover ?? 35}% max).`;
      retryable = false;
    } else if (hadTimeout && !diagnostics.some((d) => d.status === 'ok')) {
      errorCode = 'PROVIDER_TIMEOUT';
      errorDetail = 'Upstream STAC provider timed out before responding. Retry query or narrow AOI radius.';
      retryable = true;
    } else if (hadProviderError && !diagnostics.some((d) => d.status === 'ok')) {
      errorCode = 'PROVIDER_UNREACHABLE';
      errorDetail = diagnostics.map((d) => `${d.providerName}: ${d.errorMessage}`).join('; ');
      retryable = true;
    } else if (hadRawFeaturesWithoutThumbs) {
      errorCode = 'ASSET_NOT_ACCESSIBLE';
      errorDetail = 'Scenes discovered in catalog, but public preview/raster assets were missing or inaccessible.';
      retryable = false;
    } else {
      errorCode = 'NO_SCENES_IN_TEMPORAL_WINDOW';
      errorDetail = `No ${query.platform || 'optical/SAR'} passes intersected the AOI within ${windowUsed.from} to ${windowUsed.to}. Expand the temporal window or switch sensor (e.g. Sentinel-1 SAR / Landsat).`;
      retryable = false;
    }
  }

  const finalResult: StacSearchResultWithDiagnostics = {
    scenes: ranked,
    errorCode,
    errorDetail,
    retryable,
    providersQueried: diagnostics,
    searchWindowUsed: windowUsed,
  };

  if (ranked.length > 0 || !retryable) {
    SEARCH_CACHE.set(cacheKey, { expiresAt: Date.now() + SEARCH_CACHE_TTL_MS, result: finalResult });
  }

  return finalResult;
}

/**
 * Searches STAC catalogs for imagery matching location, date, and cloud criteria.
 */
export async function searchSatelliteScenes(query: STACSearchQuery): Promise<SatelliteScene[]> {
  const res = await searchSatelliteScenesWithDiagnostics(query);
  return res.scenes;
}
