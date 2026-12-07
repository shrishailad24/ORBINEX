import { NextResponse } from 'next/server';
import {
  evaluateCommercialOrderSafety,
  recordCommercialAuthorization,
  listCommercialAuthorizations,
  type CommercialOrderRequest,
} from '@/lib/satellite/vhr-safety';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const orderId = searchParams.get('orderId');
  const records = await listCommercialAuthorizations();
  if (orderId) {
    const match = records.find((r) => r.orderId === orderId);
    if (!match) return NextResponse.json({ success: false, error: 'Order preparation record not found' }, { status: 404 });
    return NextResponse.json({ success: true, order: match });
  }
  return NextResponse.json({ success: true, count: records.length, orders: records });
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as CommercialOrderRequest;

    const safetyResult = evaluateCommercialOrderSafety(body);

    if (safetyResult.status === 'HUMAN_CONFIRMATION_REQUIRED') {
      return NextResponse.json(safetyResult, { status: 403 });
    }

    if (safetyResult.status === 'INVALID_REQUEST') {
      return NextResponse.json(safetyResult, { status: 400 });
    }

    const auditRecord = await recordCommercialAuthorization(body, safetyResult);
    return NextResponse.json({
      ...safetyResult,
      orderId: auditRecord.orderId,
      auditRecord,
    }, { status: 200 });
  } catch (error) {
    return NextResponse.json(
      {
        success: false,
        status: 'ERROR',
        message: error instanceof Error ? error.message : 'Internal commercial order evaluation error',
      },
      { status: 500 }
    );
  }
}
