// KG-06 规则版被拒候选落盘（不黑箱，对齐 research §4-问题1 验收「被拒候选可看到原因」）。
// 文件：<STORE_DATA_DIR>/relation-rejects.json（可用 TOMORROW_RELATION_REJECTS_PATH 覆盖，测试用）。
// 只追加最近 500 条；写失败/文件损坏都不影响抽取主链路（返回 ok:false，调用方忽略）。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../../lib/atomicJson.js';
import { withFileLock } from '../fileLock.js';

export const REJECT_CAP = 500;
const VERSION = 1;

export function relationRejectsPath() {
  const dir = process.env.STORE_DATA_DIR || process.env.LEGACY_STORE_DIR || path.join(process.cwd(), '.data');
  return path.join(dir, 'relation-rejects.json');
}

function read(file) {
  try {
    const state = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (state && state.version === VERSION && Array.isArray(state.items)) return state;
  } catch (error) {
    if (error && error.code === 'ENOENT') return { version: VERSION, items: [] };
  }
  // 损坏的拒绝日志不阻断抽取：按空处理，下次写入自愈。
  return { version: VERSION, items: [] };
}

export function listRelationRejects({ actor = '', limit = 20 } = {}) {
  const items = read(relationRejectsPath()).items.filter((x) => !actor || x.actor === actor);
  return items.slice(-Math.max(0, limit));
}

export function recordRelationRejects({ actor, text = '', rejects = [], at = new Date().toISOString() } = {}) {
  const rows = [];
  const seen = new Set();
  for (const r of Array.isArray(rejects) ? rejects : []) {
    const to = String((r && r.to) || '').slice(0, 40);
    const reason = String((r && r.reason) || '').slice(0, 20);
    if (!to || !reason) continue;
    const key = to + '|' + reason;
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({
      at, actor: String(actor || ''), to, reason,
      ...(r && r.category ? { category: String(r.category).slice(0, 20) } : {}),
      text60: String(text || '').replace(/\s+/g, ' ').slice(0, 60),
    });
  }
  if (!rows.length) return { ok: true, added: 0, skipped: true };
  const file = relationRejectsPath();
  try {
    withFileLock(file, () => {
      const state = read(file);
      state.items = [...state.items, ...rows].slice(-REJECT_CAP);
      const written = persistStateAtomic(file, state);
      if (!written.ok) throw new Error(written.message);
    });
    return { ok: true, added: rows.length };
  } catch (_) {
    return { ok: false, code: 'relation.rejects_storage_error', added: 0 };
  }
}
