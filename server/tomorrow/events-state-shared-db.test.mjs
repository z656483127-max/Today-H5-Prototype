// events-state-shared-db.test.mjs —— events/state 不得自己开库并污染共享连接：
// 先于 store 被调用时，共享连接也必须是完整配置（foreign_keys=ON、WAL、已迁移，day_state 写成功）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-state-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.LEGACY_STORE_DIR, { recursive: true });
after(() => { try { globalThis.__todaySqlite?.close?.(); } catch {} delete globalThis.__todaySqlite; fs.rmSync(dir, { recursive: true, force: true }); });

test('events/state 先于 store 调用：写成功，且共享连接 foreign_keys=ON、journal_mode=wal', async () => {
  assert.equal(globalThis.__todaySqlite, undefined, '前置：尚无共享连接');
  const { bumpDayState } = await import('./events/state.js');
  const r = bumpDayState({ actor: 'a1', field: 'mood', value: 1, now: Date.UTC(2026, 11, 5, 12) });
  assert.equal(r.ok, true, JSON.stringify(r));
  const db = globalThis.__todaySqlite;
  assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, '共享连接必须 foreign_keys=ON');
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
});
