import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// P1-3 ongoing 本体：SYNTHETIC 空契约（目标响应未实测，不冒充已还原）
// 契约线索：GET /v1/ongoings?group=active|paused|ended&limit&cursor（静态声明）
const GROUPS = ['active', 'paused', 'ended'];
export async function GET(request) {
  const url = new URL(request.url);
  const group = url.searchParams.get('group') || 'active';
  if (!GROUPS.includes(group)) {
    return NextResponse.json({ object: 'error', code: 'ongoing.invalid_group', message: 'group must be active|paused|ended', synthetic: true }, { status: 400 });
  }
  const limit = Math.min(Number(url.searchParams.get('limit') || 20), 100);
  return NextResponse.json({
    object: 'list', data: [], nextCursor: null, hasMore: false, group, limit,
    synthetic: true,
    note: 'SYNTHETIC 空契约：/v1/ongoings 响应 shape 未实测；有数据时需 token 窗口补样，不得视为已还原',
  });
}