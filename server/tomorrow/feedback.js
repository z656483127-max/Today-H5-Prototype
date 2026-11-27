// 批次B：显式反馈 + 任务呈现状态（OWN 规则版，非 Today user_state 算法——材料中无真实 user_state 算法）。
// 持久化：独立 JSON 反馈域（不依赖 server/store/*），路径由环境决定，测试可隔离。
// 依赖方向：feedback.js → preferences.js（仅取冻结常量与纯判定），preferences.js 不反向依赖。

// ============ 冻结契约（批次B） ============
// FeedbackRecord:
//   { feedbackId: string, taskId: string|null, theme: string|null, kind, actor: string, createdAt: ISO8601 }
//   kind ∈ FEEDBACK_KINDS = ['not_interested', 'dismiss']；taskId 与 theme 至少一个非空。
//   actor 由服务端 context 提供，body 不得授予。
// TaskStateRecord:
//   { taskId: string, actor: string, state: 'pending'|'deferred'|'muted', deferredUntil: epoch-ms|null, updatedAt: ISO8601 }
//   deferred：有期限，默认 DEFER_TTL_MS(24h) 后自动恢复 pending；
//   muted：持久直到手动恢复（restoreTaskState），期间 feed 不出现该任务。
// 错误格式：{ object:'error', code, message }；code ∈ invalid_input | conflict | not_found | forbidden。
// 作用域命中规则（冻结）：
//   查询按「提供的字段」合取过滤；record 中为 null 的字段只命中未提供该字段的查询
//   （即：绑定 taskId 的反馈不泄漏到 theme 查询，反之亦然；taskId+theme 都填的 record 需两字段都相等才命中）。
// 撤回 = 删除该 feedbackId 一行，其他任务/主题的反馈不受影响。
// 持久化文件：process.env.TOMORROW_STATE_PATH || <STORE_DATA_DIR>/tomorrow-state.json（version:1）。
// ==========================================

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DEFER_TTL_MS, TASK_STATES, effectiveTaskState } from './preferences.js';

export const FEEDBACK_KINDS = ['not_interested', 'dismiss'];
export const DEFAULT_STATE_FILENAME = 'tomorrow-state.json';

export function resolveStatePath(env = process.env) {
  if (env.TOMORROW_STATE_PATH) return env.TOMORROW_STATE_PATH;
  const dataDir = env.STORE_DATA_DIR || path.join(process.cwd(), 'data');
  return path.join(dataDir, DEFAULT_STATE_FILENAME);
}

const err = (code, message) => ({ object: 'error', code, message });

function emptyState() {
  return { version: 1, feedbacks: [], taskStates: [] };
}

function load(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw || raw.version !== 1) return emptyState();
    return {
      version: 1,
      feedbacks: Array.isArray(raw.feedbacks) ? raw.feedbacks : [],
      taskStates: Array.isArray(raw.taskStates) ? raw.taskStates : [],
    };
  } catch {
    return emptyState();
  }
}

function persist(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
}

