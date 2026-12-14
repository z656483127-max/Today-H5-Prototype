import { NextResponse } from 'next/server';
import path from 'node:path';
import fs from 'node:fs';
import { parseJsonObject } from '@/server/tomorrow/parseJsonObject';
import { readForOwner, ownerWriteSession } from '@/server/tomorrow/ownerRead';
import { extractFacts, anchorExtractMeta, addPending, listPending, removePending, extractRelations, withoutKnownFacts, recordRejections } from '@/server/tomorrow/application/extract';
import { ownerMemory } from '@/server/tomorrow/application/memory';
import { annotatePendingHold, pruneHeldCandidates, holdGovernanceConfig } from '@/server/tomorrow/application/extractAutoApply';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// 记忆抽取端点（gateway 接线 · 2026-11-30）：
// GET  读「待确认队列」（模型/规则抽取的候选，需用户确认才落库）；?limit=1..100（默认 20，应对 33 条堆积）
// POST 手动抽取一段文本 → 候选（同时入队）
// PATCH 移除候选（用户点「不对」）；id 必填
// PATCH 批量（P1 消费面 A1 · 2026-12-05）：body.batch = [{id, decision:'ack'|'reject', at?}]
//       → 逐项回执 results:[{id,decision,ok,status,code?,error?,saved?}] + summary。
//       逐条查 owner/状态/版本（at 作版本戳，可选）；已处理项重试不重复写（记忆写入按同文去重，
//       队列移除幂等）；失败项保留在队列。红线不变：候选**不自动落库**——确认走既有记忆写入原语
//       （ownerMemory.save，与 POST /api/tomorrow/memory 同路径），禁止在浏览器循环单条请求谎报全成功。
export async function GET(request) {
  return readForOwner(request, (actor) => {
    let items;
    let pendingGovernance;
    try {
      const q = new URL(request.url).searchParams;
      const rawLimit = Number(q.get('limit'));
      // 33 条候选堆积的批次入口：允许读到上限 100（与队列 CAP_PER_ACTOR 一致），默认仍 20 不破坏既有调用方。
      const limit = Number.isSafeInteger(rawLimit) && rawLimit > 0 && rawLimit <= 100 ? rawLimit : 20;
      // R6 P1-1 R2：读前惰性清理本账号的过期 / 超上限 hold 候选（只清 autoApplyHoldReason 非空的非陈述候选；
      // 普通待确认/陈述/明说记住/禁忌一律不动，不落 facts）。清理失败不抛；随后 listPending 仍走既有 503 口径。
      let pruned = null;
      try { pruned = pruneHeldCandidates(actor); } catch { pruned = null; }
      const cfg = pruned && typeof pruned.ttlDays === 'number' ? pruned : holdGovernanceConfig();
      // 第五轮 P1-R2：只增 holdReason/nonStatement（与 auto-apply 同一非陈述守卫，读出时标注、不改行为）。
      // R6 P1-1 R2：hold 项再增只读 expiresAt（createdAt/at/ts + hold TTL；无时间戳 null）；普通候选形状不变。
      items = annotatePendingHold(listPending(actor, { limit }));
      // additive 只读计数（本次 GET 触发的清理量 + 清理后仍保留的 hold 数）；既有响应字段语义不变。
      pendingGovernance = {
        ttlDays: cfg.ttlDays,
        maxHeld: cfg.maxHeld,
        heldCount: pruned?.ok === true ? pruned.heldCount : 0,
        expiredNonStatement: pruned?.ok === true ? pruned.expiredNonStatement : 0,
        droppedNonStatement: pruned?.ok === true ? pruned.droppedNonStatement : 0,
      };
    } catch {
      return NextResponse.json({ ok: false, object: 'error', code: 'extract.storage_error', message: '候选存储不可读' }, { status: 503 });
    }
    return {
      object: 'extract',
      items,
      pendingGovernance,
      llmImplemented: process.env.TOMORROW_EXTRACT_MODEL === '1',
      rule: process.env.TOMORROW_EXTRACT_MODEL === '1'
        ? '模型抽取（DeepSeek）；候选待确认，不自动落库'
        : '规则模板抽取；候选待确认，不自动落库',
    };
  });
}

