// 工作域生成管线（2026-12-14 工作闭环，L4）：固定 6 步，不跳——
//   ① Resolve（按 owner 读真实来源，产出 sources[] 带 id+摘要）
//   ② Outline→Model（按模板规则生成结构化 ArtifactModel；每条 section 带 sourceRefs；覆盖不到 → gaps「待补充」）
//   ③ Validate（schema/必填/长度/数字必须能从被引来源文本核对出来/非空壳）
//   ④ Render（document → 既有 renderDocument 出 docx；visual → 模板驱动自包含 HTML）
//   ⑤ Persist（persistChatArtifact 内容寻址 + 读回校验 + documents/entity 版本 + workArtifactStore 登记）
//   ⑥ Receipt（{hash, filename, downloadUrl, previewUrl, docId, docVersion, template, gaps, sources}）
// 不编造：正文里出现的阿拉伯数字必须能在 sourceRefs 指向的来源文本里找到；缺数据写 gaps，不编金额/数字。
// 幂等：requestKey（缺省由 actor+kind+template+title+projectId+taskId+来源指纹派生）命中既有登记 → 直接返回既有产物。
import { createHash } from 'node:crypto';
import { getProject, listProjects } from '../projects/projectStore.js';
import { boardTasks, getTaskGraph } from '../projects/taskGraphStore.js';
import { listScheduleEvents } from '../calendar/eventStore.js';
import { createMemoryStore, currentAffirmedFacts } from '../memory.js';
import { isPollutionFact } from '../memory/conceptLexicon.js';
import { renderDocument } from '../documents/service.js';
import { persistToEntity } from '../documents/entityService.js';
import { persistChatArtifact, readArtifact } from './service.js';
import { listWorkArtifacts, findWorkArtifactByRequestKey, registerWorkArtifact, sanitizeArtifactSources } from '../workArtifactStore.js';
import { resolveWorkLink, loadTaskMemoryLinks } from '../application/workMemoryLinks.js';
import { humanWhen } from '../workTime.js';

export const WORK_TEMPLATES = Object.freeze({
  document: ['proposal', 'weekly', 'review', 'plan'],
  visual: ['project-status', 'timeline', 'compare', 'data-report', 'retro'],
});
const SECTION_KINDS = new Set(['text', 'bullets', 'kpi', 'table', 'timeline', 'status', 'risks', 'todos', 'compare']);
const MAX_TEXT = 4000;
const pad2 = (n) => String(n).padStart(2, '0');
const sha256 = (s) => createHash('sha256').update(String(s)).digest('hex');
const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const fail = (status, code, message, extra = {}) => ({ ok: false, status, code, message, ...extra });
// 第二轮 P0-5：同 owner + 同 requestKey 的并发生成在进程内合并为同一个 Promise（避免重复渲染/重复建 entity 版本）。
const RUNNING_GENERATIONS = new Map();
// 状态人话（任务状态可能是 succeeded/done/pending…，产物里统一中文，不把内部英文状态直接摆给用户）
const STATUS_LABEL = { done: '已完成', completed: '已完成', succeeded: '已完成', pending: '待办', todo: '待办', in_progress: '进行中', doing: '进行中', cancelled: '已取消', canceled: '已取消', archived: '已归档' };
const statusLabelOf = (s) => STATUS_LABEL[String(s || '').toLowerCase()] || String(s || '进行中');

function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- ① Resolve ----------
function titleKeywords(title) {
  // 只去生成动词/量词/页面词；内容词（提案/评审/周报/报告/项目/任务）保留作匹配关键词
  const raw = String(title || '').replace(/(?:生成|一份|一个|的|给|把|做|可视化|报告页|文档|页面|帮我|整|份|个|我|要|看|一下|材料|页)/g, ' ');
  const out = [];
  for (const tok of raw.split(/[^\u4e00-\u9fffa-zA-Z0-9]+/)) {
    if (tok.length >= 2) { out.push(tok); for (let i = 0; i + 2 <= tok.length; i += 1) out.push(tok.slice(i, i + 2)); }
  }
  return [...new Set(out.filter((x) => x.length >= 2))];
}
function hit(text, keywords) {
  const t = String(text || '');
  return keywords.some((k) => t.includes(k));
}

function resolveSources(actor, request, nowMs = Date.now()) {
  const rawTasks = (() => { try { return boardTasks(actor) || []; } catch { return []; } })();
  const tasks = rawTasks.map((t) => ({
    id: String(t.id || ''),
    name: String(t.name || t.title || '未命名任务').slice(0, 120),
    status: String(t.status || t.disposition || ''),
    projectId: t.projectId || null,
    dueAt: Number.isFinite(Number(t.dueAt)) ? Number(t.dueAt) : null,
    createdAt: (() => { const ms = Date.parse(String(t.createdAt || t.created_at || '')); return Number.isFinite(ms) ? ms : null; })(),
  })).filter((t) => t.id);
  const events = (() => { try { return listScheduleEvents(actor, { limit: 100 }) || []; } catch { return []; } })()
    .map((e) => ({ id: String(e.id || ''), title: String(e.title || '日程').slice(0, 120), start: String(e.start || ''), allDay: e.allDay === true }))
    .filter((e) => e.id);
  const memories = (() => {
    try {
      const snap = createMemoryStore().profileSnapshot(actor);
      const facts = (snap && snap.ok && snap.state && Array.isArray(snap.state.facts)) ? snap.state.facts : [];
      // P1-D：产物来源只取本人当前生效事实（排除污染/失效/被取代/过期/taboo/denied），与写入侧链接同口径。
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      let active = [];
      try { active = currentAffirmedFacts(facts); } catch { active = []; }
      return active.filter((f) => f && (f.actor === undefined || f.actor === actor)
        && f.type !== 'taboo' && !isPollutionFact(f) && !f.supersededBy
        && (f.expiresAt == null || f.expiresAt > now)).map((f) => ({
        id: String(f.factId || ''), text: String(f.text || '').slice(0, 400), type: String(f.type || 'fact'),
        source: typeof f.source === 'string' && f.source ? f.source.slice(0, 80) : null,
      })).filter((f) => f.id && f.text);
    } catch { return []; }
  })();
  const projects = (() => { try { return listProjects(actor) || []; } catch { return []; } })()
    .map((p) => ({ id: String(p.id || ''), name: String(p.name || '').slice(0, 80), status: String(p.status || '') })).filter((p) => p.id);
  const artifacts = (() => {
    const r = listWorkArtifacts(actor, { limit: 50 });
    return r.ok ? r.items.map((a) => ({ id: a.hash, title: a.title || '', template: a.template || '' })) : [];
  })();
  return { tasks, events, memories, projects, artifacts };
}

