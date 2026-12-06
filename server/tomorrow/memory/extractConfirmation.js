import { createHash } from 'node:crypto';
import { listPending } from '../extractStore.js';
import { createSuppressionStore } from '../suppression.js';
import { currentAffirmedFacts } from '../memory.js';
import { factTextWithSlotNote } from './slots.js';

// Older Muse clients identify the selected candidate by (owner, text, subject).
// A missing/stale candidate must never silently turn a taboo into a fact.
export function confirmExtracted(actor, input) {
  if (input.source !== '对话抽取 · 你确认的' || input.certainty !== 'confirmed') return null;
  try {
    const pending = listPending(actor, {limit:100});
    const candidate = pending.find(item => item.text === input.text && item.scope === input.scope &&
      item.subject === input.subject && (!input.candidateId || item.id === input.candidateId));
    if (!candidate) return {ok:false, code:'conflict', message:'候选已改变，请刷新待确认列表'};
    if (candidate.type !== 'taboo') return null;
    // One revocable rule for each explicit acceptance. Replays must not renew its TTL.
    const id = 'sup-extract-' + createHash('sha256').update(JSON.stringify([actor,candidate.id])).digest('hex');
    const store = createSuppressionStore();
    const topic = candidate.text.slice(0,120);
    const write = store.create({id, actor, scope:'theme', topic, reason:'对话抽取 · 你确认的禁提'});
    const rule = write.ok ? write.rule : write.error?.code === 'suppression.conflict' ? store.get(actor,id) : null;
    if (!rule) return {ok:false, code:'storage_error', message:'禁提规则保存失败，请重试'};
    return {ok:true, object:'taboo-created', item:{id:rule.id, text:rule.topic, type:'taboo'}, duplicate:!write.ok};
  } catch {
    return {ok:false, code:'storage_error', message:'候选或禁提规则读取失败，请重试'};
  }
}

export function injectableFacts(actor, items) {
  const rules = createSuppressionStore().list(actor, {includeRevoked:false}).active;
  const blocked = new Set(rules.filter(r => r.scope === 'theme').map(r => r.topic));
  return currentAffirmedFacts(items).filter(f => !blocked.has(f.theme) && !blocked.has(f.text) && !blocked.has(f.text?.slice(0,120)))
    .map(f => (f.outdatedSlots?.length ? { ...f, text: factTextWithSlotNote(f) } : f)); // 部分过时的旧记忆加注"以新的为准"
}
