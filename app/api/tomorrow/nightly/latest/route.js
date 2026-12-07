// 凌晨反思对用户可见（cc 2026-12-07）：GET /api/tomorrow/nightly/latest → 本账号最近一次夜间整理的人话摘要。
// 只读、只看自己的；36 小时内没有整理 → digest:null（前端不显示）。不露回滚令牌与哈希。
// POST {factId, verdict:'confirm'|'deny'}：对"我猜的"推断点对/不对（Today：确认是唯一升级路径，否认即撤下）。
import { readForOwner } from '@/server/tomorrow/ownerRead';
import { nightlyDigest } from '@/server/tomorrow/nightlyRunner';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { resolveInference } from '@/server/tomorrow/application/nightlyInference';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(request) {
  return readForOwner(request, (actor) => {
    const r = nightlyDigest({ actor });
    if (!r.ok) return Response.json({ object: 'error', code: 'nightly.' + r.code, message: '整理记录读取失败' }, { status: 503 });
    return { object: 'nightlyDigest', digest: r.digest };
  });
}

// Y2（2026-12-07）：过期/已撤下的推断回 404 + code nightly.expired（不是笼统的 404 not_found），
// 前端据此提示「这条推断已过期」并把按钮撤掉；只有 5xx/网络这类暂时失败才说「可以再点一次」。
const STATUS = { invalid_input: 400, not_inference: 400, forbidden: 403, expired: 404, conflict: 409 };
const MESSAGE = { expired: '这条推断已过期，不能再确认了' };
export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const { factId, verdict } = parsed.body || {};
  const r = resolveInference(session.actor, factId, verdict);
  if (!r.ok) return Response.json({ object: 'error', code: 'nightly.' + r.code, message: MESSAGE[r.code] || '没处理成，请刷新后重试' }, { status: STATUS[r.code] || 503, headers: session.headers });
  return Response.json({ object: 'nightlyInferenceResolved', ...r }, { headers: session.headers });
}
