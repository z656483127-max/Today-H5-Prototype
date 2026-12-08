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

// P0-1 信息入口生产者：聊天/语音轮次原文进事件层（channel=chat|voice，带 turn 锚点与轮级幂等键）。
// 此前 record.js 的候选通道声明了 chat/voice，但生产侧没有写入者 → 事件层对这两类信息完全不可见。
export function recordChatTurn(input) {
  return submitEventSource(chatSourceOf(input));
}

export function recordVoiceTurn(input) {
  return submitEventSource(voiceSourceOf(input));
}