function filterSources(all, request, keywords, { requireAny = false } = {}) {
  const { projectId, taskId, sources } = request;
  const want = sources && typeof sources === 'object' ? sources : {};
  const pick = (list, wantIds, kind) => {
    if (Array.isArray(wantIds) && wantIds.length) {
      return list.filter((x) => wantIds.includes(x.id)).map((x) => ({ ...x, kind }));
    }
    return [];
  };
  let tasks = [], events = [], memories = [];
  if (Array.isArray(want.taskIds) && want.taskIds.length) tasks = pick(all.tasks, want.taskIds, 'task');
  else if (taskId) tasks = all.tasks.filter((t) => t.id === taskId);
  else if (projectId) tasks = all.tasks.filter((t) => t.projectId === projectId);
  else tasks = all.tasks.filter((t) => hit(t.name, keywords));

  if (Array.isArray(want.eventIds) && want.eventIds.length) events = pick(all.events, want.eventIds, 'event');
  else events = all.events.filter((e) => hit(e.title, keywords)).slice(0, 20);

  if (Array.isArray(want.memoryIds) && want.memoryIds.length) memories = pick(all.memories, want.memoryIds, 'memory');
  else memories = all.memories.filter((m) => hit(m.text, keywords)).slice(0, 20);
  // 主题记忆：有项目/任务时也带出同项目关键词记忆（关键词已由标题/项目名/任务名派生）
  return { tasks, events, memories };
}

function sourcesView({ tasks, events, memories, project, task }) {
  const out = [];
  if (project) out.push({ type: 'project', id: project.id, label: project.name, excerpt: '项目：' + project.name });
  if (task) out.push({ type: 'task', id: task.id, label: task.name, excerpt: '任务：' + task.name + (task.dueAt ? ' · 截止 ' + new Date(task.dueAt).toISOString() : '') });
  for (const t of tasks) {
    if (task && t.id === task.id) continue;
    out.push({ type: 'task', id: t.id, label: t.name, excerpt: '任务：' + t.name + '（' + (t.status || '进行中') + '）' + (t.dueAt ? ' 截止 ' + new Date(t.dueAt).toISOString() : '') + (t.timelineTime ? ' · ' + t.timelineTime : '') });
  }
  for (const e of events) out.push({ type: 'event', id: e.id, label: e.title, excerpt: '日程：' + e.title + ' ' + e.start + (e.timelineTime ? ' · ' + e.timelineTime : '') });
  // P1-D：来源明细带 factId/memoryId/source（只增字段；id 仍是反查主键，sections[].sourceRefs 已有 fact-* 不变）。
  for (const m of memories) out.push({
    type: 'memory', id: m.id, factId: m.id, memoryId: m.id, label: m.text.slice(0, 40), excerpt: m.text,
    ...(m.source ? { source: m.source } : {}),
  });
  return out;
}

// ---------- ② Model ----------
const SECTION_DEFS = {
  proposal: [
    ['background', 'text', '背景'], ['approach', 'bullets', '方案'], ['pricing', 'bullets', '报价'],
    ['cases', 'bullets', '案例'], ['delivery', 'bullets', '交付'], ['risks', 'risks', '风险'],
  ],
  weekly: [['data', 'kpi', '数据'], ['done', 'bullets', '完成'], ['blockers', 'risks', '卡点'], ['next', 'todos', '下周']],
  review: [['conclusion', 'text', '结论'], ['evidence', 'bullets', '依据'], ['compare', 'compare', '对比'], ['decisions', 'todos', '决策项'], ['todos', 'todos', '待办']],
  plan: [['background', 'text', '背景'], ['compare', 'compare', '对比'], ['suggest', 'bullets', '建议'], ['risks', 'risks', '风险']],
  'project-status': [['kpi', 'kpi', '任务概况'], ['status', 'status', '任务状态'], ['risks', 'risks', '风险与缺口']],
  timeline: [['timeline', 'timeline', '时间线'], ['risks', 'risks', '缺口']],
  compare: [['compare', 'compare', '对比'], ['risks', 'risks', '缺口']],
  'data-report': [['kpi', 'kpi', '关键数字'], ['table', 'table', '明细'], ['risks', 'risks', '说明与缺口']],
  retro: [['done', 'bullets', '做成了什么'], ['blockers', 'risks', '卡点'], ['next', 'todos', '下一步']],
};

