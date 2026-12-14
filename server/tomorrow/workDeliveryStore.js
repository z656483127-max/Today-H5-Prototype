// 工作域到点投递记录（L3 · owner 域 JSON 存储，2026-12-14 第二轮 P0-3）：STORE_DATA_DIR/work-notifications.json。
// 口径：提醒(event.reminders) 到点 / 例程(routine) 到点执行 → 服务端记一条通知（去重、错过补发一次、Asia/Shanghai）。
// 去重键 = owner|kind|refId|fireAt；同一条提醒/同一次例程只记一次（重启/重复拉取不重复）。
// 保留：每 owner 最近 200 条、全局 14 天；文件锁 + 原子写；读失败 fail-soft（返回空，不 500）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const WORK_NOTIFICATIONS_VERSION = 1;
export const MAX_NOTIFICATIONS_PER_OWNER = 200;
export const MAX_NOTIFICATIONS_TOTAL = 2000;

export function workNotificationsPath(env = process.env) {
  return env.TOMORROW_WORK_NOTIFICATIONS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'work-notifications.json');
}
const empty = () => ({ version: WORK_NOTIFICATIONS_VERSION, items: [] });
function readStore(file) {
  if (!fs.existsSync(file)) return empty();
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!s || s.version !== WORK_NOTIFICATIONS_VERSION || !Array.isArray(s.items)) throw new Error('invalid work notifications store');
  return s;
}
const readSafe = (file) => { try { return readStore(file); } catch { return empty(); } };
const keyOf = (o) => [o.owner, o.kind, o.refId, o.fireAt].join('|');
function digest(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

// 幂等写入一批：已存在（同 key）跳过；返回 {ok, added, skipped, items:本次新增}
export function recordNotifications(entries = [], { nowMs = Date.now(), env = process.env } = {}) {
  const list = Array.isArray(entries) ? entries.filter((e) => e && e.owner && e.kind && e.refId && e.fireAt) : [];
  if (!list.length) return { ok: true, added: 0, skipped: 0, items: [] };
  const file = workNotificationsPath(env);
  try {
    let addedItems = [];
    let skipped = 0;
    withFileLock(file, () => {
      const s = readSafe(file);
      const have = new Set(s.items.map(keyOf));
      const now = Number(nowMs) || Date.now();
      for (const e of list) {
        const item = {
          id: 'ntf-' + digest(keyOf(e)),
          owner: String(e.owner),
          kind: e.kind,
          refId: String(e.refId),
          // P0-1 写侧来源（R7.1，additive）：只增来源字段（不参与去重键/keyOf，不改既有字段语义）；
          // 无来源上下文时不写 source/sourceObject，读口仍按 refId+meta 解析。来源对象由真实投递调用方给出。
          ...(typeof e.sourceKind === 'string' && e.sourceKind.trim() ? { sourceKind: e.sourceKind.trim().slice(0, 40) } : {}),
          ...(typeof e.sourceBasis === 'string' && e.sourceBasis.trim() ? { sourceBasis: e.sourceBasis.trim().slice(0, 60) } : {}),
          ...(e.sourceObject && typeof e.sourceObject === 'object' && e.sourceObject.id ? { sourceObject: { type: String(e.sourceObject.type || '').slice(0, 40), id: String(e.sourceObject.id).slice(0, 160) } } : {}),
          ...(typeof e.source === 'string' && e.source.trim() ? { source: e.source.trim().slice(0, 120) } : {}),
          ...(typeof e.origin === 'string' && e.origin.trim() ? { origin: e.origin.trim().slice(0, 60) } : {}),
          title: String(e.title || '').slice(0, 120),
          text: String(e.text || '').slice(0, 300),
          fireAt: e.fireAt,
          meta: e.meta && typeof e.meta === 'object' ? e.meta : {},
          createdAt: new Date(now).toISOString(),
          seenAt: null,
        };
        const k = keyOf(item);
        if (have.has(k)) { skipped += 1; continue; }
        have.add(k);
        addedItems.push(item);
        s.items.push(item);
      }
      if (addedItems.length) {
        // 清理：每 owner 保留最近 200 条；全局最多 2000；超过 14 天的丢弃
        const cutoff = now - 14 * 24 * 3600e3;
        let kept = s.items.filter((it) => Date.parse(it.fireAt) >= cutoff || Date.parse(it.fireAt) > now - 14 * 24 * 3600e3);
        if (kept.length !== s.items.length) s.items = kept;
        const byOwner = new Map();
        for (const it of s.items) {
          if (!byOwner.has(it.owner)) byOwner.set(it.owner, []);
          byOwner.get(it.owner).push(it);
        }
        for (const [owner, arr] of byOwner) {
          if (arr.length > MAX_NOTIFICATIONS_PER_OWNER) {
            arr.sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt));
            const drop = new Set(arr.slice(0, arr.length - MAX_NOTIFICATIONS_PER_OWNER).map((x) => x.id));
            s.items = s.items.filter((it) => !drop.has(it.id));
          }
        }
        if (s.items.length > MAX_NOTIFICATIONS_TOTAL) {
          s.items.sort((a, b) => Date.parse(a.fireAt) - Date.parse(b.fireAt));
          s.items = s.items.slice(s.items.length - MAX_NOTIFICATIONS_TOTAL);
        }
        persistStateAtomic(file, s);
      }
    });
    return { ok: true, added: addedItems.length, skipped, items: addedItems };
  } catch (error) {
    return { ok: false, added: 0, skipped: 0, items: [], message: String((error && error.message) || error).slice(0, 200) };
  }
}

// 列出 owner 的通知（按 fireAt 降序=最新在前）；sinceMs 过滤；limit 默认 50（1..200）
export function listNotifications(owner, { sinceMs = null, limit = 50, env = process.env } = {}) {
  const s = readSafe(workNotificationsPath(env));
  const lim = Math.max(1, Math.min(200, Number.isFinite(Number(limit)) ? Math.floor(Number(limit)) : 50));
  let items = s.items.filter((it) => it.owner === String(owner));
  if (Number.isFinite(Number(sinceMs))) items = items.filter((it) => Date.parse(it.fireAt) >= Number(sinceMs));
  items = items.slice().sort((a, b) => Date.parse(b.fireAt) - Date.parse(a.fireAt) || String(b.id).localeCompare(String(a.id)));
  const unread = items.filter((it) => !it.seenAt).length;
  return { items: items.slice(0, lim), total: items.length, unread };
}

// 标记已读（ids 缺省 = 该 owner 全部未读）；只改 seenAt，不动其它字段
export function markNotificationsSeen(owner, ids = null, { nowMs = Date.now(), env = process.env } = {}) {
  const file = workNotificationsPath(env);
  const want = Array.isArray(ids) ? new Set(ids.map(String)) : null;
  try {
    let changed = 0;
    withFileLock(file, () => {
      const s = readSafe(file);
      const stamp = new Date(Number(nowMs) || Date.now()).toISOString();
      for (const it of s.items) {
        if (it.owner !== String(owner) || it.seenAt) continue;
        if (want && !want.has(String(it.id))) continue;
        it.seenAt = stamp; changed += 1;
      }
      if (changed) persistStateAtomic(file, s);
    });
    return { ok: true, changed };
  } catch (error) { return { ok: false, changed: 0, message: String((error && error.message) || error).slice(0, 200) }; }
}

// health 观测用：全量计数（不挑 owner；读不到 → 0）
export function notificationStats(env = process.env) {
  const s = readSafe(workNotificationsPath(env));
  return { total: s.items.length, failCount: s.items.filter((it) => it.failed === true).length };
}
