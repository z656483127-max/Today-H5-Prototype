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
import { readRevisionMarkdown } from '../revisionStore.js';
import { businessDayKey } from '../businessDay.js'; // 12-16：截止日按业务时区（东八区）显示，不再用 UTC（早上 8 点前的截止会显示成前一天）
import { resolveWorkLink, loadTaskMemoryLinks, selectRelevantMemoryRefs } from '../application/workMemoryLinks.js';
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
// R7 P1-A（A3 活材料）：通用材料词只说明“要什么形态”，不是内容主题——不能只靠它们把无关记忆/任务拉进来源。
// 例：标题「带豆包去洗澡 · 周报」不应因为「周报」二字把「我周五要交方案」「我叫周远」拉进来；只认「豆包/洗澡」这类主题词。
const GENERIC_MATERIAL_PHRASES = '提案 周报 月报 周总结 本周总结 月总结 方案 计划 规划 评审 复盘 报告 文档 材料 页面 可视化 时间线 对比 数据 项目 任务 安排 清单 总结 内容 生成 一份 一个 这个 那个 本周 这周 今天 今日 明天 我们 帮我 给家 家人 关于 相关 需要 工作 进展 状态 记录 整理 汇总 汇报 草稿 版本 更新 文件 表格 图表 看板 仪表盘 正式 简洁 一页';
const GENERIC_MATERIAL_WORDS = new Set(titleKeywords(GENERIC_MATERIAL_PHRASES));
const isMeaningfulKeyword = (k) => !!k && !GENERIC_MATERIAL_WORDS.has(String(k));
function hit(text, keywords) {
  const t = String(text || '');
  return keywords.some((k) => t.includes(k));
}
function meaningfulHit(text, keywords) {
  const t = String(text || '');
  return keywords.some((k) => isMeaningfulKeyword(k) && t.includes(k));
}

