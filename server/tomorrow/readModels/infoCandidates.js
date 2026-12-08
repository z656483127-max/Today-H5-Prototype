// infoCandidates.js —— 「该不该给」判断的候选面扩容（P0-2，L3 读取模型）。
//
// 断点（infoflow 审计 2026-12-08，主仓 c03c958）：feed/push 的候选面只有 plan 任务
// （readModels/feed.js 过滤 taskType='plan' && result.title），记忆/关系/日历/情绪只做上下文/修正，
// 从不进入「该不该给」判断。本模块把四类信息整理成候选，复用既有显著度口径
// （taskSalience.dateAnchorAhead 的时间锚 + judge4 同一四参数链 judgeWithState/canFilter），
// 输出与任务判定同形的 decision（give_now/give_brief/later/skip），供 feed 读取模型与
// push 观察期复用；不新增独立评分体系、不写库（GET 零写入）。
//
// 口径：
//   · memory   —— 已确认/陈述的记忆里写到的具体日子（生日/纪念日/考试…7 天内）→ 临近才给；
//   · relation —— 核心/周边关系里超过一周没动静的人 → 问一句近况；
//   · calendar —— 未来 7 天内的日程（今天/即将）→ 提示当天的事；
//   · emotion  —— 今天由聊天/语音自述事件派生的 mood/bodyState（负向）→ 关心一句。
// 每类候选都带 anchor（factId/edgeId/entryId/自述时间）作为原文锚点，便于追溯与删除。
import { createHash } from 'node:crypto';
import { createCalendarStore } from '../calendarStore.js';
import { createMemoryStore, currentAffirmedFacts } from '../memory.js';
import { createRelationStore } from '../relationGraph.js';
import { readDayState } from '../events/state.js';
import { localDayKey } from '../events/identity.js';
import { dateAnchorAhead } from '../taskSalience.js';
import { ruleTag } from '../judge/itemTags.js';
import { judgeWithState, canFilter } from '../judge/decide.js';
import { VERDICT_TO_DECISION } from '../judge/judge4.js';

export const INFO_SOURCES = Object.freeze(['memory', 'relation', 'calendar', 'emotion']);
export const INFO_MAX_CANDIDATES = 16;
const MAX_PER_SOURCE = 6;
const DAY = 86400e3;
const HOUR = 3600e3;
const positiveMood = /开心|高兴|兴奋|心情好|满足|期待/;

const idOf = (source, key) => 'info-' + source + '-' + createHash('sha256').update(String(source) + '|' + String(key)).digest('hex').slice(0, 12);
const msOf = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const ms = typeof value === 'number' ? value : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
};

function bizDay(ms) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' })
      .format(new Date(ms));
  } catch { return null; }
}
function bizTime(ms) {
  try {
    return new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hour12: false })
      .format(new Date(ms));
  } catch { return null; }
}
function dayOffsetOf(target, now) {
  const a = bizDay(target), b = bizDay(now);
  if (!a || !b) return null;
  const ms = Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z');
  return Math.round(ms / DAY);
}
function dayLabel(offset) {
  if (offset === null) return '';
  if (offset < 0) return '已过去 ' + (-offset) + ' 天';
  if (offset === 0) return '今天';
  return '还有 ' + offset + ' 天';
}