export async function POST(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  if (typeof body.text !== 'string' || !body.text.trim()) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'text required' }, { status: 400 });
  }
  const r = await extractFacts({ text: body.text, turn: body.turn || null });
  if (!r.ok) return NextResponse.json({ object: 'error', code: 'demo.capability_disabled', message: r.message }, { status: 503 });
  /* PF-03（呈现→反馈审计 2026-12-08）：入队前过滤用户点过「不对」的负反馈指纹（owner + 归一文本 SHA-256）。
     withoutKnownFacts 内先过负反馈、再比已确认记忆；读失败原样放行，不因存储读失败吞新信息。 */
  const kept = body.enqueue !== false && Array.isArray(r.facts)
    ? withoutKnownFacts(session.actor, r.facts)
    : { facts: [], known: [], rejected: [] };
  const fresh = kept.facts;
  if (fresh.length) {
    const saved = addPending(session.actor, fresh, { originText: body.text });
    /* 关系自动抽取：对话里的"我爸/王总/客户"落到既有关系图（L3 同域，不新增层间边） */
    let relationAdds = 0;
    try {
      relationAdds = ((await extractRelations(session.actor, body.text)) || {}).added || 0;
    } catch (_) { /* 关系抽取失败不影响记忆候选 */ }
    if (!saved.ok) return NextResponse.json({ object: 'error', ...saved }, { status: 503 });
  }
  return NextResponse.json({
    object: 'extract',
    actor: session.actor,
    llmImplemented: r.llmImplemented,
    mode: r.mode || null,
    ...anchorExtractMeta(r),
    rule: r.rule,
    note: r.note,
    facts: r.facts,
    count: r.facts.length,
    enqueued: fresh.length,
    rejectedByFeedback: kept.rejected.length,
    ...(kept.rejected.length ? { rejected: kept.rejected.map((f) => String(f?.text || '').slice(0, 120)) } : {}),
  }, { status: 200 });
}

export async function PATCH(request) {
  const session = ownerWriteSession(request);
  if (!session.ok) return session.response;
  const parsed = await parseJsonObject(request);
  if (!parsed.ok) return NextResponse.json(parsed.error, { status: parsed.status });
  const { body } = parsed;
  if (body.batch !== undefined) {
    return handleBatch(session.actor, body);
  }
  if (typeof body.id !== 'string' || !body.id) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'id required' }, { status: 400 });
  }
  /* PF-03：单条移除带 decision 时区分确认(ack)/不对(reject)。前端「不对」显式传 reject →
     落 owner+文本指纹负反馈，之后抽取过滤；确认(ack)/旧调用不带 decision，不记负反馈。 */
  if (body.decision !== undefined && body.decision !== 'ack' && body.decision !== 'reject') {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input', message: 'decision 需为 ack 或 reject' }, { status: 400 });
  }
  let candidate = null;
  if (body.decision === 'reject') {
    try { candidate = readPendingIndex().get(body.id) || null; }
    catch (_) { return NextResponse.json({ ok: false, object: 'error', code: 'extract.storage_error', message: '候选存储不可读' }, { status: 503 }); }
  }
  const r = removePending(session.actor, body.id);
  if (!r.ok) return NextResponse.json({ object: 'error', ...r }, { status: 503 });
  let negative = null;
  if (body.decision === 'reject' && r.removed && candidate && candidate.actor === session.actor) {
    negative = recordRejections(session.actor, [candidate.text]);
  }
  return NextResponse.json({
    object: 'extract-removed',
    removed: r.removed,
    ...(body.decision ? { decision: body.decision } : {}),
    ...(negative ? { negative: { ok: negative.ok === true, recorded: negative.recorded || 0 } } : {}),
  }, { status: 200 });
}

const MAX_BATCH = 100;

// 队列文件路径与 server/tomorrow/extractStore.js 保持一致。批量端点只**读**它做 owner/状态/版本判定；
// 所有写入仍走既有原语（removePending 带 owner 校验与候选管线撤回；ownerMemory.save 带同文去重），
// 不新增第二条写路径，避免与 extractStore 的锁语义分叉。
function pendingFilePath() {
  const dataDir = process.env.STORE_DATA_DIR || process.env.LEGACY_STORE_DIR || path.join(process.cwd(), '.data');
  return process.env.TOMORROW_EXTRACT_PATH || path.join(dataDir, 'extract-pending.json');
}

