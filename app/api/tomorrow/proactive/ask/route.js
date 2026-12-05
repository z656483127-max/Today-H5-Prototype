// P1 主动开口接线：POST /api/tomorrow/proactive/ask
//   会话校验（ownerWriteSession：demo x-p5-session / authn 账号 cookie，同一入口）→ 调 evaluateProactive
//   （L2 纯评估：候选 + O14 克制判定，不写盘、不派发、不 bump 配额）→ 返回评估 JSON。
//   评估建议发送（suppressed === false 且带 taskId 的条目）→ 进入推送候选：与推送守护的到期判据
//   duePushTargets 同口径核对，guardianTick 按「到期任务进候选 → judgeSpeakForSend → 幂等 → 投递」链路
//   执行实际发送；本端点只做评估读取与候选登记核对，不直接派发。
//   边界（如实标注）：authn 启用实例的中间件 SCOPED_APIS 放行（'proactive' 登记）由集成批统一执行，
//   本路由文件自身不含 middleware 逻辑。
import { evaluateProactive } from '@/server/tomorrow/application/proactiveGateway';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { duePushTargets } from '@/server/tomorrow/pushGuardian';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request, { optional: true });
  if (!parsed.ok) return Response.json(parsed.error, { status: parsed.status, headers: session.headers });
  const body = parsed.body || {};
  // 时钟：显式传 now（有限数字）→ 按入参判定（测试/复盘可注入）；非法类型显式拒绝，不静默换墙钟。
  const now = body.now === undefined ? Date.now() : (typeof body.now === 'number' ? body.now : NaN);
  const result = evaluateProactive({ actor: session.actor, now });
  if (!result.ok) {
    const status = result.code === 'proactive.invalid_actor' || result.code === 'proactive.invalid_input' ? 400 : 503;
    return Response.json({ object: 'error', code: result.code, message: result.message }, { status, headers: session.headers });
  }
  // 评估建议发送 → 进入推送候选：未抑制且带 taskId 的条目按推送守护到期判据核对（同口径、非重复判定）。
  const suggested = result.items.filter((item) => !item.suppressed);
  const pushable = new Set(duePushTargets({ actor: session.actor, now }).map((row) => row.taskId));
  const pushCandidates = suggested
    .filter((item) => item.taskId)
    .map(({ id, kind, taskId }) => ({ id, kind, taskId, inPushCandidates: pushable.has(taskId) }));
  return Response.json({
    object: 'proactive-ask',
    ok: true,
    actor: session.actor,
    items: result.items,
    quota: result.quota,
    suggestSend: suggested.length > 0,
    pushCandidates,
    rule: '主动开口评估（规则版，纯判断）：评估建议发送的条目进入推送候选，投递由推送守护执行',
  }, { headers: session.headers });
}
