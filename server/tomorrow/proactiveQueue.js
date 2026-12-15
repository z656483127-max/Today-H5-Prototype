// proactiveQueue.js — 主动开口的「待说队列」（L3 存储）。
// 心跳（loop）调 evaluateProactive 判断出「该说的话」后，投递到这里；
// 用户打开 App 时从队列取（App 内主动，不依赖系统推送）。
// 设计：owner 隔离；文件锁 + 原子写；只存未读；过期自动清理；同一条不重复入队。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from './feedback.js';

const STATE_VERSION = 1;
const TTL_MS = 24 * 60 * 60 * 1000; // 24 小时未读过期（主动开口是"现在说"，不是历史消息）
const MAX_ITEMS = 20;

export function proactiveQueuePath(env = process.env) {
  return env.TOMORROW_PROACTIVE_PATH ||
    path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'proactive-queue.json');
}

function read(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state?.version !== STATE_VERSION || !Array.isArray(state.items)) throw new Error('invalid proactive queue');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return { version: STATE_VERSION, items: [] };
    throw error;
  }
}

function mutate(file, change) {
  return withFileLock(file, () => {
    const state = read(file);
    const result = change(state);
    if (result && result.ok === false) return result;
    const write = persistStateAtomic(file, state);
    if (!write.ok) throw new Error(write.message);
    return result || { ok: true };
  });
}

/**
 * 入队（幂等：同 actor + 同 sourceRef 不重复）。返回入队数。
 */
export function enqueueProactive(actor, items, { now = Date.now(), filePath } = {}) {
  if (typeof actor !== 'string' || !actor.trim() || !Array.isArray(items) || !items.length) return { ok: true, added: 0 };
  const file = filePath || proactiveQueuePath();
  try {
    return mutate(file, (state) => {
      // 过期清理
      state.items = state.items.filter((it) => now - it.createdAt < TTL_MS);
      let added = 0;
      for (const it of items.slice(0, MAX_ITEMS)) {
        const key = String(it.id || it.sourceRef || '');
        if (!key) continue;
        /* R10.7：nudge key 末尾带每轮 tick 的毫秒时间戳（proactive|nudge|fact-…|<ms>），只比完整 key 会让同一事实
           每 tick 重复入队（QA 后 beta05 22 条 / admin 78 条同事实重复）。去掉尾部时间戳后按事实去重：
           队列里仍有未读（含已读但未过 TTL）同事实时不再入队，避免「现在不用」后下一轮又弹同一条。 */
        const baseKey = key.replace(/\|\d{10,}$/, '');
        if (state.items.some((x) => x.actor === actor && (x.key === key || String(x.key || '').replace(/\|\d{10,}$/, '') === baseKey))) continue;
        state.items.push({
          id: 'pq-' + now.toString(36) + '-' + Math.random().toString(36).slice(2, 7),
          key,
          actor,
          kind: String(it.kind || 'nudge'),
          text: String(it.text || it.conclusion || '').slice(0, 500),
          sourceRef: it.taskId || null,
          createdAt: now,
          read: false,
        });
        added++;
      }
      state.items = state.items.slice(-MAX_ITEMS * 5);
      return { ok: true, added };
    });
  } catch (error) {
    return { ok: false, code: 'proactive_queue.storage_error', message: String((error && error.message) || error) };
  }
}

/** 读某 actor 的未读主动消息（并标记已读可选） */
export function listProactive(actor, { now = Date.now(), markRead = false, limit = 5, filePath } = {}) {
  if (typeof actor !== 'string' || !actor.trim()) return { ok: true, items: [] };
  const file = filePath || proactiveQueuePath();
  try {
    const state = read(file);
    const fresh = state.items.filter((it) => it.actor === actor && !it.read && now - it.createdAt < TTL_MS);
    const items = fresh.slice(-limit).reverse().map((it) => ({ ...it, read: true }));
    if (markRead && items.length) {
      mutate(file, (s) => {
        for (const it of s.items) if (items.some((x) => x.id === it.id)) it.read = true;
        return { ok: true };
      });
    }
    return { ok: true, items };
  } catch (error) {
    return { ok: false, code: 'proactive_queue.storage_error', message: String((error && error.message) || error) };
  }
}

/** 未读数（给前端角标） */
export function countProactive(actor, { now = Date.now(), filePath } = {}) {
  const r = listProactive(actor, { now, markRead: false, limit: 99, filePath });
  if (!r.ok) return { ok: false, count: 0 };
  return { ok: true, count: r.items.length };
}
