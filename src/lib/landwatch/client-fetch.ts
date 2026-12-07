/**
 * ORBINEX LandWatch — Resilient Client Fetch & Structured Error Classification
 * Ensures raw browser exceptions such as "Failed to fetch" are translated into actionable
 * diagnostics covering backend connectivity, timeouts, auth state, and provider errors.
 */

import { type LandWatchObservation, type LandWatchProcessingJob, type MonitoringFailureCode } from './types';

export interface StructuredFetchResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  code: string;
  error?: string;
  remediation?: string;
  data?: T;
}

export async function landwatchFetchJson<T = Record<string, unknown>>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 45_000,
): Promise<StructuredFetchResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('REQUEST_TIMEOUT')), timeoutMs);

  try {
    const res = await fetch(url, {
      ...init,
      signal: init.signal || controller.signal,
    });

    const contentType = res.headers.get('content-type') || '';
    let parsed: Record<string, unknown> | null = null;
    if (contentType.includes('application/json')) {
      parsed = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    } else {
      const rawText = await res.text().catch(() => '');
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }

    if (!parsed) {
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          status: res.status,
          code: 'AUTH_FAILED',
          error: 'Authentication session is missing or unauthorized for this property.',
          remediation: 'Sign in again to LandWatch and retry the check.',
        };
      }
      if (res.status >= 500) {
        return {
          ok: false,
          status: res.status,
          code: 'BACKEND_UNAVAILABLE',
          error: `Backend returned HTTP ${res.status} while processing your monitoring request.`,
          remediation: 'Wait a few seconds for server compilation/workers to settle, then click Retry.',
        };
      }
      return {
        ok: res.ok,
        status: res.status,
        code: res.ok ? 'OK' : 'INVALID_RESPONSE',
        error: res.ok ? undefined : `Unexpected response format from server (HTTP ${res.status}).`,
        remediation: 'Retry the monitoring check.',
      };
    }

    const code =
      typeof parsed.code === 'string'
        ? parsed.code
        : res.status === 401 || res.status === 403
          ? 'AUTH_FAILED'
          : res.status === 502
            ? 'PROVIDER_UNAVAILABLE'
            : res.status >= 500
              ? 'BACKEND_UNAVAILABLE'
              : res.ok
                ? 'OK'
                : 'REQUEST_FAILED';

    const errorMsg = typeof parsed.error === 'string' ? parsed.error : undefined;
    const remediation = typeof parsed.remediation === 'string' ? parsed.remediation : undefined;

    return {
      ok: res.ok && parsed.ok !== false,
      status: res.status,
      code,
      error: errorMsg,
      remediation,
      data: parsed as T,
    };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const isTimeout = err instanceof Error && (err.name === 'AbortError' || raw.includes('REQUEST_TIMEOUT'));
    if (isTimeout) {
      return {
        ok: false,
        status: 504,
        code: 'BACKEND_UNAVAILABLE',
        error: 'Monitoring request timed out while waiting for satellite catalog or server response.',
        remediation: 'Click Retry Check. If Next.js dev mode was compiling on first load, the retry will be fast.',
      };
    }
    return {
      ok: false,
      status: 0,
      code: 'BACKEND_UNAVAILABLE',
      error:
        raw === 'Failed to fetch' || /network|fetch/i.test(raw)
          ? 'Unable to reach the ORBINEX monitoring backend (connection dropped, restarted, or still starting up).'
          : raw,
      remediation: 'Confirm the ORBINEX server is running on localhost:3000 and click Retry.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface MonitoringFailurePresentation {
  code: MonitoringFailureCode | string;
  title: string;
  message: string;
  remediation: string;
  tone: 'error' | 'warning' | 'info';
}

