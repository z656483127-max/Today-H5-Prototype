// Capture source facts and let the event admission service classify and persist them.
import { submitEventSource } from '../judge/eventIntake.js';
import { calendarSourceOf, chatSourceOf, memorySourceOf, memoryVersionSourceOf, planSourceOf, voiceSourceOf } from '../judge/eventSource.js';

export function recordPlanConfirmed(input) {
  return submitEventSource(planSourceOf(input));
}

export function recordMemorySaved(input) {
  return submitEventSource(memorySourceOf(input));
}

export function recordMemoryVersion(input) {
  return submitEventSource(memoryVersionSourceOf(input));
}

export function recordTabooMoved({ actor, fact }) {
  return submitEventSource({ actor, channel: 'taboo', text: fact?.text || '', domain: fact?.domain, factId: fact?.factId });
}

export function recordCalendarSaved(input) {
  return submitEventSource(calendarSourceOf(input));
}

export function recordRelationSaved({ actor, edge }) {
  const names = [edge?.from, edge?.to].filter(Boolean);
  return submitEventSource({ actor, channel: 'relation',
    text: names.filter(name => name !== '我' && name !== actor).join('与') || edge?.note || '',
    edgeId: edge?.id || names.join('|') });
}

export function recordFeedbackSaved({ actor, fb, allowReplay = true }) {
  return submitEventSource({ actor, channel: 'feedback', fb, allowReplay });
}

export function recordRetrievalEvents({ actor, items }) {
  const ids = (items || []).map(item => item?.factId).filter(Boolean);
  if (!ids.length) return { ok: false, skipped: true };
  return submitEventSource({ actor, channel: 'system', text: '检索命中：' + ids.join(',') });
}

// KG-04 1 跳埋点：R1b 命中的事实 → system 事件（前缀固定、只存 factId，不存问句原文——隐私，research §4-问题6 解法2）。
// 用途：线上命中率可度量（scripts/ops/kg-hop-stats.mjs 按前缀统计），不改 `检索命中：` 格式（G4 消费侧按该前缀解析）。
export const HOP_EVENT_PREFIX = '图谱一跳命中：';
export function recordGraphHopEvents({ actor, trace }) {
  const rows = (Array.isArray(trace) ? trace : []).filter((t) => t && t.path === 'R1b' && Array.isArray(t.factIds) && t.factIds.length);
  if (!rows.length) return { ok: false, skipped: true };
  const text = HOP_EVENT_PREFIX + rows.map((t) => t.factIds.join(',')).join(';');
  return submitEventSource({ actor, channel: 'system', text });
}

// P0-1 信息入口生产者：聊天/语音轮次原文进事件层（channel=chat|voice，带 turn 锚点与轮级幂等键）。
// 此前 record.js 的候选通道声明了 chat/voice，但生产侧没有写入者 → 事件层对这两类信息完全不可见。
export function recordChatTurn(input) {
  return submitEventSource(chatSourceOf(input));
}

export function recordVoiceTurn(input) {
  return submitEventSource(voiceSourceOf(input));
}
