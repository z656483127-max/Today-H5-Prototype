// Capture source facts and let the event admission service classify and persist them.
import { submitEventSource } from '../judge/eventIntake.js';
import { planSourceOf } from '../judge/eventSource.js';

export function recordPlanConfirmed(input) {
  return submitEventSource(planSourceOf(input));
}

export function recordMemorySaved({ actor, fact }) {
  return submitEventSource({ actor, channel: 'memory', text: fact?.text || '', domain: fact?.domain,
    subject: fact?.subject || 'self', certainty: fact?.certainty || 'stated', factId: fact?.factId });
}

export function recordMemoryVersion({ actor, oldFact, newFact }) {
  return submitEventSource({ actor, channel: 'memory', version: true, text: oldFact?.text || '',
    domain: oldFact?.domain, subject: oldFact?.subject || 'self', factId: newFact?.factId });
}

export function recordTabooMoved({ actor, fact }) {
  return submitEventSource({ actor, channel: 'taboo', text: fact?.text || '', domain: fact?.domain, factId: fact?.factId });
}

export function recordCalendarSaved({ actor, entry }) {
  return submitEventSource({ actor, channel: 'calendar', text: entry?.title || entry?.text || '',
    when: entry?.when || entry?.startAt || entry?.start || null, entryId: entry?.id });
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
