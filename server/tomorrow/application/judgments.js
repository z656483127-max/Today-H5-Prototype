// 判断留痕读口（W3 · 2026-12-14）：GET /api/tomorrow/judgments 的只读归集层（L4）。
// 只归集**已经落盘的真实记录**，不假装有：每条 { at, kind, summary, refs, basis, source }，按时间倒序，owner 隔离。
// 来源：
//   memory   ← memory.changeLog（新增/更正/过时/合并/任务带走/恢复/删除/夜间整理；topic 归类不进本读口，见 limitations）
//   task     ← tasks（创建 + done/cancelled 完成态）、task_events(kind=finished)（后台执行完成）、runs（计划预览/待办）、
//              agent-tasks.json（后台任务结果）、run-ledger（有实际步骤/失败/费用的运行；纯 quality:true 通过轮次不刷屏）
//   event    ← tomorrow_schedule_events（建了日程）
//   artifact ← work-artifacts.json（产物生成：模板/来源数/缺口/版本）+ judgments.json（聊天产物成功留痕：hash/模板/文档/缺口计数，source=chat.artifact）
//   claim    ← judgments.json（chat.claim/chat.guard 真实事件留痕：claim code/corrected/kind 等枚举摘要，source=chat.claim）
//   route    ← judgments.json（intent.route / route.failed 路由判定留痕：target/decision/reasonCode/routeId/置信/短理由，source=chat.route）
//   verifier ← verifier-log.json（检查员抽查结论）
// 契约见 docs/plan/2026-12-14-记忆锚点与判断留痕-契约.md
import fs from 'node:fs';
import { createMemoryStore } from '../memory.js';
import { storeForOwner } from '../authn/ownerStore.js';
import { ensureSqlite } from '../../store/sqlite.js';
import { listScheduleEvents } from '../calendar/eventStore.js';
import { listWorkArtifacts } from '../workArtifactStore.js';
import { readVerifierLog } from '../readModels/verifier.js';
import { createRunLedger } from '../runtime/runLedger.js';
import { agentTasksPath } from '../agentTasks/store.js';
import { readJudgmentLog, JUDGMENT_KINDS } from '../judgmentLog.js';

export { JUDGMENT_KINDS };
export const JUDGMENT_DEFAULT_LIMIT = 50;
export const JUDGMENT_MAX_LIMIT = 500;
const clip = (v, n) => { const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const iso = (v) => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };

export const JUDGMENT_LIMITATIONS = Object.freeze([
  'chat.claim / chat.guard 仍在对话流 SSE 实时下发；本批起聊天管线（chat/reply.js）同时把真实事件经 recordJudgment(kind=claim) 写入 judgments.json（只记 claim code/corrected/kind 等枚举摘要，不存用户原文/回复正文）。接线前的历史轮次仍无留痕，claim 只覆盖新轮次；同一 owner+轮/claim 去重。',
  '意图路由本批起在 SSE 实际下发 intent.route / route.failed 时记 kind=route（target/decision/reasonCode/routeId/置信/短理由，不存用户原文）；普通聊天未发 intent.route 不单独记；每条 route 按 owner+轮/routeId 去重，接线前的历史轮次无留痕。',
  '聊天里成功生成的产物另记 kind=artifact（source=chat.artifact，judgments.json；只记 hash/模板/文档/任务 ID/缺口计数/版本，不存标题正文）；work-artifacts.json 的既有归集不变，工具结果未回传 sourcesCount 时不列来源数。',
  '任务改期无独立历史表（tasks.updated_at 只保留最后值）；本读口列任务创建与完成/取消态、task_events 后台执行完成事件，改期历史未单列。',
  'runLedger 只列有实际能力步骤或失败/有费用的运行（纯 quality:true 通过轮次不逐条列，避免刷屏）；按 refs.runId 可在运行账查完整步骤。',
  'nightlyRuns 不单独成条（nightly 版本变更已由 memory.changeLog 的 nightly 项体现）；模型判定的合并/过时依赖模型，本批未验证。',
  'work-artifacts 只登记 sourcesCount + sections[].sourceRefs，不存 sources 明细；产物判断的 basis 以模板/来源数/缺口/版本为主。',
]);

const hasOwner = (row, actor) => {
  if (!row || typeof row !== 'object') return false;
  const keys = ['ownerId', 'owner_id', 'owner', 'actor'].filter((k) => row[k] !== undefined && row[k] !== null);
  return keys.length === 0 || keys.some((k) => row[k] === actor);
};
const filterOwner = (rows, actor) => (Array.isArray(rows) ? rows.filter((r) => hasOwner(r, actor)) : rows);