// ---------------- 采集（每源独立降级：一路存储坏了不拖垮其它候选） ----------------
function calendarCandidates({ actor, now }) {
  let entries = [];
  try { entries = createCalendarStore().list({ actor }) || []; } catch { entries = []; }
  const out = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    const title = typeof entry?.title === 'string' ? entry.title.trim() : '';
    const startAt = msOf(entry?.startAt);
    if (!title || startAt === null) continue;
    // 过去 2 小时内的仍值得说（刚发生/正在进行），7 天外的先不给。
    if (startAt < now - 2 * HOUR || startAt > now + 7 * DAY) continue;
    const offset = dayOffsetOf(startAt, now);
    const tags = ruleTag(title);
    out.push({
      id: idOf('calendar', entry.id || title + '|' + startAt),
      source: 'calendar',
      title: title.slice(0, 60),
      text: '日程：' + title + (offset === null ? '' : '（' + dayLabel(offset) + (bizTime(startAt) ? ' ' + bizTime(startAt) : '') + '）'),
      dueAt: startAt,
      anchor: { entryId: entry.id || null, startAt: entry.startAt },
      tags: { ...tags, rel: 'core', imp: offset !== null && offset <= 1 ? 'mid' : tags.imp },
      salience: {
        weight: startAt < now ? 1 : offset === 0 ? 0.95 : offset === 1 ? 0.75 : 0.45,
        phase: startAt < now ? 'due' : offset === 0 ? 'today' : 'upcoming',
        label: offset === 0 ? '今天的日程' : offset !== null ? (offset === 1 ? '明天的日程' : '未来 7 天的日程') : '临近的日程',
        urgency: offset !== null && offset <= 1 ? 'today' : 'week',
      },
    });
  }
  return out.slice(0, MAX_PER_SOURCE);
}

function memoryCandidates({ actor, now }) {
  let facts = [];
  try {
    const listed = createMemoryStore().list({ actor, scope: 'global' });
    if (listed && listed.ok) facts = currentAffirmedFacts(listed.items || []);
  } catch { facts = []; }
  const out = [];
  for (const fact of Array.isArray(facts) ? facts : []) {
    if ((fact?.type || 'fact') !== 'fact') continue;
    if (!['stated', 'confirmed'].includes(fact?.certainty || 'stated')) continue;
    const text = typeof fact?.text === 'string' ? fact.text.trim() : '';
    if (!text) continue;
    const ahead = dateAnchorAhead(text, { now, within: 7 });
    if (!ahead) continue;
    const tags = ruleTag(text);
    out.push({
      id: idOf('memory', fact.factId || text),
      source: 'memory',
      title: text.slice(0, 40),
      text: '记忆里的日子：' + text + (ahead.days === 0 ? '（就是今天）' : '（' + dayLabel(ahead.days) + (ahead.yearly ? '·每年' : '') + '）'),
      dueAt: null,
      anchor: { factId: fact.factId || null, days: ahead.days, yearly: ahead.yearly === true },
      tags: { ...tags, rel: 'core', imp: ahead.days <= 1 ? 'high' : tags.imp },
      salience: {
        weight: ahead.days === 0 ? 1 : Math.max(0.35, 1 - ahead.days / 8),
        phase: ahead.days === 0 ? 'today' : 'upcoming',
        label: ahead.days === 0 ? '记忆里的今天' : '记忆里临近的日子',
        urgency: ahead.days <= 7 ? 'week' : 'later',
      },
    });
  }
  return out.slice(0, MAX_PER_SOURCE);
}

const SELF_NAMES = new Set(['我', '本人', '自己']);
function otherPartyOf(edge, actor) {
  const from = String(edge?.from || '').trim(), to = String(edge?.to || '').trim();
  const self = (name) => !name || name === actor || SELF_NAMES.has(name);
  if (self(from) && !self(to)) return to;
  if (self(to) && !self(from)) return from;
  return from && from !== to ? from : to;
}