// 只读索引（id → 候选），格式校验与 extractStore.read() 对齐（version 1 + actor/id/text 完整 + 编号不重复）。
function readPendingIndex() {
  let state;
  try {
    state = JSON.parse(fs.readFileSync(pendingFilePath(), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return new Map();
    throw error;
  }
  if (state?.version !== 1 || !Array.isArray(state.pending)) throw new Error('候选存储格式或版本不受支持');
  const keys = state.pending.map((p) => {
    if (!p || typeof p.actor !== 'string' || !p.actor || typeof p.id !== 'string' || !p.id || typeof p.text !== 'string') {
      throw new Error('候选存储格式或版本不受支持');
    }
    return JSON.stringify([p.actor, p.id]);
  });
  if (new Set(keys).size !== keys.length) throw new Error('候选编号重复');
  return new Map(state.pending.map((p) => [p.id, p]));
}

// 确认（ack）→ 与单条「确认，进记忆」完全同路径的写入：记忆正文与单条一致，
// 同文去重保证「已写入但未移出」的半完成状态重试时不会重复记。
function acknowledgeCandidate(actor, candidate) {
  const body = {
    text: String(candidate.text || '').trim(),
    scope: 'global',
    subject: ['self', 'agent', 'other'].includes(candidate.subject) ? candidate.subject : 'self',
    certainty: 'confirmed',
    source: '对话抽取 · 你确认的',
    candidateId: candidate.id,
  };
  let result;
  try { result = ownerMemory(actor).save(undefined, body, true); }
  catch (_) { return { ok: false, code: 'memory.storage_error', error: '记忆写入失败，请重试' }; }
  if (!result.ok) return { ok: false, code: result.code || 'memory.storage_error', error: result.message || result.error || '记忆写入失败' };
  const saved = result.object === 'taboo-created' ? 'taboo' : (result.duplicate ? 'duplicate' : 'fact');
  return { ok: true, saved };
}

// 动力学事件与 POST /api/tomorrow/memory 同口径（每次成功确认一条）；失败不影响批量结果。
async function emitMemoryConfirmed(actor, text) {
  try {
    const { emit, EVENTS } = await import('@/server/tomorrow/dynamics/publish');
    await emit(EVENTS.MEMORY_CONFIRMED, { actor, text: String(text || '').slice(0, 120), at: Date.now() });
  } catch (_) { /* 动力学失败不影响批量确认 */ }
}

async function handleBatch(actor, body) {
  if (!Array.isArray(body.batch) || !body.batch.length || body.batch.length > MAX_BATCH) {
    return NextResponse.json({ object: 'error', code: 'demo.invalid_input',
      message: 'batch 需要 1..' + MAX_BATCH + ' 项，每项 {id, decision:"ack"|"reject", at?}' }, { status: 400 });
  }
  let byId;
  try { byId = readPendingIndex(); }
  catch (_) { return NextResponse.json({ ok: false, object: 'error', code: 'extract.storage_error', message: '候选存储不可读' }, { status: 503 }); }

  const results = [];
  for (const item of body.batch) {
    const id = item && typeof item.id === 'string' && item.id ? item.id : null;
    const decision = item && item.decision;
    if (!id || (decision !== 'ack' && decision !== 'reject')) {
      results.push({ id: id || null, decision: decision || null, ok: false, status: 'failed',
        code: 'demo.invalid_input', error: '每项需要 id 与 decision（ack 确认进记忆 / reject 不对）' });
      continue;
    }
    const candidate = byId.get(id);
    if (!candidate) {
      // 队列里已不存在：视为已处理过的重试（幂等成功，绝不重复写）。无法与「从未存在」区分，如实标注。
      results.push({ id, decision, ok: true, status: 'already', error: '候选已处理或不存在，未重复写入' });
      continue;
    }
    if (candidate.actor !== actor) {
      // 跨 owner 拒绝：别人的候选一律不碰、不落库。
      results.push({ id, decision, ok: false, status: 'failed', code: 'extract.owner_mismatch', error: '候选不属于当前账号' });
      continue;
    }
    if (item.at !== undefined && item.at !== candidate.at) {
      results.push({ id, decision, ok: false, status: 'failed', code: 'extract.version_mismatch', error: '候选已变化，请刷新后重试' });
      continue;
    }
    if (decision === 'reject') {
      const r = removePending(actor, id);
      if (!r.ok) {
        results.push({ id, decision, ok: false, status: 'failed', code: r.code || 'extract.storage_error', error: r.message || '移出候选失败，候选保留' });
        continue;
      }
      /* PF-03：批量「不对」同样落负反馈指纹（owner+归一文本，抽取时过滤）；写失败不影响已完成的移除，如实标注。 */
      const negative = r.removed ? recordRejections(actor, [candidate.text]) : null;
      results.push({ id, decision, ok: true, status: r.removed ? 'done' : 'already',
        ...(negative ? { negativeStored: negative.ok === true } : {}) });
      continue;
    }
    // ack：先写记忆（同文去重 → 重试不重复写），再移出候选；移出失败候选保留，重试只补移出。
    const saved = await acknowledgeCandidate(actor, candidate);
    if (!saved.ok) {
      results.push({ id, decision, ok: false, status: 'failed', code: saved.code, error: saved.error });
      continue;
    }
    await emitMemoryConfirmed(actor, candidate.text);
    const removed = removePending(actor, id);
    if (!removed.ok) {
      results.push({ id, decision, ok: false, status: 'failed', code: removed.code || 'extract.storage_error',
        error: '已写入记忆，但移出候选失败；候选保留，重试只补移出、不会重复记' });
      continue;
    }
    results.push({ id, decision, ok: true, status: 'done', saved: saved.saved });
  }

  const okCount = results.filter((r) => r.ok).length;
  const summary = {
    requested: results.length,
    ok: okCount,
    failed: results.length - okCount,
    acked: results.filter((r) => r.ok && r.decision === 'ack' && r.status === 'done').length,
    rejected: results.filter((r) => r.ok && r.decision === 'reject' && r.status === 'done').length,
    already: results.filter((r) => r.status === 'already').length,
  };
  return NextResponse.json({ object: 'extract-batch', results, summary }, { status: 200 });
}
