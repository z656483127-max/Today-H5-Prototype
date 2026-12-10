// 失败样本回流（cc 2026-12-10）【L3 存储】：内测里真出错的轮次进「评测候选箱」，人工审过后补进 scripts/eval 固定评测集。
// 两路：① 当场被更正的（说做了却没做 / 假链接 / 伪调用）② 他给回复点了「不对」（带原因）。
// 只存这一轮他说的话（截 300 字）、出错类型、原因，不存回复全文；「这次聊天不记」的轮次不进；每人最多 200 条、30 天；注销清除。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

const KEEP = 200, KEEP_MS = 30 * 86400e3;
export function evalInboxEnabled(env = process.env) { return env.TOMORROW_EVAL_INBOX !== '0'; }
export function evalInboxPath(env = process.env) {
  return env.TOMORROW_EVAL_INBOX_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'eval-inbox.json');
}
function read(file) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && s.version === 1 && Array.isArray(s.items) ? s : { version: 1, items: [] }; } catch { return { version: 1, items: [] }; } }

export function addEvalCandidate({ actor, kind, request = '', turnId = null, msgId = null, reasons = [], detail = null, env = process.env, now = Date.now() } = {}) {
  if (!evalInboxEnabled(env) || !actor || !kind) return false;
  const file = evalInboxPath(env);
  try {
    return withFileLock(file, () => {
      const s = read(file);
      s.items = s.items.filter((x) => now - Date.parse(x.at) < KEEP_MS);
      const key = (turnId || msgId || '') + '|' + kind;
      if (key !== '|' + kind && s.items.some((x) => x.actor === actor && ((x.turnId || x.msgId || '') + '|' + x.kind) === key)) return true; // 同一轮同一类只记一次
      s.items.push({ actor, kind, request: String(request || '').slice(0, 300), turnId, msgId, reasons: (Array.isArray(reasons) ? reasons : []).map(String).slice(0, 6), detail: detail ? String(detail).slice(0, 120) : null, at: new Date(now).toISOString() });
      const mine = s.items.filter((x) => x.actor === actor);
      if (mine.length > KEEP) { const drop = new Set(mine.slice(0, mine.length - KEEP)); s.items = s.items.filter((x) => !drop.has(x)); }
      return persistStateAtomic(file, s).ok !== false;
    });
  } catch { return false; }
}
export function listEvalCandidates({ actor = null, env = process.env } = {}) {
  return read(evalInboxPath(env)).items.filter((x) => !actor || x.actor === actor);
}
