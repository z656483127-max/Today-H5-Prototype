// L4 工作记忆聚合读口（2026-12-14 · W2）：任务 work / 项目 work / 审核追溯 trace。
// 只读：只调用各域既有读路径（tasks store / workArtifactStore / memory / agentTasks store /
// runLedger / verifier-log / projectStore / documents entity / calendar eventStore），不写任何存储、不调模型。
// 原则：只呈现真实存储里能证明的关联；取不到的写进 limitations，绝不按关键词/名称猜配。
// 字段契约：docs/plan/2026-12-14-work-aggregate-contract.md（新增接口，旧接口不动）。
import { storeForOwner } from '../authn/ownerStore.js';
import { projectTask } from '../taskProjection.js';
import { listWorkArtifacts, getWorkArtifact, sanitizeArtifactSources, MAX_ARTIFACT_SOURCES } from '../workArtifactStore.js';
import { createMemoryStore } from '../memory.js';
import { createAgentTaskStore } from '../agentTasks/store.js';
import { createRunLedger } from '../runtime/runLedger.js';
import { readVerifierLog, verifierLogPath } from '../readModels/verifier.js';
import { getProject } from '../projects/projectStore.js';
import { getDocument } from '../documents/entityService.js';
import { getScheduleEvent } from '../calendar/eventStore.js';
import { boardColumnOf } from '../contracts/taskBoard.js';
import { errorBody } from '../errorEnvelope.js';
import { taskMemoryLinks, taskMemoryRefIds } from './workMemoryLinks.js';

export const WORK_LIMIT_DEFAULT = 50;
export const WORK_LIMIT_MAX = 100;
// workArtifactStore.listWorkArtifacts 单次最多返回 200 条；任务列表/运行列表同理设读取上限（超出写 limitation）。
const ARTIFACT_SCAN_LIMIT = 200;
const TASK_SCAN_LIMIT = 1000;
const AGENT_TASK_SCAN_LIMIT = 50; // agentTasks store 每人最多保留 50 条
const RUN_SCAN_LIMIT = 200; // run-ledger 每人保留最近 200 次
const ATTEMPTS_CAP = 20;
const EVENTS_CAP = 100;
const RECEIPTS_CAP = 20;
const TASK_RUNS_CAP = 20;

export const AGENT_STATUS_LABEL = Object.freeze({
  queued: '排队中', planning: '在想怎么做', running: '进行中', pending_user_answer: '等你回答',
  succeeded: '已完成', failed: '失败', cancelled: '已停止',
});
const RUN_STATUS_LABEL = Object.freeze({
  accepted: '已接收', previewing: '预览草稿', awaiting_confirm: '待确认', executing: '执行中',
  succeeded: '成功', failed: '失败', cancelled: '已取消', canceled: '已取消',
});

// limitations 固定口径（真实覆盖边界，供前端/验收直接展示；不编造缺失记录）。
export const WORK_LIMITATIONS = Object.freeze({
  history: '任务改期/编辑/完成/取消没有独立历史事件流水：tasks 表只保存当前字段（createdAt/updatedAt/completedAt/disposition/dueAt）；process/timeline 的 created/completed/cancelled 来自这些权威字段，updated 仅代表最后一次变更时间，不能区分改期或编辑，未生成 rescheduled。',
  artifactSources: '产物登记表（work-artifacts.json）只保存 sourcesCount 与 sections[].sourceRefs（旧条目 / 未带明细的条目），不保存 ArtifactModel.sources 的完整明细（label/excerpt/memoryId）：来源由 projectId/taskId + sourceRefs 反查；未被任何 section 引用的来源无法枚举（sourcesCount 可能大于可解析来源数）。',
  artifactSourcesBounded: 'P1-D 起新登记的产物另存有界 sources 明细（sources[]，最多 ' + MAX_ARTIFACT_SOURCES + ' 条；label≤120字 / excerpt≤200字；写入时脱敏截断）：trace.sources 会同时用明细反查，旧条目与超出上限/未保存的来源仍按 projectId/taskId + sections[].sourceRefs 反查（sourcesCount 可能大于可解析条数）。',
  memoryRefs: 'memoryRefs 只来自真实存储关联：fact.taskId / fact.supersededNote.taskId 与任务一致、任务自身落盘的 memoryRefs（result.memoryRefs / result.memoryLinks，写入时来自本轮原文的本人生效记忆检索命中或产物来源，最多 3 条）、计划运行 runs.memoryRefs、以及产物 sources 明细 / sections[].sourceRefs 中的 fact-* 引用；读口不按关键词猜配。',
  agentLink: 'agentTasks 与用户任务/项目没有外键：按 conversationId 相同关联（任务或产物 conversationId 非空），或 agentTask 上显式 userTaskId/linkedTaskId/workTaskId/projectId 字段（P1-D 起写入，仅由写入侧确定性上下文匹配或显式传入）；不按名称猜配；普通任务 conversationId 为空时返回空列表。',
  audit: 'chat.claim / chat.guard 只在聊天流中作为 SSE 事件实时下发，服务端未持久化逐条记录；runLedger 仅保留每轮 quality 聚合 step（quality.<verdict>:<fired ids>）；verifier-log 只覆盖开启 TOMORROW_VERIFIER 的后台任务抽查；取不到的记录不编造。',
  ledgerScope: 'run-ledger 每人只保留最近 200 次运行 / 7 天；按 conversationId 关联的聊天运行可能包含同一对话的其它轮次（linkBasis=conversation），不是「该任务专属运行」的证明。',
  execution: '任务执行台账（task_attempts/task_events/receipts）与计划运行（runs）依赖 SQLite 存储后端；JSON 后端或存储不可用时为空。',
  agentOriginTurn: 'agentTask.originTurnId 当前未包含在 agentTasks store 的公开投影（list/get 返回恒为 null）：父轮聊天运行/quality 摘要无法按 originTurnId 关联；后台任务自身运行仍按 runId=agentTaskId 关联，聊天 quality 摘要仅按 conversationId 关联。',
});

const fail = (status, code, message) => ({ status, body: errorBody(code, message) });
const notFound = () => fail(404, 'work.not_found', '没有找到对应的任务、项目或产物');
const invalid = (message) => fail(400, 'work.invalid_request', message);
const storageError = () => fail(503, 'work.storage_error', '工作记忆暂时读不了，请重试');

const str = (v) => (typeof v === 'string' ? v.trim() : (v === null || v === undefined ? '' : String(v).trim()));
const iso = (v) => {
  if (typeof v !== 'string' || !v) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const msOf = (v) => { const s = iso(v); return s ? Date.parse(s) : 0; };
const latestIso = (values) => {
  let best = null; let bestMs = -Infinity;
  for (const v of values) { const s = iso(v); if (!s) continue; const m = Date.parse(s); if (m > bestMs) { best = s; bestMs = m; } }
  return best;
};
const uniq = (list) => { const out = []; const seen = new Set(); for (const x of list || []) { if (x === null || x === undefined || x === '') continue; if (seen.has(x)) continue; seen.add(x); out.push(x); } return out; };

function parseLimit(raw, fallback = WORK_LIMIT_DEFAULT) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, value: fallback };
  const s = String(raw).trim();
  if (!/^\d+$/.test(s)) return { ok: false };
  const n = Number(s);
  if (!Number.isSafeInteger(n) || n < 1 || n > WORK_LIMIT_MAX) return { ok: false };
  return { ok: true, value: n };
}

const cmpIsoDesc = (a, b) => (msOf(b) - msOf(a));

// ---------- 读取辅助（全部只读；失败降级为空 + limitation，不让整个读口 500） ----------
function loadOwnerArtifacts(actor, env) {
  try {
    const r = listWorkArtifacts(actor, { limit: ARTIFACT_SCAN_LIMIT, env });
    if (!r || r.ok !== true) return { ok: false, items: [], truncated: false };
    return { ok: true, items: Array.isArray(r.items) ? r.items : [], truncated: (r.items || []).length >= ARTIFACT_SCAN_LIMIT };
  } catch { return { ok: false, items: [], truncated: false }; }
}

function loadOwnerTasks(store) {
  try {
    const raw = store.tasks.list({ limit: TASK_SCAN_LIMIT });
    const rows = Array.isArray(raw) ? raw : [];
    return { ok: true, items: rows.map(projectTask), truncated: rows.length >= TASK_SCAN_LIMIT };
  } catch { return { ok: false, items: [], truncated: false }; }
}

function loadPlanRuns(store) {
  try {
    if (!store.runs || typeof store.runs.listRecent !== 'function') return [];
    const runs = store.runs.listRecent(RUN_SCAN_LIMIT);
    return Array.isArray(runs) ? runs : [];
  } catch { return []; }
}

function loadAgentTasks(actor) {
  try {
    const store = createAgentTaskStore();
    const r = store.list({ actor, limit: AGENT_TASK_SCAN_LIMIT });
    return r && r.ok && Array.isArray(r.items) ? r.items : [];
  } catch { return []; }
}

