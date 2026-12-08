// 任务执行者·任务存储（cc 2026-12-08，AGENT-ROLES §9；对齐 Today `Agent` / `AgentList` / `SendMessageToAgent` / `StopAgent`）【L3】
// JSON 域 agent-tasks.json（env TOMORROW_AGENT_TASKS_PATH || STORE_DATA_DIR/agent-tasks.json），版本 1；每行带 actor（注销清除按 actor 剥离）。
// 只存「主控派出去的后台任务」：自包含说明（brief）、追加输入、过程步骤、结果（摘要 + 报告 + 来源）、失败原因。
// 不是用户的待办清单（那是 tasks 域），两者不混。
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';

export const AGENT_TASK_KINDS = Object.freeze(['generic', 'research']);
export const AGENT_TASK_STATUSES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export const ACTIVE_STATUSES = Object.freeze(['queued', 'running']);
export const MAX_TASKS_PER_ACTOR = 50;
export const MAX_ACTIVE_PER_ACTOR = 3;
const MAX_STEPS = 40;
const MAX_INPUTS = 10;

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
  };
}

export function createAgentTaskStore({ filePath = agentTasksPath(), now = () => new Date().toISOString(), id = () => 'at-' + randomBytes(6).toString('hex') } = {}) {
  const write = (fn) => {
    try {
      return withFileLock(filePath, () => {
        const cur = readState(filePath);
        if (!cur.ok) return cur;
        const out = fn(cur.state);
        if (!out || out.ok === false || out.none) return out;
        const saved = persistStateAtomic(filePath, cur.state);
        return saved.ok ? out : fail('agent_tasks.storage_error', '后台任务写入失败');
      }, { waitMs: 2000 });
    } catch (e) { return fail(e && e.code === 'EEXIST' ? 'agent_tasks.busy' : 'agent_tasks.storage_error', '后台任务存储暂时不可用'); }
  };
  const own = (state, actor, taskId) => state.tasks.find((t) => t.actor === actor && t.taskId === taskId) || null;

  return {
    create({ actor, name, kind = 'generic', brief, conversationId = 'main' } = {}) {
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
        const task = { taskId: id(), actor, name: n, kind, brief: b, conversationId: clip(conversationId || 'main', 100),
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
      const cur = readState(filePath);
      if (!cur.ok) return cur;
      const t = own(cur.state, actor, taskId);
      return t ? { ok: true, task: publicTask(t) } : fail('agent_tasks.not_found', '没有这个后台任务');
    },
    // 最近的在前
    list({ actor, status = null, limit = 20 } = {}) {
      const cur = readState(filePath);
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
        if (t.inputs.length >= MAX_INPUTS) return fail('agent_tasks.too_many_inputs', '补充次数已达上限');
        t.inputs.push({ at: now(), text: msg, consumed: false });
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
    // 状态推进：queued→running|cancelled|failed，running→succeeded|failed|cancelled；结束态不可再改（停止与完成并发时先到先得）
    transition({ actor, taskId, to, patch = {} } = {}) {
      const allowed = { queued: ['running', 'cancelled', 'failed'], running: ['succeeded', 'failed', 'cancelled'] };
      return write((state) => {
        const t = own(state, actor, taskId);
        if (!t) return fail('agent_tasks.not_found', '没有这个后台任务');
        if (!(allowed[t.status] || []).includes(to)) return fail('agent_tasks.bad_transition', '任务已是「' + t.status + '」');
        const at = now();
        t.status = to; t.updatedAt = at;
        if (to === 'running') t.startedAt = at;
        else t.finishedAt = at;
        if (patch.result) t.result = { summary: clip(patch.result.summary, 400), report: clip(patch.result.report, 8000), sources: (patch.result.sources || []).slice(0, 12).map((s) => ({ title: clip(s.title, 200), url: clip(s.url, 500) })) };
        if (patch.error) t.error = { code: clip(patch.error.code, 60), message: clip(patch.error.message, 300) };
        if (patch.usage) t.usage = { calls: Number(patch.usage.calls) || 0, tokens: Number(patch.usage.tokens) || 0 };
        return { ok: true, task: publicTask(t) };
      });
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
    // 断点兜底：在跑/排队却很久没动静（超过 staleMs，默认 25 分钟 > 作业超时 10 分钟）的任务 = 进程重启或崩溃丢了，
    // 标失败「中断」，不自动重跑（避免重复花钱/重复结论）。按时间判而不是按进程判：多进程共用数据目录时不误杀别的进程在跑的任务。
    failStale({ actor = null, staleMs = 25 * 60 * 1000, nowMs = Date.now(), reason = '任务中途中断了（服务重启），可以让我重新派一次' } = {}) {
      let n = 0;
      const r = write((state) => {
        const at = now();
        for (const t of state.tasks) {
          if ((actor && t.actor !== actor) || !ACTIVE_STATUSES.includes(t.status)) continue;
          if (nowMs - Date.parse(t.updatedAt) < staleMs) continue;
          t.status = 'failed'; t.finishedAt = at; t.updatedAt = at; t.error = { code: 'interrupted', message: reason }; n++;
        }
        return n ? { ok: true } : { ok: true, none: true };
      });
      return r.ok ? { ok: true, failed: n } : r;
    },
  };
}
