// 推送守护 tick 端点（内部定时调度）
//   POST /api/tomorrow/push/tick → 遍历所有订阅 actor 各跑一轮 guardianTick（需 x-guardian-token，fail-closed）
// 定时器不在本端点（Next 路由不宜自持 setInterval）：由 custom server 每 5 分钟 fetch tick。
import { guardianTick, readPushTickActors } from '@/server/tomorrow/pushGuardian';
import { errorBody } from '@/server/tomorrow/errorEnvelope';
import { candidatePipelineEnabled } from '@/server/tomorrow/candidatePipeline';
import { createHash, timingSafeEqual } from 'node:crypto';
import { beatLoop } from '@/server/tomorrow/loopHeartbeat';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

async function handlePost(request) {
  // tick：所有候选模式都必须配置并校验内部令牌，认证之前不枚举订阅。
  const token = request.headers.get('x-guardian-token') || '';
  const configured = process.env.GUARDIAN_TOKEN;
  if (!configured) return Response.json({ ok: false, ...errorBody('guardian.unconfigured', 'guardian token required') }, { status: 503 });
  const digest = value => createHash('sha256').update(value).digest();
  if (!token || !timingSafeEqual(digest(token), digest(configured))) {
    return Response.json({ ok: false, ...errorBody('forbidden', 'guardian token mismatch') }, { status: 403 });
  }
  const batch = readPushTickActors();
  if (!batch.ok) return Response.json({ ok: false, ...errorBody(batch.code, batch.message) }, { status: 503 });
  const actors = batch.actors;
  const results = [];
  for (const actor of actors) {
    try { results.push({ actor, ...(await guardianTick({ actor })) }); } catch (e) { results.push({ actor, ok: false, error: String((e && e.message) || e) }); }
  }
  const ok = results.every(result => result.ok === true &&
    !['failed', 'unconfirmed', 'partial'].includes(result.deliveryStatus));
  return Response.json({ ok, object: 'push-tick', mode: candidatePipelineEnabled() ? 'routed' : 'legacy',
    actors: actors.length, results, deliveryReceipt: 'provider_acceptance_only' });
}

// L1 回路心跳（cc 2026-12-06）：每次被定时器调用都打点；401/403（token 不对）也算失败，暴露配置问题。
export async function POST(request) {
  let response;
  try { response = await handlePost(request); }
  catch (error) { beatLoop('push_guardian', { ok: false, note: String(error && error.message || error) }); throw error; }
  beatLoop('push_guardian', { ok: !!response && response.status < 400, note: response ? 'HTTP ' + response.status : '' });
  return response;
}