function loadMemory(actor) {
  try {
    const store = createMemoryStore();
    const snap = store.profileSnapshot(actor);
    if (!snap || snap.ok !== true || !snap.state) return { ok: false, store: null, raw: new Map(), visible: new Map() };
    const raw = new Map((snap.state.facts || []).filter((f) => f && f.actor === actor && f.factId).map((f) => [f.factId, f]));
    const visible = new Map();
    try {
      const g = store.list({ actor, scope: 'global' });
      if (g && g.ok && Array.isArray(g.items)) for (const f of g.items) visible.set(f.factId, f);
    } catch { /* 可见集取不到时由 store.get 逐条兜底 */ }
    return { ok: true, store, raw, visible };
  } catch { return { ok: false, store: null, raw: new Map(), visible: new Map() }; }
}

function safeGetProject(actor, projectId) {
  try { return getProject(actor, projectId); } catch { return null; }
}

function safeGetTask(actor, store, taskId) {
  try {
    const raw = store.tasks.get(taskId);
    return raw ? projectTask(raw) : null;
  } catch { return null; }
}

// ---------- 来源反查（trace） ----------
function resolveSourceRef(actor, ref, ctx) {
  const id = String(ref || '').trim();
  if (!id) return null;
  // 统计指标：生成管线派生（metric:work）
  if (id.startsWith('metric:')) {
    const known = id === 'metric:work';
    return { ref: id, type: 'metric', id, label: known ? '统计（本人数据）' : '统计指标', available: true, excerpt: known ? '任务/日程/相关记忆数量统计（生成时由真实来源计数派生）' : null };
  }
  // 记忆（owner 可见集优先；仅本人 raw 事实才回读 store.get 校验可见性）
  let fact = ctx.memory && ctx.memory.visible ? ctx.memory.visible.get(id) : null;
  if (!fact && ctx.memory && ctx.memory.raw && ctx.memory.raw.has(id) && ctx.memory.store) {
    try { const got = ctx.memory.store.get(actor, id); if (got && got.ok) fact = got.fact; } catch { /* ignore */ }
  }
  if (fact) {
    const text = String(fact.text || '');
    return { ref: id, type: 'memory', id, label: text.slice(0, 40), available: true, excerpt: text.slice(0, 200) };
  }
  if (id.startsWith('fact-')) return { ref: id, type: 'memory', id, label: null, available: false, excerpt: null };
  // 项目
  if (ctx.project && ctx.project.id === id) {
    return { ref: id, type: 'project', id, label: ctx.project.name || '', available: true, excerpt: '项目：' + (ctx.project.name || '') };
  }
  if (id.startsWith('prj-')) {
    const p = safeGetProject(actor, id);
    return p
      ? { ref: id, type: 'project', id, label: p.name || '', available: true, excerpt: '项目：' + (p.name || '') }
      : { ref: id, type: 'project', id, label: null, available: false, excerpt: null };
  }
  // 任务（含 plan-* 计划型任务）
  const t = (ctx.taskMap && ctx.taskMap.get(id)) || safeGetTask(actor, ctx.store, id);
  if (t) {
    const name = t.title || t.name || '未命名任务';
    return { ref: id, type: 'task', id, label: name, available: true, excerpt: '任务：' + name + '（' + String(t.status || t.disposition || '') + '）' };
  }
  if (id.startsWith('task-') || id.startsWith('plan-')) return { ref: id, type: 'task', id, label: null, available: false, excerpt: null };
  // 日程（tomorrow_schedule_events.id = cal-*；未知前缀也做一次 owner 过滤的按 id 查询）
  try {
    const ev = getScheduleEvent(actor, id);
    if (ev) return { ref: id, type: 'event', id, label: ev.title || '日程', available: true, excerpt: '日程：' + (ev.title || '') + ' ' + (ev.start || '') };
  } catch { /* ignore */ }
  if (id.startsWith('cal-')) return { ref: id, type: 'event', id, label: null, available: false, excerpt: null };
  return { ref: id, type: 'unknown', id, label: null, available: false, excerpt: null };
}

function artifactRefs(entry) {
  const out = [];
  const seen = new Map();
  const add = (id, origin) => {
    const key = String(id || '').trim();
    if (!key) return;
    if (!seen.has(key)) { seen.set(key, { id: key, origins: [] }); out.push(seen.get(key)); }
    const row = seen.get(key);
    if (origin && !row.origins.includes(origin)) row.origins.push(origin);
  };
  if (entry.projectId) add(entry.projectId, 'linkage');
  if (entry.taskId) add(entry.taskId, 'linkage');
  for (const sec of Array.isArray(entry.sections) ? entry.sections : []) {
    for (const ref of Array.isArray(sec && sec.sourceRefs) ? sec.sourceRefs : []) add(ref, 'sectionRef');
  }
  // P1-D：登记表里已持久化的 sources 明细（有界/脱敏）也参与反查；未被任何 section 引用的来源也能枚举。
  for (const src of storedSourcesOf(entry)) {
    const id = src.type === 'memory' ? (src.factId || src.memoryId || src.id) : src.id;
    add(id, 'storedSource');
  }
  return out;
}

function storedSourcesOf(entry) {
  if (!entry || !Array.isArray(entry.sources)) return [];
  try { return sanitizeArtifactSources(entry.sources); } catch { return []; }
}

function resolveArtifactSources(actor, entry, ctx) {
  const items = [];
  for (const { id, origins } of artifactRefs(entry)) {
    const resolved = resolveSourceRef(actor, id, ctx);
    if (resolved) items.push({ ...resolved, origins });
  }
  const stored = storedSourcesOf(entry);
  return {
    stored: false,
    // P1-D 只增字段：旧 W2 字段 stored 保持 false（不保证「完整」明细）；detailsStored 表示本条带持久化有界明细。
    detailsStored: stored.length > 0,
    detailsCount: stored.length,
    detailsLimit: MAX_ARTIFACT_SOURCES,
    sourcesCount: Number.isFinite(Number(entry.sourcesCount)) ? Number(entry.sourcesCount) : 0,
    refs: items.map((x) => x.ref),
    items,
  };
}

function lookupDocument(actor, docId) {
  try {
    const r = getDocument({ owner: actor, docId });
    if (r && r.ok) {
      return {
        docId: r.doc.docId, available: true, title: r.doc.title, format: r.doc.format, status: r.doc.status,
        currentVersion: r.doc.currentVersion, createdAt: iso(r.doc.createdAt), updatedAt: iso(r.doc.updatedAt),
        versions: (r.versions || []).map((v) => ({ version: v.version, artifactHash: v.artifactHash, format: v.format, filename: v.filename, note: v.note || null, createdAt: iso(v.createdAt) })),
      };
    }
    return { docId, available: false, code: (r && r.code) || 'doc.unavailable', message: (r && r.message) || '文档实体不可用或已删除' };
  } catch {
    return { docId, available: false, code: 'doc.unavailable', message: '文档实体暂时读不到' };
  }
}

// ---------- 产物摘要 / 记忆 refs ----------
function artifactSummary(entry) {
  const sourcesCount = Number.isFinite(Number(entry.sourcesCount)) ? Number(entry.sourcesCount) : 0;
  const sourceDetails = storedSourcesOf(entry);
  return {
    hash: entry.hash,
    filename: entry.filename || null,
    template: entry.template || null,
    title: entry.title || '',
    kind: entry.kind || null,
    createdAt: iso(entry.createdAt),
    downloadUrl: entry.downloadUrl || null,
    previewUrl: entry.previewUrl || null,
    gaps: Array.isArray(entry.gaps) ? entry.gaps : [],
    sourcesCount,
    ...(entry.docId ? { docId: entry.docId, docVersion: Number.isFinite(Number(entry.docVersion)) ? Number(entry.docVersion) : null } : {}),
    projectId: entry.projectId || null,
    taskId: entry.taskId || null,
    // P1-D 只增字段：产物区直接可读的来源明细（有界/脱敏；trace 的 artifacts[].sources 是解析后的反查对象）。
    ...(sourceDetails.length ? { sourceDetails, sourceDetailsCount: sourceDetails.length } : {}),
    ...(entry.taskLinkBasis ? { taskLinkBasis: entry.taskLinkBasis } : {}),
    ...(entry.projectLinkBasis ? { projectLinkBasis: entry.projectLinkBasis } : {}),
  };
}
const cmpArtifacts = (a, b) => (msOf(b && b.createdAt) - msOf(a && a.createdAt)) || String((a && a.hash) || '').localeCompare(String((b && b.hash) || ''));

function factRefsOfArtifact(entry, rawFacts) {
  const out = [];
  for (const { id } of artifactRefs(entry)) {
    if (rawFacts.has(id) || id.startsWith('fact-')) out.push(id);
  }
  return out;
}

