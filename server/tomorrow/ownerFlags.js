// 账号级小开关（cc 2026-12-10）【L3】：现在只放「打扰预算重置时间」——他在「我的」页点「恢复正常」后，
// 之前攒的「嫌打扰」信号不再算（之后再嫌会重新降档）。每人一行；注销清除。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export function ownerFlagsPath(env = process.env) {
  return env.TOMORROW_OWNER_FLAGS_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'owner-flags.json');
}
function read(file) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); return s && s.version === 1 && Array.isArray(s.items) ? s : { version: 1, items: [] }; } catch { return { version: 1, items: [] }; } }
export function getOwnerFlags(actor, { env = process.env } = {}) {
  const row = read(ownerFlagsPath(env)).items.find((x) => x.actor === actor);
  return row ? { interruptResetAt: row.interruptResetAt || null } : { interruptResetAt: null };
}
export function setOwnerFlags(actor, patch = {}, { env = process.env } = {}) {
  if (!actor) return { ok: false, code: 'invalid_input' };
  const file = ownerFlagsPath(env);
  try {
    return withFileLock(file, () => {
      const s = read(file);
      let row = s.items.find((x) => x.actor === actor);
      if (!row) { row = { actor }; s.items.push(row); }
      if (patch.interruptResetAt !== undefined) row.interruptResetAt = patch.interruptResetAt;
      const w = persistStateAtomic(file, s);
      return w.ok === false ? { ok: false, code: 'storage_error' } : { ok: true, flags: { interruptResetAt: row.interruptResetAt || null } };
    });
  } catch { return { ok: false, code: 'storage_error' }; }
}
