// Interpret a business observation before projecting it. Direct event callers with their
// own dimensions still use the same A9 classification at the recordEvent boundary.
import { createHash } from 'node:crypto';
import { buildTags, depthOf } from './behaviorTag.js';
import { dueOf } from '../dueTime.js';

function relationProjections(tags) {
  return tags.T2.value.filter(person => person?.name).map(person => ({ target: 'relation', targetId: person.name }));
}

function classifyFeedback({ actor, fb, allowReplay }) {
  if (!fb?.feedbackId) return { ok: false, code: 'invalid_input' };
  const tags = buildTags({ text: '', channel: 'feedback' });
  const payload = Object.keys(fb).sort().map(key => [key, fb[key]]);
  tags.T4.feedbackDigest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const label = fb.kind === 'rating'
    ? '反馈：' + (fb.rating || '') + (Array.isArray(fb.reasons) && fb.reasons.length ? '（' + fb.reasons.join('、') + '）' : '')
    : (fb.emoji ? '反应：' + fb.emoji : '反馈');
  return { kind: 'feedback', event: { actor, feedbackId: fb.feedbackId, allowReplay, text: fb.comment || label,
    occurredAt: fb.createdAt || undefined, recordedAt: fb.createdAt || undefined, tags,
    depth: depthOf({ tags, channel: 'feedback' }) } };
}

export function decideEventSource(source) {
  const { actor, channel, text, when, subject, domain, factId } = source;
  if (channel === 'feedback') return classifyFeedback(source);
  let tagText = text, trust = 'spoken', tagDomain = domain;
  if (channel === 'plan') trust = 'confirmed';
  if (channel === 'memory' && source.certainty === 'inferred') trust = 'inferred';
  if (channel === 'calendar') { trust = 'calendar'; tagDomain = 'calendar'; }
  if (channel === 'system') { trust = 'system'; tagText = '被检索的记忆'; }
  const tags = buildTags({ text: tagText, when, domain: tagDomain, trust, channel, subject });
  const project = [];
  const event = { actor, channel, text, tags, project, occurredAt: new Date().toISOString() };
  const links = {};
  switch (channel) {
    case 'plan': {
      tags.T6 = { value: 'mid', why: '任务级重要度（待 valueOrder）', source: 'rule' };
      if (source.taskId) project.push({ target: 'task', targetId: source.taskId });
      const due = when ? dueOf(when) : null;
      if (due?.precision === 'minute' && source.taskId) project.push({ target: 'calendar', targetId: source.taskId });
      project.push(...relationProjections(tags), { target: 'state', targetId: 'load' });
      event.occurredAt = due?.dueAt || event.occurredAt;
      event.evidence = source.evidence;
      event.freshUntil = source.freshUntil;
      links.taskId = source.taskId;
      break;
    }
    case 'memory':
      if (factId) project.push({ target: 'memory', targetId: factId });
      if (source.version) {
        event.forceNew = true;
        links.previousMemory = 'exact';
      } else {
        tags.T4 = { ...tags.T4, subject, certainty: source.certainty,
          trust: source.certainty === 'denied' ? 'denied' : tags.T4.trust };
        if (subject === 'other') project.push(...relationProjections(tags));
        project.push({ target: 'insight', targetId: 'portrait' });
        event.memoryId = factId;
      }
      break;
    case 'taboo':
      if (factId || text) project.push({ target: 'taboo', targetId: factId || 'suppression:' + text.slice(0, 60) });
      links.previousMemory = 'contains';
      break;
    case 'calendar':
      if (source.entryId) project.push({ target: 'calendar', targetId: String(source.entryId) });
      if (when) event.occurredAt = tags.T3.value;
      break;
    case 'relation':
      if (source.edgeId) project.push({ target: 'relation', targetId: source.edgeId });
      break;
    case 'system': event.forceNew = true; break;
    default: return { ok: false, code: 'invalid_input' };
  }
  event.depth = depthOf({ hasProjection: !!source.version || project.length > 0, tags, channel });
  return { kind: 'observation', event, options: { planRunText: source.planRunText, links } };
}

export function calendarSourceOf({ actor, entry }) {
  return { actor, channel: 'calendar', text: entry?.title || entry?.text || '',
    when: entry?.when || entry?.startAt || entry?.start || null, entryId: entry?.id };
}

export function planSourceOf({ actor, run, task }) {
  const draft = run?.draft || {};
  const items = Array.isArray(draft.items) ? draft.items : [];
  const evidence = draft.evidence || task?.result?.evidence;
  return { channel: 'plan', actor, taskId: task?.id,
    text: items.map(item => item?.what || '').filter(Boolean).join('；') || task?.name || '',
    when: items[0]?.when || null, planRunText: run?.text,
    evidence: evidence?.sourceText && run?.id && !evidence.sourceFingerprint
      ? { ...evidence, sourceFingerprint: 'run:' + run.id } : evidence,
    freshUntil: task?.result?.freshUntil || evidence?.freshUntil };
}

export function memorySourceOf({ actor, fact }) {
  return { actor, channel: 'memory', text: fact?.text || '', domain: fact?.domain,
    subject: fact?.subject || 'self', certainty: fact?.certainty || 'stated', factId: fact?.factId };
}

export function memoryVersionSourceOf({ actor, oldFact, newFact }) {
  return { actor, channel: 'memory', version: true, text: oldFact?.text || '',
    domain: oldFact?.domain, subject: oldFact?.subject || 'self', factId: newFact?.factId };
}
