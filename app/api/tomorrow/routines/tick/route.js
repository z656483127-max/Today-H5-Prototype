// 例程到点触发（tick）：扫描 nextRunAt <= now 且 enabled 的例程，执行动作并推进时间。
// 调用方式两种：
//   1) 登录用户会话（cookie / x-p5-session）→ 只 tick 当前账号的例程；
//      写方法同样走 ownerWriteSession（authn 模式下要求同源 + x-requested-with: fetch）。
//   2) x-guardian-token（对齐 push/tick、nightly/run 的内部调度认证）→ 全量 tick 所有有例程的账号。
//      fail-closed：配了 GUARDIAN_TOKEN 就必须匹配；没配则拒绝 guardian 请求（不落回会话路径）。
//      注意：authn 模式下 middleware 默认会在到达本 handler 前拦截无会话请求；
//      若要让纯 token 定时器（无 cookie）直接调用，需要 lead 把本路径加入 middleware 的 internalGuardian 名单。
// 可传 body {now: epochMs} 覆盖当前时间（调度复核/验收用）；不传用服务器当前时间。
import { createHash, timingSafeEqual } from 'node:crypto';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { tickRoutines } from '@/server/tomorrow/routines/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PRIVATE = { 'Cache-Control': 'private, no-store' };

// 返回 null 表示请求不是 guardian 调用；'ok' / 'unconfigured' / 'mismatch' 为认证结论。
function guardianVerdict(request) {
  const provided = request.headers.get('x-guardian-token') || '';
  if (!provided) return null;
  const expected = process.env.GUARDIAN_TOKEN || '';
  if (!expected) return 'unconfigured';
  const digest = (value) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(provided), digest(expected)) ? 'ok' : 'mismatch';
}

export async function POST(request) {
  const verdict = guardianVerdict(request);
  if (verdict === 'unconfigured' || verdict === 'mismatch') {
    return Response.json(errorBody('guardian.forbidden', '内部调度令牌缺失或不匹配'), { status: 403, headers: PRIVATE });
  }
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: PRIVATE });
  if (parsed.body.now !== undefined && !Number.isFinite(Number(parsed.body.now))) {
    return Response.json(errorBody('demo.invalid_input', 'now 必须是有限数字（epoch ms）'), { status: 400, headers: PRIVATE });
  }
  const now = parsed.body.now === undefined ? Date.now() : Number(parsed.body.now);

  if (verdict === 'ok') {
    const result = tickRoutines({ all: true, now });
    return Response.json({ ...result.body, mode: 'guardian' }, { status: result.status, headers: PRIVATE });
  }

  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const result = tickRoutines({ actor: session.actor, now });
  return Response.json({ ...result.body, mode: 'session' }, { status: result.status, headers: session.headers });
}
