// 照见候选端点（批次 2 期二）：
//   GET  → 扫事件流 + 记忆 → findCandidates 四规则 → 去重（已 deny 的不再出）→ 落库 pending → 返回
//   POST {candidateId, decision:'ack'|'deny'|'graduate'} → 决定；ack 可选写记忆候选（走既有 /memory，certainty=inferred）；
//        graduate 走毕业闭环 graduateCandidate（decide graduate + 候选记忆 inferred→confirmed）
// 红线：候选是推断，文案带推断口吻；不自动写记忆。
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { findCandidates } from '@/server/tomorrow/discovery/finder';
import { saveCandidates, listPending, decideCandidate } from '@/server/tomorrow/discovery/candidateStore';
import { graduateCandidate } from '@/server/tomorrow/discovery/graduate';
import { createMemoryStore } from '@/server/tomorrow/memory';
import { listEventsFor } from '@/server/tomorrow/discovery/eventReader';
import { errorBody } from '@/server/tomorrow/errorEnvelope';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(request) {
  return readForOwner(request, (actor) => {
    // 已有 pending 直接返回；否则扫描生成
    let pending = listPending({ actor });
    if (!pending.length) {
      const events = listEventsFor(actor);
      const mem = createMemoryStore();
      const facts = (mem.list({ actor, scope: 'global' }).items || []).filter((f) => (f.type || 'fact') === 'fact');
      const candidates = findCandidates({ events, facts, actor });
      saveCandidates({ actor, candidates });
      pending = listPending({ actor });
    }
    return { object: 'insight-candidates', items: pending, rule: '规则版四发现（重复/拉扯/变化/空白）；候选是推断，认不认你说了算' };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  let body = {};
  try { body = await request.json(); } catch { body = {}; }
  const candidateId = typeof body.candidateId === 'string' ? body.candidateId : '';
  const decision = body.decision;
  if (!candidateId || !['ack', 'deny', 'graduate'].includes(decision)) {
    return Response.json(errorBody('demo.invalid_input', '需 candidateId 与 decision∈{ack,deny,graduate}'), { status: 400 });
  }
  // graduate：走毕业闭环 graduateCandidate（decide graduate + 候选记忆 inferred→confirmed）
  if (decision === 'graduate') {
    const g = graduateCandidate({ actor: session.actor, candidateId });
    if (!g.ok) return Response.json(errorBody('demo.not_found', g.error), { status: 404 });
    return Response.json({ object: 'insight-decision', ok: g.ok, graduated: g.graduated, memoryCorrected: g.memoryCorrected, correctedFactIds: g.correctedFactIds }, { headers: session.headers });
  }
  const r = decideCandidate({ actor: session.actor, candidateId, decision });
  if (!r.ok) return Response.json(errorBody('demo.not_found', r.error), { status: 404 });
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
