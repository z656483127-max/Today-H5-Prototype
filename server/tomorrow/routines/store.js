// 例程存储（L3 · owner 域 JSON 存储）：STORE_DATA_DIR/routines.json。
// 模式与 messageStore/conversationStore 一致：文件锁（withFileLock）+ 原子写（persistStateAtomic），
// 读路径 fail-closed（文件损坏 → storage_error，不猜测、不静默清空）。
// owner 隔离：每行带 ownerId，所有 list/get/update/remove/claim 都先按 ownerId 过滤。
// 定时推进（nextRunAt 计算）在本层完成：claimDue 在锁内二次校验到时状态再推进，
// 保证两个 tick 并发时同一例程只会被执行一次（at-most-once）。
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../fileLock.js';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { computeNextRunAt, validateSchedule } from './schedule.js';

export const ROUTINES_VERSION = 1;
export const MAX_ROUTINES_PER_OWNER = 50;
export const MAX_TITLE = 100;
export const MAX_ACTION_TEXT = 1000;
export const MAX_TARGET_ID = 150;

const ROUTINE_ID = /^routine-[A-Za-z0-9-]{1,64}$/;
const ACTION_TYPES = ['task', 'message'];
const fail = (code, message) => ({ ok: false, code, message });
const iso = (ms) => new Date(ms).toISOString();
const validActor = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
const validStamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const optionalText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;

export function routinesFilePath(env = process.env) {
  return env.TOMORROW_ROUTINES_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'routines.json');
}

// action 只支持两种：task（到点建一条任务）/ message（到点产生一条提醒消息）。
export function normalizeAction(action) {
  if (!action || typeof action !== 'object' || Array.isArray(action)) return fail('routines.invalid_input', 'action 必须是对象');
  const unknown = Object.keys(action).filter((key) => !['type', 'text'].includes(key));
  if (unknown.length) return fail('routines.invalid_input', 'action 包含不支持的字段：' + unknown.join(','));
  const type = action.type === undefined ? 'task' : action.type;
  if (!ACTION_TYPES.includes(type)) return fail('routines.invalid_input', 'action.type 只能是 task/message');
  if (action.text !== undefined) {
    if (typeof action.text !== 'string' || action.text.length > MAX_ACTION_TEXT) {
      return fail('routines.invalid_input', 'action.text 必须是 ≤' + MAX_ACTION_TEXT + ' 字符的字符串');
    }
    const text = action.text.trim();
    if (!text) return fail('routines.invalid_input', 'action.text 不能是空白');
    return { ok: true, action: { type, text } };
  }
  return { ok: true, action: { type } };
}

function normalizeStoredAction(action) {
  const checked = normalizeAction(action);
  return checked.ok ? checked.action : null;
}

function validLastRun(run) {
  if (run === null || run === undefined) return true;
  if (!run || typeof run !== 'object' || Array.isArray(run)) return false;
  if (!validStamp(run.at)) return false;
  if (!(run.ok === true || run.ok === false || run.ok === null)) return false;
  if (!ACTION_TYPES.includes(run.kind)) return false;
  if (run.pending !== undefined && run.pending !== true) return false;
  if (run.targetId !== undefined && !optionalText(run.targetId, MAX_TARGET_ID)) return false;
  if (run.error !== undefined && !optionalText(run.error, 500)) return false;
  return true;
}

function validRow(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
  if (typeof row.id !== 'string' || !ROUTINE_ID.test(row.id)) return false;
  if (!validActor(row.ownerId)) return false;
  if (typeof row.title !== 'string' || !row.title.trim() || row.title.length > MAX_TITLE) return false;
  if (!normalizeStoredAction(row.action)) return false;
  const schedule = validateSchedule(row.schedule);
  if (!schedule.ok) return false;
  if (row.enabled !== true && row.enabled !== false) return false;
  if (row.lastRunAt !== null && !validStamp(row.lastRunAt)) return false;
  if (row.nextRunAt !== null && !validStamp(row.nextRunAt)) return false;
  if (!validStamp(row.createdAt) || !validStamp(row.updatedAt)) return false;
  if (!validLastRun(row.lastRun)) return false;
  return true;
}

