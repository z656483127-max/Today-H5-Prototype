import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { persistStateAtomic } from './feedback.js';

export const MAIN_CONVERSATION = 'main';
export const MESSAGE_PAGE_LIMIT = 50;

const VERSION = 1;
const DEFAULT_LIMIT = 20;
const MAX_TEXT = 64_000;
const LOCK_GRACE_MS = 30_000;

export const validMessageKey = (value) => typeof value === 'string' && /^[A-Za-z0-9._-]{1,100}$/.test(value);
const validActor = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
const fail = (code, message) => ({ ok: false, code, message });

function fileOf(env = process.env) {
  return env.TOMORROW_MESSAGES_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'messages.json');
}

function validMessage(item) {
  return item && validMessageKey(item.id)
    && ['user', 'assistant'].includes(item.role)
    && typeof item.text === 'string' && item.text.trim().length > 0 && item.text.length <= MAX_TEXT
    && typeof item.ts === 'string' && Number.isFinite(Date.parse(item.ts))
    && (item.planRunId === undefined || (typeof item.planRunId === 'string' && /^run-[a-f0-9]{16}$/.test(item.planRunId)))
    && (item.mode === undefined || (item.role === 'assistant' && ['real', 'mock'].includes(item.mode)));
}

function readState(filePath) {
  try {
    const state = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const scopes = new Set();
    if (state?.version !== VERSION || !Array.isArray(state.conversations)) throw new Error();
    for (const row of state.conversations) {
      if (!validActor(row?.actor) || !validMessageKey(row.conversationId) || !Array.isArray(row.items)) throw new Error();
      const scope = JSON.stringify([row.actor, row.conversationId]);
      if (scopes.has(scope)) throw new Error();
      scopes.add(scope);
      const ids = new Set();
      for (const item of row.items) {
        if (!validMessage(item) || ids.has(item.id)) throw new Error();
        ids.add(item.id);
      }
    }
    return { ok: true, state };
  } catch (error) {
    if (error.code === 'ENOENT') return { ok: true, state: { version: VERSION, conversations: [] } };
    return fail('messages.storage_error', '消息存储不可读或版本不受支持');
  }
}

function isStaleLock(lockPath) {
  try {
    // 刚创建的锁在 PID 写入前可能暂时为空，给持有者留出写入时间。
    if (Date.now() - fs.statSync(lockPath).mtimeMs < LOCK_GRACE_MS) return false;
    const pid = Number(fs.readFileSync(lockPath, 'utf8').trim());
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return error.code === 'ESRCH';
    }
  } catch {
    return false;
  }
}

function acquireLock(lockPath) {
  try {
    return publishLock(lockPath);
  } catch (error) {
    if (error.code !== 'EEXIST' || !isStaleLock(lockPath)) throw error;
    // 串行清理：只有持有清理锁的进程能重查并移除旧锁。
    const cleanupPath = lockPath + '.reclaim';
    const cleanup = publishLock(cleanupPath);
    try {
      if (isStaleLock(lockPath)) fs.unlinkSync(lockPath);
      return publishLock(lockPath);
    } finally {
      releaseLock(cleanup, cleanupPath);
    }
  }
}

function publishLock(lockPath) {
  const candidate = lockPath + '.' + randomUUID();
  const fd = fs.openSync(candidate, 'wx');
  try {
    fs.writeFileSync(fd, String(process.pid), 'utf8');
    // 把已经包含 PID 的文件原子发布为锁，避免空锁卡死或被其他进程误删。
    fs.linkSync(candidate, lockPath);
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  } finally {
    try { fs.unlinkSync(candidate); } catch {}
  }
}

function releaseLock(fd, lockPath) {
  try { fs.closeSync(fd); } catch {}
  try { fs.unlinkSync(lockPath); } catch {}
}

function withWriteLock(filePath, write) {
  const lockPath = filePath + '.lock';
  let fd;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fd = acquireLock(lockPath);
    return write();
  } catch (error) {
    return error.code === 'EEXIST'
      ? fail('messages.busy', '消息存储正忙，请重试')
      : fail('messages.storage_error', '消息写入失败');
  } finally {
    if (fd !== undefined) releaseLock(fd, lockPath);
  }
}

function conversationOf(state, actor, conversationId) {
  return state.conversations.find((row) => row.actor === actor && row.conversationId === conversationId);
}