function memoryRefIdsForScope({ tasks = [], entries = [], planRuns = [], memory }) {
  const ids = [];
  const rawList = memory && memory.raw ? [...memory.raw.values()] : [];
  for (const task of tasks) {
    // P1-D：任务写入时落盘的 memoryRefs/memoryLinks 优先（本轮原文检索命中或产物/任务显式来源）。
    for (const id of taskMemoryRefIds(task)) ids.push(id);
    const linked = rawList
      .filter((f) => f && (f.taskId === task.id || (f.supersededNote && f.supersededNote.taskId === task.id)))
      .sort((a, b) => msOf(b.updatedAt || b.createdAt) - msOf(a.updatedAt || a.createdAt));
    for (const f of linked) ids.push(f.factId);
    for (const run of planRuns) {
      if (!run || run.taskId !== task.id) continue;
      for (const ref of Array.isArray(run.memoryRefs) ? run.memoryRefs : []) if (ref && typeof ref.factId === 'string' && ref.factId) ids.push(ref.factId);
    }
  }
  for (const entry of entries) for (const id of factRefsOfArtifact(entry, memory && memory.raw ? memory.raw : new Map())) ids.push(id);
  return uniq(ids);
}

function buildMemoryRefs(actor, memory, ids) {
  const out = [];
  for (const factId of ids) {
    let fact = memory && memory.visible ? memory.visible.get(factId) : null;
    if (!fact && memory && memory.raw && memory.raw.has(factId) && memory.store) {
      try { const got = memory.store.get(actor, factId); if (got && got.ok) fact = got.fact; } catch { /* ignore */ }
    }
    if (fact) {
      out.push({
        factId,
        text: typeof fact.text === 'string' ? fact.text : '',
        topic: fact.topic || null,
        goal: fact.type === 'goal' || fact.goal === true,
        type: fact.type || 'fact',
        available: true,
      });
    } else {
      out.push({ factId, text: null, topic: null, goal: false, type: null, available: false });
    }
  }
  return out;
}

function linkedFactsOfTask(task, memory) {
  if (!memory || !memory.raw) return [];
  const out = [...memory.raw.values()]
    .filter((f) => f && (f.taskId === task.id || (f.supersededNote && f.supersededNote.taskId === task.id)))
    .sort((a, b) => msOf(b.updatedAt || b.createdAt) - msOf(a.updatedAt || a.createdAt));
  const have = new Set(out.map((f) => f.factId));
  for (const link of taskMemoryLinks(task)) {
    if (have.has(link.factId)) continue;
    have.add(link.factId);
    let fact = (memory.visible && memory.visible.get(link.factId)) || (memory.raw && memory.raw.get(link.factId)) || null;
    out.push({
      factId: link.factId,
      text: fact ? String(fact.text || '') : String(link.excerpt || link.label || ''),
      createdAt: task.createdAt || task.updatedAt || null,
    });
  }
  return out;
}

// ---------- 后台任务关联 ----------
function matchAgentTasks(all, { taskIds = new Set(), conversationIds = [], projectId = null } = {}) {
  const conv = new Set((conversationIds || []).filter((x) => typeof x === 'string' && x));
  const out = [];
  for (const at of Array.isArray(all) ? all : []) {
    if (!at || !at.taskId) continue;
    const explicit = at.userTaskId || at.linkedTaskId || at.workTaskId || null;
    let basis = null;
    if (explicit && taskIds.has(explicit)) basis = 'explicit';
    else if (projectId && at.projectId === projectId) basis = 'project';
    else if (at.conversationId && conv.has(at.conversationId)) basis = 'conversation';
    if (basis) out.push({ task: at, basis });
  }
  out.sort((a, b) => (msOf(b.task.createdAt) - msOf(a.task.createdAt)) || String(b.task.taskId).localeCompare(String(a.task.taskId)));
  return out;
}

function resultPreviewOf(at) {
  if (!at || !at.result) return null;
  const text = typeof at.result.summary === 'string' && at.result.summary ? at.result.summary : (typeof at.result.report === 'string' && at.result.report ? at.result.report : '');
  return text ? text.slice(0, 160) : null;
}
function agentBasic(at) {
  const preview = resultPreviewOf(at);
  return {
    taskId: at.taskId,
    name: at.name || '',
    status: at.status || null,
    createdAt: iso(at.createdAt),
    updatedAt: iso(at.updatedAt),
    ...(preview ? { resultPreview: preview } : {}),
  };
}
function agentTraceItem(at, basis) {
  const preview = resultPreviewOf(at);
  return {
    taskId: at.taskId,
    name: at.name || '',
    kind: at.kind || null,
    status: at.status || null,
    statusLabel: AGENT_STATUS_LABEL[at.status] || at.status || null,
    createdAt: iso(at.createdAt),
    updatedAt: iso(at.updatedAt),
    finishedAt: iso(at.finishedAt),
    conversationId: at.conversationId || null,
    originTurnId: at.originTurnId || null,
    linkBasis: basis || null,
    // P1-D 只增字段：agentTask 上显式保存的任务/项目关联（没有时不出现）。
    ...(at.userTaskId ? { userTaskId: at.userTaskId } : {}),
    ...(at.linkedTaskId ? { linkedTaskId: at.linkedTaskId } : {}),
    ...(at.workTaskId ? { workTaskId: at.workTaskId } : {}),
    ...(at.projectId ? { projectId: at.projectId } : {}),
    ...(at.workLinkBasis ? { workLinkBasis: at.workLinkBasis } : {}),
    ...(preview ? { resultPreview: preview } : {}),
    ...(at.error && at.error.message ? { errorPreview: String(at.error.message).slice(0, 160) } : {}),
  };
}

// ---------- 运行账 + 审核记录 ----------
function decodeQualityCode(code) {
  const m = /^quality\.([a-z]+)(?::(.*))?$/.exec(String(code || ''));
  return { verdict: m ? m[1] : 'unknown', fired: m && m[2] ? m[2].split('+').filter(Boolean) : [] };
}

function collectRunsAndAudit(actor, { agentTasks = [], conversationIds = [], limit = WORK_LIMIT_DEFAULT, env = process.env } = {}) {
  let ledger = null;
  try { ledger = createRunLedger({ env }); } catch { ledger = null; }
  let allRuns = [];
  if (ledger) { try { allRuns = ledger.list({ actor, limit: RUN_SCAN_LIMIT }) || []; } catch { allRuns = []; } }
  const byId = new Map((Array.isArray(allRuns) ? allRuns : []).filter((r) => r && r.runId).map((r) => [r.runId, r]));
  const basisOf = new Map();
  const PRIORITY = { agent: 3, parentTurn: 2, conversation: 1 };
  const add = (runId, basis) => {
    if (typeof runId !== 'string' || !runId || !byId.has(runId)) return;
    const prev = basisOf.get(runId);
    if (!prev || PRIORITY[basis] > PRIORITY[prev]) basisOf.set(runId, basis);
  };
  const agentList = Array.isArray(agentTasks) ? agentTasks : [];
  for (const at of agentList) {
    if (!at || !at.taskId) continue;
    add(at.taskId, 'agent');
    if (at.originTurnId) add(at.originTurnId, 'parentTurn');
  }
  const turns = new Set(agentList.map((at) => at && at.originTurnId).filter(Boolean));
  if (turns.size) for (const r of allRuns) if (r && r.parentId && turns.has(r.parentId)) add(r.runId, 'parentTurn');
  const convs = new Set((conversationIds || []).filter((x) => typeof x === 'string' && x));
  if (convs.size) for (const r of allRuns) if (r && r.surface === 'chat' && r.groupId && convs.has(r.groupId)) add(r.runId, 'conversation');

  const linked = (Array.isArray(allRuns) ? allRuns : []).filter((r) => r && basisOf.has(r.runId));
  const truncatedRuns = linked.length > limit;
  const picked = linked.slice(0, limit);
  const runs = [];
  for (const meta of picked) {
    let full = null;
    try { full = ledger ? ledger.get({ actor, runId: meta.runId }) : null; } catch { full = null; }
    const r = full || meta;
    runs.push({
      runId: r.runId,
      surface: r.surface || null,
      parentId: r.parentId || null,
      groupId: r.groupId || null,
      startedAt: iso(r.startedAt),
      updatedAt: iso(r.updatedAt) || iso(r.startedAt),
      ok: Number.isFinite(r.ok) ? r.ok : null,
      fail: Number.isFinite(r.fail) ? r.fail : null,
      costYuan: Number.isFinite(r.costYuan) ? r.costYuan : null,
      ms: Number.isFinite(r.ms) ? r.ms : null,
      linkBasis: basisOf.get(meta.runId) || null,
      steps: (Array.isArray(r.steps) ? r.steps : []).map((s) => ({
        n: Number.isFinite(s.n) ? s.n : null, name: s.name || '', ok: !!s.ok, code: s.code || null,
        ms: Number.isFinite(s.ms) ? s.ms : 0, units: Number.isFinite(s.units) ? s.units : 0,
        costYuan: Number.isFinite(s.costYuan) ? s.costYuan : 0, at: iso(s.at),
      })),
    });
  }

  const audit = [];
  for (const run of runs) {
    for (const step of run.steps) {
      if (step.name !== 'quality') continue;
      const decoded = decodeQualityCode(step.code);
      audit.push({
        kind: 'quality', at: step.at, runId: run.runId, surface: run.surface, linkBasis: run.linkBasis,
        code: step.code || null, verdict: decoded.verdict, fired: decoded.fired,
        ms: Number.isFinite(step.ms) ? step.ms : null,
      });
    }
  }
  const agentIds = new Set(agentList.map((at) => at && at.taskId).filter(Boolean));
  if (agentIds.size) {
    let rows = [];
    try { rows = readVerifierLog({ actor, filePath: verifierLogPath(env) }) || []; } catch { rows = []; }
    for (const row of rows) {
      if (!row || !agentIds.has(row.taskId)) continue;
      const v = row.verdict && typeof row.verdict === 'object' ? row.verdict : null;
      audit.push({
        kind: 'verifier', at: iso(row.at) || row.at || null, agentTaskId: row.taskId, target: row.target || null,
        linkBasis: 'agentTask',
        sources: Number.isFinite(row.sources) ? row.sources : null,
        supported: v && typeof v.supported === 'boolean' ? v.supported : null,
        unsupported: Array.isArray(v && v.unsupported) ? v.unsupported.slice(0, 5).map((x) => String(x).slice(0, 200)) : [],
        note: v && v.note ? String(v.note).slice(0, 240) : null,
        error: row.error || null,
      });
    }
  }
  audit.sort((a, b) => (msOf(b.at) - msOf(a.at)));
  const truncatedAudit = audit.length > limit;
  return { runs, audit: audit.slice(0, limit), truncatedRuns, truncatedAudit };
}