export function describeMonitoringObservationIssue(
  obs?: LandWatchObservation | null,
  job?: LandWatchProcessingJob | null,
): MonitoringFailurePresentation | null {
  if (!obs && !job) return null;

  const code = obs?.failureCode || job?.failureCode;
  if (job?.status === 'failed' || obs?.lifecycleStatus === 'INCONCLUSIVE' || obs?.lifecycleStatus === 'PROVIDER_FAILURE' || obs?.lifecycleStatus === 'NO_NEW_IMAGE' || obs?.lifecycleStatus === 'IMAGE_UNSUITABLE') {
    if (code === 'CLOUD_COVER_TOO_HIGH' || obs?.suitabilityDetails?.status === 'IMAGE_QUALITY_INADEQUATE') {
      return {
        code: code || 'CLOUD_COVER_TOO_HIGH',
        title: 'Cloud Cover Exceeded Limit',
        message: obs?.errorDetail || 'Satellite imagery in this date window exceeded your Max Cloud Cover threshold.',
        remediation:
          obs?.errorRemediation ||
          'Increase Max Cloud Cover % in Settings (e.g. 35–50%), shift target dates outside cloudy season, or switch to Sentinel-1 SAR.',
        tone: 'warning',
      };
    }
    if (code === 'PROVIDER_UNAVAILABLE' || obs?.lifecycleStatus === 'PROVIDER_FAILURE') {
      return {
        code: 'PROVIDER_UNAVAILABLE',
        title: 'Satellite Imagery Provider Temporarily Unavailable',
        message: obs?.errorDetail || 'Upstream Earth Observation STAC catalog timed out or rejected the query.',
        remediation: obs?.errorRemediation || 'Wait a few seconds and click Retry Check.',
        tone: 'error',
      };
    }
    if (code === 'NO_IMAGERY_FOUND' || obs?.lifecycleStatus === 'NO_NEW_IMAGE') {
      return {
        code: 'NO_IMAGERY_FOUND',
        title: 'No Matching Satellite Pass Found',
        message: obs?.errorDetail || 'No qualifying satellite pass was found for the selected Before/After dates.',
        remediation: obs?.errorRemediation || 'Pick an earlier Before date or newer After date, or widen the date gap.',
        tone: 'warning',
      };
    }
    if (obs?.lifecycleStatus === 'IMAGE_UNSUITABLE') {
      return {
        code: 'UNSUITABLE_RESOLUTION',
        title: 'Imagery Blocked by Resolution / Observability Gate',
        message: obs?.errorDetail || obs?.suitabilityDetails?.summary || 'Parcel resolution or coverage failed observability gate.',
        remediation: 'Parcel may be too small for 10m optical analysis; switch to sub-meter VHR or review suitability notes.',
        tone: 'warning',
      };
    }
    if (code === 'DATABASE_WRITE_FAILED') {
      return {
        code: 'DATABASE_WRITE_FAILED',
        title: 'Database Persistence Failure',
        message: job?.error || obs?.errorDetail || 'Failed to save monitoring job/observation to MongoDB.',
        remediation: 'Check Atlas IP allowlist / connection health and click Retry Check.',
        tone: 'error',
      };
    }
    return {
      code: code || 'AI_MODEL_FAILURE',
      title: 'Analysis Did Not Reach Verified Confidence',
      message: job?.error || obs?.errorDetail || obs?.lifecycleDescription || 'Analysis returned inconclusive results.',
      remediation: obs?.errorRemediation || 'Verify Before/After scenes are cloud-free and well-aligned, then retry.',
      tone: 'warning',
    };
  }
  return null;
}

export const MONITORING_STAGE_ORDER: Array<{ key: string; label: string; pct: number }> = [
  { key: 'validating_property', label: 'Validate Parcel & Dates', pct: 10 },
  { key: 'checking_availability', label: 'Check Satellite Catalog', pct: 20 },
  { key: 'retrieving_imagery', label: 'Retrieve Satellite Imagery', pct: 38 },
  { key: 'preparing_images', label: 'Align & Prepare Rasters', pct: 55 },
  { key: 'running_analysis', label: 'Run Change Detection', pct: 72 },
  { key: 'calculating_area', label: 'Compute Area & Heatmap', pct: 85 },
  { key: 'saving_results', label: 'Save to Database', pct: 95 },
  { key: 'completed', label: 'Results & Report Ready', pct: 100 },
];