function resolveSources(actor, request, nowMs = Date.now()) {
  const rawTasks = (() => { try { return boardTasks(actor) || []; } catch { return []; } })();
  const tasks = rawTasks.map((t) => ({
    id: String(t.id || ''),
    name: String(t.name || t.title || '未命名任务').slice(0, 120),
    status: String(t.status || t.disposition || ''),
    projectId: t.projectId || null,
    // 2026-12-14 R7 P1-A 修复：任务没有 dueAt（null/undefined/''）不能变成 0（否则被当成 1970 年已逾期 → 周报硬列“卡点”）。
    dueAt: (t.dueAt === null || t.dueAt === undefined || t.dueAt === '') ? null
      : (Number.isFinite(Number(t.dueAt)) ? Number(t.dueAt) : null),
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
  // R7 P1-A：关键词只来自「标题 + 关联任务标题」（不再拼项目名/用户备注/任务名列表，避免无关来源被通用词拉进来）；
  // 来源与标题有 bigram 重合计为相关（与 audit unrelated_source 同口径）。显式 taskId/projectId/sources 仍按归属取，不回归 P1-D。
  const topic = keywords;
  let tasks = [], events = [], memories = [];
  if (Array.isArray(want.taskIds) && want.taskIds.length) tasks = pick(all.tasks, want.taskIds, 'task');
  else if (taskId) tasks = all.tasks.filter((t) => t.id === taskId);
  else if (projectId) tasks = all.tasks.filter((t) => t.projectId === projectId);
  else tasks = all.tasks.filter((t) => hit(t.name, topic));

  if (Array.isArray(want.eventIds) && want.eventIds.length) events = pick(all.events, want.eventIds, 'event');
  else events = all.events.filter((e) => hit(e.title, topic)).slice(0, 20);

  if (Array.isArray(want.memoryIds) && want.memoryIds.length) memories = pick(all.memories, want.memoryIds, 'memory');
  else memories = all.memories.filter((m) => hit(m.text, topic)).slice(0, 20);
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
// R7 P1-A（A3 活材料）：模板降级为显式脚手架，但不再是「固定章节复读机」：
//  · 同一非 metric 来源至多被一个章节引用（同一事实只写一次，不在多节复读）；
//  · 只输出有真实内容的章节；缺数据 → 缺口（集中 ≤3 条，缺口节都有 gaps[] 声明，不出现无声明空节）；
//  · 结构随数据自适应：数据少就短材料（没卡点不硬列卡点；没报价/案例不硬造），可视化同样按数据取舍。
const GAP_MAX = 3;
const SECTION_TITLES = Object.freeze({
  proposal: { background: '背景', approach: '方案', pricing: '报价', cases: '案例', delivery: '交付', risks: '风险' },
  weekly: { data: '数据', done: '完成', blockers: '卡点', next: '下周' },
  review: { conclusion: '结论', evidence: '依据', compare: '对比', decisions: '决策项', todos: '待办' },
  plan: { background: '背景', compare: '对比', suggest: '建议', risks: '风险' },
  'project-status': { kpi: '任务概况', status: '任务状态', risks: '风险与缺口' },
  timeline: { timeline: '时间线', risks: '缺口' },
  compare: { compare: '对比', risks: '缺口' },
  'data-report': { kpi: '关键数字', table: '明细', risks: '说明与缺口' },
  retro: { done: '做成了什么', blockers: '卡点', next: '下一步' },
});
const DONE_STATUSES = new Set(['done', 'completed', 'succeeded', 'cancelled', 'canceled', 'archived']);
const sentenceList = (text) => String(text || '').split(/[。；;！!？?\n]+/).map((s) => s.trim()).filter(Boolean);
const numbersIn = (text) => [...new Set((String(text || '').match(/\d+(?:\.\d+)?/g) || []))];
function memoryAspectItem(mem, kwRe, negRe, max = 3) {
  const picked = sentenceList(mem.text).filter((s) => kwRe.test(s) && !negRe.test(s)).slice(0, max);
  return picked.length ? picked.join('；') : '';
}

export function buildWorkModel({ kind, template, title, subtitle, nowIso, resolved, project, task, userNotes }) {
  const tasks = Array.isArray(resolved.tasks) ? resolved.tasks : [];
  const events = Array.isArray(resolved.events) ? resolved.events : [];
  const memories = Array.isArray(resolved.memories) ? resolved.memories : [];
  const timelineTasks = Array.isArray(resolved.timelineTasks) ? resolved.timelineTasks : [];
  const sources = sourcesView({ tasks, events, memories, project, task });
  const titles = SECTION_TITLES[template] || {};
  const sections = [];
  const gaps = [];
  const used = new Set(); // 非 metric 来源 id：一个来源只在一个章节出现
  const metricId = 'metric:work';
  let remainingGaps = GAP_MAX;
  const nowMs = Number.isFinite(Date.parse(nowIso)) ? Date.parse(nowIso) : Date.now();

  const addSec = (id, kindOf, items, refs, titleOverride = null) => {
    const cleanItems = (items || []).filter((x) => x !== null && x !== undefined && x !== '');
    if (!cleanItems.length) return false;
    const cleanRefs = [];
    for (const r of refs || []) {
      const s = String(r == null ? '' : r);
      if (!s || cleanRefs.includes(s)) continue;
      if (s !== metricId && used.has(s)) continue; // 同一来源不在多节复读
      cleanRefs.push(s);
    }
    if (!cleanRefs.length) return false;
    for (const r of cleanRefs) if (r !== metricId) used.add(r);
    sections.push({ id, kind: kindOf, title: titleOverride || titles[id] || id, items: cleanItems, sourceRefs: cleanRefs });
    return true;
  };
  const addGap = (id, kindOf, need) => {
    if (remainingGaps <= 0) return false;
    remainingGaps -= 1;
    gaps.push({ sectionId: id, need });
    sections.push({ id, kind: kindOf, title: titles[id] || id, items: [{ gap: true, text: '待补充：' + need }], sourceRefs: [] });
    return true;
  };
  const fresh = (list) => list.filter((x) => x && x.id && !used.has(x.id));
  const doneTasks = tasks.filter((t) => DONE_STATUSES.has(String(t.status || '')));
  const openTasks = tasks.filter((t) => !DONE_STATUSES.has(String(t.status || '')));
  const overdueTasks = openTasks.filter((t) => t.dueAt !== null && t.dueAt !== undefined && Number.isFinite(Number(t.dueAt)) && Number(t.dueAt) < nowMs);
  const taskRefs = (list) => list.map((t) => t.id);
  const memRefs = (list) => list.map((m) => m.id);
  const eventRefs = (list) => list.map((e) => e.id);
  void eventRefs;

  // KPI 派生（数字来自真实计数，挂 metric 来源；metric 是唯一允许跨节提及的概览来源，这里只用在一节）
  const metricExcerpt = '任务 ' + tasks.length + ' 项 / 已完成 ' + doneTasks.length + ' 项 / 进行中 ' + openTasks.length + ' 项 / 日程 ' + events.length + ' 条 / 相关记忆 ' + memories.length + ' 条';
  const metricSource = { type: 'metric', id: metricId, label: '统计（本人数据）', excerpt: metricExcerpt };
  if (template === 'weekly' || template === 'project-status' || template === 'data-report') sources.push(metricSource);
  const kpiItems = () => [
    { label: '任务总数', value: String(tasks.length) },
    { label: '已完成', value: String(doneTasks.length) },
    { label: '进行中', value: String(openTasks.length) },
    { label: '日程', value: String(events.length) },
  ];

  if (template === 'proposal') {
    // 报价 / 案例 / 交付：只引用「明确说到这一块且不是否定句」的来源句；同一条记忆只归给最先命中的一节。
    let pool = fresh(memories);
    const takeAspect = (kwRe, maxMem = 3) => {
      const out = [];
      const rest = [];
      for (const m of pool) {
        if (out.length < maxMem) {
          const item = memoryAspectItem(m, kwRe, /(?:还没|没定|未定|待定|没有定|缺|不确定|不明确)/u);
          if (item) { out.push({ m, item }); continue; }
        }
        rest.push(m);
      }
      pool = rest;
      return out;
    };
    const pricing = takeAspect(/(?:报价|价格|费用|金额|预算)/u, 3);
    const cases = takeAspect(/(?:案例|成效|业绩)/u, 2);
    const delivery = takeAspect(/(?:交付|周期|档期|排期|验收)/u, 2);
    const chosenMemIds = new Set([...pricing, ...cases, ...delivery].map((x) => x.m.id));
    if (project) addSec('background', 'text', ['项目：' + project.name], [project.id]);
    // 方案：未完成任务 + 未在报价/案例/交付里用到的记忆作依据（保 P1-D sourceRefs；同一来源只出现一次）。
    // 已完成/其他任务也作为“相关任务”列在方案里（不再单列第二处引用，避免同源复读）。
    const approachTasks = [...fresh(openTasks).slice(0, 3), ...fresh(doneTasks).slice(0, 2)];
    const extraMems = fresh(memories).filter((m) => !chosenMemIds.has(m.id)).slice(0, 2);
    addSec('approach', 'bullets', [...approachTasks.map((t) => '任务：' + t.name + '（' + (t.status || '进行中') + '）'), ...extraMems.map((m) => m.text)], [...taskRefs(approachTasks), ...memRefs(extraMems)]);
    if (pricing.length) addSec('pricing', 'bullets', pricing.map((x) => x.item), memRefs(pricing.map((x) => x.m)));
    if (cases.length) addSec('cases', 'bullets', cases.map((x) => x.item), memRefs(cases.map((x) => x.m)));
    if (delivery.length) addSec('delivery', 'bullets', delivery.map((x) => x.item), memRefs(delivery.map((x) => x.m)));
    // 缺口（≤3，集中说明；缺口节都带 gaps[] 声明，不出现无声明空节）
    if (!pricing.length) addGap('pricing', 'bullets', '需要你确认报价（来源里没有可核对的数字/内容）');
    if (!cases.length) addGap('cases', 'bullets', '需要你确认案例（来源里没有可核对的案例/成效）');
    if (!delivery.length) addGap('delivery', 'bullets', '需要你确认交付（来源里没有交付周期/验收约定）');
    const riskTasks = fresh(openTasks).slice(0, 2);
    const riskMems = fresh(memories).filter((m) => /(?:风险|卡点|延期|阻碍|问题|待解决)/u.test(String(m.text || ''))).slice(0, 2);
    addSec('risks', 'risks', [...riskTasks.map((t) => '还未完成：' + t.name), ...riskMems.map((m) => m.text)], [...taskRefs(riskTasks), ...memRefs(riskMems)])
      || addGap('risks', 'risks', '需要你确认风险/卡点（没有已打开的任务或风险记录可作依据）');
  } else if (template === 'weekly') {
    addSec('data', 'kpi', kpiItems(), [metricId]);
    // 完成：已完成任务；卡点：仅真正逾期/受阻的未完成任务（没卡点就不硬列）；下周：其余未完成任务。
    const done = fresh(doneTasks).slice(0, 8);
    addSec('done', 'bullets', done.map((t) => '已完成：' + t.name), taskRefs(done));
    const blocked = fresh(overdueTasks).slice(0, 5);
    if (blocked.length) addSec('blockers', 'risks', blocked.map((t) => '还未完成：' + t.name + (t.dueAt ? '（截止 ' + businessDayKey(Number(t.dueAt)) + '）' : '')), taskRefs(blocked));
    const next = fresh(openTasks).slice(0, 8);
    addSec('next', 'todos', next.map((t) => t.name), taskRefs(next));
  } else if (template === 'review') {
    const mem1 = fresh(memories).slice(0, 1);
    if (!addSec('conclusion', 'text', mem1.map((m) => m.text), memRefs(mem1))) addGap('conclusion', 'text', '需要你确认结论与依据（来源里没有相关记录）');
    const mem2 = fresh(memories).slice(0, 4);
    if (!addSec('evidence', 'bullets', mem2.map((m) => m.text), memRefs(mem2))) addGap('evidence', 'bullets', '需要你确认依据（来源里没有相关记录）');
    const cmp = fresh(doneTasks).slice(0, 6);
    if (!addSec('compare', 'compare', cmp.map((t) => ({ left: t.name, right: statusLabelOf(t.status) })), taskRefs(cmp))) addGap('compare', 'compare', '需要你确认对比对象（或先补已完成任务/来源）');
    const decisions = fresh(openTasks).slice(0, 3);
    if (!addSec('decisions', 'todos', decisions.map((t) => t.name), taskRefs(decisions))) addGap('decisions', 'todos', '需要你确认决策项（来源里没有待决事项）');
    const todos = fresh(openTasks).slice(0, 5);
    if (!addSec('todos', 'todos', todos.map((t) => t.name), taskRefs(todos))) addGap('todos', 'todos', '需要你确认下一步要做什么（或先补任务）');
  } else if (template === 'plan') {
    if (project) addSec('background', 'text', ['项目：' + project.name], [project.id]);
    const cmp = fresh(doneTasks).slice(0, 5);
    if (!addSec('compare', 'compare', cmp.map((t) => ({ left: t.name, right: statusLabelOf(t.status) })), taskRefs(cmp))) addGap('compare', 'compare', '需要你确认对比对象（或先补已完成任务/来源）');
    const sugTasks = fresh(openTasks).slice(0, 6);
    const sugMems = (sugTasks.length ? [] : fresh(memories).slice(0, 2));
    if (!addSec('suggest', 'bullets', [...sugTasks.map((t) => '任务：' + t.name), ...sugMems.map((m) => m.text)], [...taskRefs(sugTasks), ...memRefs(sugMems)])) addGap('suggest', 'bullets', '需要你确认方案要点（或先补一条相关任务/记忆）');
    const riskMems = fresh(memories).filter((m) => /(?:风险|卡点|延期|阻碍|问题)/u.test(String(m.text || ''))).slice(0, 2);
    if (!addSec('risks', 'risks', riskMems.map((m) => m.text), memRefs(riskMems))) addGap('risks', 'risks', '需要你确认风险（来源里没有风险记录）');
  } else if (template === 'project-status') {
    addSec('kpi', 'kpi', kpiItems(), [metricId]);
    // 任务状态：已完成事项；风险与缺口：未完成事项（两组互不重复引用，避免同一任务在多节复读）。
    const done = fresh(doneTasks).slice(0, 12);
    if (!addSec('status', 'status', done.map((t) => ({ name: t.name, status: statusLabelOf(t.status) })), taskRefs(done))) addGap('status', 'status', '还没有已完成的任务可列');
    const open = fresh(openTasks).slice(0, 12);
    if (!addSec('risks', 'risks', open.map((t) => '还未完成：' + t.name + (t.dueAt ? '（截止 ' + businessDayKey(Number(t.dueAt)) + '）' : '')), taskRefs(open))) addGap('risks', 'risks', '需要你确认风险/卡点（没有已打开的任务可作依据）');
  } else if (template === 'timeline') {
    const tlEvents = fresh(events).slice(0, 12).map((e) => ({ _ms: Date.parse(String(e.start || '')) || 0, time: humanWhen(e.start, { allDay: e.allDay }), title: e.title, ref: e.id }));
    const tlTasks = fresh(timelineTasks).map((t) => ({ t, ms: Number.isFinite(Number(t.dueAt)) ? Number(t.dueAt) : Number(t.createdAt) }))
      .filter((x) => Number.isFinite(x.ms)).slice(0, 12)
      .map(({ t, ms }) => ({ _ms: ms, time: humanWhen(new Date(ms).toISOString(), {}), title: t.name, ref: t.id }));
    const merged = [...tlEvents, ...tlTasks].sort((a, b) => a._ms - b._ms).slice(0, 12);
    if (!addSec('timeline', 'timeline', merged.map(({ time, title }) => ({ time, title })), merged.map((x) => x.ref))) addGap('timeline', 'timeline', '还没有日程可排时间线');
    const open = fresh(openTasks).slice(0, 5);
    addSec('risks', 'risks', open.map((t) => '还未完成：' + t.name), taskRefs(open)) || addGap('risks', 'risks', '需要你确认风险/卡点（没有已打开的任务可作依据）');
  } else if (template === 'compare') {
    const cmp = fresh(tasks).slice(0, 6);
    if (!addSec('compare', 'compare', cmp.map((t) => ({ left: t.name, right: statusLabelOf(t.status) })), taskRefs(cmp))) addGap('compare', 'compare', '需要你确认对比对象（或先补任务/来源）');
  } else if (template === 'data-report') {
    addSec('kpi', 'kpi', kpiItems(), [metricId]);
    const rows = fresh(tasks).slice(0, 15);
    if (!addSec('table', 'table', rows.map((t) => [t.name, statusLabelOf(t.status), t.dueAt ? businessDayKey(Number(t.dueAt)) : '—']), taskRefs(rows))) addGap('table', 'table', '还没有任务明细可列');
  } else if (template === 'retro') {
    const done = fresh(doneTasks).slice(0, 8);
    if (!addSec('done', 'bullets', done.map((t) => '已完成：' + t.name), taskRefs(done))) addGap('done', 'bullets', '还没有已完成的任务可写');
    const blocked = fresh(overdueTasks).slice(0, 5);
    if (!addSec('blockers', 'risks', blocked.map((t) => '还未完成：' + t.name), taskRefs(blocked))) addGap('blockers', 'risks', '需要你确认卡点（没有已过期/受阻的任务记录）');
    const next = fresh(openTasks).slice(0, 8);
    if (!addSec('next', 'todos', next.map((t) => t.name), taskRefs(next))) addGap('next', 'todos', '需要你确认下一步要做什么（或先补任务）');
  } else {
    // 未知模板兜底：不空壳——有来源就给概览，没有就走缺口声明。
    addSec('summary', 'text', [...tasks.slice(0, 3).map((t) => '任务：' + t.name), ...memories.slice(0, 2).map((m) => m.text)], [...taskRefs(tasks.slice(0, 3)), ...memRefs(memories.slice(0, 2))])
      || addGap('summary', 'text', '需要你补充这一节的内容');
  }

  // userNotes（用户补充要求）：只进文档类材料（可视化页不渲染 userNotes，沿用旧契约），附到能核对其中数字的已有内容节；
  // 没有合适位置时不硬塞（避免数字无来源）。
  const notes = kind === 'document' ? String(userNotes || '').trim() : '';
  if (notes) {
    const noteNums = numbersIn(notes);
    const srcText = new Map(sources.map((s) => [String(s.id), [s.label || '', s.excerpt || ''].join(' ')]));
    const target = sections.find((s) => s.sourceRefs.length && !s.items.some((it) => it && it.gap === true)
      && noteNums.every((n) => s.sourceRefs.some((r) => (srcText.get(String(r)) || '').includes(n))));
    if (target) target.items.push(notes);
  }
  // 来源清单与登记一致：所有 section sourceRefs 必须在 sources 里；≤20 条（先保被引用的，再补相关未引用记忆/项目）。
  // 未引用但仍保留：project 与「主题相关」的 memory（P1-D 要求来源明细可枚举 sourceRefs 外的来源；无关任务/日程不硬塞）。
  const allRefs = new Set();
  for (const s of sections) for (const r of s.sourceRefs) allRefs.add(String(r));
  const relevanceTerms = titleKeywords(title + ' ' + (task ? (task.name || task.title || '') : ''));
  const finalSources = [];
  const seenSrc = new Set();
  const pushSource = (s) => {
    if (!s || typeof s !== 'object' || s.id === undefined || s.id === null) return;
    const id = String(s.id);
    if (!id || seenSrc.has(id) || finalSources.length >= 20) return;
    seenSrc.add(id);
    finalSources.push(s);
  };
  for (const s of sources) if (allRefs.has(String(s.id))) pushSource(s);
  for (const s of sources) {
    // 未引用但仍保留（P1-D 明细可枚举 sourceRefs 外来源 + 来源区完整；总上限 20，被引用的已优先）。来源均由本人数据筛选而来。
    pushSource(s);
  }
  void relevanceTerms;
  return { template, title, subtitle: subtitle || '', generatedAt: nowIso, locale: 'zh-CN', sections, sources: finalSources, gaps };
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
  out.push('', '生成时间：' + shanghaiStamp(model.generatedAt));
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
    + '<p class="sub">生成时间：' + escHtml(shanghaiStamp(model.generatedAt)) + '</p></header>'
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
  const { kind, template, conversationId, userNotes, userText, sources } = norm;
  let taskId = norm.taskId;
  let projectId = norm.projectId;
  const linkBasis = {};
  const nowMsSafe = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const nowIso = new Date(nowMsSafe).toISOString();
  // R7.1 星期时区：标题/正文/日期一律按 Asia/Shanghai（2026-12-15=周二）；调用方/模型写错的星期在生成前校正。
  const title = correctShanghaiWeekdays(norm.title, nowMsSafe);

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
  // R7 P1-A：相关度只看「材料标题 + 关联任务标题」的 bigram 重合（不再拼项目名/用户备注/任务名列表拉来源）。
  const keywords = titleKeywords(title + ' ' + (task ? (task.name || task.title || '') : ''));
  const resolved = filterSources(all, norm, keywords);
  /* 2026-12-14 灵感预设修复：时间词（今天/这周）不是内容关键词，filterSources 的关键词命中不了今天的日程/到期任务
     → 「把今天的安排做成可视化页」被判 no_source。对 timeline 模板，若原文明确指向今天/这周/安排/日程，
     按时间窗取本人的真实日程 + 当日到期任务作为来源（只取本人；不匹配标题、不编造）。 */
  if (template === 'timeline') {
    const askText = [userText, title, userNotes].filter(Boolean).join(' ');
    if (/(?:今天|今日|这周|本周|这星期|本星期|安排|日程)/.test(askText) && !resolved.events.length) {
      const ms = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      // R7.1：时间窗按 Asia/Shanghai 的今天/本周（不再用机器本地时区——PST 下 00:00 会算成昨天）。
      const sh = shanghaiParts(ms);
      const dayStart = Date.UTC(sh.y, sh.m - 1, sh.d) - 8 * 3600e3;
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
    return fail(422, 'artifact.no_source', '没有可用来源：先记几条相关的任务、日程或记忆，再来生成（不会编造内容）。', { gaps: [{ sectionId: '*', need: '补来源' }] });
  }
  // ② Model
  const model = buildWorkModel({
    kind, template, title, subtitle: project ? project.name : (task ? (task.name || task.title || '') : ''), nowIso,
    resolved, project, task, userNotes,
  });
  // ③ Validate
  const checked = validateWorkModel(model);
  if (!checked.ok) return fail(400, 'artifact.invalid', '产物校验没通过：' + checked.reason, { reason: checked.reason });
  // 幂等键（缺省：来源内容指纹 + 模板 + 标题 + 归属）
  // R7 P1-A：指纹不只取 id——任务状态/截止、日程标题/时间、记忆文本变化也算“来源变了”→ 自动生成新版本（同天不再卡死在一份）。
  // 来源完全相同 → 同一 requestKey → duplicate 复用同一份（幂等只用于“完全相同请求+来源未变”）。
  const sourceFingerprint = sha256(JSON.stringify([
    resolved.tasks.map((t) => [t.id, t.status || '', t.dueAt ?? null, t.name || '']),
    resolved.events.map((e) => [e.id, e.title || '', e.start || '']),
    resolved.memories.map((m) => [m.id, m.text || '']),
  ]));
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
    const markdown = correctShanghaiWeekdays(modelMarkdown(model), nowMsSafe);
    const rendered = await renderDocument({ format: 'docx', title, markdown });
    if (!rendered.ok) return fail(rendered.status || 500, rendered.code || 'documents.render_failed', rendered.message || '文档生成失败');
    bytes = rendered.buffer; mime = rendered.mime || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'; filename = rendered.filename;
  } else {
    const html = correctShanghaiWeekdays(renderTemplateHtml(model), nowMsSafe);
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
    gaps: model.gaps, sourcesCount: storedSources.length,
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
  // R7.1 D1 写侧：产物真实引用的 fact → fact.workRefs（与 chatArtifactRegistry 同口径；只投影真实存在 fact、不造引用）。
  try {
    const factIds = [...new Set([
      ...(storedSources || []).map((s) => s && (s.factId || s.id)),
      ...((entry.sections || []).flatMap((s) => (Array.isArray(s.sourceRefs) ? s.sourceRefs : []))),
    ])].filter((x) => typeof x === 'string' && x.startsWith('fact-'));
    if (factIds.length) {
      const { projectFactWorkRefs } = await import('../application/tasks.js');
      projectFactWorkRefs(actor, factIds, { type: 'artifact', id: (reg.entry && reg.entry.hash) || saved.artifact.hash, basis: 'artifact_sources' });
    }
  } catch { /* 投影失败不阻断产物登记/回执 */ }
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
    // 第七轮 T7：列表/详情保留真实生成来源（chat.document/chat.visual 等），只增字段、不泄露正文。
    origin: e.origin || null,
    filename: e.filename, downloadUrl: e.downloadUrl, previewUrl: e.previewUrl,
    ...(e.docId ? { docId: e.docId, docVersion: e.docVersion } : {}),
    projectId: e.projectId || null, taskId: e.taskId || null, conversationId: e.conversationId || null,
    gaps: e.gaps || [], sourcesCount: e.sourcesCount || 0, createdAt: e.createdAt,
    ...(Array.isArray(e.sources) && e.sources.length ? { sources: sanitizeArtifactSources(e.sources) } : {}),
    ...(e.taskLinkBasis ? { taskLinkBasis: e.taskLinkBasis } : {}),
    ...(e.projectLinkBasis ? { projectLinkBasis: e.projectLinkBasis } : {}),
  })), count: r.items.length };
}

// ============================================================================
// R7 P1-A（A3 活材料）· 默认模型路径的真实来源 brief / 后处理 / 质量指标（纯读 + 纯函数，不写库、不调模型）
// ============================================================================

// 把一段原始文本变成“只跟这件事有关”的主题词（去掉 周报/方案/材料… 等通用形态词），用于来源筛选与 brief。
function materialTermsOf(text) {
  return titleKeywords(String(text || '').slice(0, 400)).filter((k) => isMeaningfulKeyword(k));
}

/**
 * 给默认模型路径（generate_document / generate_visual_page）准备「真实 owner 来源」brief：
 * 只取本人（owner 隔离）当前生效 tasks / memories / events / projects / 已有材料，按任务或主题词相关度筛选；
 * 有上限（≤12 条来源、每条 ≤200 字）、写入前脱敏（sanitizeArtifactSources）、不读他人数据、不编造。
 * 另列可更新的旧文档（docId/docVersion），供「更新/换一版/压缩/改成…」走 docId 新版本。
 * 返回 { block, sources, docs, taskId, projectId, taskLinkBasis, projectLinkBasis }；任何读取失败都返回空 brief（fail-open）。
 */
export function buildMaterialBrief(actor, { text = '', taskId = null, projectId = null, nowMs = Date.now(), env = process.env, conversationId = null, revision = false } = {}) {
  const empty = { block: '', sources: [], docs: [], taskId: null, projectId: null, taskLinkBasis: null, projectLinkBasis: null, revisionArtifact: null };
  try {
    if (typeof actor !== 'string' || !actor.trim()) return empty;
    const raw = String(text || '').trim().slice(0, 2000);
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    let link = { taskId: null, projectId: null, taskLinkBasis: null, projectLinkBasis: null };
    try { link = resolveWorkLink(actor, { text: raw, taskId: taskId || null, projectId: projectId || null }) || link; } catch { /* 不猜关联 */ }
    const all = resolveSources(actor, {}, now);
    const projects = (() => { try { return listProjects(actor) || []; } catch { return []; } })();
    const linkedProject = link.projectId ? projects.find((p) => p && String(p.id) === String(link.projectId)) || null : null;
    const linkedTask = link.taskId ? (all.tasks.find((t) => t.id === link.taskId) || null) : null;
    const terms = [...new Set([
      ...materialTermsOf(raw),
      ...materialTermsOf(linkedTask ? linkedTask.name : ''),
      ...materialTermsOf(linkedProject ? linkedProject.name : ''),
    ])];
    const termHit = (s) => terms.some((k) => String(s || '').includes(k));

    // —— 任务：显式关联/项目归属优先，其次主题词命中；最多 5 条 ——
    const tasksOut = [];
    const taskSeen = new Set();
    const pushTask = (t) => { if (t && t.id && !taskSeen.has(t.id) && tasksOut.length < 5) { taskSeen.add(t.id); tasksOut.push(t); } };
    if (linkedTask) pushTask(linkedTask);
    for (const t of all.tasks) {
      if (tasksOut.length >= 5) break;
      if (link.projectId && t.projectId === link.projectId) pushTask(t);
      else if (terms.length && termHit(t.name)) pushTask(t);
    }
    // —— 日程：今天/这周/安排 → 时间窗；否则主题词命中；最多 4 条 ——
    const eventsOut = [];
    const winAsk = /(?:今天|今日|这周|本周|这星期|本星期|安排|日程)/.test(raw);
    if (winAsk) {
      // R7.1：今天/这周的时间窗按 Asia/Shanghai 业务日（PST 环境同样正确）。
      const sh = shanghaiParts(now);
      const dayStart = Date.UTC(sh.y, sh.m - 1, sh.d) - 8 * 3600e3;
      const weekAsk = /(?:这周|本周|这星期|本星期)/.test(raw);
      const endMs = dayStart + (weekAsk ? 7 : 1) * 86400000;
      for (const e of all.events) {
        if (eventsOut.length >= 4) break;
        const ms = Date.parse(String(e.start || ''));
        if (Number.isFinite(ms) && ms >= dayStart && ms < endMs) eventsOut.push(e);
      }
    }
    if (!eventsOut.length) {
      for (const e of all.events) {
        if (eventsOut.length >= 4) break;
        if (terms.length && termHit(e.title)) eventsOut.push(e);
      }
    }
    // —— 记忆：任务已落盘 memoryLinks 优先，其次与「这件事」有主题词重合的当前生效事实；最多 8 条 ——
    const memoriesOut = [];
    const memSeen = new Set();
    const byMemId = new Map(all.memories.map((m) => [m.id, m]));
    const pushMem = (m) => {
      if (!m || !m.id || !m.text || memSeen.has(m.id) || memoriesOut.length >= 8) return;
      if (m.type === 'taboo' || isPollutionFact(m)) return;
      memSeen.add(m.id);
      memoriesOut.push(m);
    };
    if (link.taskId) {
      for (const l of loadTaskMemoryLinks(actor, link.taskId)) {
        if (!l || !l.factId) continue;
        const m = byMemId.get(String(l.factId));
        if (m) pushMem(m);
      }
    }
    try {
      const query = [raw, linkedTask ? linkedTask.name : ''].filter(Boolean).join(' ').slice(0, 400);
      if (query) {
        for (const r of selectRelevantMemoryRefs(actor, { query, limit: 6, now }) || []) {
          if (!r || !r.factId) continue;
          const m = byMemId.get(String(r.factId));
          if (!m) continue;
          if (memSeen.has(m.id)) continue;
          if (!termHit(m.text)) continue; // 只认与这件事有主题词重合的来源，不靠「周报/材料」等通用词拉无关事实
          pushMem(m);
        }
      }
    } catch { /* 检索失败只少记忆来源 */ }

    // —— 已有材料/文档（用于「更新/换一版」给同一个 docId 出新版本；R9.0 修订：找到上一版底稿 revisionMarkdown） ——
    const docs = [];
    let listedItems = [];
    try {
      const listed = listWorkArtifacts(actor, { limit: 60, env });
      if (listed && listed.ok && Array.isArray(listed.items)) listedItems = listed.items.slice();
    } catch { /* 已有材料读不到只是少一段版本提示 */ }
    // R9.0：修订时挑「上一版」——同对话最近 > 标题主题命中 > 最新带底稿的；没有底稿就不冒充能改。
    let primary = null;
    if (revision && listedItems.length) {
      const withMd = listedItems.filter((a) => a && a.hash && (a.revisionStored === true || (typeof a.revisionMarkdown === 'string' && a.revisionMarkdown.trim())));
      const same = conversationId ? withMd.filter((a) => a.conversationId === conversationId) : [];
      let pool = [...same, ...withMd.filter((a) => !same.includes(a))];
      // 用户说「这份可视化材料/这个页面」→ 只在可视化里挑；说「文档/Word」→ 只在文档里挑；否则按标题主题命中，再退回最新带底稿的。
      const wantVisual = /(?:可视化|页面|看板|H5|网页)/.test(raw) && !/(?:文档|word|Word|docx?|PDF|pdf|PPT|ppt)/.test(raw);
      const wantDoc = /(?:文档|word|Word|docx?|PDF|pdf|PPT|ppt)/.test(raw) && !/(?:可视化|页面|看板|H5|网页)/.test(raw);
      if (wantVisual) pool = pool.filter((a) => a.kind === 'visual');
      else if (wantDoc) pool = pool.filter((a) => a.kind === 'document');
      // R10.1：像「再详细一点」这种无对象的短跟进，只认同一对话里的旧材料；别把别的对话最新产物当上一版（有「这份可视化/里面/标题/分析」等指代才允许跨对话）。
      const bareFollowup = /^(?:再详细|更详细|详细一点|详细些|具体一点|再具体|展开讲|展开说|展开写|深入一点|丰富一点|再丰富|重做一版|重新做一版|重来一版|再来一版|重新生成|重做|重来|展开|详细点|好|好了吗|继续)[。.!！?？~～\s]*$/.test(raw)
        || (!wantVisual && !wantDoc && !/(?:这份|这篇|这个|上面|刚才|上一版|里面|其中|原文|材料|总结|报告|文档|可视化|页面|周报|方案|PPT|ppt|文字|内容|这一版|这版|这页|标题|参考来源|分析|判断)/.test(raw));
      if (bareFollowup) pool = pool.filter((a) => same.includes(a));
      // listWorkArtifacts 不保证按时间倒序（实测旧版可能排在前面）→ 同对话优先，其次按 createdAt 新→旧；标题主题命中只在最新候选中挑。
      pool = pool.slice().sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0));
      primary = pool.find((a) => a.title && terms.length && termHit(a.title)) || pool[0] || null;
    }
    const ordered = primary ? [primary, ...listedItems.filter((a) => a !== primary)] : listedItems;
    for (const a of ordered) {
      if (!a || !a.hash || docs.length >= 6) continue;
      const linked = (link.taskId && a.taskId === link.taskId) || (link.projectId && a.projectId === link.projectId);
      const topicHit = a.title && terms.length && termHit(a.title);
      if (a !== primary && !linked && !topicHit) continue;
      docs.push({
        hash: a.hash, title: a.title || a.filename || '材料', kind: a.kind || null, template: a.template || null,
        ...(a.docId ? { docId: a.docId, docVersion: a.docVersion || null } : {}),
        createdAt: a.createdAt || null,
      });
    }
    let revisionText = '';
    if (revision && primary) {
      if (primary.revisionStored === true) revisionText = readRevisionMarkdown({ actor, hash: primary.hash, env });
      if ((!revisionText || !revisionText.trim()) && typeof primary.revisionMarkdown === 'string') revisionText = primary.revisionMarkdown;
    }
    let revisionArtifact = (revision && primary && revisionText.trim())
      ? { hash: primary.hash, title: primary.title || primary.filename || '上一版', kind: primary.kind || null, format: primary.kind === 'visual' ? 'page' : (String(primary.filename || '').split('.').pop() || 'docx'), ...(primary.docId ? { docId: primary.docId, docVersion: primary.docVersion || null } : {}), sources: Array.isArray(primary.sources) ? primary.sources : [], markdown: String(revisionText).slice(0, 12000) }
      : null;

    // —— 有界 + 脱敏来源清单 ——
    const rawSources = [];
    if (linkedProject) rawSources.push({ type: 'project', id: String(linkedProject.id), label: String(linkedProject.name || '').slice(0, 120), excerpt: '项目：' + String(linkedProject.name || '') });
    for (const t of tasksOut) rawSources.push({ type: 'task', id: String(t.id), label: String(t.name || '').slice(0, 120), excerpt: '任务：' + String(t.name || '') + '（' + (t.status || '进行中') + '）' + (t.dueAt ? ' · 截止 ' + businessDayKey(Number(t.dueAt)) : '') });
    for (const e of eventsOut) rawSources.push({ type: 'event', id: String(e.id), label: String(e.title || '').slice(0, 120), excerpt: '日程：' + String(e.title || '') + ' ' + (() => { try { return humanWhen(e.start, { allDay: e.allDay === true }); } catch { return String(e.start || ''); } })() });
    for (const m of memoriesOut) rawSources.push({ type: 'memory', id: String(m.id), factId: String(m.id), memoryId: String(m.id), label: String(m.text || '').slice(0, 120), excerpt: String(m.text || ''), ...(m.source ? { source: String(m.source) } : {}) });
    const sources = sanitizeArtifactSources(rawSources).slice(0, 12);

    const lines = [];
    if (sources.length) {
      lines.push('【材料真实来源（本人数据，已脱敏；共 ' + sources.length + ' 条，编号只为方便你核对，不要写进正文）】');
      const typeLabel = { project: '项目', task: '任务', event: '日程', memory: '记忆', metric: '统计', unknown: '来源' };
      let n = 0;
      for (const s of sources) {
        n += 1;
        const label = typeLabel[s.type] || '来源';
        const head = '- S' + n + ' [' + label + '] ';
        const body = String(s.excerpt || s.label || '').replace(/\s+/g, ' ').trim();
        if (!body) continue;
        const line = head + body.slice(0, 200);
        if (lines.join('\n').length + line.length > 2400) break;
        lines.push(line);
      }
    } else {
      lines.push('【材料真实来源（本人数据）】');
      lines.push('（没有检索到与这件事直接相关的任务/记忆/日程/材料。不要编：只依据他原话里给的信息写短材料。不要问偏好/下一步/未来选项；只有真正缺了会写错的关键事实，才在文末列 1 条具体问题，其余情况直接按合理默认交付、不写「需要你确认」。）');
    }
    if (docs.length) {
      lines.push('');
      lines.push('【已有材料/文档（用户要“更新/换一版/压缩/改成…/加最新进展”时：给 generate_document 传同一个 docId 出新版本，不要另起一份；没有 docId 的旧模板 HTML 可重新生成一份新的）】');
      for (const d of docs) {
        const ver = d.docId ? ('docId=' + d.docId + (d.docVersion ? '，当前第 ' + d.docVersion + ' 版' : '')) : (d.kind === 'visual' ? ('hash=' + d.hash) : '无 docId（旧模板产物）');
        lines.push('- 「' + String(d.title).slice(0, 60) + '」' + (d.kind === 'visual' ? '（可视化页，' : '（文档，') + ver + '）');
      }
    }
    if (revisionArtifact) {
      lines.push('');
      lines.push('【上一版内容（修订底稿）—「' + String(revisionArtifact.title).slice(0, 60) + '」，' + (revisionArtifact.kind === 'visual' ? '可视化页' : '文档') + (revisionArtifact.docId ? '，docId=' + revisionArtifact.docId + '，当前第 ' + (revisionArtifact.docVersion || 1) + ' 版' : '') + '】');
      lines.push('【本轮是修订：只改用户明确要求改的地方；没有要求改的标题/段落/列表/数字/来源/顺序尽量逐字保留，不要重写全篇，不要用新搜索内容替换；输出完整的新版 markdown。】');
      lines.push(revisionArtifact.markdown || '');
      lines.push('【上一版内容到此为止】');
      // 内部底稿只给模型；对外返回时去掉 markdown 字段，避免整段旧文被重复当来源记录。
      revisionArtifact = { ...revisionArtifact, markdown: '' };
    }
    lines.push('');
    lines.push('（只写来源和本轮原话里有的；数字/金额/日期/承诺/案例照来源，来源没有就不写。同一事实只写一次；无关来源别用；真正影响交付的缺件集中到最后 1 节（最多 1 条关键问题；偏好/下一步/以后选项不算缺口，不要写）；没有阻断缺件就不要这一节。交付后回复最多补一句事实/范围说明，不要用「如果需要更详细的…跟我说」「想要更全的一版，我可以换个关键词再抓一次」「需要的话我再…」「再说一句『做』/『继续』」这类泛泛邀约把下一步推回用户。）');
    const block = lines.join('\n').slice(0, revision ? 16000 : 3200);
    return { block, sources, docs, taskId: link.taskId || null, projectId: link.projectId || null, taskLinkBasis: link.taskLinkBasis || null, projectLinkBasis: link.projectLinkBasis || null, revisionArtifact };
  } catch {
    return empty;
  }
}

