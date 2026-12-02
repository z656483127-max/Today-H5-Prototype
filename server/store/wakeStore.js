// wakeStore.js —— 显式唤醒（D6/J5）：用户对被「延后/不给」的卡点「现在就看」→ 当日 keep，次日恢复参数判断。
// JSON 域（STORE_DATA_DIR/judge-wake.json）；写：O_EXCL 锁 + 原子 rename；读损坏 fail-closed（抛错，由调用方决定）。
// feed GET 只读本域（零写入）。撤回 = 删除记录（可撤回，红线 5）。
import fs from 'node:fs';
import path from 'node:path';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export function wakePath(env = process.env) {
  return env.TOMORROW_WAKE_PATH || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'judge-wake.json');
}

export function dayKeyOf(ms) {
  const d = new Date(ms);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function withLock(filePath, fn) {
  const lock = filePath + '.lock';
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  let fd = null;
  for (let i = 0; i < 100 && fd === null; i += 1) {
    try { fd = fs.openSync(lock, 'wx'); } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.unlinkSync(lock); } catch (_) {}
      const until = Date.now() + 5 * (i + 1); while (Date.now() < until) { /* 退避 */ }
    }
  }
  if (fd === null) throw new Error('wake store busy (lock held)');
  try { return fn(); } finally {
    try { fs.closeSync(fd); } catch (_) {}
    try { fs.unlinkSync(lock); } catch (_) {}
  }
}

export function createWakeStore({ filePath = wakePath(), now = Date.now } = {}) {
  const ts = () => (typeof now === 'function' ? now() : now);
  const read = () => {
    if (!fs.existsSync(filePath)) return { version: 1, wakes: [] };
    const s = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!s || s.version !== 1 || !Array.isArray(s.wakes)) throw new Error('invalid wake state');
    return s;
  };
  return {
    // 当日有效的唤醒：taskId → { day, at }
    activeFor(actor, nowMs = ts()) {
      const day = dayKeyOf(nowMs);
      const out = new Map();
      for (const w of read().wakes) if (w.actor === actor && w.day === day) out.set(w.taskId, w);
      return out;
    },
    wake(actor, taskId) {
      if (!actor || !taskId) return { ok: false, code: 'invalid_input', message: 'actor/taskId required' };
      return withLock(filePath, () => {
        const s = read();
        const nowMs = ts();
        const rec = { actor, taskId: String(taskId), day: dayKeyOf(nowMs), at: new Date(nowMs).toISOString() };
        s.wakes = s.wakes.filter((w) => !(w.actor === actor && w.taskId === rec.taskId) && w.day === rec.day);
        s.wakes.push(rec);
        const w = persistStateAtomic(filePath, s);
        return w.ok ? { ok: true, wake: rec } : { ok: false, code: 'storage_error', message: w.message };
      });
    },
    revoke(actor, taskId) {
      return withLock(filePath, () => {
        const s = read();
        const before = s.wakes.length;
        s.wakes = s.wakes.filter((w) => !(w.actor === actor && w.taskId === String(taskId)));
        if (s.wakes.length === before) return { ok: true, removed: false };
        const w = persistStateAtomic(filePath, s);
        return w.ok ? { ok: true, removed: true } : { ok: false, code: 'storage_error', message: w.message };
      });
    },
  };
}
