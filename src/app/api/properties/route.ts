import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { authenticateLandWatchRequest, enforceLandWatchRateLimit } from '@/lib/landwatch/auth';
import { extractKmlTextFromKmzBuffer } from '@/lib/landwatch/documents';
import {
  MAX_BOUNDARY_UPLOAD_BYTES,
  parseKmlBoundaryCoordinates,
  validateAndComputePropertyBoundary,
  validateUploadedBoundaryFile,
} from '@/lib/landwatch/geometry';
import { evaluatePropertyObservationSuitability } from '@/lib/landwatch/suitability';
import { getLandWatchStorageStatus, listPropertiesByTenant, recordLandWatchAudit, upsertProperty } from '@/lib/landwatch/store';
import {
  LANDWATCH_BOUNDARY_DISCLAIMER,
  type AreaUnit,
  type IntendedChangeType,
  type LandWatchProperty,
  type MonitoringCadence,
  type MonitoringFocusCategory,
  type NotificationPreferences,
  type PropertyLocationDetails,
  type PropertyType,
} from '@/lib/landwatch/types';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'properties:list', 60);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  const { searchParams } = new URL(request.url);
  const includeArchived = searchParams.get('includeArchived') === 'true';
  const properties = await listPropertiesByTenant(auth.actor.tenantId, includeArchived);
  const storage = await getLandWatchStorageStatus();

  return NextResponse.json({
    ok: true,
    tenantId: auth.actor.tenantId,
    count: properties.length,
    properties,
    disclaimer: LANDWATCH_BOUNDARY_DISCLAIMER,
    storage,
  });
}