// ---------- 任务执行台账 ----------
function executionOf(store, task, ownerRuns) {
  const out = {
    attempts: [], events: [], receipts: [], runs: [],
    truncated: { attempts: false, events: false, receipts: false, runs: false },
  };
  try { if (store && store.tasks && typeof store.tasks.listAttempts === 'function') out.attempts = store.tasks.listAttempts(task.id) || []; } catch { out.attempts = []; }
  if (out.attempts.length > ATTEMPTS_CAP) { out.attempts = out.attempts.slice(0, ATTEMPTS_CAP); out.truncated.attempts = true; }
  try {
    if (store && store.tasks && typeof store.tasks.listEvents === 'function') {
      for (const a of out.attempts) {
        const evs = store.tasks.listEvents(a.id) || [];
        for (const e of evs) out.events.push({ ...e, attemptId: e.attemptId || a.id });
      }
    }
  } catch { out.events = []; }
  if (out.events.length > EVENTS_CAP) { out.events = out.events.slice(0, EVENTS_CAP); out.truncated.events = true; }
  try {
    if (store && store.tasks && store.tasks.receipts && typeof store.tasks.receipts.listByTask === 'function') out.receipts = store.tasks.receipts.listByTask(task.id) || [];
  } catch { out.receipts = []; }
  if (out.receipts.length > RECEIPTS_CAP) { out.receipts = out.receipts.slice(0, RECEIPTS_CAP); out.truncated.receipts = true; }
  out.runs = (ownerRuns || []).filter((r) => r && r.taskId === task.id).slice(0, TASK_RUNS_CAP);
  if ((ownerRuns || []).filter((r) => r && r.taskId === task.id).length > TASK_RUNS_CAP) out.truncated.runs = true;
  return out;
}

// ---------- 过程 / 时间线 ----------
function pushAt(list, at, type, summary, refs) {
  const t = iso(at);
  if (!t) return;
  list.push({ at: t, type, summary, ...(refs ? { refs } : {}), _i: list.length });
}
function finalizeEntries(list, limit) {
  const sorted = list.slice().sort((a, b) => (Date.parse(b.at) - Date.parse(a.at)) || ((b._i || 0) - (a._i || 0)));
  const items = sorted.slice(0, limit).map(({ _i, ...rest }) => rest);
  return { items, truncated: sorted.length > limit, total: sorted.length };
}

function taskCoreEntries(task, execution) {
  const list = [];
  const title = task.title || task.name || '未命名任务';
  pushAt(list, task.createdAt, 'created', '创建任务「' + title + '」', { taskId: task.id });
  const done = task.disposition === 'done' || !!task.completedAt;
  const cancelled = task.disposition === 'cancelled' || task.status === 'canceled' || task.status === 'cancelled';
  const execTimes = new Set();
  for (const e of (execution && execution.events) || []) { const t = iso(e.at); if (t) execTimes.add(Date.parse(t)); }
  for (const r of (execution && execution.runs) || []) { const t = iso(r.updatedAt || r.createdAt); if (t) execTimes.add(Date.parse(t)); }
  const updatedAt = iso(task.updatedAt);
  if (!done && !cancelled && updatedAt && iso(task.createdAt) && Date.parse(updatedAt) > Date.parse(task.createdAt) && !execTimes.has(Date.parse(updatedAt))) {
    pushAt(list, updatedAt, 'updated', '任务有更新（仅知最后更新时间，具体动作未持久化）', { taskId: task.id });
  }
  if (done) pushAt(list, task.completedAt || task.updatedAt, 'completed', '完成任务「' + title + '」', { taskId: task.id });
  if (cancelled) pushAt(list, task.updatedAt, 'cancelled', '取消任务「' + title + '」', { taskId: task.id });
  return list;
}

function appendExecutionEntries(list, task, execution) {
  const withEvents = new Set();
  for (const e of (execution && execution.events) || []) {
    const at = iso(e.at);
    if (!at) continue;
    if (e.attemptId) withEvents.add(e.attemptId);
    const detail = e.detail ? '（' + String(e.detail).slice(0, 120) + '）' : '';
    list.push({ at, type: 'execution', summary: '任务执行：' + (e.title || e.kind || '事件') + detail,
      refs: { taskId: task.id, ...(e.attemptId ? { attemptId: e.attemptId } : {}), ...(e.id ? { eventId: e.id } : {}), ...(e.kind ? { kind: e.kind } : {}) }, _i: list.length });
  }
  for (const a of (execution && execution.attempts) || []) {
    if (withEvents.has(a.id)) continue;
    const label = AGENT_STATUS_LABEL[a.status] || a.status || '';
    pushAt(list, a.startedAt, 'execution', '任务执行尝试 #' + a.attempt + ' 开始' + (label ? '（' + label + '）' : ''), { taskId: task.id, attemptId: a.id });
    pushAt(list, a.finishedAt, 'execution', '任务执行尝试 #' + a.attempt + ' 结束' + (label ? '（' + label + '）' : ''), { taskId: task.id, attemptId: a.id });
  }
  for (const r of (execution && execution.runs) || []) {
    pushAt(list, r.updatedAt || r.createdAt, 'run', '计划运行 ' + r.id + '：' + (RUN_STATUS_LABEL[r.status] || r.status || ''),
      { taskId: task.id, runId: r.id, ...(r.operationId ? { operationId: r.operationId } : {}) });
  }
}

function buildTaskProcess({ task, artifacts, linkedAgentItems, linkedFacts, execution }) {
  const list = taskCoreEntries(task, execution);
  for (const f of linkedFacts || []) {
    pushAt(list, f.createdAt || f.updatedAt, 'memory', '关联记忆：' + String(f.text || '').slice(0, 40), { factId: f.factId });
  }
  appendExecutionEntries(list, task, execution);
  for (const a of artifacts || []) {
    pushAt(list, a.createdAt, 'artifact', '生成材料「' + (a.title || '') + '」' + (a.template ? '（模板：' + a.template + '）' : ''), { artifactId: a.hash, taskId: a.taskId || null, projectId: a.projectId || null });
  }
  for (const { task: at } of linkedAgentItems || []) {
    pushAt(list, at.createdAt, 'agent_task', '派发后台任务「' + (at.name || '') + '」（当前：' + (AGENT_STATUS_LABEL[at.status] || at.status || '未知') + '）', { agentTaskId: at.taskId });
  }
  return list;
}