const MATERIAL_HEADING_RE = /^\s{0,3}(#{1,6})\s+/;
const MATERIAL_BULLET_RE = /^\s*(?:[-*+]\s+|\d+[.、)]\s+)/;
const MATERIAL_GAP_LINE_RE = /^\s*(?:[-*+]\s+)?(?:待补充|待确认|需要你确认|需你确认|待你确认)\s*[：:]/;
// R7.1 D5：缺口/占位/需确认的识别面（含 V1 客户版提案里大量出现的短写法「待补」「此段待补」「**待补**」与表格单元格「待补」）。
const MATERIAL_GAP_TOKEN_RE = /(?:待补(?:充)?|待确认|待你确认|需你确认|需要你确认|待定待补|TBD|N\/A)/i;
const MATERIAL_GAP_SECTION_RE = /^(?:[一二三四五六七八九十0-9]+[、.．)）]\s*)?(?:待补充?|待确认|需要你确认|需你确认|待你确认|还需你确认|要你确认)/;
const MATERIAL_NEEDS_TITLE = '需要你确认';
const CN_NUM_RE = /^([一二两三四五六七八九十])(?:处|项|条|个)?$/;
// 2026-12-15 用户要求（像 Today 一样默认直接呈现，该问才问）：
// 「要不要以后扩大来源」「固定做成 PDF 还是照常 4:40 文字汇报」「下次要不要…」这类偏好/下一步/未来选项不是阻断交付的缺口，
// 不允许被收进「需要你确认」；真正的缺件（报价/案例/交付周期等或影响写对的关键事实）仍保留。
const MATERIAL_PREFERENCE_Q_RE = /(?:(?:要不要|需不需要|用不用|是否).{0,10}(?:以后|下次|之后|多找|扩大|固定|做成|改成|换种|照常|继续这样|每次都)|(?:以后|下次|之后|这类|今后).{0,20}(?:固定(?:做成|用|输出|都)?|照常|还是(?:照常|固定|做成)|多找几个|扩大来源|多汇总|继续这样|每次都|做成\s*(?:PDF|pdf|页面|PPT|ppt))|固定做成|照常.{0,8}(?:文字)?(?:汇报|推送|发给我|报告))/u;
function isMaterialPreferenceQuestion(raw) {
  return MATERIAL_PREFERENCE_Q_RE.test(String(raw == null ? '' : raw));
}

