// 任务执行者·任务存储（cc 2026-12-08，AGENT-ROLES §9；对齐 Today `Agent` / `AgentList` / `SendMessageToAgent` / `StopAgent`）【L3】
// JSON 域 agent-tasks.json（env TOMORROW_AGENT_TASKS_PATH || STORE_DATA_DIR/agent-tasks.json），版本 1；每行带 actor（注销清除按 actor 剥离）。
// 只存「主控派出去的后台任务」：自包含说明（brief）、追加输入、过程步骤、结果（摘要 + 报告 + 来源）、失败原因。
// 不是用户的待办清单（那是 tasks 域），两者不混。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';
import { openTomorrowDb } from '../storage/tomorrowDb.js';
import { createSqliteCollection } from '../storage/collection.js';
import { noteRead, noteWrite, noteMismatch } from '../storage/parity.js';

// E0 第 4 批（2026-12-11）：TOMORROW_STORE_AGENT_TASKS = json（默认，旧行为逐字不变）| dual（双写，读 JSON 并与 SQLite 对账）| sqlite
export function agentTaskStoreMode(env = process.env) {
  const v = String(env.TOMORROW_STORE_AGENT_TASKS || '').trim();
  return v === 'dual' || v === 'sqlite' ? v : 'json';
}
function agentTasksDbPath(filePath, env = process.env) {
  return env.TOMORROW_SQLITE_PATH || path.join(path.dirname(filePath), 'tomorrow.sqlite');
}
function agentTasksCollection(filePath, dbPath) {
  return createSqliteCollection({ db: openTomorrowDb(dbPath || agentTasksDbPath(filePath)), table: 'tm_agent_tasks', keyOf: (t) => t.taskId, actorOf: (t) => t.actor });
}
/** 一次性导入 agent-tasks.json → SQLite（以 JSON 为准整份对齐，可重跑）；返回条数核对 */
export function importAgentTasksToSqlite({ filePath = agentTasksPath(), dbPath = null } = {}) {
  const cur = readState(filePath);
  if (!cur.ok) return cur;
  const col = agentTasksCollection(filePath, dbPath);
  col.replaceAll(cur.state.tasks);
  const n = col.read().length;
  return { ok: n === cur.state.tasks.length, tasks: cur.state.tasks.length, sqlite: n };
}
/** 账号清除：删库里这个人的后台任务（库不存在 = 没东西可删） */
export function purgeAgentTasksSqlite(actor, { filePath = agentTasksPath(), dbPath = null } = {}) {
  const file = dbPath || agentTasksDbPath(filePath);
  if (!fs.existsSync(file)) return { ok: true, removed: 0 };
  try { const r = openTomorrowDb(file).prepare('DELETE FROM tm_agent_tasks WHERE actor = ?').run(actor); return { ok: true, removed: Number(r.changes) || 0 }; }
  catch (e) { return fail('agent_tasks.storage_error', String(e && e.message)); }
}

export const AGENT_TASK_KINDS = Object.freeze(['generic', 'research']);
// 状态（cc 12-09 对齐 Today 任务八态里的 planning / pending_user_answer）：
//   queued 排队 → planning 想怎么做（第一步）→ running 在做 ⇄ pending_user_answer 停下来等他回答 → succeeded / failed / cancelled
export const AGENT_TASK_STATUSES = Object.freeze(['queued', 'planning', 'running', 'pending_user_answer', 'succeeded', 'failed', 'cancelled']);
export const RUNNING_STATUSES = Object.freeze(['queued', 'planning', 'running']); // 在执行（占车道；断点降级按 25 分钟判）
export const WAITING_STATUSES = Object.freeze(['pending_user_answer']); // 停着等他（不占车道；3 天没回答才收）
export const ACTIVE_STATUSES = Object.freeze([...RUNNING_STATUSES, ...WAITING_STATUSES]); // 没结束（可补充/可停/计入同时在办上限）
export const MAX_TASKS_PER_ACTOR = 50;
export const MAX_ACTIVE_PER_ACTOR = 3;
const MAX_STEPS = 40;
const MAX_INPUTS = 10;
const MAX_CHECKPOINT_CHARS = 120000; // 停下来等回答时存的执行现场（对话消息）上限；超了就把较早的工具结果截短

