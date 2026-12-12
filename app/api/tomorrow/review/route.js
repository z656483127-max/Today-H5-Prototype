// 周报/月报生成入口（P1 复盘与统计，2026-12-12）。
// POST /api/tomorrow/review  → 从统计数字生成（或刷新）本周周报 / 本月月报：
//   body: {kind:'week'|'month'（缺省 week）, now?:epoch ms（测试/复盘注入）, force?:boolean}
//   · 同周期已有报告且不 stale 且 force!==true → created:false 直接回旧报告（不重复调模型）；
//   · 模型不可用 → 规则版兜底（source:'rule' + degraded 原因），不报错、不空报告。
// 会话与限流统一走 ownerWriteSession（401/403/429/CSRF 同其它写端点）；请求体走 parseJsonObject（413/400 统一）。
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { generateReviewFor, normalizeReviewNow, parseReviewKind } from '@/server/tomorrow/review/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const REVIEW_BODY_KEYS = Object.freeze(['kind', 'now', 'force']);

function badRequest(session, message) {
  return Response.json({ object: 'error', code: 'demo.invalid_input', message }, { status: 400, headers: session.headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const body = parsed.body || {};
  const unknown = Object.keys(body).filter((key) => !REVIEW_BODY_KEYS.includes(key));
  if (unknown.length) return badRequest(session, '不支持的字段：' + unknown.join(','));
  const kind = body.kind === undefined ? 'week' : body.kind;
  if (parseReviewKind(kind) === null) return badRequest(session, 'kind 只能是 week/month');
  const now = normalizeReviewNow(body.now);
  if (now === null) return badRequest(session, 'now 必须是正的毫秒时间戳');
  if (body.force !== undefined && typeof body.force !== 'boolean') return badRequest(session, 'force 必须是布尔值');
  const result = await generateReviewFor(session.actor, { kind, now, force: body.force === true });
  return Response.json(result.body, { status: result.status, headers: session.headers });
}