function shanghaiParts(ms) {
  const at = new Date((Number.isFinite(Number(ms)) ? Number(ms) : Date.now()) + 8 * 3600e3);
  return { y: at.getUTCFullYear(), m: at.getUTCMonth() + 1, d: at.getUTCDate(), wd: at.getUTCDay() };
}
const CN_WD = ['日', '一', '二', '三', '四', '五', '六'];

/**
 * R7.1 D5/星期时区：把材料标题/正文里「日期 + 星期」的错误星期按 **Asia/Shanghai** 校正
 * （2026-12-15 = 周二；V1 证：模型把 12月15日 写成「周一」，其余日期对）。纯函数、零 IO；
 * 支持 `2026-12-15（周一）` / `2026年12月15日 周一` / `12月15日（周一）` / `12-15 周一` 四种写法；
 * 年份缺省时取「离 now 最近」的那一年（跨年 12/31↔1/1 不误判）；只改星期，不改日期本身；无法判定的不动。
 */
export function correctShanghaiWeekdays(text, nowMs = Date.now()) {
  const src = typeof text === 'string' ? text : String(text == null ? '' : text);
  if (!src || !/(?:周|星期|礼拜)[一二三四五六日天]/.test(src)) return src;
  const now = shanghaiParts(nowMs);
  const dayNo = (y, m, d) => Date.UTC(y, m - 1, d) / 86400e3;
  const pickYear = (m, d) => {
    let y = now.y;
    // 同一年内检查该日期离 now 是否超过 ±180 天；是则取相邻年份里更近的（处理 now=1月/12月 跨年）
    const cands = [y - 1, y, y + 1].map((yy) => ({ yy, dist: Math.abs(dayNo(yy, m, d) - dayNo(now.y, now.m, now.d)) }));
    cands.sort((a, b) => a.dist - b.dist);
    return cands[0].yy;
  };
  const fix = (whole, yRaw, mRaw, dRaw, style) => {
    const m = Number(mRaw); const d = Number(dRaw);
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return whole;
    const y = yRaw ? Number(yRaw) : pickYear(m, d);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return whole; // 非法日期不动
    const wd = CN_WD[dt.getUTCDay()];
    if (style === 'year') return whole.replace(/([（(]?(?:周|星期|礼拜))[一二三四五六日天]([)）]?)$/u, '$1' + wd + '$2');
    return whole.replace(/([（(]?(?:周|星期|礼拜))[一二三四五六日天]([)）]?)$/u, '$1' + wd + '$2');
  };
  return src
    .replace(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?\s*[（(]?\s*(?:周|星期|礼拜)[一二三四五六日天]\s*[)）]?/gu, (w, y, m, d) => fix(w, y, m, d, 'year'))
    .replace(/(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*[（(]?\s*(?:周|星期|礼拜)[一二三四五六日天]\s*[)）]?/gu, (w, m, d) => fix(w, null, m, d, 'md'))
    .replace(/(\d{4})-(\d{1,2})-(\d{1,2})\s*[（(]?\s*(?:周|星期|礼拜)[一二三四五六日天]\s*[)）]?/gu, (w, y, m, d) => fix(w, y, m, d, 'iso'))
    .replace(/(\d{1,2})-(\d{1,2})\s*[（(]?\s*(?:周|星期|礼拜)[一二三四五六日天]\s*[)）]?/gu, (w, m, d) => fix(w, null, m, d, 'md'));
}

function gapTopicOf(raw) {
  let t = String(raw || '')
    .replace(MATERIAL_HEADING_RE, '')
    .replace(/^\s*(?:[-*+]\s+|\d+[.、)）]\s*)/, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/^(?:[一二三四五六七八九十0-9]+[、.．)）]\s*)/, '')
    .replace(MATERIAL_GAP_TOKEN_RE, '')
    .replace(/(?:此段|此处|这里|内容|暂无|暂缺|还没定|未定|待定|空着|均|全部|几乎每格|每格|的|：|:|，|,|（|）|\(|\)|「|」|\s)+/g, '')
    .trim();
  if (!t) return '';
  if (t.length > 24) t = t.slice(0, 24);
  return t;
}