function relationCandidates({ actor, now }) {
  let groups = null;
  try { groups = createRelationStore().grouped(actor); } catch { groups = null; }
  if (!groups || !groups.ok) return [];
  const out = [];
  for (const depth of ['core', 'peripheral']) {
    for (const edge of Array.isArray(groups.groups?.[depth]) ? groups.groups[depth] : []) {
      const other = otherPartyOf(edge, actor);
      if (!other || other === actor || SELF_NAMES.has(other)) continue;
      const touched = msOf(edge?.updatedAt) ?? msOf(edge?.createdAt);
      // 近关系一周没动静才问（新建立的关系不催）。
      if (touched !== null && now - touched < 7 * DAY) continue;
      const ageDays = touched === null ? null : Math.floor((now - touched) / DAY);
      const label = edge?.label ? String(edge.label) : '';
      const tags = ruleTag(other + ' ' + (label || (depth === 'core' ? '重要的人' : '朋友')));
      out.push({
        id: idOf('relation', edge?.id || depth + '|' + other),
        source: 'relation',
        title: other.slice(0, 40),
        text: '好久没听你提「' + other + '」了' + (ageDays !== null ? '（约 ' + ageDays + ' 天）' : '') + '，要不要问一句近况？',
        dueAt: null,
        anchor: { edgeId: edge?.id || null, depth, other },
        tags: { ...tags, rel: depth === 'core' ? 'core' : depth === 'peripheral' ? 'mid' : 'low', imp: depth === 'core' ? 'mid' : 'low' },
        salience: {
          weight: depth === 'core' ? 0.7 : 0.4,
          phase: 'open',
          label: depth === 'core' ? '核心关系近况' : '周边关系近况',
          urgency: 'later',
        },
      });
    }
  }
  return out.slice(0, MAX_PER_SOURCE);
}

function emotionCandidates({ actor, now }) {
  let values = {};
  try {
    // 与 feed 读取同一「此刻」口径：自述按 now 所在本地日的 day_state 取（生产 now=Date.now()）。
    const ds = readDayState({ actor, dayKey: localDayKey(now), fields: ['mood', 'bodyState'] });
    if (ds && ds.ok) values = ds.values || {};
  } catch { values = {}; }
  const out = [];
  for (const field of ['mood', 'bodyState']) {
    const entry = values[field];
    if (!entry || typeof entry !== 'object') continue;
    const value = typeof entry.value === 'string' ? entry.value.trim() : '';
    const at = msOf(entry.at);
    if (!value || at === null) continue;
    // 只认今天的自述；正向情绪不硬关心（不把开心当成需要干预）。
    if (now - at > 24 * HOUR) continue;
    if (field === 'mood' && positiveMood.test(value)) continue;
    const tags = ruleTag(value);
    out.push({
      id: idOf('emotion', field + '|' + value + '|' + at),
      source: 'emotion',
      title: '今天你的自述',
      text: field === 'mood'
        ? '今天你说过「' + value + '」——要不要说说怎么了？'
        : '今天你说过「' + value + '」——先照顾一下自己。',
      dueAt: null,
      anchor: { field, value, at: entry.at, origin: 'chat/voice 自述事件' },
      tags: { ...tags, rel: 'core', imp: 'mid', cap: 'low', ctx: ['居家', '休息'] },
      salience: { weight: 0.9, phase: 'today', label: '今天的情绪自述', urgency: 'today' },
    });
  }
  return out.slice(0, MAX_PER_SOURCE);
}

const COLLECTORS = Object.freeze({
  memory: memoryCandidates,
  relation: relationCandidates,
  calendar: calendarCandidates,
  emotion: emotionCandidates,
});

// 采集：只读、每源独立降级（失败=该源空，不伪造候选）；结果按显著度权重排序后截断。
export function collectInfoCandidates({ actor, now = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'info.actor_required', candidates: [] };
  const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
  const candidates = [];
  const sources = {};
  for (const source of INFO_SOURCES) {
    let rows = [];
    try { rows = COLLECTORS[source]({ actor, now: nowMs }) || []; }
    catch { rows = []; }
    sources[source] = Array.isArray(rows) ? rows.length : 0;
    for (const row of Array.isArray(rows) ? rows : []) {
      if (row && row.id && row.text) candidates.push(row);
    }
  }
  candidates.sort((a, b) => (b.salience?.weight ?? 0) - (a.salience?.weight ?? 0)
    || (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)
    || String(a.id).localeCompare(String(b.id)));
  return { ok: true, candidates: candidates.slice(0, INFO_MAX_CANDIDATES), sources };
}

