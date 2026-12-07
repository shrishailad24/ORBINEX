import crypto from 'crypto';
import { NextResponse } from 'next/server';
import { validateBbox } from '@/lib/satellite/security';
import { httpStatusForResearchResult, runResearchWorker } from '@/lib/research/client';
import { enforceResearchAuth } from '@/lib/research/route-utils';
import { listEvidence, saveEvidenceRecord, type ResearchEvidenceRecord } from '@/lib/research/store';

export const dynamic = 'force-dynamic';

const ETHICS_FORBIDDEN_RE =
  /\b(facial|biometric|face_encoding|ethnicity|religion|caste|nationality|illegal_immigrant|immigration_status|individual_tracking|aadhaar|ssn)\b/i;

export async function GET(request: Request) {
  const auth = enforceResearchAuth(request, 'evidence:list', 60, 'viewer');
  if (!auth.ok) return auth.response;

  const items = await listEvidence(auth.actor);
  return NextResponse.json({ ok: true, count: items.length, evidence: items });
}

export async function POST(request: Request) {
  const auth = enforceResearchAuth(request, 'evidence:create', 20, 'analyst');
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const lat = Number(body.lat);
  const lng = Number(body.lng);
  const category = typeof body.category === 'string' ? body.category.trim().slice(0, 60) : '';
  const summary = typeof body.summary === 'string' ? body.summary.trim().slice(0, 500) : '';
  const observedAt = typeof body.observedAt === 'string' ? body.observedAt : new Date().toISOString();

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !validateBbox([lng - 0.01, lat - 0.01, lng + 0.01, lat + 0.01])) {
    return NextResponse.json({ ok: false, error: 'Valid WGS-84 lat/lng coordinates required.' }, { status: 400 });
  }
  if (category.length < 2 || summary.length < 5) {
    return NextResponse.json({ ok: false, error: 'Category and descriptive summary are required.' }, { status: 400 });
  }
  if (ETHICS_FORBIDDEN_RE.test(summary) || ETHICS_FORBIDDEN_RE.test(category)) {
    return NextResponse.json(
      { ok: false, code: 'ETHICS_POLICY_VIOLATION', error: 'Rejected by ORBINEX ethics policy: biometric/PII/immigration profiling is prohibited.' },
      { status: 400 },
    );
  }

  const existing = await listEvidence(auth.actor);
  const candidateId = `ev-${crypto.randomUUID().slice(0, 8)}`;
  const evalRes = await runResearchWorker(
    'evidence_evaluate',
    {
      candidate: { evidence_id: candidateId, lat, lng, observed_at: observedAt, category, summary },
      existing: existing.map((e) => ({
        evidence_id: e.evidenceId,
        lat: e.lat,
        lng: e.lng,
        observed_at: e.observedAt,
        category: e.category,
        summary: e.summary,
      })),
    },
    15_000,
  );

  if (!evalRes.ok && String(evalRes.code || '') !== 'RESEARCH_WORKER_UNAVAILABLE') {
    return NextResponse.json(evalRes, { status: httpStatusForResearchResult(evalRes) });
  }

  const relations = Array.isArray(evalRes.relations) ? (evalRes.relations as Array<Record<string, unknown>>) : [];
  const recommended =
    evalRes.recommended_status === 'CONFLICT_FLAGGED' ? 'CONFLICT_FLAGGED' : 'PENDING_REVIEW';

  const rec: ResearchEvidenceRecord = {
    evidenceId: candidateId,
    ownerId: auth.actor.userId,
    lat,
    lng,
    observedAt,
    category,
    summary,
    source: typeof body.source === 'string' ? body.source.trim().slice(0, 120) : 'Synthetic Research Record',
    status: recommended,
    relations,
    reviewerHistory: [],
    createdAt: new Date().toISOString(),
  };

  await saveEvidenceRecord(rec);
  return NextResponse.json({ ok: true, evidence: rec }, { status: 201 });
}
