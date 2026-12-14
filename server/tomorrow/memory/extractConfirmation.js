import { createHash } from 'node:crypto';
import { listPending } from '../extractStore.js';
import { filterRejectedFacts } from '../extractNegative.js';
import { createSuppressionStore } from '../suppression.js';
import { currentAffirmedFacts, createMemoryStore } from '../memory.js';
import { factTextWithSlotNote, isKnownFact } from './slots.js';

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

// cc 2026-12-06 分类→存储断点（按 Today 原版：记忆带「来源 / 主题 / 时间」三层标签）：抽取给候选打了 domain，
// 确认入库时却被丢掉 → 夜间按分类整理、注入索引分组、发现层主题都拿不到全局事实的分类。确认时从候选把分类带上。
function pendingCandidate(actor, input) {
  if (!input || input.source !== '对话抽取 · 你确认的') return null;
  try {
    return listPending(actor, {limit:100}).find(item => item.text === input.text && item.scope === input.scope &&
      item.subject === input.subject && (!input.candidateId || item.id === input.candidateId)) || null;
  } catch { return null; }
}

export function candidateDomain(actor, input) {
  const c = pendingCandidate(actor, input);
  return c && typeof c.domain === 'string' && c.domain.trim() ? c.domain.trim() : null;
}

// 记忆架构补强 #1/#2：确认入库时把候选上抽取出的主题与目标类带上（此前只带 domain，
// 主题/目标在「确认」这一步被丢掉，实数据因此全平铺）。没有对应候选时返回空对象，不改写用户输入。
export function candidateLabels(actor, input) {
  const c = pendingCandidate(actor, input);
  if (!c) return {};
  return {
    ...(typeof c.domain === 'string' && c.domain.trim() ? { domain: c.domain.trim() } : {}),
    ...(typeof c.topic === 'string' && c.topic ? { topic: c.topic } : {}),
    ...(c.type === 'goal' || c.goal === true ? { goal: true } : {}),
    ...(c.type === 'goal' && typeof c.goalReason === 'string' && c.goalReason ? { goalReason: c.goalReason } : {}),
    ...(c.timeContext ? { timeContext: c.timeContext } : {}),
    ...(c.timeUnconfirmed ? { timeUnconfirmed: true } : {}),
  };
}

// P0-B：确认「更正候选」时带上旧冲突事实 factId（候选入队时由确定性对账写入 conflictWith）；
// 确认入库后由保存层让旧说法失效（不删历史；槽位已自动处理的会幂等跳过）。普通候选无此字段。
export function candidateConflictWith(actor, input) {
  const c = pendingCandidate(actor, input);
  return c && Array.isArray(c.conflictWith) ? c.conflictWith.filter((x) => typeof x === 'string').slice(0, 8) : [];
}

export function injectableFacts(actor, items) {
  const rules = createSuppressionStore().list(actor, {includeRevoked:false}).active;
  const blocked = new Set(rules.filter(r => r.scope === 'theme').map(r => r.topic));
  return currentAffirmedFacts(items).filter(f => !blocked.has(f.theme) && !blocked.has(f.text) && !blocked.has(f.text?.slice(0,120)))
    .map(f => (f.outdatedSlots?.length ? { ...f, text: factTextWithSlotNote(f) } : f)); // 部分过时的旧记忆加注"以新的为准"
}

// 候选入队前去掉"记忆里已经有了"的（Mem0 NOOP；cc 2026-12-06 全链审计）。只比"关于我"的候选与
// 当前有效的全局记忆；读记忆失败 = 原样放行（宁可多问一次，不因读失败吞掉新信息）。
// PF-03（呈现→反馈审计 2026-12-08）：先按 owner 过滤用户点过「不对」的负反馈指纹，再比已确认记忆——
// 否则同一句话再抽取会原样重现，"不对"永远无效。负反馈读失败同样原样放行。
export function withoutKnownFacts(actor, facts) {
  if (!Array.isArray(facts) || !facts.length) return { facts: Array.isArray(facts) ? facts : [], known: [], rejected: [] };
  const negative = filterRejectedFacts(actor, facts);
  facts = negative.facts;
  const rejected = negative.rejected;
  if (!facts.length) return { facts, known: [], rejected };
  let memory = [];
  try {
    const g = createMemoryStore().list({ actor, scope: 'global' });
    memory = g.ok ? currentAffirmedFacts(g.items).filter(f => (f.subject || 'self') === 'self' && f.type !== 'taboo') : [];
  } catch { return { facts, known: [], rejected }; }
  if (!memory.length) return { facts, known: [], rejected };
  const keep = [], known = [];
  for (const f of facts) {
    const self = !f?.subject || f.subject === 'self';
    (self && f?.type !== 'taboo' && isKnownFact(f?.text, memory) ? known : keep).push(f);
  }
  return { facts: keep, known, rejected };
}