function readState(filePath) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, routines: [] };
    return fail('routines.storage_error', '例程存储不可读');
  }
  try {
    const state = JSON.parse(raw);
    if (state?.version !== ROUTINES_VERSION || !Array.isArray(state.routines)) throw new Error('invalid state');
    const ids = new Set();
    for (const row of state.routines) {
      if (!validRow(row) || ids.has(row.id)) throw new Error('invalid row');
      ids.add(row.id);
    }
    return { ok: true, routines: state.routines };
  } catch {
    return fail('routines.storage_error', '例程存储损坏或版本不可支持');
  }
}

function writeState(filePath, routines) {
  const persisted = persistStateAtomic(filePath, { version: ROUTINES_VERSION, routines });
  return persisted.ok ? { ok: true } : fail('routines.storage_error', '例程写入失败');
}

function sortByCreatedDesc(a, b) {
  return Date.parse(b.createdAt) - Date.parse(a.createdAt);
}

export function createRoutineStore({ filePath = routinesFilePath(), now = () => Date.now() } = {}) {
  const pathOf = () => filePath || routinesFilePath();
  const nowMs = () => {
    try {
      const value = now();
      return Number.isFinite(Number(value)) ? Number(value) : Date.now();
    } catch {
      return Date.now();
    }
  };
  const locked = (work) => {
    try {
      return withFileLock(pathOf(), work, { waitMs: 2000 });
    } catch (error) {
      return error.code === 'EEXIST'
        ? fail('routines.busy', '例程存储正忙，请重试')
        : fail('routines.storage_error', '例程存储不可用，请重试');
    }
  };

  return {
    list({ ownerId } = {}) {
      if (!validActor(ownerId)) return fail('routines.invalid_input', 'owner 不合法');
      const current = readState(pathOf());
      if (!current.ok) return current;
      return { ok: true, routines: current.routines.filter((row) => row.ownerId === ownerId).sort(sortByCreatedDesc) };
    },

    get({ ownerId, id } = {}) {
      if (!validActor(ownerId) || typeof id !== 'string' || !ROUTINE_ID.test(id)) {
        return fail('routines.invalid_input', '例程编号不合法');
      }
      const current = readState(pathOf());
      if (!current.ok) return current;
      return { ok: true, routine: current.routines.find((row) => row.ownerId === ownerId && row.id === id) || null };
    },

    listOwners() {
      const current = readState(pathOf());
      if (!current.ok) return current;
      return { ok: true, owners: [...new Set(current.routines.map((row) => row.ownerId))].sort() };
    },

    create({ ownerId, title, action, schedule, enabled = true, source = null } = {}) {
      if (!validActor(ownerId)) return fail('routines.invalid_input', 'owner 不合法');
      if (typeof title !== 'string' || !title.trim() || title.length > MAX_TITLE) {
        return fail('routines.invalid_input', 'title 必须是 ≤' + MAX_TITLE + ' 字符的非空字符串');
      }
      const checkedAction = normalizeAction(action === undefined ? { type: 'task' } : action);
      if (!checkedAction.ok) return checkedAction;
      const checkedSchedule = validateSchedule(schedule);
      if (!checkedSchedule.ok) return checkedSchedule;
      if (typeof enabled !== 'boolean') return fail('routines.invalid_input', 'enabled 必须是布尔值');
      return locked(() => {
        const current = readState(pathOf());
        if (!current.ok) return current;
        const routines = current.routines;
        if (routines.filter((row) => row.ownerId === ownerId).length >= MAX_ROUTINES_PER_OWNER) {
          return fail('routines.limit', '每个账号最多 ' + MAX_ROUTINES_PER_OWNER + ' 条例程');
        }
        const stamp = nowMs();
        const next = enabled ? computeNextRunAt(checkedSchedule.schedule, stamp) : null;
        if (enabled && next === null) {
          return fail('routine.invalid_schedule', '该一次性例程的时间已过，不能启用');
        }
        const routine = {
          id: 'routine-' + randomUUID(),
          ownerId,
          title: title.trim(),
          action: checkedAction.action,
          schedule: checkedSchedule.schedule,
          enabled,
          lastRunAt: null,
          nextRunAt: next === null ? null : iso(next),
          createdAt: iso(stamp),
          updatedAt: iso(stamp),
          lastRun: null,
          // P0-1 写侧来源（R7.1，additive）：只落调用方给出的真实来源上下文字符串；无来源不写字段（不编造）。
          ...(source && typeof source === 'object' && !Array.isArray(source) ? (() => {
            const out = {};
            for (const [key, max] of [['origin', 40], ['source', 100], ['sourceKind', 40], ['sourceBasis', 60],
              ['sourceConversationId', 100], ['sourceMessageId', 120], ['sourceTurnId', 100],
              ['conversationId', 100], ['messageId', 120], ['turnId', 100], ['taskId', 160], ['projectId', 160]]) {
              const v = source[key];
              if (typeof v === 'string' && v.trim()) out[key] = v.trim().slice(0, max);
            }
            return out;
          })() : {}),
        };
        const written = writeState(pathOf(), [...routines, routine]);
        return written.ok ? { ok: true, routine } : written;
      });
    },

    update({ ownerId, id, patch = {} } = {}) {
      if (!validActor(ownerId) || typeof id !== 'string' || !ROUTINE_ID.test(id)) {
        return fail('routines.invalid_input', '例程编号不合法');
      }
      return locked(() => {
        const current = readState(pathOf());
        if (!current.ok) return current;
        const routines = current.routines;
        const index = routines.findIndex((row) => row.ownerId === ownerId && row.id === id);
        if (index === -1) return fail('routines.not_found', '例程不存在或不属于当前账号');
        let routine = { ...routines[index] };
        if ('title' in patch) {
          if (typeof patch.title !== 'string' || !patch.title.trim() || patch.title.length > MAX_TITLE) {
            return fail('routines.invalid_input', 'title 必须是 ≤' + MAX_TITLE + ' 字符的非空字符串');
          }
          routine.title = patch.title.trim();
        }
        if ('action' in patch) {
          const checkedAction = normalizeAction(patch.action);
          if (!checkedAction.ok) return checkedAction;
          routine.action = checkedAction.action;
        }
        if ('schedule' in patch) {
          const checkedSchedule = validateSchedule(patch.schedule);
          if (!checkedSchedule.ok) return checkedSchedule;
          routine.schedule = checkedSchedule.schedule;
        }
        if ('enabled' in patch) {
          if (typeof patch.enabled !== 'boolean') return fail('routines.invalid_input', 'enabled 必须是布尔值');
          routine.enabled = patch.enabled;
        }
        const stamp = nowMs();
        if ('schedule' in patch || 'enabled' in patch) {
          if (routine.enabled) {
            const next = computeNextRunAt(routine.schedule, stamp);
            if (next === null) return fail('routine.invalid_schedule', '该一次性例程的时间已过，不能启用');
            routine.nextRunAt = iso(next);
          } else {
            routine.nextRunAt = null;
          }
        }
        routine.updatedAt = iso(stamp);
        const nextRows = routines.slice();
        nextRows[index] = routine;
        const written = writeState(pathOf(), nextRows);
        return written.ok ? { ok: true, routine } : written;
      });
    },

    remove({ ownerId, id } = {}) {
      if (!validActor(ownerId) || typeof id !== 'string' || !ROUTINE_ID.test(id)) {
        return fail('routines.invalid_input', '例程编号不合法');
      }
      return locked(() => {
        const current = readState(pathOf());
        if (!current.ok) return current;
        const routines = current.routines;
        const index = routines.findIndex((row) => row.ownerId === ownerId && row.id === id);
        if (index === -1) return fail('routines.not_found', '例程不存在或不属于当前账号');
        const removed = routines[index];
        const written = writeState(pathOf(), routines.filter((_, at) => at !== index));
        return written.ok ? { ok: true, removed: true, routine: removed } : written;
      });
    },

    // 读到期例程（不改状态）：ownerId 传 null 表示所有 owner（guardian 全量 tick 用）。
    listDue({ ownerId = null, now: nowValue = nowMs() } = {}) {
      const nowMsValue = Number.isFinite(Number(nowValue)) ? Number(nowValue) : nowMs();
      const current = readState(pathOf());
      if (!current.ok) return current;
      const due = current.routines.filter((row) => {
        if (ownerId && row.ownerId !== ownerId) return false;
        if (!row.enabled || !row.nextRunAt) return false;
        const at = Date.parse(row.nextRunAt);
        return Number.isFinite(at) && at <= nowMsValue;
      }).sort((a, b) => Date.parse(a.nextRunAt) - Date.parse(b.nextRunAt));
      return { ok: true, routines: due };
    },

    // 原子认领到期例程：锁内二次校验后一次性推进 lastRunAt / nextRunAt（once 跑完停用）。
    // 返回认领成功的行（已带上本次 lastRun 占位与推进后的 nextRunAt），供调用方执行动作。
    claimDue({ ownerId = null, now: nowValue = nowMs() } = {}) {
      const nowMsValue = Number.isFinite(Number(nowValue)) ? Number(nowValue) : nowMs();
      return locked(() => {
        const current = readState(pathOf());
        if (!current.ok) return current;
        const stamp = iso(nowMsValue);
        const claimed = [];
        const nextRows = current.routines.map((row) => {
          if (ownerId && row.ownerId !== ownerId) return row;
          if (!row.enabled || !row.nextRunAt) return row;
          const at = Date.parse(row.nextRunAt);
          if (!Number.isFinite(at) || at > nowMsValue) return row;
          const next = computeNextRunAt(row.schedule, nowMsValue);
          const updated = {
            ...row,
            lastRunAt: stamp,
            nextRunAt: next === null ? null : iso(next),
            enabled: next === null ? false : row.enabled,
            updatedAt: stamp,
            lastRun: { at: stamp, ok: null, kind: row.action.type, pending: true },
          };
          claimed.push(updated);
          return updated;
        });
        if (!claimed.length) return { ok: true, routines: [] };
        const written = writeState(pathOf(), nextRows);
        return written.ok ? { ok: true, routines: claimed } : written;
      });
    },

    // 记录一次执行结果（动作成败 + 目标 id），供前端/排障查看「上次跑得怎么样」。
    recordRun({ ownerId, id, run, now: nowValue = nowMs() } = {}) {
      if (!validActor(ownerId) || typeof id !== 'string' || !ROUTINE_ID.test(id)) {
        return fail('routines.invalid_input', '例程编号不合法');
      }
      const cleaned = {
        at: validStamp(run?.at) ? run.at : iso(Number.isFinite(Number(nowValue)) ? Number(nowValue) : nowMs()),
        ok: run?.ok === true ? true : run?.ok === false ? false : null,
        kind: ACTION_TYPES.includes(run?.kind) ? run.kind : 'task',
        ...(optionalText(run?.targetId, MAX_TARGET_ID) ? { targetId: run.targetId } : {}),
        ...(optionalText(run?.error, 500) ? { error: run.error } : {}),
      };
      return locked(() => {
        const current = readState(pathOf());
        if (!current.ok) return current;
        const routines = current.routines;
        const index = routines.findIndex((row) => row.ownerId === ownerId && row.id === id);
        if (index === -1) return fail('routines.not_found', '例程不存在或不属于当前账号');
        const routine = { ...routines[index], lastRun: cleaned, updatedAt: iso(Number.isFinite(Number(nowValue)) ? Number(nowValue) : nowMs()) };
        const nextRows = routines.slice();
        nextRows[index] = routine;
        const written = writeState(pathOf(), nextRows);
        return written.ok ? { ok: true, routine } : written;
      });
    },
  };
}
