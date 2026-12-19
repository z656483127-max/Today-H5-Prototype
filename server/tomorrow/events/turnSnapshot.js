// 二总融合 M3 轮次快照（2026-12-19，docs/erzong/SPEC-01）：每轮一行可复盘的结构化记录——
// 用的哪版提示（分层版本 + 各层哈希）、工作集各槽哈希与条数、本轮判定（意图/路由）、调了哪些工具、产生了哪些回执、耗时字数。
// 只存版本/哈希/计数/工具名，不存他的原话、不存模型回复正文（隐私同「记忆注入：」口径）。
// 纯函数零 IO；落库由 store/eventCommands.recordTurnSnapshotEvent 走 system 事件（前缀「轮次快照：」），写失败不阻断对话。
// 开关 TOMORROW_TURN_SNAPSHOT=1（默认关）。
import { createHash } from 'node:crypto';

export const TURN_SNAPSHOT_PREFIX = '轮次快照：';
export const TURN_SNAPSHOT_VERSION = 'turn-v1';

export function turnSnapshotEnabled(env = process.env) {
  return env.TOMORROW_TURN_SNAPSHOT === '1';
}

const str = (v, n = 60) => (v == null ? null : String(v).slice(0, n));

export function turnSnapshotOf({ turnId = null, conversationId = null, reply = null, tools = [], receipts = [], mode = null, chars = 0, startedAt = null, at = Date.now(), usage = null } = {}) {
  const r = reply && typeof reply === 'object' ? reply : {};
  const layers = r.promptLayers || null;
  const intent = r.intent && typeof r.intent === 'object' ? r.intent : null;
  const toolNames = (Array.isArray(tools) ? tools : []).map((t) => str(t && (t.name || t.tool) || t, 40)).filter(Boolean).slice(0, 20);
  const receiptKinds = {};
  for (const x of Array.isArray(receipts) ? receipts : []) {
    const k = str(x && (x.kind || x.event || x.type), 40);
    if (k) receiptKinds[k] = (receiptKinds[k] || 0) + 1;
  }
  const row = {
    v: TURN_SNAPSHOT_VERSION,
    turnId: str(turnId, 80),
    conversationId: str(conversationId, 80),
    prompt: layers ? {
      version: layers.version || null,
      core: layers.core ? { source: layers.core.source, hash: layers.core.hash } : null,
      sceneHash: layers.sceneHash || null,
      hash: layers.hash || null,
      workingSet: layers.workingSet ? { version: layers.workingSet.version, hash: layers.workingSet.hash, hashes: layers.workingSet.hashes, counts: layers.workingSet.counts } : null,
    } : null,
    decision: intent ? { intent: str(intent.intent, 30), decision: str(intent.decision, 30), route: str(intent.routeId || intent.route || intent.reason, 60) } : null,
    ...(r.decisionShadow ? { shadow: { agree: !!r.decisionShadow.agree, diffs: (r.decisionShadow.diffs || []).slice(0, 6), mode: str(r.decisionShadow.plan && r.decisionShadow.plan.mode, 20) } } : {}),
    mode: str(mode, 20),
    tools: toolNames,
    receipts: receiptKinds,
    chars: Number(chars) || 0,
    ms: Number.isFinite(Number(startedAt)) ? Math.max(0, Number(at) - Number(startedAt)) : null,
    tokens: usage && typeof usage === 'object' ? { in: Number(usage.prompt_tokens || usage.input) || 0, out: Number(usage.completion_tokens || usage.output) || 0, cached: Number(usage.prompt_cache_hit_tokens || usage.cached) || 0 } : null,
  };
  return { ...row, hash: createHash('sha256').update(JSON.stringify(row)).digest('hex').slice(0, 16) };
}

export function turnSnapshotText(snap) {
  if (!snap || !snap.hash) return '';
  return (TURN_SNAPSHOT_PREFIX + JSON.stringify(snap)).slice(0, 4000);
}