const emptyCounts = () => ({ give_now: 0, give_brief: 0, later: 0, skip: 0 });
const DELIVERY_ACTION = Object.freeze({ give_now: 'present', give_brief: 'present', later: 'wait', skip: 'withhold' });

// 单条候选 → 与任务判定同形的四态裁决：复用 judgeWithState（judge4 同一参数链）与产品层重映射
// （关系太远不再「不给」→ 延后；状态来源不足以筛掉 → 只改形态）。
export function judgeInfoCandidate(candidate, ctx) {
  const tags = candidate.tags || ruleTag(candidate.text || candidate.title || '');
  const importanceMode = ctx?.importanceMode || 'legacy';
  const judged = judgeWithState(tags, ctx.state, { importanceMode, text: candidate.text || candidate.title || '' });
  let verdict = judged.verdict;
  if (verdict === 'drop' && judged.code === 'REL_TOO_FAR') verdict = 'defer';
  if (verdict === 'defer' && judged.decidedBy && !canFilter(judged.decidedBy, ctx.state)) verdict = 'reform';
  // 用户偏好「简洁」与任务口径一致：只把 keep 降为一句话，不筛掉信息。
  if (verdict === 'keep' && ctx?.concise) verdict = 'reform';
  const decision = VERDICT_TO_DECISION[verdict] || 'skip';
  const decideStep = (judged.steps || []).find((step) => step.status === 'decide');
  const reason = [candidate.salience?.label, decideStep?.text].filter(Boolean).join('；') || '规则判断';
  return {
    id: candidate.id,
    source: candidate.source,
    title: candidate.title,
    text: candidate.text,
    dueAt: candidate.dueAt ?? null,
    anchor: candidate.anchor || null,
    salience: candidate.salience || null,
    decision,
    deliveryAction: DELIVERY_ACTION[decision] || 'withhold',
    reason,
    judgment: {
      kind: 'info',
      engine: 'judge4',
      verdict,
      decision,
      form: verdict === 'reform' ? 'one' : 'full',
      code: judged.code,
      importance: judged.importance,
      reasons: judged.modifiers || [],
      steps: judged.steps || [],
      tags: { imp: tags.imp, cap: tags.cap, ctx: tags.ctx, rel: tags.rel },
      params: ctx.state?.params ? { capacity: ctx.state.params.capacity, context: ctx.state.params.context,
        relation: ctx.state.params.relation, timing: ctx.state.params.timing, source: { ...ctx.state.source } } : null,
    },
  };
}

export function judgeInfoCandidates({ candidates = [], ctx } = {}) {
  if (!ctx || typeof ctx !== 'object') return { ok: false, code: 'info.context_required', items: [], counts: emptyCounts(), sources: {} };
  const items = [];
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    try { items.push(judgeInfoCandidate(candidate, ctx)); } catch { /* 单条候选判断失败不拖垮整面 */ }
  }
  items.sort((a, b) => (b.salience?.weight ?? 0) - (a.salience?.weight ?? 0)
    || (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)
    || String(a.id).localeCompare(String(b.id)));
  const counts = emptyCounts();
  const bySource = {};
  for (const item of items) {
    counts[item.decision] += 1;
    bySource[item.source] = (bySource[item.source] || 0) + 1;
  }
  return { ok: true, items, counts, bySource };
}

// 读口径：采集 + 判断（feed/push 观察期共用）。ctx 缺省时只返回未判候选（不伪造决策）。
export function readInfoCandidates({ actor, ctx = null, now = Date.now() } = {}) {
  const collected = collectInfoCandidates({ actor, now });
  if (!collected.ok) return { ...collected, items: [], counts: emptyCounts() };
  if (!ctx) return { ok: true, items: collected.candidates, raw: true, counts: emptyCounts(), sources: collected.sources };
  const judged = judgeInfoCandidates({ candidates: collected.candidates, ctx });
  return { ...judged, sources: collected.sources };
}
