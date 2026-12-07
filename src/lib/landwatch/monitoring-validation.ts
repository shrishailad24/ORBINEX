/**
 * ORBINEX LandWatch — Monitoring Request Validation & Error Helpers
 * Validates parcel boundaries, ISO target date pairs, temporal windows, and sensor compatibility
 * before triggering upstream STAC discovery or raster analysis.
 */

import { type LandWatchProperty, type MonitoringFailureCode } from './types';

export interface ValidatedMonitoringParams {
  beforeDate?: string;
  afterDate?: string;
  windowDays: number;
}

export interface MonitoringValidationResult {
  valid: boolean;
  code?: MonitoringFailureCode;
  error?: string;
  remediation?: string;
  params?: ValidatedMonitoringParams;
}

const ISO_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Strictly parses an ISO calendar date string (YYYY-MM-DD) in UTC without local-TZ drift.
 */
export function parseStrictIsoDayUtc(value: string): { iso: string; epochMs: number } | null {
  const trimmed = value.trim();
  const m = ISO_DAY_RE.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcMs = Date.UTC(year, month - 1, day);
  const dt = new Date(utcMs);
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return { iso: trimmed, epochMs: utcMs };
}

/**
 * Validates that a registered property's stored geometry and bounding box remain well-formed for monitoring.
 */
export function validateStoredPropertyForMonitoring(property: LandWatchProperty): MonitoringValidationResult {
  const ring = property.geometry?.coordinates?.[0];
  if (property.geometry?.type !== 'Polygon' || !Array.isArray(ring) || ring.length < 4) {
    return {
      valid: false,
      code: 'INVALID_BOUNDARY',
      error: 'Property boundary polygon is incomplete or missing vertices (minimum 3 corners required).',
      remediation: 'Redraw or re-upload a valid closed WGS-84 polygon for this property.',
    };
  }
  const first = ring[0];
  const last = ring[ring.length - 1];
  const closed =
    Array.isArray(first) &&
    Array.isArray(last) &&
    Math.abs(first[0] - last[0]) < 1e-6 &&
    Math.abs(first[1] - last[1]) < 1e-6;
  if (!closed) {
    return {
      valid: false,
      code: 'INVALID_BOUNDARY',
      error: 'Property boundary ring is not closed.',
      remediation: 'Update the parcel boundary so the first and last coordinate points match.',
    };
  }
  for (const pt of ring) {
    if (
      !Array.isArray(pt) ||
      pt.length < 2 ||
      !Number.isFinite(pt[0]) ||
      !Number.isFinite(pt[1]) ||
      pt[0] < -180 ||
      pt[0] > 180 ||
      pt[1] < -90 ||
      pt[1] > 90
    ) {
      return {
        valid: false,
        code: 'INVALID_BOUNDARY',
        error: 'Property boundary contains invalid or out-of-range WGS-84 coordinates.',
        remediation: 'Verify coordinates are in EPSG:4326 [longitude, latitude] degrees.',
      };
    }
  }
  const bbox = property.metrics?.bbox;
  if (
    !Array.isArray(bbox) ||
    bbox.length !== 4 ||
    bbox.some((n) => !Number.isFinite(n)) ||
    bbox[0] >= bbox[2] ||
    bbox[1] >= bbox[3] ||
    !(property.metrics?.areaM2 > 0)
  ) {
    return {
      valid: false,
      code: 'INVALID_BOUNDARY',
      error: 'Property geodesic area or bounding box is invalid (zero or inverted extent).',
      remediation: 'Redraw the parcel boundary with a non-zero surface area.',
    };
  }

  return { valid: true };
}

/**
 * Validates monitoring target dates and search window parameters.
 */
export function validateMonitoringDateRequest(input: {
  beforeDate?: unknown;
  afterDate?: unknown;
  windowDays?: unknown;
  preferredSensor?: string;
}): MonitoringValidationResult {
  const rawBefore = typeof input.beforeDate === 'string' && input.beforeDate.trim() ? input.beforeDate.trim() : undefined;
  const rawAfter = typeof input.afterDate === 'string' && input.afterDate.trim() ? input.afterDate.trim() : undefined;

  if ((rawBefore && !rawAfter) || (!rawBefore && rawAfter)) {
    return {
      valid: false,
      code: 'INVALID_DATE_RANGE',
      error: 'Both Before Target Date and After Target Date must be specified together.',
      remediation: 'Select both a baseline Before date and a comparison After date.',
    };
  }

  const rawWin = typeof input.windowDays === 'number' && Number.isFinite(input.windowDays) ? Math.round(input.windowDays) : 45;
  const windowDays = Math.max(7, Math.min(90, rawWin));

  if (!rawBefore || !rawAfter) {
    return { valid: true, params: { windowDays } };
  }

  const parsedBefore = parseStrictIsoDayUtc(rawBefore);
  const parsedAfter = parseStrictIsoDayUtc(rawAfter);
  if (!parsedBefore || !parsedAfter) {
    return {
      valid: false,
      code: 'INVALID_DATE_RANGE',
      error: 'Target dates must be valid calendar dates in YYYY-MM-DD format.',
      remediation: 'Pick valid dates from the Before and After date selectors.',
    };
  }

  const maxFutureMs = Date.now() + 86_400_000;
  if (parsedAfter.epochMs > maxFutureMs || parsedBefore.epochMs > maxFutureMs) {
    return {
      valid: false,
      code: 'INVALID_DATE_RANGE',
      error: 'Target observation dates cannot be in the future.',
      remediation: 'Choose Before and After dates on or before today.',
    };
  }

  const sensor = (input.preferredSensor || 'Sentinel-2').toLowerCase();
  const minMissionIso = sensor.includes('sentinel-1') ? '2014-10-03' : sensor.includes('sentinel-2') ? '2015-06-23' : '1984-01-01';
  const minMission = parseStrictIsoDayUtc(minMissionIso)!;
  if (parsedBefore.epochMs < minMission.epochMs) {
    return {
      valid: false,
      code: 'INVALID_DATE_RANGE',
      error: `Before date (${parsedBefore.iso}) predates ${input.preferredSensor || 'Sentinel-2'} archive start (${minMissionIso}).`,
      remediation: `Choose a Before date on or after ${minMissionIso}.`,
    };
  }

  if (parsedAfter.epochMs <= parsedBefore.epochMs) {
    return {
      valid: false,
      code: 'INVALID_DATE_RANGE',
      error: 'After Target Date must be strictly later than Before Target Date.',
      remediation: 'Set After Target Date at least 1 day later than Before Target Date.',
    };
  }

  return {
    valid: true,
    params: {
      beforeDate: parsedBefore.iso,
      afterDate: parsedAfter.iso,
      windowDays,
    },
  };
}