export function agentTasksPath(env = process.env) {
  if (env.TOMORROW_AGENT_TASKS_PATH) return env.TOMORROW_AGENT_TASKS_PATH;
  return path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'agent-tasks.json');
}

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const emptyState = () => ({ version: 1, tasks: [] });

function readState(filePath) {
  if (!fs.existsSync(filePath)) return { ok: true, state: emptyState() };
  try {
    const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!state || state.version !== 1 || !Array.isArray(state.tasks)) return fail('agent_tasks.storage_error', '后台任务存储已损坏');
    return { ok: true, state };
  } catch { return fail('agent_tasks.storage_error', '后台任务存储不可读'); }
}

// 对外视图（不带 actor / 内部标记）
export function publicTask(t) {
  if (!t) return null;
  return {
    taskId: t.taskId, name: t.name, kind: t.kind, status: t.status, brief: t.brief, conversationId: t.conversationId,
    createdAt: t.createdAt, updatedAt: t.updatedAt, startedAt: t.startedAt || null, finishedAt: t.finishedAt || null,
    inputs: (t.inputs || []).map((x) => ({ at: x.at, text: x.text })), steps: (t.steps || []).slice(-MAX_STEPS),
    result: t.result || null, error: t.error || null, delivered: !!t.delivered, usage: t.usage || { calls: 0, tokens: 0 },
    question: t.question || null, // 在等他回答的问题（pending_user_answer 时有；回答后留着最后一次）
    // P1-D 只增字段：与用户任务/项目的显式关联（只有写入过才出现；旧条目形状不变）。
    ...(t.userTaskId ? { userTaskId: t.userTaskId } : {}),
    ...(t.linkedTaskId ? { linkedTaskId: t.linkedTaskId } : {}),
    ...(t.workTaskId ? { workTaskId: t.workTaskId } : {}),
    ...(t.projectId ? { projectId: t.projectId } : {}),
    ...(t.workLinkBasis ? { workLinkBasis: t.workLinkBasis } : {}),
  };
}

// 执行现场瘦身：工具结果从早到晚截短，直到总长在上限内（系统提示与最近几条不动）
export function trimCheckpoint(messages, max = MAX_CHECKPOINT_CHARS) {
  const msgs = (Array.isArray(messages) ? messages : []).map((m) => ({ ...m }));
  let size = JSON.stringify(msgs).length;
  for (let i = 1; i < msgs.length - 4 && size > max; i++) {
    if (msgs[i].role !== 'tool' || String(msgs[i].content || '').length <= 400) continue;
    const before = String(msgs[i].content).length;
    msgs[i].content = String(msgs[i].content).slice(0, 400) + '…（较早的内容已截短）';
    size -= before - String(msgs[i].content).length;
  }
  return size > max ? null : msgs;
}

