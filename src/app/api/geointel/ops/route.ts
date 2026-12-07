import { NextResponse } from 'next/server';
import {
  computeBboxAreaKm2,
  evaluateMetricsAgainstRules,
  getOperationalSnapshot,
  isAuthorizedRole,
  parseRole,
  recordAuditEntry,
  updateAlertRule,
} from '@/lib/geointel/operations';
import { planetaryEventBus } from '@/lib/satellite/streaming';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const role = parseRole(request.headers.get('x-orbinex-role'));
  const snapshot = await getOperationalSnapshot(role);
  return NextResponse.json(snapshot);
}

export async function POST(request: Request) {
  const actorRole = parseRole(request.headers.get('x-orbinex-role'));

  try {
    const body = await request.json();
    const action = typeof body?.action === 'string' ? body.action : '';

    if (!action) {
      return NextResponse.json({ error: 'Missing required field: action' }, { status: 400 });
    }

    if (!isAuthorizedRole(actorRole, 'analyst')) {
      await recordAuditEntry({
        actorRole,
        action,
        resource: '/api/geointel/ops',
        outcome: 'DENIED',
        details: { reason: 'Requires analyst or admin role' },
      });
      return NextResponse.json(
        { error: 'Forbidden: requires analyst or admin role (send x-orbinex-role header).' },
        { status: 403 }
      );
    }

    if (action === 'update_rule') {
      if (!isAuthorizedRole(actorRole, 'admin')) {
        await recordAuditEntry({
          actorRole,
          action,
          resource: 'alert_rules',
          outcome: 'DENIED',
          details: { ruleId: body.ruleId },
        });
        return NextResponse.json(
          { error: 'Forbidden: updating alert thresholds requires admin role.' },
          { status: 403 }
        );
      }

      if (typeof body.ruleId !== 'string' || !body.ruleId) {
        return NextResponse.json({ error: 'ruleId is required' }, { status: 400 });
      }

      const rules = await updateAlertRule(body.ruleId, {
        threshold: typeof body.threshold === 'number' ? body.threshold : undefined,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
      });

      await recordAuditEntry({
        actorRole,
        action: 'update_rule',
        resource: body.ruleId,
        outcome: 'ALLOWED',
        details: { threshold: body.threshold, enabled: body.enabled },
      });

      return NextResponse.json({ status: 'ok', rules });
    }

    if (action === 'evaluate_alerts') {
      const aoiName = typeof body.aoiName === 'string' ? body.aoiName : 'Active AOI';
      const bbox = Array.isArray(body.bbox) ? body.bbox.map(Number) : undefined;
      const isDemo = Boolean(body.isDemo);
      const metrics = typeof body.metrics === 'object' && body.metrics ? body.metrics : {};

      const triggered = await evaluateMetricsAgainstRules({
        aoiName,
        bbox,
        metrics,
        isDemo,
      });

      await recordAuditEntry({
        actorRole,
        action: 'evaluate_alerts',
        resource: aoiName,
        outcome: 'ALLOWED',
        details: { triggeredCount: triggered.length, isDemo, areaKm2: bbox?.length === 4 ? computeBboxAreaKm2(bbox as [number, number, number, number]) : undefined },
      });

      return NextResponse.json({ status: 'ok', triggered });
    }

    if (action === 'emit_demo_event') {
      const aoiName = typeof body.aoiName === 'string' ? body.aoiName : 'Dhubri Riverine Border (DEMO)';
      const bbox = Array.isArray(body.bbox) && body.bbox.length === 4
        ? (body.bbox.map(Number) as [number, number, number, number])
        : ([89.93, 25.97, 90.03, 26.07] as [number, number, number, number]);

      const evt = planetaryEventBus.publish(
        'system.telemetry',
        {
          isDemo: true,
          label: 'DEMO_SYNTHETIC_TELEMETRY_PING',
          message: 'Controlled local event-bus demonstration event',
        },
        { name: aoiName, bbox, areaKm2: computeBboxAreaKm2(bbox) }
      );

      await recordAuditEntry({
        actorRole,
        action: 'emit_demo_event',
        resource: evt.id,
        outcome: 'ALLOWED',
        details: { topic: evt.topic, isDemo: true },
      });

      return NextResponse.json({ status: 'ok', event: evt });
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Operations request failed' },
      { status: 500 }
    );
  }
}
