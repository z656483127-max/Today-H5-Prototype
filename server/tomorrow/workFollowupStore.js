// 工作域追问跟进状态（L3 · owner 域 JSON 存储，2026-12-14 第二轮 P0-1）：
// 最近一条「无提醒的 Event」创建后（回执问「要提前提醒吗？」），同 owner + 同会话在 TTL 内可回：
//   要 / 好的 → 默认提前 15 分钟；提前X分钟|半小时|1小时 / 8点半提醒我 → 按该事件 start 反推；不用/算了 → 不设。
// 存储：STORE_DATA_DIR/work-followups.json（env TOMORROW_WORK_FOLLOWUPS_PATH）；文件锁 + 原子写；TTL 默认 10 分钟。
// 纯状态存储、不含业务判定（判定在 workTime.parseFollowupReply + workActions.applyFollowupReply）。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const WORK_FOLLOWUPS_VERSION = 1;
export const FOLLOWUP_TTL_MS = 10 * 60 * 1000;

export function workFollowupsPath(env = process.env) {
  return env.TOMORROW_WORK_FOLLOWUPS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'work-followups.json');
}
const keyOf = (actor, conversationId) => String(actor || '') + '|' + String(conversationId || 'main');
const readStore = (file) => {
  if (!fs.existsSync(file)) return { version: WORK_FOLLOWUPS_VERSION, items: {} };
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!s || s.version !== WORK_FOLLOWUPS_VERSION || !s.items || typeof s.items !== 'object') throw new Error('invalid work followups store');
  return s;
};
const writeStore = (file, s) => { persistStateAtomic(file, s); };

function readSafe(file) {
  try { return readStore(file); } catch { return { version: WORK_FOLLOWUPS_VERSION, items: {} }; }
}

// 取有效 pending：TTL 内且事件还没开始（start > now）；过期/已开始的顺手清掉（不劫持后续消息）
export function getPendingFollowup(actor, conversationId, nowMs = Date.now(), env = process.env) {
  if (!actor) return null;
  const file = workFollowupsPath(env);
  const s = readSafe(file);
  const k = keyOf(actor, conversationId);
  const it = s.items[k];
  if (!it) return null;
  const now = Number(nowMs) || Date.now();
  const expired = !(Number(it.expiresAt) > now);
  const passed = it.start && Date.parse(it.start) <= now;
  if (expired || passed) {
    try { clearPendingFollowup(actor, conversationId, env); } catch { /* ignore */ }
    return null;
  }
  return it;
}

export function savePendingFollowup({ actor, conversationId = 'main', eventId, title, start, nowMs = Date.now(), ttlMs = FOLLOWUP_TTL_MS, turnId = null, mode = 'ask', env = process.env } = {}) {
  if (!actor || !eventId) return { ok: false };
  const file = workFollowupsPath(env);
  try {
    withFileLock(file, () => {
      const s = readSafe(file);
      s.items[keyOf(actor, conversationId)] = {
        actor: String(actor), conversationId: String(conversationId || 'main'),
        eventId: String(eventId), title: String(title || ''), start: start || null, mode: mode === 'adjust' ? 'adjust' : 'ask',
        createdAt: Number(nowMs) || Date.now(), expiresAt: (Number(nowMs) || Date.now()) + (Number(ttlMs) || FOLLOWUP_TTL_MS),
        turnId: turnId ? String(turnId) : null,
      };
      writeStore(file, s);
    });
    return { ok: true };
  } catch { return { ok: false }; }
}

export function clearPendingFollowup(actor, conversationId = 'main', env = process.env) {
  if (!actor) return { ok: false };
  const file = workFollowupsPath(env);
  try {
    withFileLock(file, () => {
      const s = readStore(file);
      const k = keyOf(actor, conversationId);
      if (s.items[k]) { delete s.items[k]; writeStore(file, s); }
    });
    return { ok: true };
  } catch { return { ok: false }; }
}

export function listPendingFollowups(env = process.env) {
  const s = readSafe(workFollowupsPath(env));
  return Object.values(s.items || {});
}