/**
 * R7.1 D5 增强版材料 markdown 后处理（默认模型材料）：
 *  ① 连续空行 ≤2、行尾空白；重复正文/列表行只留一次（同一事实只写一次）；
 *  ② 缺口/占位（待补 / 待补充 / 待确认 / 需你确认 / 此段待补 / **待补** / 表格逐格待补）集中：
 *     - 纯占位小节（标题即「待补充/待确认/…」或标题含待补）整节移出；
 *     - 纯占位段落/列表项删除；含真实内容但夹带「（待补）」的去掉占位词保留正文；
 *     - 表格：含占位单元格的行整行删除；只剩表头/分隔线的空表整表删除；
 *     - 全部占位信息汇总成**唯一**一个文末 `## 需要你确认`，最多 3 条（主题来自被删小节/表行，去重）；
 *  ③ 若清完占位后正文已无实际内容：输出精简诚实稿（当前来源没有可引用内容 + ≤3 条需要你确认），不留空表/空节；
 *  ④ 干净输入逐字返回原串（R3 hash/回执/下载不回归）。
 * 返回 { markdown, gaps, gapCount }：gaps = [{sectionId:'needs-confirm', need}]（≤3），与正文「需要你确认」条数一一对应。
 */
export function tidyMaterialMarkdownWithGaps(markdown, { title = '' } = {}) {
  const src = String(markdown == null ? '' : markdown).replace(/\r\n/g, '\n');
  if (!src.trim()) return { markdown: src, gaps: [], gapCount: 0 };
  // 先按 H1–H6 切块，识别“整节都是占位”的节（标题含缺口词，或正文全是占位/空）
  const lines = src.split('\n');
  const topics = [];
  const addTopic = (raw) => {
    if (isMaterialPreferenceQuestion(raw)) return;
    const t = gapTopicOf(raw);
    if (t && !topics.includes(t)) topics.push(t);
  };
  // 找节边界（仅 H2+ 作为小节；H1 视为标题，不参与整节删除判断，但如果 H1 含缺口词也只收集主题）
  const isH = (l) => { const m = MATERIAL_HEADING_RE.exec(l); return m ? m[1].length : 0; };
  const blocks = [];
  let cur = { heading: null, lines: [] };
  for (const l of lines) {
    if (isH(l) > 0) {
      if (cur.heading !== null || cur.lines.some((x) => x.trim())) blocks.push(cur);
      cur = { heading: l, lines: [] };
    } else cur.lines.push(l);
  }
  if (cur.heading !== null || cur.lines.some((x) => x.trim())) blocks.push(cur);
  const kept = [];
  for (const b of blocks) {
    const hText = b.heading === null ? '' : String(b.heading).replace(MATERIAL_HEADING_RE, '').replace(/\*\*|__|`/g, '').trim();
    const hGap = !!hText && (MATERIAL_GAP_SECTION_RE.test(hText) || MATERIAL_GAP_TOKEN_RE.test(hText));
    if (hGap) {
      // 整节占位移出：标题主题 + 节内残留的真实文本（若有）一并收集成需要确认主题
      addTopic(hText);
      // 该节里若有明确内容行（非纯占位）也保留其正文？为短材料简洁与缺口一致，整节按占位处理；纯内容行主题并入。
      for (const l of b.lines) {
        if (l.trim() && !MATERIAL_GAP_TOKEN_RE.test(l) && gapTopicOf(l)) addTopic(l);
        else if (l.trim()) addTopic(hText);
      }
      continue;
    }
    const bodyOut = [];
    for (const rawLine of b.lines) {
      const line = rawLine.replace(/[ \t]+$/g, '');
      if (!line.trim()) { bodyOut.push(line); continue; }
      const isTableRow = /^\s*\|.*\|\s*$/.test(line);
      const isTableSep = isTableRow && /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line);
      if (isTableRow && !isTableSep) {
        const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.replace(/\*\*|__|`/g, '').trim());
        const gapCells = cells.filter((c) => !c || MATERIAL_GAP_TOKEN_RE.test(c) || /^(?:—|-|–|无|暂无|\?|？)$/.test(c));
        if (gapCells.length >= 1) {
          // 含占位/空格的行整行移除；主题取表头行或本节标题（稍后处理：这里先用小节标题）
          if (hText) addTopic(hText);
          for (const c of cells) if (c && MATERIAL_GAP_TOKEN_RE.test(c)) addTopic(c);
          continue;
        }
        bodyOut.push(line);
        continue;
      }
      if (MATERIAL_GAP_TOKEN_RE.test(line)) {
        // 纯占位段落/列表项 → 删除并收主题；含真实内容 → 去掉占位词句保留正文
        const substantive = line
          .replace(/^\s*(?:[-*+]\s+|\d+[.、)）]\s*)/, '')
          .replace(/\*\*|__|`/g, '')
          .replace(new RegExp('[（(]?[^（）()，。；;\\n]{0,10}' + MATERIAL_GAP_TOKEN_RE.source + '[^（）()，。；;\\n]{0,10}[)）]?', 'gi'), '')
          .replace(/[\s，,。；;：:、—\-|·]/g, '');
        if (substantive.length <= 6) { if (hText) addTopic(hText); addTopic(line); continue; }
        // 保留正文、抹掉占位短语（如「（待补）」）
        const cleaned = line.replace(new RegExp('[（(]?\\s*' + MATERIAL_GAP_TOKEN_RE.source + '\\s*[)）]?', 'gi'), '').replace(/[（(]\s*[)）]/g, '').replace(/[ \t]{2,}/g, ' ').replace(/\s+([，。；;])/g, '$1').trim();
        bodyOut.push(cleaned || line);
        continue;
      }
      bodyOut.push(line);
    }
    kept.push({ heading: b.heading, lines: bodyOut });
  }
  // 表格整表为空（没有任何数据行）→ 去掉表头+分隔线块
  const outBlocks = [];
  for (const b of kept) {
    const ls = b.lines;
    const res = [];
    for (let i = 0; i < ls.length; i++) {
      const l = ls[i];
      const isRow = /^\s*\|.*\|\s*$/.test(l);
      if (isRow) {
        // 向后看连续表格行：至少有一个非分隔行的数据行才保留整块
        let j = i; let hasData = false;
        while (j < ls.length && /^\s*\|.*\|\s*$/.test(ls[j])) {
          if (!/^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(ls[j])) hasData = true;
          j += 1;
        }
        const hasSeparator = ls.slice(i, j).some((x) => /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(x));
        const dataRows = ls.slice(i, j).filter((x) => !/^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(x)).length;
        // 只有表头（1 行）+分隔线的空表 → 整块去掉
        if (hasSeparator && dataRows <= 1) { i = j - 1; continue; }
        res.push(l); i += 1; continue;
      }
      res.push(l);
    }
    outBlocks.push({ heading: b.heading, lines: res });
  }
  // 重建行、去重、空节删除、连续空行≤2
  const pass = [];
  const seen = new Set();
  for (const b of outBlocks) {
    if (b.heading !== null) {
      const hText = String(b.heading).replace(MATERIAL_HEADING_RE, '').replace(/\*\*|__|`/g, '').trim();
      const bodyText = b.lines.map((x) => x.trim()).filter(Boolean).join(' ');
      if (isH(b.heading) >= 2 && !bodyText) continue; // 无正文空节删除
      if (!bodyText && !hText) continue;
      pass.push(b.heading);
    }
    for (const l of b.lines) {
      if (!l.trim()) { pass.push(''); continue; }
      const key = l.trim().replace(/\s+/g, ' ');
      if (MATERIAL_HEADING_RE.test(l)) { pass.push(l); continue; }
      if (seen.has(key)) continue;
      seen.add(key);
      pass.push(l);
    }
  }
  // 压缩空行（≤2 连续空行 = 最多 2 个空白行）
  const compact = [];
  let blankRun = 0;
  for (const l of pass) {
    if (!l.trim()) { blankRun += 1; if (blankRun <= 2) compact.push(''); continue; }
    blankRun = 0; compact.push(l);
  }
  // 修掉块级首尾多余空白与重复空行
  let body = compact.join('\n').replace(/^\n+/, '').replace(/\n+$/, '');
  const h1Match = /^\s*#\s+(.+)$/m.exec(body);
  const docTitle = (h1Match && h1Match[1].trim()) || String(title || '').trim() || '材料';
  // 正文实质内容（去掉标题行后）是否为空 → 精简诚实稿
  const substantiveLines = body.split('\n').filter((l) => l.trim() && !MATERIAL_HEADING_RE.test(l));
  const uniqueTopics = topics.slice(0, 3);
  if (!substantiveLines.length) {
    const t = uniqueTopics.length ? uniqueTopics : ['现有信息'];
    const gapLines = t.map((x) => '- ' + x + '：需你确认（来源里没有可核对的内容）');
    body = '# ' + docTitle + '\n\n当前来源里还没有可直接引用的具体内容（' + t.join('、') + ' 等未核实到），先给一版精简说明：只基于已知事实，不编造。\n\n## ' + MATERIAL_NEEDS_TITLE + '\n' + gapLines.join('\n');
    const gaps = t.map((x) => ({ sectionId: 'needs-confirm', need: x + '：需你确认（来源里没有可核对的内容）' }));
    return { markdown: body, gaps, gapCount: gaps.length };
  }
  // 汇总需要确认（≤3）：主题去重；已有真实正文时也不重复编号/标题词
  if (uniqueTopics.length) {
    const secLines = uniqueTopics.map((x) => '- ' + x + '：需你确认（来源里没有可核对的内容）');
    body = body.replace(/\n+$/, '') + '\n\n## ' + MATERIAL_NEEDS_TITLE + '\n' + secLines.join('\n');
    const gaps = uniqueTopics.map((x) => ({ sectionId: 'needs-confirm', need: x + '：需你确认（来源里没有可核对的内容）' }));
    return { markdown: body, gaps, gapCount: gaps.length };
  }
  // 无缺口：干净材料；若原始就是干净输入（未改动）→ 逐字返回原串
  const joined = body === src ? src : (body === src.replace(/\r\n/g, '\n') ? body : body);
  return { markdown: body === src ? src : body, gaps: [], gapCount: 0 };
}