export async function POST(request: Request) {
  const rl = enforceLandWatchRateLimit(request, 'properties:create', 25);
  if (rl) return rl;

  const auth = await authenticateLandWatchRequest(request);
  if (!auth.ok) {
    return NextResponse.json({ ok: false, code: auth.code, error: auth.error }, { status: auth.status });
  }

  try {
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const name = String(body.name || '').trim();
    if (name.length < 2 || name.length > 120) {
      return NextResponse.json(
        { ok: false, code: 'INVALID_INPUT', error: 'Property name must be 2 to 120 characters.' },
        { status: 400 },
      );
    }

    let validation = validateAndComputePropertyBoundary({
      geojson: body.geojson ?? body.geometry,
      coordinates: Array.isArray(body.coordinates) ? (body.coordinates as number[][]) : undefined,
      bbox: Array.isArray(body.bbox) ? (body.bbox as number[]) : undefined,
      crs: typeof body.crs === 'string' ? body.crs : undefined,
    });
    let boundaryProvenance: LandWatchProperty['boundaryProvenance'] = body.geojson
      ? 'geojson_upload'
      : body.coordinates
        ? body.boundaryProvenance === 'drawn_rectangle'
          ? 'drawn_rectangle'
          : 'drawn_polygon'
        : 'bbox_input';
    const boundaryFilename = typeof body.boundaryFilename === 'string' ? body.boundaryFilename.slice(0, 120) : undefined;

    if (typeof body.kmlText === 'string' && body.kmlText.trim()) {
      const kmlRing = parseKmlBoundaryCoordinates(body.kmlText);
      validation = kmlRing
        ? validateAndComputePropertyBoundary({ coordinates: kmlRing, crs: 'EPSG:4326' })
        : { valid: false, code: 'INVALID_AOI', errors: ['Invalid KML <coordinates> polygon.'] };
      boundaryProvenance = 'kml_upload';
    } else if (typeof body.kmzBase64 === 'string' && body.kmzBase64.trim()) {
      const buf = Buffer.from(body.kmzBase64, 'base64');
      if (buf.byteLength > MAX_BOUNDARY_UPLOAD_BYTES) {
        validation = { valid: false, code: 'UPLOAD_TOO_LARGE', errors: ['Uploaded KMZ exceeds 512 KB maximum.'] };
      } else {
        const kml = extractKmlTextFromKmzBuffer(buf);
        const kmlRing = kml ? parseKmlBoundaryCoordinates(kml) : null;
        validation = kmlRing
          ? validateAndComputePropertyBoundary({ coordinates: kmlRing, crs: 'EPSG:4326' })
          : { valid: false, code: 'INVALID_AOI', errors: ['KMZ archive did not contain a valid KML polygon.'] };
      }
      boundaryProvenance = 'kmz_upload';
    } else if (typeof body.rawBoundaryText === 'string' && boundaryFilename) {
      validation = validateUploadedBoundaryFile({
        filename: boundaryFilename,
        rawText: body.rawBoundaryText,
        byteSize: Buffer.byteLength(body.rawBoundaryText, 'utf-8'),
      });
      boundaryProvenance = boundaryFilename.toLowerCase().endsWith('.kml') ? 'kml_upload' : 'geojson_upload';
    }

    if (!validation.valid || !validation.geometry || !validation.metrics) {
      return NextResponse.json(
        {
          ok: false,
          code: validation.code || 'INVALID_AOI',
          errors: validation.errors,
        },
        { status: 400 },
      );
    }

    const propertyId = `prop_${crypto.randomUUID().slice(0, 12)}`;
    const aoiId = `aoi_${propertyId}`;
    const now = new Date().toISOString();
    const mon = (body.monitoringConfig || {}) as Record<string, unknown>;
    const preferredSensor =
      mon.preferredSensor === 'Sentinel-1' || mon.preferredSensor === 'Commercial-VHR'
        ? mon.preferredSensor
        : 'Sentinel-2';
    const intendedChangeType: IntendedChangeType =
      typeof mon.intendedChangeType === 'string'
        ? (mon.intendedChangeType as IntendedChangeType)
        : 'general_land_cover';
    const cadence: MonitoringCadence =
      mon.cadence === 'daily' || mon.cadence === 'on_new_pass' ? mon.cadence : 'weekly';

    // Baseline geometric suitability screening (before imagery lookup)
    const baselineSuitability = evaluatePropertyObservationSuitability({
      propertyMetrics: validation.metrics,
      intendedChangeType,
      sceneAvailable: true,
      providerName: preferredSensor === 'Commercial-VHR' ? 'Commercial VHR Tier (Preview Policy)' : 'Element84 Earth Search STAC',
      sensorName: preferredSensor === 'Sentinel-1' ? 'Sentinel-1 SAR' : preferredSensor === 'Commercial-VHR' ? 'Commercial VHR' : 'Sentinel-2 L2A',
      sensorFamily: preferredSensor === 'Sentinel-1' ? 'SAR' : 'OPTICAL',
      gsdMeters: preferredSensor === 'Commercial-VHR' ? 0.5 : 10,
      acquisitionDate: now,
      cloudCoverPct: 0,
      aoiCoveragePct: 100,
    });

    const validPropTypes = new Set<PropertyType>(['agricultural', 'residential_plot', 'commercial', 'vacant_land', 'forest', 'other']);
    const propertyType: PropertyType = validPropTypes.has(body.propertyType as PropertyType)
      ? (body.propertyType as PropertyType)
      : 'residential_plot';

    const locRaw = (body.locationDetails || {}) as Record<string, unknown>;
    const validUnits = new Set<AreaUnit>(['m2', 'sqft', 'acres', 'hectares']);
    const locationDetails: PropertyLocationDetails | undefined =
      Object.keys(locRaw).length > 0
        ? {
            country: typeof locRaw.country === 'string' ? locRaw.country.trim().slice(0, 80) : undefined,
            state: typeof locRaw.state === 'string' ? locRaw.state.trim().slice(0, 80) : undefined,
            district: typeof locRaw.district === 'string' ? locRaw.district.trim().slice(0, 80) : undefined,
            cityVillage: typeof locRaw.cityVillage === 'string' ? locRaw.cityVillage.trim().slice(0, 80) : undefined,
            address: typeof locRaw.address === 'string' ? locRaw.address.trim().slice(0, 240) : undefined,
            surveyNumber: typeof locRaw.surveyNumber === 'string' ? locRaw.surveyNumber.trim().slice(0, 80) : undefined,
            declaredArea: typeof locRaw.declaredArea === 'number' && Number.isFinite(locRaw.declaredArea) ? locRaw.declaredArea : null,
            declaredAreaUnit: validUnits.has(locRaw.declaredAreaUnit as AreaUnit) ? (locRaw.declaredAreaUnit as AreaUnit) : 'm2',
          }
        : undefined;

    const validFocus = new Set<MonitoringFocusCategory>([
      'possible_encroachment',
      'new_construction',
      'boundary_disturbance',
      'land_excavation',
      'vegetation_removal',
      'dumping_disturbance',
      'other_physical_change',
    ]);
    const monitoringFocus: MonitoringFocusCategory[] = Array.isArray(body.monitoringFocus)
      ? body.monitoringFocus.filter((x): x is MonitoringFocusCategory => typeof x === 'string' && validFocus.has(x as MonitoringFocusCategory))
      : ['possible_encroachment', 'new_construction', 'boundary_disturbance'];

    const notifRaw = (body.notificationPreferences || {}) as Record<string, unknown>;
    const consentGranted = Boolean(notifRaw.consentGranted);
    const notificationPreferences: NotificationPreferences = {
      consentGranted,
      consentTimestamp: consentGranted ? now : null,
      inApp: notifRaw.inApp !== false,
      pushFcm: Boolean(notifRaw.pushFcm) && consentGranted,
      fcmToken: typeof notifRaw.fcmToken === 'string' ? notifRaw.fcmToken.trim().slice(0, 300) : null,
      email: typeof notifRaw.email === 'boolean' ? notifRaw.email : mon.emailAlertsEnabled !== false,
      emailAddress: typeof notifRaw.emailAddress === 'string' ? notifRaw.emailAddress.trim().slice(0, 120) : auth.actor.email,
      sms: Boolean(notifRaw.sms) && consentGranted,
      phoneE164: typeof notifRaw.phoneE164 === 'string' ? notifRaw.phoneE164.trim().slice(0, 24) : null,
      whatsapp: Boolean(notifRaw.whatsapp) && consentGranted,
      whatsappE164: typeof notifRaw.whatsappE164 === 'string' ? notifRaw.whatsappE164.trim().slice(0, 24) : null,
    };

    const cadenceMs = cadence === 'daily' ? 24 * 3600_000 : cadence === 'on_new_pass' ? 3 * 24 * 3600_000 : 7 * 24 * 3600_000;
    const nextScheduledCheckAt = mon.enabled !== false ? new Date(Date.now() + cadenceMs).toISOString() : null;

    const property: LandWatchProperty = {
      propertyId,
      aoiId,
      tenantId: auth.actor.tenantId,
      ownerId: auth.actor.userId,
      name,
      propertyType,
      locationDetails,
      monitoringFocus,
      notificationPreferences,
      label: typeof body.label === 'string' ? body.label.trim().slice(0, 80) : undefined,
      notes: typeof body.notes === 'string' ? body.notes.trim().slice(0, 500) : undefined,
      geometry: validation.geometry,
      metrics: validation.metrics,
      boundaryProvenance,
      boundaryFilename,
      ownershipDisclaimer: LANDWATCH_BOUNDARY_DISCLAIMER,
      monitoringConfig: {
        enabled: mon.enabled !== false,
        cadence,
        preferredSensor,
        maxCloudCoverPct:
          typeof mon.maxCloudCoverPct === 'number' && mon.maxCloudCoverPct >= 0 && mon.maxCloudCoverPct <= 100
            ? mon.maxCloudCoverPct
            : 20,
        intendedChangeType,
        alertMinConfidence:
          typeof mon.alertMinConfidence === 'number' && mon.alertMinConfidence >= 0.1 && mon.alertMinConfidence <= 0.99
            ? mon.alertMinConfidence
            : 0.7,
        emailAlertsEnabled: notificationPreferences.email,
        lastCheckedAt: null,
      },
      nextScheduledCheckAt,
      latestSuitability: baselineSuitability.status,
      archived: false,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };

    await upsertProperty(property);
    await recordLandWatchAudit({
      actorId: auth.actor.userId,
      actorRole: auth.actor.role,
      tenantId: auth.actor.tenantId,
      action: 'PROPERTY_CREATED',
      resourceType: 'property',
      resourceId: propertyId,
      statusCode: 201,
      metadata: {
        areaM2: property.metrics.areaM2,
        areaSqFt: property.metrics.areaSqFt,
        areaAcres: property.metrics.areaAcres,
        baselineSuitability: baselineSuitability.status,
      },
    });

    return NextResponse.json(
      {
        ok: true,
        property,
        baselineSuitability,
        storage: await getLandWatchStorageStatus(),
      },
      { status: 201 },
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to create property.' },
      { status: 500 },
    );
  }
}
