// Capture source facts and let the event admission service classify and persist them.
import { submitEventSource } from '../judge/eventIntake.js';
import { calendarSourceOf, memorySourceOf, memoryVersionSourceOf, planSourceOf } from '../judge/eventSource.js';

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
