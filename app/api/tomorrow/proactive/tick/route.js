// POST /api/tomorrow/proactive/tick —— 心跳（loop）入口：
//   每 N 分钟由定时器调用一次，对每个 actor 跑 evaluateProactive（L2 判断），
//   把「该说的话」（未抑制 + suggestSend）投递进主动队列（L3），供 App 内展示。
//   guardian token 走全量账号；会话 cookie 走本账号。
import { NextResponse } from 'next/server';
import { ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { evaluateProactive } from '@/server/tomorrow/application/proactiveGateway';
import { enqueueProactive } from '@/server/tomorrow/application/proactiveGateway';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function guardianOk(request) {
  const expected = process.env.GUARDIAN_TOKEN;
  const got = request.headers.get('x-guardian-token');
  return !!(expected && got && got === expected);
}

async function listActors() {
  // 账号枚举：推送订阅（既有）→ 场景库 → 反馈库（逐层退化，不新增数据源）。
  const actors = new Set();
  try {
    const { listActors: pushActors } = await import('@/server/tomorrow/pushGuardian');
    for (const a of pushActors() || []) if (a) actors.add(a);
  } catch (_) { /* 推送订阅不可读时退化 */ }
  try {
    const { createSceneStore } = await import('@/server/tomorrow/application/proactiveGateway');
    const store = createSceneStore();
    if (typeof store.listActors === 'function') {
      for (const a of store.listActors() || []) if (a) actors.add(a);
    }
  } catch (_) { /* 场景库不可读时退化 */ }
  if (!actors.size) {
    try {
      const { defaultFeedbackStore } = await import('@/server/tomorrow/application/proactiveGateway');
      const snap = defaultFeedbackStore().fresh();
      for (const f of (snap && snap.feedbacks) || []) if (f && f.actor) actors.add(f.actor);
    } catch (_) { /* 反馈库不可读时退化 */ }
  }
  return [...actors];
}

export async function POST(request) {
  const guardian = guardianOk(request);
  let actor = null;
  if (!guardian) {
    const session = ownerWriteSession(request);
    if (!session.ok) return session.response;
    actor = session.actor;
  }
  let now = Date.now();
  try {
    const text = await request.text();
    const body = text ? JSON.parse(text) : {};
    if (typeof body.now === 'number' && Number.isFinite(body.now)) now = body.now;
  } catch (_) { /* 无 body 用墙钟 */ }

  const actors = guardian ? await listActors() : [actor];
  const results = [];
  let totalQueued = 0;
  for (const a of actors) {
    if (!a) continue;
    try {
      const evaluation = evaluateProactive({ actor: a, now });
      if (!evaluation || !evaluation.ok) {
        results.push({ actor: a, ok: false, code: (evaluation && evaluation.code) || 'proactive.eval_failed' });
        continue;
      }
      const speakable = (evaluation.items || []).filter((it) => !it.suppressed && it.text);
      const enq = enqueueProactive(a, speakable.map((it) => ({
        id: it.id, kind: it.kind, text: it.text, taskId: it.taskId || null,
      })), { now });
      const added = (enq && enq.added) || 0;
      totalQueued += added;
      results.push({ actor: a, ok: true, evaluated: (evaluation.items || []).length, queued: added });
    } catch (error) {
      results.push({ actor: a, ok: false, code: 'proactive.tick_failed', message: String((error && error.message) || error) });
    }
  }
  // 动力学事件：主动消息入队 = B1 刹车计数（防轰炸）
  try {
    const { emit, EVENTS } = await import('@/server/tomorrow/dynamics/publish');
    for (const r of results) {
      if (r.queued > 0) await emit(EVENTS.PROACTIVE_QUEUED, { actor: r.actor, count: r.queued, at: now });
    }
  } catch (_) { /* 不影响心跳返回 */ }
  return NextResponse.json({
    object: 'proactive-tick', ok: true, now, mode: guardian ? 'guardian' : 'session',
    actors: actors.length, queued: totalQueued, results,
    rule: '心跳：evaluateProactive 判断 → 未抑制且该说的 → 投递主动队列（App 内展示，不依赖系统推送）',
  });
}