export function buildWorkModel({ kind, template, title, subtitle, nowIso, resolved, project, task, userNotes }) {
  const { tasks, events, memories } = resolved;
  const sources = sourcesView({ tasks, events, memories, project, task });
  const sections = [];
  const gaps = [];
  const sec = (id, kindOf, secTitle, items, refs) => {
    const cleanItems = (items || []).filter(Boolean);
    const cleanRefs = [...new Set((refs || []).filter(Boolean))];
    sections.push({ id, kind: kindOf, title: secTitle, items: cleanItems, sourceRefs: cleanRefs });
  };
  const gap = (sectionId, need, items) => {
    gaps.push({ sectionId, need });
    return [{ gap: true, text: '待补充：' + need }];
  };
  const defs = SECTION_DEFS[template] || [];
  const doneTasks = tasks.filter((t) => ['done', 'completed', 'succeeded', 'cancelled', 'canceled', 'archived'].includes(t.status));
  const openTasks = tasks.filter((t) => !doneTasks.includes(t));
  const taskRefs = (list) => list.map((t) => t.id);
  const memRefs = (list) => list.map((m) => m.id);
  const eventRefs = (list) => list.map((e) => e.id);

  // KPI 派生（数字来自真实计数，挂 metric 来源，避免“无来源数字”）
  const metricId = 'metric:work';
  const metricExcerpt = '任务 ' + tasks.length + ' 项 / 已完成 ' + doneTasks.length + ' 项 / 进行中 ' + openTasks.length + ' 项 / 日程 ' + events.length + ' 条 / 相关记忆 ' + memories.length + ' 条';
  const metricSource = { type: 'metric', id: metricId, label: '统计（本人数据）', excerpt: metricExcerpt };
  if (template === 'weekly' || template === 'project-status' || template === 'data-report') sources.push(metricSource);

  for (const [id, kindOf, secTitle] of defs) {
    if (id === 'background') {
      const refs = [];
      const items = [];
      if (project) { items.push('项目：' + project.name); refs.push(project.id); }
      if (task) { items.push('任务：' + task.name); refs.push(task.id); }
      if (userNotes) items.push(userNotes);
      const mem = memories.slice(0, 3);
      for (const m of mem) { items.push(m.text); refs.push(m.id); }
      const ts = tasks.slice(0, 3);
      for (const t of ts) { items.push('相关任务：' + t.name); refs.push(t.id); }
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '需要你确认这次要讲清哪件事、给谁看', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'approach' || id === 'suggest') {
      const ts = openTasks.slice(0, 6);
      const mem = memories.slice(0, 4);
      const items = [...ts.map((t) => '任务：' + t.name), ...mem.map((m) => m.text)];
      const refs = [...taskRefs(ts), ...memRefs(mem)];
      if (userNotes) items.unshift(userNotes);
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '需要你确认方案要点（或先补一条相关任务/记忆）', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'pricing' || id === 'cases' || id === 'delivery') {
      const label = secTitle;
      // 只能引用「来源里明确说到这一块」的句子：同一记忆里的否定句（「案例还没有定下来」）不算覆盖 → 该节落 gap。
      const kwRe = id === 'pricing' ? /(?:报价|价格|费用|金额|预算)/u
        : id === 'cases' ? /(?:案例|成效|业绩)/u
        : /(?:交付|周期|档期|排期|验收)/u;
      const negRe = /(?:还没|没定|未定|待定|没有定|缺|不确定|不明确)/u;
      const items = [];
      const refs = [];
      for (const m of memories) {
        const sents = String(m.text || '').split(/[。；;！!？?\n]+/).map((s) => s.trim()).filter(Boolean);
        const picked = sents.filter((s) => kwRe.test(s) && !negRe.test(s));
        if (picked.length) { items.push(picked.join('；')); refs.push(m.id); }
        if (items.length >= 4) break;
      }
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '需要你确认' + label + '（来源里没有可核对的数字/内容）', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'risks' || id === 'blockers') {
      const ts = openTasks.slice(0, 5);
      const items = ts.map((t) => '还未完成：' + t.name + (t.dueAt ? '（截止 ' + new Date(t.dueAt).toISOString().slice(0, 10) + '）' : ''));
      const refs = taskRefs(ts);
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '需要你确认风险/卡点（没有已打开的任务可作依据）', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'done') {
      const items = doneTasks.slice(0, 8).map((t) => '已完成：' + t.name);
      const refs = taskRefs(doneTasks.slice(0, 8));
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '还没有已完成的任务可写', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'next' || id === 'todos' || id === 'decisions') {
      const ts = openTasks.slice(0, 8);
      const items = ts.map((t) => t.name);
      const refs = taskRefs(ts);
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '需要你确认下一步要做什么（或先补任务）', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'data' || id === 'kpi') {
      if (template === 'weekly' || template === 'project-status' || template === 'data-report') {
        const items = [
          { label: '任务总数', value: String(tasks.length) },
          { label: '已完成', value: String(doneTasks.length) },
          { label: '进行中', value: String(openTasks.length) },
          { label: '日程', value: String(events.length) },
        ];
        sec(id, kindOf, secTitle, items, [metricId]);
      } else {
        sec(id, kindOf, secTitle, gap(id, '需要你确认要展示哪些数字', []), []);
      }
    } else if (id === 'status') {
      const items = tasks.slice(0, 12).map((t) => ({ name: t.name, status: statusLabelOf(t.status) }));
      const refs = taskRefs(tasks.slice(0, 12));
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '还没有任务可列', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'timeline') {
      /* 2026-12-14：日期型时间线（今天/这周的安排）可并入当日到期任务——只来自 resolve 阶段的时间窗来源（timelineTasks），
         既有「事件/任务关键词命中」场景不改变输出。 */
      const tlEvents = events.slice(0, 12).map((e) => ({ _ms: Date.parse(String(e.start || '')) || 0, time: humanWhen(e.start, { allDay: e.allDay }), title: e.title, ref: e.id }));
      const tlTasks = (Array.isArray(resolved.timelineTasks) ? resolved.timelineTasks : [])
        .map((t) => ({ t, ms: Number.isFinite(Number(t.dueAt)) ? Number(t.dueAt) : Number(t.createdAt) }))
        .filter((x) => Number.isFinite(x.ms)).slice(0, 12)
        .map(({ t, ms }) => ({ _ms: ms, time: humanWhen(new Date(ms).toISOString(), {}), title: t.name, ref: t.id }));
      const merged = [...tlEvents, ...tlTasks].sort((a, b) => a._ms - b._ms).slice(0, 12);
      const items = merged.map(({ time, title }) => ({ time, title }));
      const refs = merged.map((x) => x.ref);
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '还没有日程可排时间线', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'table') {
      const items = tasks.slice(0, 15).map((t) => [t.name, statusLabelOf(t.status), t.dueAt ? new Date(t.dueAt).toISOString().slice(0, 10) : '—']);
      const refs = taskRefs(tasks.slice(0, 15));
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '还没有任务明细可列', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'compare') {
      const items = tasks.slice(0, 6).map((t) => ({ left: t.name, right: statusLabelOf(t.status) }));
      const refs = taskRefs(tasks.slice(0, 6));
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '需要你确认对比对象（或先补任务/来源）', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else if (id === 'conclusion' || id === 'evidence') {
      const mem = memories.slice(0, 4);
      const items = mem.map((m) => m.text);
      const refs = memRefs(mem);
      if (!items.length) sec(id, kindOf, secTitle, gap(id, '需要你确认结论与依据（来源里没有相关记录）', []), []);
      else sec(id, kindOf, secTitle, items, refs);
    } else {
      sec(id, kindOf, secTitle, gap(id, '需要你补充这一节的内容', []), []);
    }
  }
  return { template, title, subtitle: subtitle || '', generatedAt: nowIso, locale: 'zh-CN', sections, sources, gaps };
}

// ---------- ③ Validate ----------
function textOfItem(item) {
  if (typeof item === 'string') return item;
  if (!item || typeof item !== 'object') return '';
  return [item.text, item.label, item.value, item.title, item.time, item.name, item.status, item.left, item.right,
    ...(Array.isArray(item) ? item : [])].filter((x) => typeof x === 'string').join(' ');
}
export function validateWorkModel(model) {
  if (!model || typeof model !== 'object') return { ok: false, reason: 'model 缺失' };
  if (!str(model.title) || model.title.length > 200) return { ok: false, reason: '标题缺失或过长' };
  if (!Array.isArray(model.sections) || !model.sections.length) return { ok: false, reason: '没有任何章节' };
  if (model.sections.length > 30) return { ok: false, reason: '章节过多' };
  const sources = Array.isArray(model.sources) ? model.sources : [];
  const sourceText = new Map(sources.map((s) => [String(s.id), [s.label || '', s.excerpt || ''].join(' ')]));
  const gapIds = new Set((Array.isArray(model.gaps) ? model.gaps : []).map((g) => g && g.sectionId));
  const ids = new Set();
  let nonGapSections = 0;
  for (const sec of model.sections) {
    if (!sec || typeof sec !== 'object') return { ok: false, reason: '章节格式不对' };
    if (!str(sec.id) || ids.has(sec.id)) return { ok: false, reason: '章节 id 缺失或重复' };
    ids.add(sec.id);
    if (!SECTION_KINDS.has(sec.kind)) return { ok: false, reason: '章节 kind 不支持：' + sec.kind };
    if (!str(sec.title)) return { ok: false, reason: '章节标题缺失' };
    if (!Array.isArray(sec.items)) return { ok: false, reason: '章节 items 必须是数组' };
    if (!Array.isArray(sec.sourceRefs)) return { ok: false, reason: '章节 sourceRefs 必须是数组' };
    const allText = sec.items.map(textOfItem).join(' ').slice(0, MAX_TEXT * 2);
    if (allText.length > MAX_TEXT * 2) return { ok: false, reason: '章节内容过长' };
    const hasGapItem = sec.items.some((x) => x && typeof x === 'object' && x.gap === true);
    if (!sec.items.length) {
      if (!gapIds.has(sec.id)) return { ok: false, reason: '空章节且没有声明缺口：' + sec.id };
      continue;
    }
    if (hasGapItem) continue;
    nonGapSections += 1;
    // 数字回溯：阿拉伯数字必须能在被引来源的文本里找到（无来源=待补充，不许编）
    const nums = [...new Set((allText.match(/\d+(?:\.\d+)?/g) || []))];
    if (nums.length) {
      const refs = sec.sourceRefs.map(String);
      if (!refs.length) return { ok: false, reason: '内容里有数字但没有来源（' + sec.id + '）' };
      const pool = refs.map((r) => sourceText.get(r) || '').join(' ');
      const missing = nums.filter((n) => !pool.includes(n));
      if (missing.length) return { ok: false, reason: '数字没有来源：' + missing.slice(0, 3).join(',') + '（' + sec.id + '）' };
    }
    // 每条被引来源必须真实存在
    for (const r of sec.sourceRefs) if (!sourceText.has(String(r))) return { ok: false, reason: '引用了不存在的来源：' + r };
  }
  if (nonGapSections === 0 && sources.length === 0) return { ok: false, reason: '空壳：没有可用来源也没有实际内容' };
  return { ok: true };
}

// ---------- ④ Render ----------
function modelMarkdown(model) {
  const out = ['# ' + model.title];
  if (model.subtitle) out.push('', '> ' + model.subtitle);
  out.push('', '生成时间：' + model.generatedAt + '（Asia/Shanghai）');
  for (const sec of model.sections) {
    out.push('', '## ' + sec.title);
    for (const it of sec.items) {
      if (typeof it === 'string') out.push('- ' + it);
      else if (it && it.gap) out.push('- ' + it.text);
      else if (it && Array.isArray(it)) out.push('| ' + it.join(' | ') + ' |');
      else if (it && it.label !== undefined && it.value !== undefined) out.push('- ' + it.label + '：' + it.value);
      else if (it && it.name !== undefined) out.push('- ' + it.name + '（' + (it.status || '') + '）');
      else if (it && it.left !== undefined) out.push('- ' + it.left + ' → ' + (it.right || ''));
      else if (it && it.time !== undefined) out.push('- ' + it.time + ' ' + (it.title || ''));
      else out.push('- ' + textOfItem(it));
    }
  }
  if (model.gaps.length) {
    out.push('', '## 待补充（缺口）');
    for (const g of model.gaps) out.push('- ' + g.need);
  }
  if (model.sources.length) {
    out.push('', '## 来源');
    for (const s of model.sources) out.push('- [' + s.type + '] ' + s.label + '（' + s.id + '）');
  }
  return out.join('\n');
}

function renderTemplateHtml(model) {
  const sections = model.sections.map((sec) => {
    let inner = '';
    if (sec.kind === 'kpi') {
      inner = '<div class="kpis">' + sec.items.map((it) => '<div class="kpi"><div class="kv">' + escHtml(it.value) + '</div><div class="kl">' + escHtml(it.label) + '</div></div>').join('') + '</div>';
    } else if (sec.kind === 'table') {
      inner = '<table><tbody>' + sec.items.map((row) => '<tr>' + (Array.isArray(row) ? row : [textOfItem(row)]).map((c) => '<td>' + escHtml(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';
    } else if (sec.kind === 'status') {
      inner = '<ul class="list">' + sec.items.map((it) => '<li><span class="nm">' + escHtml(it.name || '') + '</span><span class="tag">' + escHtml(it.status || '') + '</span></li>').join('') + '</ul>';
    } else if (sec.kind === 'timeline') {
      inner = '<ol class="timeline">' + sec.items.map((it) => '<li><span class="tm">' + escHtml(it.time || '') + '</span><span>' + escHtml(it.title || '') + '</span></li>').join('') + '</ol>';
    } else if (sec.kind === 'compare') {
      inner = '<div class="compare">' + sec.items.map((it) => '<div class="cmp"><div>' + escHtml(it.left || '') + '</div><div class="arrow">→</div><div>' + escHtml(it.right || '') + '</div></div>').join('') + '</div>';
    } else {
      inner = '<ul class="list">' + sec.items.map((it) => {
        if (it && typeof it === 'object' && it.gap === true) return '<li class="gap">' + escHtml(it.text || '') + '</li>';
        return '<li>' + escHtml(typeof it === 'string' ? it : textOfItem(it)) + '</li>';
      }).join('') + '</ul>';
    }
    return '<section class="card"><h2>' + escHtml(sec.title) + '</h2>' + inner + '</section>';
  }).join('\n');
  const gaps = model.gaps.length
    ? '<section class="card gaps"><h2>待补充</h2><ul class="list">' + model.gaps.map((g) => '<li class="gap">' + escHtml(g.need) + '</li>').join('') + '</ul></section>' : '';
  const srcs = model.sources.length
    ? '<section class="card sources"><h2>来源</h2><ul class="list">' + model.sources.map((s) => '<li>' + escHtml(s.label) + ' <span class="tag">' + escHtml(s.type) + '</span></li>').join('') + '</ul></section>' : '';
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<title>' + escHtml(model.title) + '</title><style>'
    + ':root{color-scheme:light dark;--bg:#f5f6f8;--card:#fff;--tx:#1c2026;--sub:#68707d;--line:#e6e8ec;--acc:#2f6fed;--warn:#b45309;--warnbg:#fff7e6}'
    + '@media (prefers-color-scheme:dark){:root{--bg:#121418;--card:#1c1f25;--tx:#e8eaee;--sub:#9aa2ae;--line:#2c313a;--acc:#6b9bff;--warn:#f6c177;--warnbg:#2a2113}}'
    + 'body{margin:0;background:var(--bg);color:var(--tx);font:15px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;padding:16px 12px 32px}'
    + '.wrap{max-width:720px;margin:0 auto}header{padding:8px 4px 12px}h1{font-size:22px;margin:0 0 4px;line-height:1.3}.sub{color:var(--sub);font-size:13px;margin:0}'
    + '.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;margin:10px 0;overflow-wrap:anywhere;word-break:break-word}h2{font-size:15px;margin:0 0 8px}'
    + '.list{margin:0;padding-left:18px}.list li{margin:4px 0;overflow-wrap:anywhere}.gap{color:var(--warn);background:var(--warnbg);border-radius:6px;padding:2px 6px;list-style:none;margin-left:-14px;word-break:break-word}'
    + '.kpis{display:grid;grid-template-columns:repeat(2,1fr);gap:8px}.kpi{background:var(--bg);border-radius:10px;padding:10px;text-align:center}.kv{font-size:22px;font-weight:700;color:var(--acc)}.kl{font-size:12px;color:var(--sub)}'
    + 'table{width:100%;border-collapse:collapse;font-size:13px}td{border-bottom:1px solid var(--line);padding:6px 4px;vertical-align:top;word-break:break-word}'
    + '.tag{font-size:11px;color:var(--sub);border:1px solid var(--line);border-radius:999px;padding:0 6px;margin-left:6px}'
    + '.compar{display:none}.cmp{display:flex;gap:8px;align-items:flex-start;border-bottom:1px solid var(--line);padding:6px 0;font-size:13px}.cmp>div{flex:1;word-break:break-word}.arrow{color:var(--acc);flex:0 0 auto}'
    + '.timeline{margin:0;padding-left:0;list-style:none}.timeline li{display:flex;gap:8px;padding:4px 0;font-size:13px}.tm{color:var(--sub);flex:0 0 auto;min-width:96px}'
    + '.nm{flex:1}.sources .list{font-size:12px;color:var(--sub)}.gaps h2{color:var(--warn)}footer{color:var(--sub);font-size:12px;text-align:center;margin-top:14px}'
    + '</style></head><body><div class="wrap"><header><h1>' + escHtml(model.title) + '</h1>'
    + (model.subtitle ? '<p class="sub">' + escHtml(model.subtitle) + '</p>' : '')
    + '<p class="sub">生成时间：' + escHtml(model.generatedAt) + ' · Asia/Shanghai</p></header>'
    + sections + gaps + srcs
    + '<footer>由 Tomorrow 依据你的真实数据生成；缺口已标出，未编造内容。</footer></div></body></html>';
}

// ---------- ⑤ Persist + ⑥ Receipt ----------
function receiptOf(entry) {
  return {
    ok: true, object: 'artifact', duplicate: !!entry.__duplicate,
    hash: entry.hash, kind: entry.kind, template: entry.template, title: entry.title,
    filename: entry.filename, downloadUrl: entry.downloadUrl, previewUrl: entry.previewUrl,
    ...(entry.docId ? { docId: entry.docId, docVersion: entry.docVersion } : {}),
    gaps: entry.gaps || [], sourcesCount: entry.sourcesCount || 0,
    projectId: entry.projectId || null, taskId: entry.taskId || null,
    ...(entry.taskLinkBasis ? { taskLinkBasis: entry.taskLinkBasis } : {}),
    ...(entry.projectLinkBasis ? { projectLinkBasis: entry.projectLinkBasis } : {}),
    createdAt: entry.createdAt,
  };
}

function normalizeRequest(request) {
  const req = request && typeof request === 'object' ? request : {};
  const kind = req.kind === 'visual' ? 'visual' : (req.kind === 'document' ? 'document' : '');
  const template = str(req.template, 40);
  const title = str(req.title, 120);
  if (!kind) return { ok: false, status: 400, code: 'artifact.invalid', message: 'kind 必须是 document 或 visual' };
  if (!template || !WORK_TEMPLATES[kind].includes(template)) {
    return { ok: false, status: 400, code: 'artifact.invalid', message: kind + ' 模板只支持：' + WORK_TEMPLATES[kind].join(' / ') };
  }
  if (!title) return { ok: false, status: 400, code: 'artifact.invalid', message: '缺少 title' };
  const projectId = str(req.projectId, 100) || null;
  const taskId = str(req.taskId, 100) || null;
  const conversationId = str(req.conversationId, 100) || null;
  const userNotes = str(req.userNotes, 2000);
  // P1-D：本轮用户原文（chat 入口/service 调用方可带；仅用于确定性的任务/项目上下文匹配，不落库）。
  const userText = str(req.userText, 2000);
  const sources = {};
  if (req.sources && typeof req.sources === 'object') {
    for (const key of ['memoryIds', 'taskIds', 'eventIds', 'artifactIds']) {
      if (Array.isArray(req.sources[key])) sources[key] = req.sources[key].filter((x) => typeof x === 'string' && x).slice(0, 30);
    }
  }
  return { ok: true, kind, template, title, projectId, taskId, conversationId, userNotes, userText, sources };
}

export async function generateWorkArtifact({ actor, request, env = process.env, nowMs = Date.now() } = {}) {
  if (typeof actor !== 'string' || !actor) return fail(400, 'artifact.invalid', '缺少账号');
  const norm = normalizeRequest(request);
  if (!norm.ok) return fail(norm.status, norm.code, norm.message);
  const { kind, template, title, conversationId, userNotes, userText, sources } = norm;
  let taskId = norm.taskId;
  let projectId = norm.projectId;
  const linkBasis = {};
  const nowIso = new Date(Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now()).toISOString();

  /* P1-D：chat/规则产物带 taskId/projectId 关联——只认确定性上下文：
     显式传入的 taskId/projectId（仍走下面归属校验）→ 文本（本轮原文/标题/备注）里完整出现且唯一的任务标题（≥3 字）
     → 唯一项目名。歧义/短词不猜；命中依据写入登记的 taskLinkBasis/projectLinkBasis。 */
  if (!taskId || !projectId) {
    const auto = resolveWorkLink(actor, { text: [userText, title, userNotes].filter(Boolean).join('\n') });
    if (!taskId && auto.taskId && (!projectId || auto.projectId === projectId)) {
      taskId = auto.taskId;
      if (auto.taskLinkBasis) linkBasis.taskLinkBasis = auto.taskLinkBasis;
    }
    if (!projectId && auto.projectId) {
      projectId = auto.projectId;
      if (auto.projectLinkBasis) linkBasis.projectLinkBasis = auto.projectLinkBasis;
    }
  }

  // 归属校验：projectId/taskId 必须属于本人
  let project = null;
  let task = null;
  if (projectId) {
    project = getProject(actor, projectId);
    if (!project) return fail(404, 'artifact.not_found', '项目不存在或不属于你');
  }
  if (taskId) {
    task = (() => { try { return getTaskGraph(actor, taskId) || null; } catch { return null; } })();
    if (!task) return fail(404, 'artifact.not_found', '任务不存在或不属于你');
    if (!project && task.projectId) project = getProject(actor, task.projectId);
  }
  // 任务所属项目回填到登记 projectId（只增精度；显式 projectId 已被校验，不会被覆盖）。
  if (project && projectId !== project.id) {
    projectId = project.id;
    if (!linkBasis.projectLinkBasis) linkBasis.projectLinkBasis = norm.projectId ? 'explicit' : 'task';
  }
  if (Array.isArray(sources.taskIds) && sources.taskIds.length) {
    for (const id of sources.taskIds) {
      const t = (() => { try { return getTaskGraph(actor, id) || null; } catch { return null; } })();
      if (!t) return fail(404, 'artifact.not_found', '来源任务不存在或不属于你：' + id);
    }
  }

  // ① Resolve
  const all = resolveSources(actor, norm, Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now());
  const keywords = titleKeywords(title + ' ' + (project ? project.name : '') + ' ' + (task ? (task.name || task.title || '') : '') + ' ' + userNotes);
  const resolved = filterSources(all, norm, keywords);
  /* 2026-12-14 灵感预设修复：时间词（今天/这周）不是内容关键词，filterSources 的关键词命中不了今天的日程/到期任务
     → 「把今天的安排做成可视化页」被判 no_source。对 timeline 模板，若原文明确指向今天/这周/安排/日程，
     按时间窗取本人的真实日程 + 当日到期任务作为来源（只取本人；不匹配标题、不编造）。 */
  if (template === 'timeline') {
    const askText = [userText, title, userNotes].filter(Boolean).join(' ');
    if (/(?:今天|今日|这周|本周|这星期|本星期|安排|日程)/.test(askText) && !resolved.events.length) {
      const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const d = new Date(ms);
      const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const weekAsk = /(?:这周|本周|这星期|本星期)/.test(askText);
      const endMs = dayStart + (weekAsk ? 7 : 1) * 86400000;
      const inWindow = (t) => Number.isFinite(t) && t >= dayStart && t < endMs;
      const winEvents = (all.events || []).filter((e) => inWindow(Date.parse(String(e.start || '')))).slice(0, 20)
        .map((e) => ({ ...e, timelineTime: humanWhen(e.start, { allDay: e.allDay }) }));
      // 今天的安排：今天到期/今天日程 + 没有截止时间的今日新建任务（有未来截止时间的不冒充今天日程）
      const winTasks = (all.tasks || []).filter((t) => inWindow(Number(t.dueAt)) || (!Number.isFinite(Number(t.dueAt)) && inWindow(Number(t.createdAt)))).slice(0, 12)
        .map((t) => ({ ...t, timelineTime: humanWhen(new Date(Number.isFinite(Number(t.dueAt)) ? Number(t.dueAt) : Number(t.createdAt)).toISOString(), {}) }));
      if (winEvents.length || winTasks.length) {
        resolved.events = winEvents;
        const seenTaskIds = new Set(resolved.tasks.map((t) => t.id));
        for (const t of winTasks) if (!seenTaskIds.has(t.id)) { resolved.tasks.push(t); seenTaskIds.add(t.id); }
        resolved.timelineTasks = winTasks;
      }
    }
  }
  /* P1-D：任务自身已落盘的 memoryLinks/memoryRefs（真实关联）并入产物来源并排到记忆来源最前——即使标题关键词没命中，
     为这个任务生成的产物也能把任务相关记忆带进 sources（并优先进入有界的已存 sources 明细）；仍只保留当前生效的本人事实。 */
  if (task) {
    const linkIds = [];
    for (const link of loadTaskMemoryLinks(actor, task.id)) {
      if (link.factId && !linkIds.includes(link.factId)) linkIds.push(link.factId);
    }
    if (linkIds.length) {
      const byResolved = new Map(resolved.memories.map((m) => [m.id, m]));
      const allById = new Map(all.memories.map((m) => [m.id, m]));
      const head = [];
      for (const id of linkIds) {
        const m = byResolved.get(id) || allById.get(id);
        if (m && m.id && m.text) head.push({ ...m, kind: 'memory' });
      }
      if (head.length) {
        const headIds = new Set(head.map((m) => m.id));
        resolved.memories = [...head, ...resolved.memories.filter((m) => !headIds.has(m.id))];
      }
    }
  }
  /* 数据类模板按项目出报告：项目下没有任何任务、也没有显式指定来源 → 就是「空项目」。
     哪怕全局记忆里碰巧有同关键词条目，也不能拿别人的记忆给空项目凑一份周报（不编造）。
     （2026-12-14 证据脚本抓到：'空项目周报' 的标题关键词「项目」误匹配了全局记忆 → 应 422 no_source。） */
  const DATA_TEMPLATES = ['weekly', 'project-status', 'data-report', 'retro', 'timeline', 'compare'];
  if (projectId && DATA_TEMPLATES.includes(template)) {
    const explicitSources = ['taskIds', 'eventIds', 'memoryIds', 'artifactIds'].some((k) => Array.isArray(sources[k]) && sources[k].length);
    const projectTaskCount = all.tasks.filter((t) => t.projectId === projectId).length;
    if (!projectTaskCount && !explicitSources) {
      return fail(422, 'artifact.no_source', '没有可用来源：这个项目下还没有任务、日程或相关记忆。先记几条再来生成（不会编造内容）。', { gaps: [{ sectionId: '*', need: '先补任务/日程/记忆' }] });
    }
  }
  // 有 project/task 时把项目/任务本身算作来源；空项目（无任务/日程/相关记忆）→ 明确 no_source，不编造
  if ((project || task) && !resolved.tasks.length && !resolved.events.length && !resolved.memories.length) {
    // 允许仅以项目/任务为来源的文档类模板（proposal/plan/review）；数据类模板（周报/项目状态/数据报告/复盘/时间线）没有数据就是不编
    if (['weekly', 'project-status', 'data-report', 'retro', 'timeline', 'compare'].includes(template)) {
      return fail(422, 'artifact.no_source', '没有可用来源：这个项目/任务下还没有任务、日程或相关记忆。先记几条再来生成（不会编造内容）。', { gaps: [{ sectionId: '*', need: '先补任务/日程/记忆' }] });
    }
  }
  if (!project && !task && !resolved.tasks.length && !resolved.events.length && !resolved.memories.length) {
    return fail(422, 'artifact.no_source', '没有可用来源：需要先有相关的任务、日程或记忆（或指定 projectId/taskId/sources）。', { gaps: [{ sectionId: '*', need: '补来源' }] });
  }
  // ② Model
  const model = buildWorkModel({
    kind, template, title, subtitle: project ? project.name : (task ? (task.name || task.title || '') : ''), nowIso,
    resolved, project, task, userNotes,
  });
  // ③ Validate
  const checked = validateWorkModel(model);
  if (!checked.ok) return fail(400, 'artifact.invalid', '产物校验没通过：' + checked.reason, { reason: checked.reason });
  // 幂等键（缺省：来源 + 模板 + 标题 + 归属）
  const sourceFingerprint = sha256(JSON.stringify([resolved.tasks.map((t) => t.id), resolved.events.map((e) => e.id), resolved.memories.map((m) => m.id)]));
  const requestKey = str(request && request.requestKey, 200) || ('auto:' + sha256(JSON.stringify([actor, kind, template, title, projectId || '', taskId || '', sourceFingerprint, userNotes])));
  const inflightKey = actor + '|' + requestKey;
  if (RUNNING_GENERATIONS.has(inflightKey)) {
    // 并发同 requestKey：合并为同一次生成；后来者拿同一结果并标 duplicate（HTTP 200，不重复渲染/建 entity 版本）
    const shared = await RUNNING_GENERATIONS.get(inflightKey);
    return shared && shared.ok === true ? { ...shared, duplicate: true } : shared;
  }
  const runGeneration = (async () => {
  const existed = findWorkArtifactByRequestKey(actor, requestKey, { env });
  if (!existed.ok) return fail(503, 'artifact.storage_error', '产物登记表读不了');
  if (existed.entry) {
    const readBack = readArtifact(actor, existed.entry.hash);
    if (readBack.ok) return { ...receiptOf({ ...existed.entry, __duplicate: true }) };
    // 登记在但产物字节丢了 → 重新生成覆盖（继续走管线）
  }
  // ④ Render
  let bytes; let mime; let filename;
  if (kind === 'document') {
    const markdown = modelMarkdown(model);
    const rendered = await renderDocument({ format: 'docx', title, markdown });
    if (!rendered.ok) return fail(rendered.status || 500, rendered.code || 'documents.render_failed', rendered.message || '文档生成失败');
    bytes = rendered.buffer; mime = rendered.mime || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'; filename = rendered.filename;
  } else {
    const html = renderTemplateHtml(model);
    bytes = Buffer.from(html, 'utf8'); mime = 'text/html'; filename = 'work-' + template + '.html';
  }
  // ⑤ Persist
  const saved = persistChatArtifact({ owner: actor, source: 'chat.work.' + kind, mime, filename, bytes, turnId: null, nowMs: Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now() });
  if (!saved || saved.ok !== true) return fail(503, 'artifact.storage_error', (saved && saved.message) || '产物落盘失败');
  const readBack = readArtifact(actor, saved.artifact.hash);
  if (!readBack.ok) return fail(503, 'artifact.storage_error', '产物写后读回校验失败');
  let docId = null; let docVersion = null;
  if (kind === 'document' && env.TOMORROW_DOC_ENTITY !== '0') {
    try {
      const e = persistToEntity({ owner: actor, format: 'docx', title, artifactHash: saved.artifact.hash, filename: saved.meta.filename, docId: null });
      if (e && e.ok) { docId = e.docId || null; docVersion = Number.isFinite(Number(e.version)) ? Number(e.version) : null; }
    } catch { /* 实体归并失败不阻断文件返回；登记表如实无 docId */ }
  }
  const storedSources = sanitizeArtifactSources(model.sources);
  const entry = {
    owner: actor, hash: saved.artifact.hash, kind, template, title,
    projectId, taskId, conversationId, requestKey,
    filename: saved.meta.filename,
    downloadUrl: saved.artifact.downloadUrl,
    previewUrl: saved.artifact.previewUrl || (kind === 'visual' ? saved.artifact.downloadUrl : null),
    ...(docId ? { docId, docVersion } : {}),
    gaps: model.gaps, sourcesCount: model.sources.length,
    sections: model.sections.map((s) => ({ id: s.id, kind: s.kind, title: s.title, sourceRefs: s.sourceRefs })),
    // P1-D：有界/脱敏 sources 明细（≤20 条；label≤120 / excerpt≤200 / source≤80；写前脱敏，读端再收敛）
    ...(storedSources.length ? { sources: storedSources } : {}),
    ...(linkBasis.taskLinkBasis ? { taskLinkBasis: linkBasis.taskLinkBasis } : {}),
    ...(linkBasis.projectLinkBasis ? { projectLinkBasis: linkBasis.projectLinkBasis } : {}),
    createdAt: nowIso,
  };
  const reg = registerWorkArtifact(entry, { env });
  if (!reg.ok) {
    // 登记失败：产物字节（document 还可能有 entity 版本）在登记前已落盘，这里不静默返回成功。
    // 孤儿策略（不自动删字节，避免删掉 entity 版本/既有同内容产物引用的文件）：记录可审计 orphan 日志；
    // 登记表 work-artifacts.json 为权威来源，未登记字节可按该日志离线对账清理。
    try { console.warn('[work-artifact] orphan: 产物已落盘但未登记 ' + JSON.stringify({ owner: actor, hash: saved.artifact.hash, kind, template, requestKey, code: reg.code || 'artifact.storage_error', preexisting: saved.alreadyExists === true })); } catch { /* 日志失败不掩盖登记错误 */ }
    // 500 条上限是客户端可处理的冲突（清理后可重试）→ 409 artifact.limit；其余登记失败保持 503 artifact.storage_error。
    if (reg.code === 'artifact.limit') return fail(409, 'artifact.limit', reg.message || '产物数量已达上限，先清理旧产物');
    return fail(503, 'artifact.storage_error', reg.message || '产物登记失败');
  }
  if (reg.duplicate) {
    const rb = readArtifact(actor, reg.entry.hash);
    if (rb.ok) return receiptOf({ ...reg.entry, __duplicate: true });
  }
  return receiptOf(registerEntryOf(entry, reg));
  })();
  RUNNING_GENERATIONS.set(inflightKey, runGeneration);
  try { return await runGeneration; } finally { if (RUNNING_GENERATIONS.get(inflightKey) === runGeneration) RUNNING_GENERATIONS.delete(inflightKey); }
}

function registerEntryOf(entry, reg) {
  if (reg && reg.ok && reg.entry) return { ...reg.entry, __duplicate: false };
  return { ...entry, __duplicate: false };
}

// 只读列表（挂接：按 projectId/taskId 列产物）
export function listOwnerArtifacts(actor, { projectId = null, taskId = null, limit = 50, env = process.env } = {}) {
  const r = listWorkArtifacts(actor, { projectId, taskId, limit, env });
  if (!r.ok) return { ok: false, status: 503, code: r.code || 'artifact.storage_error', message: r.message || '产物登记表读不了' };
  return { ok: true, object: 'list', items: r.items.map((e) => ({
    hash: e.hash, kind: e.kind, template: e.template, title: e.title,
    filename: e.filename, downloadUrl: e.downloadUrl, previewUrl: e.previewUrl,
    ...(e.docId ? { docId: e.docId, docVersion: e.docVersion } : {}),
    projectId: e.projectId || null, taskId: e.taskId || null, conversationId: e.conversationId || null,
    gaps: e.gaps || [], sourcesCount: e.sourcesCount || 0, createdAt: e.createdAt,
    ...(Array.isArray(e.sources) && e.sources.length ? { sources: sanitizeArtifactSources(e.sources) } : {}),
    ...(e.taskLinkBasis ? { taskLinkBasis: e.taskLinkBasis } : {}),
    ...(e.projectLinkBasis ? { projectLinkBasis: e.projectLinkBasis } : {}),
  })), count: r.items.length };
}

export default { generateWorkArtifact, listOwnerArtifacts, validateWorkModel, buildWorkModel, WORK_TEMPLATES };