export function createAgentTaskStore({ filePath = agentTasksPath(), now = () => new Date().toISOString(), id = () => 'at-' + randomBytes(6).toString('hex'), mode = agentTaskStoreMode(), dbPath = null } = {}) {
  const shouldSave = (out) => !(!out || out.ok === false || out.none);
  const writeJson = (fn) => {
    try {
      return withFileLock(filePath, () => {
        const cur = readState(filePath);
        if (!cur.ok) return cur;
        const out = fn(cur.state);
        if (!shouldSave(out)) return out;
        const saved = persistStateAtomic(filePath, cur.state);
        return saved.ok ? out : fail('agent_tasks.storage_error', '后台任务写入失败');
      }, { waitMs: 2000 });
    } catch (e) { return fail(e && e.code === 'EEXIST' ? 'agent_tasks.busy' : 'agent_tasks.storage_error', '后台任务存储暂时不可用'); }
  };
  let col = null;
  if (mode !== 'json') { try { col = agentTasksCollection(filePath, dbPath); } catch { col = null; } }
  const sqlMode = mode === 'sqlite' && col;
  const writeSql = (fn) => {
    try {
      return col.update((holder) => {
        const state = { version: 1, tasks: holder.items };
        const out = fn(state);
        holder.items = state.tasks; // 改写函数可能整体替换数组（裁旧任务）
        return out;
      }, { shouldSave });
    } catch { return fail('agent_tasks.storage_error', '后台任务存储暂时不可用'); }
  };
  const write = sqlMode ? writeSql : (fn) => {
    const out = writeJson(fn);
    if (col && mode === 'dual' && shouldSave(out)) {
      // 双写：JSON 是真相，写成功后把 SQLite 对齐到同一份（只写变了的行）
      try { const cur = readState(filePath); if (cur.ok) { col.replaceAll(cur.state.tasks); noteWrite('agent_tasks'); } } catch (e) { noteMismatch('agent_tasks', 'write', 'sqlite 抛错：' + (e && e.message)); }
    }
    return out;
  };
  const read = () => {
    if (sqlMode) { try { return { ok: true, state: { version: 1, tasks: col.read() } }; } catch { return fail('agent_tasks.storage_error', '后台任务存储不可读'); } }
    const cur = readState(filePath);
    if (cur.ok && col && mode === 'dual') {
      try { noteRead('agent_tasks'); if (JSON.stringify(col.read()) !== JSON.stringify(cur.state.tasks)) noteMismatch('agent_tasks', 'read', filePath.slice(-40)); }
      catch (e) { noteMismatch('agent_tasks', 'read', 'sqlite 抛错：' + (e && e.message)); }
    }
    return cur;
  };
  const own = (state, actor, taskId) => state.tasks.find((t) => t.actor === actor && t.taskId === taskId) || null;

  return {
    create({ actor, name, kind = 'generic', brief, conversationId = 'main', originTurnId = null,
      userTaskId = null, linkedTaskId = null, workTaskId = null, projectId = null, workLinkBasis = null } = {}) {
      if (!validActor(actor)) return fail('agent_tasks.invalid_input', '需要有效账号');
      const b = String(brief || '').trim();
      const n = String(name || '').trim();
      if (!n || n.length > 40) return fail('agent_tasks.invalid_input', '任务名 1–40 字');
      if (b.length < 4 || b.length > 4000) return fail('agent_tasks.invalid_input', '任务说明 4–4000 字');
      if (!AGENT_TASK_KINDS.includes(kind)) return fail('agent_tasks.invalid_input', 'kind 只能是 generic / research');
      return write((state) => {
        const mine = state.tasks.filter((t) => t.actor === actor);
        if (mine.filter((t) => ACTIVE_STATUSES.includes(t.status)).length >= MAX_ACTIVE_PER_ACTOR) {
          return fail('agent_tasks.too_many_active', '同时在跑的后台任务最多 ' + MAX_ACTIVE_PER_ACTOR + ' 个，等它们跑完或停掉一个再派');
        }
        const at = now();
        // P1-D：显式工作关联（只增字段；只接受非空字符串，裁剪到安全长度；未提供不写）。
        const link = {};
        for (const [k, v] of [['userTaskId', userTaskId], ['linkedTaskId', linkedTaskId], ['workTaskId', workTaskId], ['projectId', projectId]]) {
          if (typeof v === 'string' && v.trim()) link[k] = v.trim().slice(0, 100);
        }
        if (Object.keys(link).length && typeof workLinkBasis === 'string' && workLinkBasis.trim()) link.workLinkBasis = workLinkBasis.trim().slice(0, 40);
        const task = { taskId: id(), actor, name: n, kind, brief: b, conversationId: clip(conversationId || 'main', 100), ...(originTurnId ? { originTurnId: clip(originTurnId, 80) } : {}),
          ...link,
          status: 'queued', createdAt: at, updatedAt: at, inputs: [], steps: [], result: null, error: null, delivered: false, usage: { calls: 0, tokens: 0 } };
        state.tasks.push(task);
        // 每人最多保留 50 条：超出时丢最早的已结束任务（在跑的不丢）
        const overflow = mine.length + 1 - MAX_TASKS_PER_ACTOR;
        if (overflow > 0) {
          const drop = new Set(mine.filter((t) => !ACTIVE_STATUSES.includes(t.status)).slice(0, overflow).map((t) => t.taskId));
          state.tasks = state.tasks.filter((t) => !(t.actor === actor && drop.has(t.taskId)));
        }
        return { ok: true, task: publicTask(task) };
      });
    },
    get({ actor, taskId } = {}) {
      const cur = read();
      if (!cur.ok) return cur;
      const t = own(cur.state, actor, taskId);
      return t ? { ok: true, task: publicTask(t) } : fail('agent_tasks.not_found', '没有这个后台任务');
    },
    // 最近的在前
    list({ actor, status = null, limit = 20 } = {}) {
      const cur = read();
      if (!cur.ok) return cur;
      const items = cur.state.tasks.filter((t) => t.actor === actor && (!status || t.status === status)).slice(-Math.max(1, Math.min(50, limit))).reverse();
      return { ok: true, items: items.map(publicTask) };
    },
    // 运行中补充：只给 queued/running 的任务追加（执行者在下一步读到）；已结束的任务不改
    appendInput({ actor, taskId, text } = {}) {
      const msg = String(text || '').trim();
      if (msg.length < 1 || msg.length > 2000) return fail('agent_tasks.invalid_input', '补充内容 1–2000 字');
      return write((state) => {
        const t = own(state, actor, taskId);
        if (!t) return fail('agent_tasks.not_found', '没有这个后台任务');
        if (!ACTIVE_STATUSES.includes(t.status)) return fail('agent_tasks.finished', '这个任务已经结束了');
        // 只数还没读走的（读走的留作记录）：前面补充多了也不至于回答不了（交叉验证抓到）；总记录留最近 30 条
        if (t.inputs.filter((x) => !x.consumed).length >= MAX_INPUTS) return fail('agent_tasks.too_many_inputs', '补充次数已达上限');
        t.inputs.push({ at: now(), text: msg, consumed: false });
        if (t.inputs.length > 30) t.inputs = t.inputs.slice(-30);
        t.updatedAt = now();
        return { ok: true, task: publicTask(t) };
      });
    },
    // 执行者读走未读的补充（标记已读）
    takeInputs({ actor, taskId } = {}) {
      let taken = [];
      const r = write((state) => {
        const t = own(state, actor, taskId);
        if (!t) return fail('agent_tasks.not_found', '没有这个后台任务');
        taken = t.inputs.filter((x) => !x.consumed).map((x) => x.text);
        if (!taken.length) return { ok: true, none: true };
        t.inputs.forEach((x) => { x.consumed = true; });
        return { ok: true };
      });
      return r.ok ? { ok: true, inputs: taken } : r;
    },
    // 状态推进（结束态不可再改；停止与完成并发时先到先得）：
    //   queued→planning|running|cancelled|failed；planning→running|pending_user_answer|succeeded|failed|cancelled；
    //   running→succeeded|failed|cancelled|pending_user_answer；pending_user_answer→queued（他回答了，接着做）|cancelled|failed
    transition({ actor, taskId, to, patch = {} } = {}) {
      const allowed = { queued: ['planning', 'running', 'cancelled', 'failed'], planning: ['running', 'pending_user_answer', 'succeeded', 'failed', 'cancelled'],
        running: ['succeeded', 'failed', 'cancelled', 'pending_user_answer'], pending_user_answer: ['queued', 'cancelled', 'failed'] };
      return write((state) => {
        const t = own(state, actor, taskId);
        if (!t) return fail('agent_tasks.not_found', '没有这个后台任务');
        if (!(allowed[t.status] || []).includes(to)) return fail('agent_tasks.bad_transition', '任务已是「' + t.status + '」');
        const at = now();
        t.status = to; t.updatedAt = at;
        if (to === 'planning' || (to === 'running' && !t.startedAt)) t.startedAt = t.startedAt || at;
        if (['succeeded', 'failed', 'cancelled'].includes(to)) { t.finishedAt = at; delete t.checkpoint; }
        if (to === 'pending_user_answer') {
          const q = patch.question || {};
          t.question = { text: clip(q.text, 300), options: (Array.isArray(q.options) ? q.options : []).slice(0, 4).map((o) => clip(o, 60)).filter(Boolean), askedAt: at, n: ((t.question && t.question.n) || 0) + 1 };
          if (patch.checkpoint) t.checkpoint = patch.checkpoint;
        }
        if (patch.result) t.result = { summary: clip(patch.result.summary, 400), report: clip(patch.result.report, 8000), sources: (patch.result.sources || []).slice(0, 12).map((s) => ({ title: clip(s.title, 200), url: clip(s.url, 500) })) };
        if (patch.error) t.error = { code: clip(patch.error.code, 60), message: clip(patch.error.message, 300) };
        if (patch.usage) t.usage = { calls: Number(patch.usage.calls) || 0, tokens: Number(patch.usage.tokens) || 0 };
        return { ok: true, task: publicTask(t) };
      });
    },
    // 执行现场（内部，不对外）：停下来等回答时存的对话消息/已见网址/已问次数，接着做时读
    checkpoint({ actor, taskId } = {}) {
      const cur = read();
      if (!cur.ok) return cur;
      const t = own(cur.state, actor, taskId);
      if (!t) return fail('agent_tasks.not_found', '没有这个后台任务');
      return { ok: true, checkpoint: t.checkpoint || null, task: publicTask(t) };
    },
    addStep({ actor, taskId, kind, text } = {}) {
      return write((state) => {
        const t = own(state, actor, taskId);
        if (!t) return fail('agent_tasks.not_found', '没有这个后台任务');
        t.steps.push({ at: now(), kind: clip(kind, 20), text: clip(text, 300) });
        if (t.steps.length > MAX_STEPS) t.steps = t.steps.slice(-MAX_STEPS);
        t.updatedAt = now();
        return { ok: true };
      });
    },
    markDelivered({ actor, taskId } = {}) {
      return write((state) => {
        const t = own(state, actor, taskId);
        if (!t) return fail('agent_tasks.not_found', '没有这个后台任务');
        if (t.delivered) return { ok: true, none: true, already: true };
        t.delivered = true; t.updatedAt = now();
        return { ok: true };
      });
    },
    // 断点降级路径：在跑/排队却很久没动静（超过 staleMs，默认 25 分钟 > 作业超时 10 分钟）的任务 = 进程重启或崩溃丢了，
    // 标失败「中断」，不自动重跑（避免重复花钱/重复结论）。按时间判而不是按进程判：多进程共用数据目录时不误杀别的进程在跑的任务。
    // 停着等他回答的：3 天没回答就收（失败「没等到回答」），同样不自动重跑。
    failStale({ actor = null, staleMs = 25 * 60 * 1000, waitMs = 3 * 86400e3, nowMs = Date.now(), reason = '任务中途中断了（服务重启），可以让我重新派一次' } = {}) {
      let n = 0;
      const r = write((state) => {
        const at = now();
        for (const t of state.tasks) {
          if (actor && t.actor !== actor) continue;
          const waiting = WAITING_STATUSES.includes(t.status);
          if (!waiting && !RUNNING_STATUSES.includes(t.status)) continue;
          if (nowMs - Date.parse(t.updatedAt) < (waiting ? waitMs : staleMs)) continue;
          t.status = 'failed'; t.finishedAt = at; t.updatedAt = at; delete t.checkpoint;
          t.error = waiting ? { code: 'no_answer', message: '等你回答等了 3 天，先收了；要的话我重新派' } : { code: 'interrupted', message: reason }; n++;
        }
        return n ? { ok: true } : { ok: true, none: true };
      });
      return r.ok ? { ok: true, failed: n } : r;
    },
  };
}