export function tidyMaterialMarkdown(markdown, opts = null) {
  return tidyMaterialMarkdownWithGaps(markdown, opts || {}).markdown;
}

/**
 * 材料质量指标（纯函数，供测试/证据/audit 对照）：不阻断生成，只如实统计。
 * 返回 { sections, emptySections, duplicateLines, gapLines, gaps, chars, numbers, unverifiedNumbers }。
 */
export function materialQualityReport(markdown, { sources = [], userText = '', title = '' } = {}) {
  const src = String(markdown == null ? '' : markdown).replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const heads = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s{0,3}(#{2,6})\s+(.+?)\s*#*\s*$/.exec(lines[i]);
    if (m) heads.push({ index: i, title: m[2].trim() });
  }
  const bodyOf = (from, to) => lines.slice(from, to).join('\n');
  const sections = [];
  if (!heads.length) {
    if (src.trim()) sections.push({ title: title || '正文', body: src });
  } else {
    for (let k = 0; k < heads.length; k++) {
      const end = k + 1 < heads.length ? heads[k + 1].index : lines.length;
      sections.push({ title: heads[k].title, body: bodyOf(heads[k].index + 1, end) });
    }
  }
  const emptySections = sections.filter((s) => !s.body.trim()).length;
  const seen = new Set();
  let duplicateLines = 0;
  let gapLines = 0;
  let gapBullets = 0;
  for (const sec of sections) {
    const isGapSec = MATERIAL_GAP_SECTION_RE.test(sec.title);
    for (const l of sec.body.split('\n')) {
      if (!l.trim() || MATERIAL_HEADING_RE.test(l)) continue;
      const key = l.trim().replace(/\s+/g, ' ');
      if (seen.has(key)) duplicateLines += 1; else seen.add(key);
      if (isGapSec) { gapLines += 1; gapBullets += 1; }
      else if (MATERIAL_GAP_TOKEN_RE.test(l)) gapLines += 1;
    }
  }
  if (!heads.length) {
    for (const l of lines) if (l.trim() && MATERIAL_GAP_TOKEN_RE.test(l)) gapLines += 1;
  }
  const pool = [
    ...sources.map((s) => [s.label || '', s.excerpt || '', s.source || ''].join(' ')),
    String(userText || ''), String(title || ''),
  ].join('\n');
  const nums = [...new Set((src.match(/\d+(?:\.\d+)?/g) || []))];
  const unverifiedNumbers = nums.filter((n) => !pool.includes(n));
  return { sections: sections.length, emptySections, duplicateLines, gapLines, gaps: gapBullets, chars: src.length, numbers: nums.length, unverifiedNumbers };
}

function shanghaiStamp(iso) {
  const ms = Date.parse(String(iso || ''));
  if (!Number.isFinite(ms)) return String(iso || '');
  const p = shanghaiParts(ms);
  const d = new Date(ms + 8 * 3600e3);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}（Asia/Shanghai）`;
}

export default {
  generateWorkArtifact, listOwnerArtifacts, validateWorkModel, buildWorkModel, WORK_TEMPLATES,
  buildMaterialBrief, tidyMaterialMarkdown, tidyMaterialMarkdownWithGaps, materialQualityReport, correctShanghaiWeekdays,
};