function buildProjectTimeline({ tasks, artifacts, linkedAgentItems, executions }) {
  const list = [];
  for (const task of tasks || []) {
    const title = task.title || task.name || '未命名任务';
    pushAt(list, task.createdAt, 'created', '创建任务「' + title + '」', { taskId: task.id, projectId: task.projectId || null });
    const done = task.disposition === 'done' || !!task.completedAt;
    const cancelled = task.disposition === 'cancelled' || task.status === 'canceled' || task.status === 'cancelled';
    const execution = executions && executions.get(task.id);
    const execTimes = new Set();
    for (const e of (execution && execution.events) || []) { const t = iso(e.at); if (t) execTimes.add(Date.parse(t)); }
    for (const r of (execution && execution.runs) || []) { const t = iso(r.updatedAt || r.createdAt); if (t) execTimes.add(Date.parse(t)); }
    const updatedAt = iso(task.updatedAt);
    if (!done && !cancelled && updatedAt && iso(task.createdAt) && Date.parse(updatedAt) > Date.parse(task.createdAt) && !execTimes.has(Date.parse(updatedAt))) {
      pushAt(list, updatedAt, 'updated', '任务有更新（仅知最后更新时间，具体动作未持久化）', { taskId: task.id, projectId: task.projectId || null });
    }
    if (done) pushAt(list, task.completedAt || task.updatedAt, 'completed', '完成任务「' + title + '」', { taskId: task.id, projectId: task.projectId || null });
    if (cancelled) pushAt(list, task.updatedAt, 'cancelled', '取消任务「' + title + '」', { taskId: task.id, projectId: task.projectId || null });
  }
  for (const a of artifacts || []) {
    pushAt(list, a.createdAt, 'artifact', '生成材料「' + (a.title || '') + '」' + (a.template ? '（模板：' + a.template + '）' : ''), { artifactId: a.hash, taskId: a.taskId || null, projectId: a.projectId || null });
  }
  for (const { task: at } of linkedAgentItems || []) {
    pushAt(list, at.createdAt, 'agent_task', '派发后台任务「' + (at.name || '') + '」（当前：' + (AGENT_STATUS_LABEL[at.status] || at.status || '未知') + '）', { agentTaskId: at.taskId });
  }
  return list;
}

// ---------- 任务精简投影（项目 work 的 tasks[]） ----------
function taskBrief(task) {
  const column = boardColumnOf(task);
  const cancelled = task.disposition === 'cancelled' || task.status === 'canceled' || task.status === 'cancelled';
  const category = column === 'done' ? 'done' : cancelled ? 'cancelled' : column === 'in_progress' ? 'in_progress' : 'todo';
  return {
    id: task.id,
    title: task.title || task.name || '',
    name: task.name || task.title || '',
    status: task.status ?? null,
    executionStatus: task.executionStatus ?? task.status ?? null,
    disposition: task.disposition || 'pending',
    category,
    boardStatus: task.boardStatus || 'todo',
    boardColumn: column,
    priority: task.priority || null,
    tags: Array.isArray(task.tags) ? task.tags : [],
    dueAt: task.dueAt ?? null,
    duePrecision: task.duePrecision ?? null,
    progress: task.progress ?? null,
    version: task.version ?? null,
    createdAt: task.createdAt || null,
    updatedAt: task.updatedAt || null,
    ...(task.completedAt ? { completedAt: task.completedAt } : {}),
    ...(taskMemoryRefIds(task).length ? { memoryRefs: taskMemoryRefIds(task) } : {}),
  };
}
function categoryOfTask(task) {
  const column = boardColumnOf(task);
  if (column === 'done') return 'done';
  if (task.disposition === 'cancelled' || task.status === 'canceled' || task.status === 'cancelled') return 'cancelled';
  if (column === 'in_progress') return 'in_progress';
  return 'todo';
}

// ============================================================================
// 读口 1：GET /api/tomorrow/tasks/:id/work
// ============================================================================
export function getTaskWork(actor, taskId, { limit, env = process.env } = {}) {
  const lim = parseLimit(limit);
  if (!lim.ok) return invalid('limit 须为 1–' + WORK_LIMIT_MAX + ' 的整数');
  const L = lim.value;
  const id = str(taskId);
  if (!id) return notFound();
  let store;
  try { store = storeForOwner(actor); } catch { return storageError(); }
  let rawTask;
  try { rawTask = store.tasks.get(id); } catch { return storageError(); }
  if (!rawTask) return notFound();
  const task = projectTask(rawTask);
  const limitations = [];

  // 项目（仅 id/name；任务归属的项目被删/不存在时为 null）
  let projectRow = null;
  if (task.projectId) projectRow = safeGetProject(actor, task.projectId);

  // 产物
  const artifactsLoad = loadOwnerArtifacts(actor, env);
  if (!artifactsLoad.ok) limitations.push('产物登记表暂时读不了：artifacts 为空，不代表没有产物。');
  if (artifactsLoad.truncated) limitations.push('仅检查了本人最近 ' + ARTIFACT_SCAN_LIMIT + ' 条产物登记（workArtifactStore 单次读取上限）。');
  const scopedEntries = artifactsLoad.items.filter((a) => a && a.taskId === task.id).sort(cmpArtifacts);
  const artifacts = scopedEntries.map(artifactSummary);

  // 计划运行 + 记忆
  const ownerRuns = loadPlanRuns(store);
  const planRuns = ownerRuns.filter((r) => r && r.taskId === task.id);
  const memory = loadMemory(actor);
  if (!memory.ok) limitations.push('记忆存储暂时读不了：memoryRefs 为空，不代表没有相关记忆。');
  const refIds = memoryRefIdsForScope({ tasks: [task], entries: scopedEntries, planRuns: ownerRuns, memory });
  const memoryRefs = buildMemoryRefs(actor, memory, refIds);
  // P1-D：任务写入时落盘的 factId 列表在 task 上只增回显（result.memoryRefs / memoryLinks 仍原样保留）。
  const explicitTaskRefs = taskMemoryRefIds(task);
  const taskOut = explicitTaskRefs.length && !(Array.isArray(task.memoryRefs) && task.memoryRefs.length)
    ? { ...task, memoryRefs: explicitTaskRefs } : task;

  // 后台任务（conversationId 口径：任务本身 + 产物所在的对话）
  const conversationIds = uniq([task.conversationId, ...scopedEntries.map((a) => a.conversationId)].filter((x) => typeof x === 'string' && x.trim()));
  const allAgent = loadAgentTasks(actor);
  const linkedAgentItems = matchAgentTasks(allAgent, { taskIds: new Set([task.id]), conversationIds });
  const agentTasks = linkedAgentItems.map(({ task: at }) => agentBasic(at));

  // 审核/运行记录（verifier + runLedger quality 摘要）
  const collected = collectRunsAndAudit(actor, { agentTasks: linkedAgentItems.map((x) => x.task), conversationIds, limit: L, env });
  const audit = collected.audit;

  // 过程
  const execution = executionOf(store, task, ownerRuns);
  const linkedFacts = linkedFactsOfTask(task, memory);
  const processRaw = buildTaskProcess({ task, artifacts, linkedAgentItems, linkedFacts, execution });
  const process = finalizeEntries(processRaw, L);

  // limitations
  limitations.push(WORK_LIMITATIONS.history);
  limitations.push(WORK_LIMITATIONS.memoryRefs);
  limitations.push(WORK_LIMITATIONS.agentLink);
  limitations.push(WORK_LIMITATIONS.audit);
  if (task.projectId && !projectRow) limitations.push('任务归属的项目已不存在或不属于本人（projectId=' + task.projectId + '）。');
  if (artifacts.length === 0) {
    limitations.push('该任务暂无产物登记（work-artifacts.json 中没有 taskId 指向该任务的条目）。');
  } else {
    limitations.push(WORK_LIMITATIONS.artifactSources);
    if (scopedEntries.some((e) => storedSourcesOf(e).length > 0)) limitations.push(WORK_LIMITATIONS.artifactSourcesBounded);
  }
  if (memoryRefs.length === 0) limitations.push('未命中任何关联记忆（fact.taskId / supersededNote.taskId、runs.memoryRefs、产物 sourceRefs 均未给出 factId）。');
  if (agentTasks.length === 0) limitations.push('未关联到后台任务（没有 conversationId 与任务或产物相同的 agentTask；不按名称猜配）。');
  else limitations.push(WORK_LIMITATIONS.agentOriginTurn);
  if (audit.length === 0) {
    limitations.push('本次没有取到审核记录：无关联后台任务的 verifier 抽查，且无按 conversationId 关联到的 runLedger quality 摘要。');
  }
  if (collected.truncatedAudit) limitations.push('审核记录超过 ' + L + ' 条，仅返回最近 ' + L + ' 条（可用 trace 接口带 limit 查询更多）。');
  if (process.truncated) limitations.push('过程事件超过 ' + L + ' 条，仅返回最近 ' + L + ' 条（完整执行记录见 trace.taskActions）。');
  if (execution.truncated.attempts || execution.truncated.events || execution.truncated.receipts || execution.truncated.runs) {
    limitations.push('任务执行台账超过单任务读取上限（attempts≤' + ATTEMPTS_CAP + ' / events≤' + EVENTS_CAP + ' / receipts≤' + RECEIPTS_CAP + ' / runs≤' + TASK_RUNS_CAP + '），超出部分未纳入 process。');
  }
  if (execution.attempts.length === 0 && execution.events.length === 0 && execution.receipts.length === 0 && execution.runs.length === 0) {
    limitations.push(WORK_LIMITATIONS.execution);
  }
  if (collected.runs.length > 0) limitations.push(WORK_LIMITATIONS.ledgerScope);
  if (collected.runs.length > 0 && audit.length === 0) limitations.push('runLedger 关联到 ' + collected.runs.length + ' 次运行，但这些运行没有 quality 摘要 step。');

  const updatedAt = latestIso([
    task.updatedAt, task.createdAt, task.completedAt, ...artifacts.map((a) => a.createdAt),
    ...linkedAgentItems.map(({ task: at }) => at.updatedAt), ...planRuns.map((r) => r.updatedAt || r.createdAt),
    ...audit.map((a) => a.at), ...execution.events.map((e) => e.at), ...execution.runs.map((r) => r.updatedAt || r.createdAt),
  ]);
  const traceQuery = { taskId: task.id, ...(task.projectId ? { projectId: task.projectId } : {}) };
  return {
    status: 200,
    body: {
      object: 'taskWork',
      task: taskOut,
      project: projectRow ? { id: projectRow.id, name: projectRow.name } : null,
      artifacts,
      memoryRefs,
      process: process.items,
      agentTasks,
      audit,
      trace: {
        endpoint: '/api/tomorrow/work/trace',
        query: traceQuery,
        href: '/api/tomorrow/work/trace?taskId=' + encodeURIComponent(task.id) + (task.projectId ? '&projectId=' + encodeURIComponent(task.projectId) : ''),
        artifactIds: artifacts.map((a) => a.hash),
        auditCount: audit.length,
        // 审核/运行明细（quality 摘要）需走 trace；process 不含 audit 行。
        hint: '审核/运行明细、产物来源与文档版本请读 trace 接口',
      },
      updatedAt,
      limitations,
    },
  };
}

