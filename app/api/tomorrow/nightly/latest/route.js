// 凌晨反思对用户可见（cc 2026-12-07）：GET /api/tomorrow/nightly/latest → 本账号最近一次夜间整理的人话摘要。
// 只读、只看自己的；36 小时内没有整理 → digest:null（前端不显示）。不露回滚令牌与哈希。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { nightlyDigest } from '@/server/tomorrow/nightlyRunner';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(request) {
  return readForOwner(request, (actor) => {
    const r = nightlyDigest({ actor });
    if (!r.ok) return Response.json({ object: 'error', code: 'nightly.' + r.code, message: '整理记录读取失败' }, { status: 503 });
    return { object: 'nightlyDigest', digest: r.digest };
  });
}