export function createFeedbackStore({ filePath = resolveStatePath(), now = Date.now } = {}) {
  const ts = (x) => (typeof x === 'function' ? x() : x);
  let cache = null;
  const read = () => {
    if (!cache) cache = load(filePath);
    return cache;
  };
  const save = (mutate) => {
    const s = read();
    mutate(s);
    persist(filePath, s);
    return s;
  };

  const listFeedback = ({ actor, taskId, theme } = {}) =>
    read().feedbacks.filter((f) => {
      if (actor !== undefined && actor !== null && f.actor !== actor) return false;
      if (taskId !== undefined && taskId !== null) {
        if (f.taskId === null || f.taskId !== taskId) return false;
      }
      if (theme !== undefined && theme !== null) {
        if (f.theme === null || f.theme !== theme) return false;
      }
      return true;
    });

  // 任务呈现状态：deferred（默认 24h 自动恢复）/ muted（持久直到手动恢复）/ pending。
  const setTaskState = ({ taskId, actor, state, ttlMs }) => {
    if (!taskId || !actor) return { ok: false, ...err('invalid_input', 'taskId/actor required') };
    if (!TASK_STATES.includes(state)) return { ok: false, ...err('invalid_input', 'state invalid') };
    if (state === 'deferred' && ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs < 0)) {
      return { ok: false, ...err('invalid_input', 'ttlMs invalid') };
    }
    const nowMs = ts(now);
    const rec = {
      taskId: String(taskId),
      actor,
      state,
      deferredUntil: state === 'deferred' ? nowMs + (ttlMs ?? DEFER_TTL_MS) : null,
      updatedAt: new Date(nowMs).toISOString(),
    };
    save((s) => {
      const i = s.taskStates.findIndex((x) => x.taskId === rec.taskId && x.actor === rec.actor);
      if (i >= 0) s.taskStates[i] = rec;
      else s.taskStates.push(rec);
    });
    return { ok: true, state: rec };
  };

  const restoreTaskState = ({ taskId, actor }) => setTaskState({ taskId, actor, state: 'pending' });

  return {
    filePath,

    // 显式反馈：只作用于对应 taskId 或 theme，可撤回。
    recordFeedback({ feedbackId, taskId = null, theme = null, kind, actor }) {
      if (!actor) return { ok: false, ...err('invalid_input', 'actor required') };
      if (!kind || !FEEDBACK_KINDS.includes(kind)) return { ok: false, ...err('invalid_input', 'kind invalid') };
      const tid = taskId ? String(taskId) : null;
      const th = theme ? String(theme) : null;
      if (!tid && !th) return { ok: false, ...err('invalid_input', 'taskId or theme required') };
      const id = feedbackId || 'fb-' + randomUUID().slice(0, 12);
      const s = read();
      if (s.feedbacks.some((f) => f.feedbackId === id)) return { ok: false, ...err('conflict', 'feedbackId exists') };
      const rec = { feedbackId: id, taskId: tid, theme: th, kind, actor, createdAt: new Date(ts(now)).toISOString() };
      s.feedbacks.push(rec);
      persist(filePath, s);
      return { ok: true, feedback: rec, created: true };
    },

    // 撤回 = 删除该 feedback 记录，不影响其他任务/主题的反馈。
    revokeFeedback({ feedbackId, actor }) {
      if (!feedbackId || !actor) return { ok: false, ...err('invalid_input', 'feedbackId/actor required') };
      const s = read();
      const i = s.feedbacks.findIndex((f) => f.feedbackId === feedbackId);
      if (i < 0) return { ok: false, ...err('not_found', 'feedback not found') };
      if (s.feedbacks[i].actor !== actor) return { ok: false, ...err('forbidden', 'not feedback owner') };
      const [rec] = s.feedbacks.splice(i, 1);
      persist(filePath, s);
      return { ok: true, removed: true, feedback: rec };
    },

    listFeedback,

    feedbackKindsFor(query = {}) {
      return listFeedback(query).map((f) => f.kind);
    },

    // 任务呈现状态：deferred（默认 24h 自动恢复）/ muted（持久直到手动恢复）/ pending。
    setTaskState,

    restoreTaskState,

    // 读取时惰性归一：deferred 到期 → 落库恢复 pending 后返回。
    getTaskState({ taskId, actor }) {
      const s = read();
      const i = s.taskStates.findIndex((x) => x.taskId === taskId && x.actor === actor);
      if (i < 0) return null;
      const rec = s.taskStates[i];
      const eff = effectiveTaskState(rec, ts(now));
      if (eff === rec.state) return rec;
      const norm = { ...rec, state: eff, deferredUntil: null, updatedAt: new Date(ts(now)).toISOString() };
      s.taskStates[i] = norm;
      persist(filePath, s);
      return norm;
    },

    listTaskStates({ actor } = {}) {
      const nowMs = ts(now);
      return read()
        .taskStates
        .filter((r) => actor === undefined || actor === null || r.actor === actor)
        .map((rec) => {
          const eff = effectiveTaskState(rec, nowMs);
          return eff === rec.state ? rec : { ...rec, state: eff, deferredUntil: null, updatedAt: new Date(nowMs).toISOString() };
        });
    },
  };
}

let defaultStore = null;
export function defaultFeedbackStore() {
  if (!defaultStore) defaultStore = createFeedbackStore();
  return defaultStore;
}