function loadTaskEvents(actor) {
  const db = ensureSqlite();
  return db.prepare(`SELECT te.id, te.attempt_id, te.kind, te.title, te.detail, te.at, ta.task_id, t.name, t.status
    FROM task_events te JOIN task_attempts ta ON ta.id = te.attempt_id JOIN tasks t ON t.id = ta.task_id
    WHERE t.owner_id = ? AND te.kind = 'finished' ORDER BY te.at DESC LIMIT 500`).all(actor);
}
function loadAgentTasks(actor, env) {
  const file = agentTasksPath(env);
  if (!fs.existsSync(file)) return [];
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!state || state.version !== 1 || !Array.isArray(state.tasks)) throw new Error('invalid agent tasks store');
  return state.tasks.filter((t) => t && t.actor === actor);
}

/**
 * 归集本人判断留痕（只读）。
 * @param {string} actor
 * @param {object} opts {limit, kind, env, now, store, tasks, taskEvents, scheduleEvents, agentTasks, runs, runLedger, verifierRows, workArtifacts, logEntries}
 *   所有来源均可用数组注入（测试用）；不传则按 env 读真实持久化。注入数组会按 owner 字段过滤。
 * @returns {{ok:true, body:object}|{ok:false, code:string, message:string}}
 */
export function collectJudgments(actor, opts = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: false, code: 'invalid_input', message: 'actor required' };
  const env = opts.env || process.env;
  const now = typeof opts.now === 'function' ? opts.now() : (Number.isFinite(opts.now) ? opts.now : Date.now());
  const kind = opts.kind ? String(opts.kind) : null;
  if (kind && !JUDGMENT_KINDS.includes(kind)) return { ok: false, code: 'invalid_input', message: 'kind 必须是 ' + JUDGMENT_KINDS.join(' / ') };
  const rawLimit = Number(opts.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(JUDGMENT_MAX_LIMIT, Math.floor(rawLimit)) : JUDGMENT_DEFAULT_LIMIT;
  const errors = [];
  const out = [];
  const push = (item, source) => {
    if (!item || typeof item !== 'object') return;
    const k = String(item.kind || '');
    if (!JUDGMENT_KINDS.includes(k)) return;
    const at = iso(item.at);
    if (!at) return;
    const refs = {};
    if (item.refs && typeof item.refs === 'object') for (const [key, val] of Object.entries(item.refs)) {
      if (val === undefined || val === null || val === '') continue;
      if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') refs[key] = typeof val === 'string' ? clip(val, 200) : val;
    }
    out.push({
      at, kind: k, summary: clip(item.summary, 220), refs,
      basis: (Array.isArray(item.basis) ? item.basis : [item.basis]).filter((x) => typeof x === 'string' && x.trim()).slice(0, 8).map((x) => clip(x, 180)),
      source: clip(item.source || source || 'unknown', 80),
    });
  };

  // ── memory：changelog + 版本史（旧值→新值）───────────────────────────────────────────────
  const store = opts.store || createMemoryStore();
  let state = null;
  try {
    const snap = store.profileSnapshot(actor);
    if (snap && snap.ok) state = snap.state; else errors.push('记忆存储不可读');
  } catch { errors.push('记忆存储不可读'); }
  if (state) {
    const facts = (state.facts || []).filter((f) => f && f.actor === actor);
    const byId = new Map(facts.map((f) => [f.factId, f]));
    const hist = new Map((state.histories || []).filter((h) => h && h.actor === actor).map((h) => [h.factId, Array.isArray(h.versions) ? h.versions : []]));
    let items = [];
    try { const r = store.changeLog(actor, { limit: 500 }); if (r && r.ok) items = r.items || []; else errors.push('记忆变更记录不可读'); } catch { errors.push('记忆变更记录不可读'); }
    for (const it of items) {
      if (!it || !Number.isFinite(Date.parse(it.at))) continue;
      const fact = it.factId ? byId.get(it.factId) : null;
      const text = String(it.text || '');
      const factId = it.factId || undefined;
      const basis = [];
      if (it.kind === 'create') {
        if (fact && fact.source) basis.push('来源：' + clip(fact.source, 80));
        if (fact) basis.push('类型：' + (fact.type || 'fact') + (fact.goal || fact.type === 'goal' ? ' · 长期目标' : ''));
        push({ at: it.at, kind: 'memory', summary: '记住：' + clip(text, 70), refs: { ...(factId ? { factId } : {}) }, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      } else if (it.kind === 'update') {
        const versions = hist.get(factId) || [];
        let idx = versions.findIndex((v) => v && v.text === text && v.changedAt === it.at);
        if (idx < 0) idx = versions.findIndex((v) => v && v.changedAt === it.at);
        const old = idx > 0 ? versions[idx - 1] : null;
        if (old) basis.push('旧：' + clip(old.text, 90));
        basis.push('新：' + clip(text, 90));
        push({ at: it.at, kind: 'memory', summary: old ? ('更正记忆：「' + clip(old.text, 36) + '」→「' + clip(text, 36) + '」') : ('更新记忆：' + clip(text, 60)),
          refs: { ...(factId ? { factId } : {}) }, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      } else if (it.kind === 'nightly') {
        if (fact && fact.source) basis.push('来源：' + clip(fact.source, 80));
        push({ at: it.at, kind: 'memory', summary: '夜间整理：' + clip(text, 70), refs: { ...(factId ? { factId } : {}) }, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      } else if (it.kind === 'superseded') {
        if (it.why) basis.push('依据：' + clip(it.why, 100));
        if (fact && fact.supersededNote && fact.supersededNote.text) basis.push('当时说法：' + clip(fact.supersededNote.text, 100));
        push({ at: it.at, kind: 'memory', summary: '记忆过时：' + clip(text, 60), refs: { ...(factId ? { factId } : {}) }, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      } else if (it.kind === 'merged') {
        const kept = fact && fact.supersededNote ? fact.supersededNote.text : '';
        if (it.why) basis.push('理由：' + clip(it.why, 100));
        if (kept) basis.push('保留：' + clip(kept, 90));
        push({ at: it.at, kind: 'memory', summary: '合并重复记忆：' + clip(text, 42) + (kept ? ' → ' + clip(kept, 42) : ''), refs: { ...(factId ? { factId } : {}) }, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      } else if (it.kind === 'task_done') {
        if (it.why) basis.push('任务：' + clip(it.why, 100));
        push({ at: it.at, kind: 'memory', summary: '任务完成/取消，相关记忆失效：' + clip(text, 50), refs: { ...(factId ? { factId } : {}), ...(fact && fact.supersededNote && fact.supersededNote.taskId ? { taskId: String(fact.supersededNote.taskId) } : {}) }, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      } else if (it.kind === 'restored') {
        const from = fact && fact.restoredNote ? fact.restoredNote.from : null;
        if (from) basis.push('此前失效依据：' + clip(from.taskId ? (from.text || from.reason) : (from.reason || from.text), 100));
        push({ at: it.at, kind: 'memory', summary: '恢复记忆：' + clip(text, 60), refs: { ...(factId ? { factId } : {}) }, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      } else if (it.kind === 'deleted') {
        basis.push('原因：' + clip(it.why || 'user_forget', 60));
        push({ at: it.at, kind: 'memory', summary: '删除了一条记忆（不留原文）', refs: {}, basis, source: 'memory.changeLog' }, 'memory.changeLog');
      }
      // topic 归类只进 memory/changelog（标签不是「事实判断」），不在此重复刷屏。
    }
  }

  // ── tasks：创建 + 完成/取消 ────────────────────────────────────────────────────────────────
  let taskRows = opts.tasks;
  if (taskRows === undefined) { try { taskRows = storeForOwner(actor).tasks.list({ limit: 500 }) || []; } catch { taskRows = null; errors.push('任务表不可读'); } }
  else taskRows = filterOwner(taskRows, actor);
  for (const t of (Array.isArray(taskRows) ? taskRows : [])) {
    if (!t || !t.id) continue;
    const title = clip(t.name || t.title || '未命名任务', 60);
    const result = t.result && typeof t.result === 'object' ? t.result : null;
    const quote = result ? (result.evidence && result.evidence.sourceText) || result.sourceText || result.originalText || null : null;
    const dueMs = Number(t.dueAt ?? t.due_at);
    const basis = [];
    if (quote) basis.push('原话：' + clip(quote, 100));
    if (Number.isFinite(dueMs) && dueMs > 0) basis.push('到期：' + new Date(dueMs).toISOString() + (t.duePrecision ? '（精度 ' + t.duePrecision + '）' : ''));
    if (t.sourceKind) basis.push('发起：' + t.sourceKind);
    push({ at: t.createdAt || t.created_at, kind: 'task', summary: '建了任务：' + title, refs: { taskId: String(t.id) }, basis, source: 'tasks' }, 'tasks');
    const status = String(t.status || ''); const disposition = String(t.disposition || '');
    const done = disposition === 'done' || status === 'completed';
    const cancelled = disposition === 'cancelled' || status === 'canceled' || status === 'cancelled';
    if (done || cancelled) {
      const at = t.completedAt || t.completed_at || t.updatedAt || t.updated_at;
      const b = [];
      if (status) b.push('任务状态：' + status);
      if (disposition) b.push('处置：' + disposition);
      if (quote) b.push('原话：' + clip(quote, 100));
      if (t.projectId) b.push('项目：' + t.projectId);
      push({ at, kind: 'task', summary: (cancelled ? '取消了任务：' : '完成了任务：') + title, refs: { taskId: String(t.id), ...(t.projectId ? { projectId: String(t.projectId) } : {}) }, basis: b, source: 'tasks' }, 'tasks');
    }
  }

  // ── task_events：后台执行完成（finished）───────────────────────────────────────────────────
  let taskEvents = opts.taskEvents;
  if (taskEvents === undefined) { try { taskEvents = loadTaskEvents(actor); } catch { taskEvents = null; errors.push('task_events 不可读'); } }
  else taskEvents = filterOwner(taskEvents, actor);
  for (const ev of (Array.isArray(taskEvents) ? taskEvents : [])) {
    if (!ev || ev.kind !== 'finished' || !ev.at) continue;
    const status = String(ev.status || '');
    const failed = ['failed', 'error', 'canceled', 'cancelled'].includes(status);
    const b = [];
    if (ev.title) b.push('事件：' + clip(ev.title, 50));
    if (status) b.push('任务状态：' + status);
    if (ev.detail) b.push(clip(ev.detail, 100));
    push({ at: ev.at, kind: 'task', summary: (failed ? '后台任务执行失败：' : '后台任务执行完成：') + clip(ev.name || '未命名任务', 50),
      refs: { taskId: String(ev.task_id || ev.taskId || ''), ...(ev.attempt_id ? { attemptId: String(ev.attempt_id) } : {}) }, basis: b, source: 'task_events' }, 'task_events');
  }

  // ── runs：计划预览/生成待办/取消 ───────────────────────────────────────────────────────────
  let runRows = opts.runs;
  if (runRows === undefined) { try { runRows = storeForOwner(actor).runs.listRecent(500) || []; } catch { runRows = null; errors.push('计划运行记录不可读'); } }
  else runRows = filterOwner(runRows, actor);
  for (const r of (Array.isArray(runRows) ? runRows : [])) {
    if (!r || !r.id) continue;
    const status = String(r.status || '');
    const label = { succeeded: '已生成待办', previewing: '预览中', cancelled: '已取消' }[status] || status || '未知状态';
    const b = ['计划器：' + (r.plannerMode || 'rule')];
    if (r.taskId) b.push('任务：' + r.taskId);
    if (r.resultRef) b.push('结果：' + r.resultRef);
    if (Array.isArray(r.memoryRefs) && r.memoryRefs.length) b.push('引用记忆：' + r.memoryRefs.length + ' 条');
    if (r.error) b.push('错误：' + clip(r.error, 80));
    push({ at: r.createdAt || r.updatedAt, kind: 'task', summary: '计划运行：' + clip(r.text || '（无文本）', 50) + '（' + label + '）',
      refs: { runId: String(r.id), ...(r.taskId ? { taskId: String(r.taskId) } : {}) }, basis: b, source: 'runs' }, 'runs');
  }

  // ── agent-tasks.json：后台任务结果 ─────────────────────────────────────────────────────────
  let agentTasks = opts.agentTasks;
  if (agentTasks === undefined) { try { agentTasks = loadAgentTasks(actor, env); } catch { agentTasks = null; errors.push('agent-tasks.json 不可读'); } }
  else agentTasks = filterOwner(agentTasks, actor);
  const AGENT_LABEL = { queued: '排队中', planning: '规划中', running: '执行中', pending_user_answer: '待你回答', succeeded: '完成', failed: '失败', cancelled: '已取消' };
  for (const t of (Array.isArray(agentTasks) ? agentTasks : [])) {
    if (!t || !t.taskId) continue;
    const status = String(t.status || '');
    const steps = Array.isArray(t.steps) ? t.steps : [];
    const b = ['类型：' + (t.kind || 'generic'), '步骤：' + steps.length + ' 步'];
    const resultText = typeof t.result === 'string' ? t.result : (t.result && (t.result.text || t.result.summary || t.result.title)) || '';
    if (resultText) b.push('结果：' + clip(resultText, 100));
    if (t.error) b.push('错误：' + clip(t.error, 90));
    push({ at: t.finishedAt || t.updatedAt || t.createdAt, kind: 'task', summary: '后台任务' + (AGENT_LABEL[status] || status || '') + '：' + clip(t.name || t.taskId, 50),
      refs: { agentTaskId: String(t.taskId) }, basis: b, source: 'agent-tasks.json' }, 'agent-tasks.json');
  }

  // ── run-ledger：有实际步骤/失败/费用的运行 ─────────────────────────────────────────────────
  let ledgerRuns = opts.runLedger;
  if (ledgerRuns === undefined) {
    try { ledgerRuns = createRunLedger({ env }).list({ actor, limit: 200, withSteps: true }); } catch { ledgerRuns = null; errors.push('run-ledger 不可读'); }
  }
  else ledgerRuns = filterOwner(ledgerRuns, actor);
  for (const r of (Array.isArray(ledgerRuns) ? ledgerRuns : [])) {
    if (!r || !r.runId) continue;
    const steps = Array.isArray(r.steps) ? r.steps : [];
    const fail = Number(r.fail ?? steps.filter((s) => s && !s.ok).length) || 0;
    const cost = Number(r.costYuan) || 0;
    const notable = fail > 0 || cost > 0 || steps.some((s) => s && s.name !== 'quality');
    if (!notable) continue; // 纯 quality:true 通过轮次不逐条列
    const b = steps.slice(0, 6).map((s) => clip((s.name || '?') + ':' + (s.ok ? 'ok' : 'fail') + (s.code ? '(' + s.code + ')' : '') + (s.ms ? ' ' + s.ms + 'ms' : ''), 90));
    if (steps.length > 6) b.push('…另有 ' + (steps.length - 6) + ' 步（见运行账）');
    const failed = steps.filter((s) => s && !s.ok);
    push({ at: r.updatedAt || r.startedAt, kind: 'task',
      summary: '运行(' + (r.surface || 'chat') + ')：' + steps.length + ' 步' + (fail ? ' · 失败 ' + fail : '') + (cost ? ' · ¥' + cost : ''),
      refs: { runId: String(r.runId), ...(r.parentId ? { parentId: String(r.parentId) } : {}) },
      basis: [...b, ...(failed.some((s) => s.code) ? ['失败码：' + [...new Set(failed.map((s) => s.code).filter(Boolean))].slice(0, 4).join(', ')] : [])],
      source: 'run-ledger.json' }, 'run-ledger.json');
  }

  // ── event：日程创建 ────────────────────────────────────────────────────────────────────────
  let scheduleEvents = opts.scheduleEvents;
  if (scheduleEvents === undefined) { try { scheduleEvents = listScheduleEvents(actor, { limit: 200 }); } catch { scheduleEvents = null; errors.push('日程表不可读'); } }
  else scheduleEvents = filterOwner(scheduleEvents, actor);
  for (const e of (Array.isArray(scheduleEvents) ? scheduleEvents : [])) {
    if (!e || !e.id) continue;
    const b = [];
    if (e.start) b.push('开始：' + e.start);
    if (e.end) b.push('结束：' + e.end);
    if (e.location) b.push('地点：' + clip(e.location, 40));
    if (Array.isArray(e.reminders) && e.reminders.length) b.push('提醒：提前 ' + e.reminders.join('/') + ' 分钟');
    if (e.repeat) b.push('重复：' + clip(e.repeat, 40));
    push({ at: e.createdAt || e.start, kind: 'event', summary: '建了日程：' + clip(e.title || '未命名日程', 60), refs: { eventId: String(e.id) }, basis: b, source: 'tomorrow_schedule_events' }, 'tomorrow_schedule_events');
  }

  // ── artifact：产物生成 ─────────────────────────────────────────────────────────────────────
  let artifacts = opts.workArtifacts;
  if (artifacts === undefined) {
    try { const r = listWorkArtifacts(actor, { limit: 200, env }); artifacts = r && r.ok ? r.items : null; if (!artifacts) errors.push('产物登记表不可读'); } catch { artifacts = null; errors.push('产物登记表不可读'); }
  }
  else artifacts = filterOwner(artifacts, actor);
  for (const a of (Array.isArray(artifacts) ? artifacts : [])) {
    if (!a || !a.hash) continue;
    const b = ['模板：' + (a.template || '未知')];
    b.push('来源：' + (Number(a.sourcesCount) || 0) + ' 条');
    if (Array.isArray(a.gaps)) b.push('缺口：' + a.gaps.length + ' 项');
    if (a.docId) b.push('文档：' + a.docId + (a.docVersion ? ' v' + a.docVersion : ''));
    if (Array.isArray(a.sections)) b.push('章节：' + a.sections.length + ' 节 · 来源引用 ' + a.sections.reduce((n, s) => n + (Array.isArray(s.sourceRefs) ? s.sourceRefs.length : 0), 0) + ' 条');
    push({ at: a.createdAt, kind: 'artifact', summary: '生成' + (a.kind === 'visual' ? '可视化页面' : '文档') + '：' + clip(a.title || a.hash, 50),
      refs: { artifactId: String(a.hash), ...(a.taskId ? { taskId: String(a.taskId) } : {}), ...(a.projectId ? { projectId: String(a.projectId) } : {}), ...(a.docId ? { docId: String(a.docId) } : {}) },
      basis: b, source: 'work-artifacts.json' }, 'work-artifacts.json');
  }

  // ── verifier：检查员抽查 ───────────────────────────────────────────────────────────────────
  let verifierRows = opts.verifierRows;
  if (verifierRows === undefined) { try { verifierRows = readVerifierLog({ actor, filePath: env.TOMORROW_VERIFIER_PATH || undefined }); } catch { verifierRows = null; errors.push('verifier-log.json 不可读'); } }
  else verifierRows = filterOwner(verifierRows, actor);
  for (const row of (Array.isArray(verifierRows) ? verifierRows : [])) {
    if (!row || !row.at) continue;
    const verdict = row.verdict && typeof row.verdict === 'object' ? row.verdict : null;
    const unsupported = verdict && Array.isArray(verdict.unsupported) ? verdict.unsupported : [];
    const supported = !!(verdict && verdict.supported === true);
    const b = [];
    if (row.error) b.push('错误：' + clip(row.error, 90));
    if (!verdict && !row.error) b.push('无结论（未返回可解析 verdict）');
    if (row.sources !== undefined) b.push('抽查来源：' + row.sources + ' 条');
    for (const u of unsupported.slice(0, 3)) b.push('无依据：' + clip(u, 90));
    if (verdict && verdict.note) b.push('说明：' + clip(verdict.note, 100));
    push({ at: row.at, kind: 'verifier', summary: '检查员抽查：' + (supported ? '报告有据' : (unsupported.length ? '报告有 ' + unsupported.length + ' 处无依据' : '报告未获支撑')),
      refs: { ...(row.taskId ? { agentTaskId: String(row.taskId) } : {}), ...(row.target ? { target: String(row.target) } : {}) }, basis: b, source: 'verifier-log.json' }, 'verifier-log.json');
  }

  // ── judgments.json：聊天管线真实判断留痕（route/claim/artifact，captureChatJudgmentEvent）+ 通用 recordJudgment ──
  let logEntries = opts.logEntries;
  if (logEntries === undefined) { const r = readJudgmentLog(actor, { env }); logEntries = r.ok ? r.items : (errors.push('judgments.json 不可读'), []); }
  else logEntries = filterOwner(logEntries, actor);
  for (const it of (Array.isArray(logEntries) ? logEntries : [])) {
    if (!it || !it.at) continue;
    push({ at: it.at, kind: it.kind, summary: it.summary, refs: it.refs || {}, basis: it.basis || [], source: it.source || 'judgments.json' }, 'judgments.json');
  }

  out.sort((a, b) => (Date.parse(b.at) - Date.parse(a.at)) || a.kind.localeCompare(b.kind) || a.summary.localeCompare(b.summary));
  const counts = {}; for (const k of JUDGMENT_KINDS) counts[k] = 0;
  for (const it of out) counts[it.kind] += 1;
  const filtered = kind ? out.filter((it) => it.kind === kind) : out;
  const items = filtered.slice(0, limit);
  const limitations = [...JUDGMENT_LIMITATIONS];
  for (const e of errors) limitations.push('本次读取失败：' + e + '（对应来源可能缺条目）');
  return { ok: true, body: { object: 'judgments', kind: kind || null, limit, total: filtered.length, count: items.length, counts, items, limitations, generatedAt: new Date(now).toISOString() } };
}

export default { collectJudgments, JUDGMENT_LIMITATIONS, JUDGMENT_KINDS };
