// Shared write boundary for collected input and confirmed transactions. Both paths
// use the same judgment and preserve the feedback journal's CAS/replay semantics.
import { calendarSourceOf, memorySourceOf, memoryVersionSourceOf, decideEventSource, planSourceOf } from '../tomorrow/judge/eventSource.js';
import { recordEvent, recordFeedbackEvent } from '../tomorrow/events/record.js';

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
