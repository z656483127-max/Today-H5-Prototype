// Shared write boundary for collected input and confirmed transactions. Both paths
// use the same judgment and preserve the feedback journal's CAS/replay semantics.
import { calendarSourceOf, chatSourceOf, memorySourceOf, memoryVersionSourceOf, decideEventSource, planSourceOf, voiceSourceOf } from '../tomorrow/judge/eventSource.js';
import { recordEvent, recordFeedbackEvent } from '../tomorrow/events/record.js';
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

// P0-1：信息入口（聊天/语音原文）事件生产者。与 memory/系统事件的写法一致：
// decideEventSource 判型 → recordEvent 持久化；sourceKey 由会话轮/语音笔记派生，重放幂等。
export function recordChatTurn(input) {
  return commitEventDecision(decideEventSource(chatSourceOf(input)));
}

export function recordVoiceTurn(input) {
  return commitEventDecision(decideEventSource(voiceSourceOf(input)));
}
