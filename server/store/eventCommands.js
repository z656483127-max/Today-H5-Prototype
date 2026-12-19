// Shared write boundary for collected input and confirmed transactions. Both paths
// use the same judgment and preserve the feedback journal's CAS/replay semantics.
import { calendarSourceOf, chatSourceOf, memorySourceOf, memoryVersionSourceOf, decideEventSource, planSourceOf, voiceSourceOf } from '../tomorrow/judge/eventSource.js';
import { recordEvent, recordFeedbackEvent } from '../tomorrow/events/record.js';
import { injectionAuditText } from '../tomorrow/memory/injectionSnapshot.js';
import { turnSnapshotText } from '../tomorrow/events/turnSnapshot.js';
export { retireChatTurnEvents } from '../tomorrow/events/record.js';

export function commitEventDecision(decision) {
  if (decision.ok === false) return decision;
  if (decision.kind === 'feedback') return recordFeedbackEvent(decision.event);
  return recordEvent(decision.event, decision.options);
}

export function recordPlanConfirmed(input) {
  return commitEventDecision(decideEventSource(planSourceOf(input)));
}

export function recordFeedbackSaved({ actor, fb, allowReplay = true }) {
  return commitEventDecision(decideEventSource({ actor, channel: 'feedback', fb, allowReplay }));
}

export function recordCalendarSaved(input) {
  return commitEventDecision(decideEventSource(calendarSourceOf(input)));
}

export function recordMemorySaved(input) {
  return commitEventDecision(decideEventSource(memorySourceOf(input)));
}

export function recordMemoryVersion(input) {
  return commitEventDecision(decideEventSource(memoryVersionSourceOf(input)));
}

// R-01（事件层 P1 唯一主链，2026-12-09）：聊天/语音轮原文事件的**唯一**生产入口。
//   application/chat.js beginChat → recordChatTurn/recordVoiceTurn → decideEventSource 判型 → recordEvent。
// 163 分支曾在 chat/turn.js::openChatTurn 里另写一套（events/record.recordUtteranceEvent，sourceKey
// utterance:chat:…），与这里的 chat|<conv>|<turnId>|user 不同键 → 同一句话写两行（线上 136 轮 = 272 条）；
// 该第二套已删除，并删掉 events/ingest.js 里的同名重复定义（R-07）。勿再新增第二套写入器。
// sourceKey 由会话轮/语音笔记派生，重放幂等；事件带 T1-T9 标签、anchor 锚点与行为/日状态投影。
export function recordChatTurn(input) {
  return commitEventDecision(decideEventSource(chatSourceOf(input)));
}

export function recordVoiceTurn(input) {
  return commitEventDecision(decideEventSource(voiceSourceOf(input)));
}

// P0-3 注入快照审计（2026-12-13）：把每轮记忆注入快照落一条 system 事件（前缀「记忆注入：」）。
// 不走 judge 判型（纯审计观察，同 cascadeDelete 的「删除：」事件），sourceKey 按 会话+轮 派生 → 重放幂等；
// 只存哈希与计数/检索 factId，不存问句原文。写失败不阻断对话（调用方 try/catch）。
export function recordInjectionEvent({ actor, conversationId = null, turnId = null, snapshot = null } = {}) {
  if (!actor || !snapshot || !snapshot.hash) return { ok: false, skipped: true };
  const text = injectionAuditText(snapshot);
  if (!text) return { ok: false, skipped: true };
  try {
    return recordEvent({
      actor,
      channel: 'system',
      text,
      depth: 'shallow',
      publish: false,
      sourceKey: 'memory-inject:' + String(conversationId || 'main') + ':' + String(turnId || ''),
    });
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}

// 二总融合 M3：轮次快照落 system 事件（只含版本/哈希/计数/工具名；sourceKey 按 会话+轮 派生，重放幂等）。
export function recordTurnSnapshotEvent({ actor, conversationId = null, turnId = null, snapshot = null } = {}) {
  if (!actor || !snapshot || !snapshot.hash) return { ok: false, skipped: true };
  const text = turnSnapshotText(snapshot);
  if (!text) return { ok: false, skipped: true };
  try {
    return recordEvent({ actor, channel: 'system', text, depth: 'shallow', publish: false, sourceKey: 'turn-snapshot:' + String(conversationId || 'main') + ':' + String(turnId || '') });
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) };
  }
}
