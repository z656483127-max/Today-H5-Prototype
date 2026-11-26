import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// P1-3 ongoing 详情：SYNTHETIC 404（无数据；响应 shape UNKNOWN）
export async function GET(request, context) {
  const { ongoingId } = await context.params;
  return NextResponse.json({
    object: 'error', code: 'ongoing.not_found', message: 'ongoing not found', ongoingId,
    synthetic: true,
    note: 'SYNTHETIC：/v1/ongoings/{id} 详情响应（history/arrangements）未实测，一律 404',
  }, { status: 404 });
}