// ============================================================================
// 读口 2：GET /api/tomorrow/projects/:id/work
// ============================================================================
export function getProjectWork(actor, projectId, { limit, env = process.env } = {}) {
  const lim = parseLimit(limit);
  if (!lim.ok) return invalid('limit 须为 1–' + WORK_LIMIT_MAX + ' 的整数');
  const L = lim.value;
  const id = str(projectId);
  if (!id) return notFound();
  let store;
  try { store = storeForOwner(actor); } catch { return storageError(); }
  let project;
  try { project = getProject(actor, id); } catch { return storageError(); }
  if (!project) return notFound();
  const limitations = [];

  const tasksLoad = loadOwnerTasks(store);
  if (!tasksLoad.ok) limitations.push('任务列表暂时读不了：tasks 为空，不代表项目没有任务。');
  if (tasksLoad.truncated) limitations.push('仅扫描了本人最近 ' + TASK_SCAN_LIMIT + ' 条任务，项目任务可能不完整。');
  const allTasks = tasksLoad.items || [];
  const projectTasks = allTasks.filter((t) => t.projectId === project.id).sort((a, b) => (msOf(b.createdAt) - msOf(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
  const taskIds = new Set(projectTasks.map((t) => t.id));
  const tasks = projectTasks.map(taskBrief);

  // 产物：projectId === id 或 taskId 属于项目任务；按 hash 去重
  const artifactsLoad = loadOwnerArtifacts(actor, env);
  if (!artifactsLoad.ok) limitations.push('产物登记表暂时读不了：artifacts 为空，不代表项目没有材料。');
  if (artifactsLoad.truncated) limitations.push('仅检查了本人最近 ' + ARTIFACT_SCAN_LIMIT + ' 条产物登记（workArtifactStore 单次读取上限）。');
  const ownerRuns = loadPlanRuns(store);
  const byHash = new Map();
  for (const entry of artifactsLoad.items) {
    if (!entry || !entry.hash) continue;
    if (entry.projectId !== project.id && !(entry.taskId && taskIds.has(entry.taskId))) continue;
    const prev = byHash.get(entry.hash);
    if (!prev || msOf(entry.createdAt) > msOf(prev.createdAt)) byHash.set(entry.hash, entry);
  }
  const scopedEntries = [...byHash.values()].sort(cmpArtifacts);
  const artifacts = scopedEntries.map(artifactSummary);

  // 记忆：任务 memoryRefs（fact.taskId / supersededNote / runs.memoryRefs）+ 产物 sourceRefs；按 factId 去重
  const memory = loadMemory(actor);
  if (!memory.ok) limitations.push('记忆存储暂时读不了：memoryRefs 为空，不代表没有相关记忆。');
  const refIds = memoryRefIdsForScope({ tasks: projectTasks, entries: scopedEntries, planRuns: ownerRuns, memory });
  const memoryRefs = buildMemoryRefs(actor, memory, refIds);

  // 后台任务（项目任务的 conversationId + 项目产物所在对话）
  const conversationIds = uniq([
    ...projectTasks.map((t) => t.conversationId), ...scopedEntries.map((a) => a.conversationId),
  ].filter((x) => typeof x === 'string' && x.trim()));
  const allAgent = loadAgentTasks(actor);
  const linkedAgentItems = matchAgentTasks(allAgent, { taskIds, conversationIds, projectId: project.id });

  // 时间线（最近 L 条，倒序）
  const executions = new Map();
  for (const t of projectTasks) executions.set(t.id, executionOf(store, t, ownerRuns));
  const timelineRaw = buildProjectTimeline({ tasks: projectTasks, artifacts, linkedAgentItems, executions });
  const timeline = finalizeEntries(timelineRaw, L);

  // 统计（看板列口径：disposition=done 或 boardStatus=done → done；cancelled 单列；in_progress 单列；其余 todo）
  const stats = { tasks: tasks.length, total: tasks.length, done: 0, todo: 0, cancelled: 0, inProgress: 0, artifacts: artifacts.length, memoryRefs: memoryRefs.length, agentTasks: linkedAgentItems.length };
  for (const t of projectTasks) {
    const c = categoryOfTask(t);
    if (c === 'done') stats.done += 1;
    else if (c === 'cancelled') stats.cancelled += 1;
    else if (c === 'in_progress') stats.inProgress += 1;
    else stats.todo += 1;
  }

  // limitations
  limitations.push(WORK_LIMITATIONS.history);
  limitations.push(WORK_LIMITATIONS.memoryRefs);
  limitations.push(WORK_LIMITATIONS.agentLink);
  if (projectTasks.length === 0) limitations.push('该项目下暂无任务（tasks.projectId 无匹配；项目任务不按名称推断）。');
  if (artifacts.length === 0) limitations.push('该项目暂无产物登记（products 无 projectId 指向该项目，也无 projectId 为空但 taskId 属于项目任务的条目）。');
  else {
    limitations.push(WORK_LIMITATIONS.artifactSources);
    if (scopedEntries.some((e) => storedSourcesOf(e).length > 0)) limitations.push(WORK_LIMITATIONS.artifactSourcesBounded);
  }
  if (memoryRefs.length === 0) limitations.push('未命中任何关联记忆（项目任务的 fact.taskId / supersededNote.taskId / runs.memoryRefs 与产物 sourceRefs 均未给出 factId）。');
  if (linkedAgentItems.length === 0) limitations.push('项目未关联到后台任务（项目任务/产物 conversationId 均为空，或没有同 conversationId 的 agentTask）。');
  if (timeline.truncated) limitations.push('时间线共 ' + timeline.total + ' 条，仅返回最近 ' + L + ' 条（可用 limit 调至 ' + WORK_LIMIT_MAX + '）。');
  if (projectTasks.length > 0) {
    const anyExec = projectTasks.some((t) => {
      const ex = executions.get(t.id);
      return ex && (ex.attempts.length || ex.events.length || ex.receipts.length || ex.runs.length);
    });
    if (!anyExec) limitations.push('项目任务没有任务执行台账（task_attempts/task_events/receipts/runs 为空；或存储后端不支持）。');
  }

  const updatedAt = latestIso([
    project.updatedAt, project.createdAt,
    ...projectTasks.map((t) => t.updatedAt || t.createdAt), ...projectTasks.map((t) => t.completedAt),
    ...artifacts.map((a) => a.createdAt), ...linkedAgentItems.map(({ task: at }) => at.updatedAt || at.createdAt),
    ...timelineRaw.map((e) => e.at),
  ]);
  return {
    status: 200,
    body: {
      object: 'projectWork',
      project,
      tasks,
      artifacts,
      memoryRefs,
      timeline: timeline.items,
      stats,
      trace: {
        endpoint: '/api/tomorrow/work/trace',
        query: { projectId: project.id },
        href: '/api/tomorrow/work/trace?projectId=' + encodeURIComponent(project.id),
      },
      updatedAt,
      limitations,
    },
  };
}

// ============================================================================
// 读口 3：GET /api/tomorrow/work/trace?taskId=&projectId=&artifactId=&limit=
// ============================================================================
function actionOfTask(store, task, execution) {
  return {
    taskId: task.id,
    title: task.title || task.name || '',
    status: task.status ?? null,
    disposition: task.disposition || 'pending',
    projectId: task.projectId || null,
    dueAt: task.dueAt ?? null,
    createdAt: iso(task.createdAt),
    updatedAt: iso(task.updatedAt),
    completedAt: iso(task.completedAt),
    attempts: execution.attempts.map((a) => ({
      attemptId: a.id, attempt: a.attempt, status: a.status, workerId: a.workerId || null,
      startedAt: iso(a.startedAt), finishedAt: iso(a.finishedAt), error: a.error || null,
    })),
    events: execution.events.map((e) => ({
      eventId: e.id, attemptId: e.attemptId || null, seq: Number.isFinite(e.seq) ? e.seq : null,
      kind: e.kind || null, title: e.title || '', detail: e.detail || null, at: iso(e.at),
    })),
    receipts: execution.receipts.map((r) => ({
      receiptId: r.id, attempt: r.attempt, operationId: r.operationId, status: r.status,
      resultRef: r.resultRef || null, error: r.error || null, createdAt: iso(r.createdAt), sourceKind: r.sourceKind || null,
    })),
    runs: execution.runs.map((r) => ({
      runId: r.id, operationId: r.operationId || null, status: r.status,
      createdAt: iso(r.createdAt), updatedAt: iso(r.updatedAt), resultRef: r.resultRef || null, error: r.error || null,
    })),
    ...(Object.values(execution.truncated).some(Boolean) ? { truncated: { ...execution.truncated } } : {}),
  };
}

export function getWorkTrace(actor, input = {}, { env = process.env } = {}) {
  const rawTaskId = str(input.taskId);
  const rawProjectId = str(input.projectId);
  const rawArtifactId = str(input.artifactId);
  const lim = parseLimit(input.limit);
  if (!lim.ok) return invalid('limit 须为 1–' + WORK_LIMIT_MAX + ' 的整数');
  if (!rawTaskId && !rawProjectId && !rawArtifactId) return invalid('taskId、projectId、artifactId 至少提供一个');
  const L = lim.value;

  let store;
  try { store = storeForOwner(actor); } catch { return storageError(); }

  // 1) 产物锚点（owner 过滤；不存在/他人 → 404）
  let artifactEntry = null;
  if (rawArtifactId) {
    let r;
    try { r = getWorkArtifact(actor, rawArtifactId, { env }); } catch { return storageError(); }
    if (!r || r.ok !== true) return storageError();
    if (!r.entry) return notFound();
    artifactEntry = r.entry;
  }
  // 2) 项目锚点
  let project = null;
  if (rawProjectId) {
    try { project = getProject(actor, rawProjectId); } catch { return storageError(); }
    if (!project) return notFound();
  }
  // 3) 任务锚点：先查用户任务；找不到再看是否本人的后台任务（at-*；用于追溯后台任务的审核记录）
  let task = null;
  let agentAnchor = null;
  if (rawTaskId) {
    let rawTask = null;
    try { rawTask = store.tasks.get(rawTaskId); } catch { return storageError(); }
    if (rawTask) task = projectTask(rawTask);
    else {
      try {
        const agentStore = createAgentTaskStore();
        const got = agentStore.get({ actor, taskId: rawTaskId });
        if (got && got.ok && got.task) agentAnchor = got.task;
      } catch { /* ignore */ }
      if (!agentAnchor) return notFound();
    }
  }

  // 4) 锚点一致性（越权/不属于同一对象一律 404，不泄漏存在性）
  if (agentAnchor && (rawProjectId || artifactEntry)) return notFound();
  if (artifactEntry && task && artifactEntry.taskId !== task.id) return notFound();
  if (task && rawProjectId && project && (task.projectId || null) !== project.id) return notFound();
  if (artifactEntry && project) {
    const known = artifactEntry.projectId === project.id || (task && task.projectId === project.id);
    if (!known) return notFound();
  }

  // 5) 解析产物锚点关联的任务/项目（产物挂靠的 taskId 被删时仍可追溯产物本身）
  if (artifactEntry && !task && artifactEntry.taskId) {
    const found = safeGetTask(actor, store, artifactEntry.taskId);
    if (found) task = found;
  }
  if (artifactEntry && !project) {
    if (artifactEntry.projectId) project = safeGetProject(actor, artifactEntry.projectId);
    if (!project && task && task.projectId) project = safeGetProject(actor, task.projectId);
  }
  if (task && !project && task.projectId && !rawProjectId) project = safeGetProject(actor, task.projectId);

  // 6) 载入 owner 数据快照
  const tasksLoad = loadOwnerTasks(store);
  const allOwnerTasks = tasksLoad.items || [];
  const taskMap = new Map(allOwnerTasks.map((t) => [t.id, t]));
  const ownerRuns = loadPlanRuns(store);
  const allAgent = loadAgentTasks(actor);
  const memory = loadMemory(actor);
  const artifactsLoad = loadOwnerArtifacts(actor, env);
  const limitations = [];

  // 7) 范围：kind + in-scope tasks/entries/conversationIds
  let kind;
  let scopeTasks = [];
  let scopeEntries = [];
  if (artifactEntry) {
    kind = 'artifact';
    scopeTasks = task ? [task] : [];
    scopeEntries = [artifactEntry];
  } else if (agentAnchor) {
    kind = 'agentTask';
    const conv = typeof agentAnchor.conversationId === 'string' ? agentAnchor.conversationId : '';
    // P1-D：显式 userTaskId/linkedTaskId/workTaskId/projectId 与 conversationId 同口径纳入后台任务锚点范围。
    const explicitIds = new Set([agentAnchor.userTaskId, agentAnchor.linkedTaskId, agentAnchor.workTaskId].filter(Boolean).map(String));
    const anchorProjectId = typeof agentAnchor.projectId === 'string' && agentAnchor.projectId ? agentAnchor.projectId : null;
    scopeTasks = allOwnerTasks.filter((t) => t && (
      explicitIds.has(String(t.id)) || (conv && t.conversationId === conv) || (anchorProjectId && t.projectId === anchorProjectId)
    ));
    const ids = new Set(scopeTasks.map((t) => t.id));
    if (artifactsLoad.ok) {
      scopeEntries = artifactsLoad.items.filter((a) => a && (
        (a.conversationId && a.conversationId === conv) || (a.taskId && ids.has(a.taskId))
        || (anchorProjectId && a.projectId === anchorProjectId)
      )).sort(cmpArtifacts);
    }
  } else if (task) {
    kind = 'task';
    scopeTasks = [task];
    if (artifactsLoad.ok) scopeEntries = artifactsLoad.items.filter((a) => a && a.taskId === task.id).sort(cmpArtifacts);
  } else if (project) {
    kind = 'project';
    scopeTasks = allOwnerTasks.filter((t) => t.projectId === project.id).sort((a, b) => (msOf(b.createdAt) - msOf(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
    const ids = new Set(scopeTasks.map((t) => t.id));
    if (artifactsLoad.ok) {
      scopeEntries = artifactsLoad.items.filter((a) => a && (a.projectId === project.id || (a.taskId && ids.has(a.taskId)))).sort(cmpArtifacts);
    }
  } else {
    // 只有 projectId 时已在上方命中；走到这里说明无锚点（理论上不会发生）
    return notFound();
  }
  if (!artifactsLoad.ok) limitations.push('产物登记表暂时读不了：artifacts 为空，不代表没有产物。');
  if (tasksLoad.ok && tasksLoad.truncated) limitations.push('仅扫描了本人最近 ' + TASK_SCAN_LIMIT + ' 条任务，来源反查可能不完整。');
  if (!memory.ok) limitations.push('记忆存储暂时读不了：相关记忆来源可能显示为不可用。');

  // 去重（按 hash）后应用 limit
  const seenHash = new Set();
  const dedupEntries = scopeEntries.filter((a) => { if (!a || !a.hash || seenHash.has(a.hash)) return false; seenHash.add(a.hash); return true; });
  const artifactsTruncated = dedupEntries.length > L;
  const pickedEntries = dedupEntries.slice(0, L);

  // 8) 后台任务关联（在 scope 内）
  const convIds = uniq([
    ...scopeTasks.map((t) => t.conversationId),
    ...pickedEntries.map((a) => a.conversationId),
    ...(artifactEntry && artifactEntry.conversationId ? [artifactEntry.conversationId] : []),
    ...(agentAnchor && typeof agentAnchor.conversationId === 'string' ? [agentAnchor.conversationId] : []),
  ].filter((x) => typeof x === 'string' && x.trim()));
  let linkedAgentItems;
  if (agentAnchor) {
    linkedAgentItems = [{ task: agentAnchor, basis: 'anchor' }];
  } else {
    const taskIds = new Set(scopeTasks.map((t) => t.id));
    // 仅当任务/产物确有 conversationId 时才按对话关联；agentAnchor 不在此分支
    // P1-D：project 锚点额外纳入 projectId 显式指向本项目（或本项目任务）的 agentTask；task/artifact 锚点不按项目泛化。
    linkedAgentItems = matchAgentTasks(allAgent, { taskIds, conversationIds: convIds, projectId: kind === 'project' && project ? project.id : null });
  }
  const agentTasksTruncated = linkedAgentItems.length > L;
  const pickedAgentItems = linkedAgentItems.slice(0, L);
  const linkedAgentTasks = pickedAgentItems.map((x) => x.task);

  // 9) 运行账 + 审核（quality 摘要 + verifier 抽查）
  const ledgerConversationIds = agentAnchor ? uniq(scopeTasks.map((t) => t.conversationId).filter((x) => typeof x === 'string' && x.trim())) : convIds;
  const collected = collectRunsAndAudit(actor, { agentTasks: linkedAgentTasks, conversationIds: ledgerConversationIds, limit: L, env });

  // 10) 任务动作（任务当前字段 + task_attempts/task_events/receipts/runs）
  const actionTasksTruncated = scopeTasks.length > L;
  const pickedTasks = scopeTasks.slice(0, L);
  const taskActions = pickedTasks.map((t) => actionOfTask(store, t, executionOf(store, t, ownerRuns)));

  // 11) 产物明细：来源反查 + 文档版本
  const ctx = { memory, taskMap, project, store, task: task || null };
  const sourcesAgg = new Map();
  const documentsByDocId = new Map();
  const artifactDetails = pickedEntries.map((entry) => {
    const summary = artifactSummary(entry);
    const sources = resolveArtifactSources(actor, entry, ctx);
    for (const item of sources.items) {
      let agg = sourcesAgg.get(item.ref);
      if (!agg) { agg = { ref: item.ref, type: item.type, id: item.id, label: item.label, available: item.available, excerpt: item.excerpt || null, origins: [], artifacts: [] }; sourcesAgg.set(item.ref, agg); }
      for (const o of item.origins) if (!agg.origins.includes(o)) agg.origins.push(o);
      if (!agg.artifacts.includes(entry.hash)) agg.artifacts.push(entry.hash);
    }
    let document = null;
    if (entry.docId) {
      if (!documentsByDocId.has(entry.docId)) documentsByDocId.set(entry.docId, lookupDocument(actor, entry.docId));
      document = documentsByDocId.get(entry.docId);
    }
    return { ...summary, document, sources };
  });

  // 12) 记忆 refs（trace 也返回：任务关联 + 产物 sourceRefs；便于前端直接展示「相关记忆」）
  const refIds = memoryRefIdsForScope({ tasks: task ? [task] : [], entries: pickedEntries, planRuns: ownerRuns, memory });
  // scopeTasks 里可能有同对话关联的其它任务（project/agentTask 锚点）；把它们的显式任务记忆也并入
  if (scopeTasks.length) {
    const rawList = memory && memory.raw ? [...memory.raw.values()] : [];
    for (const t of scopeTasks) {
      if (task && t.id === task.id) continue;
      for (const id of taskMemoryRefIds(t)) refIds.push(id);
      const linked = rawList.filter((f) => f && (f.taskId === t.id || (f.supersededNote && f.supersededNote.taskId === t.id)))
        .sort((a, b) => msOf(b.updatedAt || b.createdAt) - msOf(a.updatedAt || a.createdAt));
      for (const f of linked) refIds.push(f.factId);
      for (const run of ownerRuns) {
        if (!run || run.taskId !== t.id) continue;
        for (const ref of Array.isArray(run.memoryRefs) ? run.memoryRefs : []) if (ref && typeof ref.factId === 'string' && ref.factId) refIds.push(ref.factId);
      }
    }
  }
  const memoryRefs = buildMemoryRefs(actor, memory, uniq(refIds));

  // 13) 更新时间和 limitations
  const allExec = taskActions.flatMap((a) => [...a.events.map((e) => e.at), ...a.runs.map((r) => r.updatedAt || r.createdAt)]);
  const updatedAt = latestIso([
    project && project.updatedAt, project && project.createdAt,
    task && (task.updatedAt || task.createdAt), ...pickedTasks.map((t) => t.updatedAt || t.createdAt), ...pickedTasks.map((t) => t.completedAt),
    ...pickedEntries.map((a) => a.createdAt), ...pickedAgentItems.map(({ task: at }) => at.updatedAt || at.createdAt),
    ...collected.runs.map((r) => r.updatedAt || r.startedAt), ...collected.audit.map((a) => a.at), ...allExec,
    ...Array.from(documentsByDocId.values()).map((d) => d && d.available ? d.updatedAt : null),
  ]);

  limitations.push(WORK_LIMITATIONS.history);
  limitations.push(WORK_LIMITATIONS.audit);
  limitations.push(WORK_LIMITATIONS.memoryRefs);
  limitations.push(WORK_LIMITATIONS.agentLink);
  if (pickedEntries.length > 0) {
    limitations.push(WORK_LIMITATIONS.artifactSources);
    if (pickedEntries.some((e) => storedSourcesOf(e).length > 0)) limitations.push(WORK_LIMITATIONS.artifactSourcesBounded);
  }
  if (collected.runs.length > 0) limitations.push(WORK_LIMITATIONS.ledgerScope);
  if (taskActions.length > 0) {
    const anyExec = taskActions.some((a) => a.attempts.length || a.events.length || a.receipts.length || a.runs.length);
    if (!anyExec) limitations.push('任务执行台账为空（task_attempts/task_events/receipts 无记录，runs.task_id 无匹配；或存储后端不支持）。');
  }
  if (artifactsTruncated) limitations.push('范围内产物共 ' + dedupEntries.length + ' 条，仅返回最近 ' + L + ' 条（sources/documents 仅基于返回的产物）。');
  if (actionTasksTruncated) limitations.push('范围内任务共 ' + scopeTasks.length + ' 个，taskActions 仅返回最近 ' + L + ' 个。');
  if (agentTasksTruncated) limitations.push('关联后台任务共 ' + linkedAgentItems.length + ' 个，仅返回最近 ' + L + ' 个（audit 也只基于返回的后台任务）。');
  if (collected.truncatedRuns) limitations.push('关联运行超过 ' + L + ' 条，仅返回最近 ' + L + ' 条。');
  if (collected.truncatedAudit) limitations.push('审核记录超过 ' + L + ' 条，仅返回最近 ' + L + ' 条。');
  if (collected.audit.length === 0) limitations.push('本次范围内没有取到 verifier 抽查或 quality 摘要记录（不编造）。');
  if (pickedAgentItems.length > 0) limitations.push(WORK_LIMITATIONS.agentOriginTurn);
  if (agentAnchor) limitations.push('后台任务锚点：scope 内任务/产物来自同一 conversationId（' + (agentAnchor.conversationId || '空') + '）的关联，不代表它们由该后台任务创建。');
  if (artifactEntry && artifactEntry.taskId && !task) limitations.push('产物登记的 taskId=' + artifactEntry.taskId + ' 对应任务已不存在或不属于本人，仅追溯产物本身。');
  if (pickedEntries.some((e) => e.docId) && Array.from(documentsByDocId.values()).some((d) => d && d.available === false)) {
    limitations.push('部分产物登记的 docId 对应文档实体不可用或已删除（见 artifacts[].document.available=false 与 code）。');
  }

  const agentTaskOut = agentAnchor ? agentTraceItem(agentAnchor, 'anchor') : null;
  return {
    status: 200,
    body: {
      object: 'workTrace',
      scope: {
        kind,
        taskId: task ? task.id : null,
        agentTaskId: agentAnchor ? agentAnchor.taskId : null,
        projectId: project ? project.id : null,
        artifactId: artifactEntry ? artifactEntry.hash : null,
        conversationId: agentAnchor ? (agentAnchor.conversationId || null) : (task ? (task.conversationId || null) : null),
      },
      task: task || null,
      project: project || null,
      agentTask: agentTaskOut,
      artifacts: artifactDetails,
      sources: [...sourcesAgg.values()],
      documents: [...documentsByDocId.values()],
      memoryRefs,
      taskActions,
      agentTasks: pickedAgentItems.map(({ task: at, basis }) => agentTraceItem(at, basis)),
      runs: collected.runs,
      audit: collected.audit,
      updatedAt,
      limitations,
    },
  };
}

export default { getTaskWork, getProjectWork, getWorkTrace, WORK_LIMITATIONS, WORK_LIMIT_DEFAULT, WORK_LIMIT_MAX };
