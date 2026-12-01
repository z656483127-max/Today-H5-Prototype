// 照见候选端点（批次 2 期二）：
//   GET  → 扫事件流 + 记忆 → findCandidates 四规则 → 去重（已 deny 的不再出）→ 落库 pending → 返回
//   POST {candidateId, decision:'ack'|'deny'|'graduate'} → 决定；ack 可选写记忆候选（走既有 /memory，certainty=inferred）；
//        graduate 走毕业闭环 graduateCandidate（decide graduate + 候选记忆 inferred→confirmed）
// 红线：候选是推断，文案带推断口吻；不自动写记忆。
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { findCandidates } from '@/server/tomorrow/discovery/finder';
import { saveCandidates, listPending, hasStalePending, decideCandidate } from '@/server/tomorrow/discovery/candidateStore';
import { graduateCandidate } from '@/server/tomorrow/discovery/graduate';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { listEventsFor, currentFeedbackIds } from '@/server/tomorrow/discovery/eventReader';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(request) {
  return readForOwner(request, (actor) => {
    // 缓存含已撤回证据时重算，整次读取复用同一份反馈快照。
    const feedbackIds = currentFeedbackIds(actor);
    let pending = listPending({ actor, feedbackIds });
    if (!pending.length || pending.some(c => c.evidenceExpired) || hasStalePending({ actor, feedbackIds })) {
      const events = listEventsFor(actor, { feedbackIds });
      const mem = createMemoryStore();
      const facts = (mem.list({ actor, scope: 'global' }).items || []).filter((f) => (f.type || 'fact') === 'fact');
      const candidates = findCandidates({ events, facts, actor });
      const result = saveCandidates({ actor, candidates, feedbackIds });
      if (!result.ok) throw new Error(result.error);
      pending = listPending({ actor, feedbackIds });
    }
    return { object: 'insight-candidates', items: pending, rule: '规则版四发现（重复/拉扯/变化/空白）；候选是推断，认不认你说了算' };
  });
}

function failedDecision(result, headers) {
  const missing = result.code === 'demo.not_found';
  const code = missing ? 'demo.not_found' : 'store.unavailable';
  const message = missing ? '候选不存在或依据已失效' : '候选状态暂时无法保存，请重试';
  return Response.json({ ok: false, ...errorBody(code, message) }, { status: missing ? 404 : 503, headers });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return Response.json({ ok: false, ...parsed.error }, { status: parsed.status, headers: session.headers });
  const { body } = parsed;
  const candidateId = typeof body?.candidateId === 'string' ? body.candidateId : '';
  const decision = body?.decision;
  if (!candidateId || !['ack', 'deny', 'graduate'].includes(decision)) {
    return Response.json({ ok: false, ...errorBody('demo.invalid_input', '需 candidateId 与 decision∈{ack,deny,graduate}') }, { status: 400, headers: session.headers });
  }
  // graduate：走毕业闭环 graduateCandidate（decide graduate + 候选记忆 inferred→confirmed）
  if (decision === 'graduate') {
    const g = graduateCandidate({ actor: session.actor, candidateId });
    if (!g.ok) return failedDecision(g, session.headers);
    return Response.json({ object: 'insight-decision', ok: g.ok, graduated: g.graduated, memoryCorrected: g.memoryCorrected, correctedFactIds: g.correctedFactIds }, { headers: session.headers });
  }
  const r = decideCandidate({ actor: session.actor, candidateId, decision });
  if (!r.ok) return failedDecision(r, session.headers);
  // ack：写一条推断记忆候选（certainty=inferred，走既有确认流，不直接落 confirmed）
  let memoryWritten = false;
  if (decision === 'ack') {
    try {
      const m = createMemoryStore().save(session.actor, { text: '照见候选：' + candidateId, scope: 'global', certainty: 'inferred', source: '照见 · 你认的候选' });
      memoryWritten = m.ok;
    } catch (_) { memoryWritten = false; }
  }
  return Response.json({ object: 'insight-decision', ...r, memoryWritten }, { headers: session.headers });
}