function project(item, seq) {
  return { ...item, seq };
}

// 序号从 1 开始，按 actor 与会话独立递增。历史分页按首次快照倒序；增量按序号升序。
export function createMessageStore({ filePath = fileOf(), now = () => new Date().toISOString() } = {}) {
  return {
    append({ actor, conversationId = MAIN_CONVERSATION, id, role, text, mode, ts, planRunId } = {}) {
      const item = { id, role, text, ts: ts ?? now(), ...(mode === undefined ? {} : { mode }), ...(planRunId === undefined ? {} : { planRunId }) };
      if (!validActor(actor) || !validMessageKey(conversationId) || !validMessage(item)) {
        return fail('messages.invalid_input', '消息字段不合法');
      }
      return withWriteLock(filePath, () => {
        const current = readState(filePath);
        if (!current.ok) return current;
        const state = current.state;
        let row = conversationOf(state, actor, conversationId);
        if (!row) {
          row = { actor, conversationId, items: [] };
          state.conversations.push(row);
        }
        const index = row.items.findIndex((existing) => existing.id === id);
        if (index !== -1) {
          const existing = row.items[index];
          if (existing.role !== role || existing.text !== text || existing.mode !== mode || existing.planRunId !== planRunId) {
            return fail('messages.conflict', '消息编号已对应其他内容');
          }
          return { ok: true, created: false, item: project(existing, index + 1), highWatermark: row.items.length };
        }
        row.items.push(item);
        const persisted = persistStateAtomic(filePath, state);
        return persisted.ok
          ? { ok: true, created: true, item: project(item, row.items.length), highWatermark: row.items.length }
          : fail('messages.storage_error', '消息写入失败');
      });
    },

    list({ actor, conversationId = MAIN_CONVERSATION, cursor, since, until, limit = DEFAULT_LIMIT, missing = [] } = {}) {
      if (!validActor(actor) || !validMessageKey(conversationId)
        || !Number.isSafeInteger(limit) || limit < 1 || limit > MESSAGE_PAGE_LIMIT
        || (cursor !== undefined && since !== undefined)
        || (until !== undefined && since === undefined)
        || (since !== undefined && (!Number.isSafeInteger(since) || since < 0))
        || (until !== undefined && (!Number.isSafeInteger(until) || until < since))
        || !Array.isArray(missing) || missing.length > MESSAGE_PAGE_LIMIT || !missing.every(validMessageKey)) {
        return fail('messages.invalid_input', '会话、分页或补拉参数不合法');
      }
      const current = readState(filePath);
      if (!current.ok) return current;
      const items = conversationOf(current.state, actor, conversationId)?.items ?? [];
      let highWatermark = items.length;
      let before = highWatermark + 1;
      if (cursor !== undefined) {
        if (typeof cursor !== 'string' || !/^\d{1,15}:\d{1,15}$/.test(cursor)) {
          return fail('messages.invalid_cursor', '历史分页游标不合法');
        }
        [highWatermark, before] = cursor.split(':').map(Number);
        if (highWatermark > items.length || before < 2 || before > highWatermark) {
          return fail('messages.invalid_cursor', '历史分页游标超出范围');
        }
      }
      if (until !== undefined) highWatermark = until;
      if (since !== undefined && (since > highWatermark || highWatermark > items.length)) {
        return fail('messages.invalid_cursor', '增量水位超出范围');
      }
      const start = since ?? Math.max(0, before - 1 - limit);
      const end = since === undefined ? before - 1 : Math.min(since + limit, highWatermark);
      const page = items.slice(start, end).map((item, index) => project(item, start + index + 1));
      const recovered = [];
      const unresolvedIds = [];
      for (const id of new Set(missing)) {
        const index = items.findIndex((item) => item.id === id);
        if (index < 0) unresolvedIds.push(id);
        else recovered.push(project(items[index], index + 1));
      }
      return {
        ok: true,
        items: since === undefined ? page.reverse() : page,
        nextCursor: since === undefined && start > 0 ? highWatermark + ':' + (start + 1) : null,
        changeCursor: since === undefined ? highWatermark : end,
        highWatermark,
        hasMore: since === undefined ? start > 0 : end < highWatermark,
        missingItems: recovered,
        unresolvedIds,
      };
    },
  };
}
