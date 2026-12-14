// P0-1 重要记忆置顶（2026-12-13，三方交叉验证补齐）：
// 3.0 pinned（L3 注入 LIMIT 10）/ xagent importance≥4 进“树干” 的 Today 等价物——facts.pinned。
// 语义：置顶=恒常驻+不衰减+不归档+常驻最前排；红线不变（denied/inferred/other 不受 pinned 影响）。
// 隔离：临时目录 + fts:false，不启服务、不联网。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './memory.js';
import { tierOf, residentPriority } from './memory/tier.js';
import { strengthAt } from '../store/factRetention.js';
import { shouldArchive } from './memory/confidence.js';
import { pinFact } from './memoryTaboo.js';
import { setMemoryMode } from './readModels/memoryCommands.js';
import { DAY_MS } from './contracts/memoryStrength.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-pinned-'));
const store = createMemoryStore({ filePath: path.join(dir, 'memory.json'), now: () => Date.now(), fts: false });

test('置顶落库：pinned 持久化、不衰减、不归档', () => {
  const saved = store.save('u', { text: '每周五给家里打电话', scope: 'global', pinned: true, decay: 0.5 });
  assert.equal(saved.ok, true);
  const f = saved.fact;
  assert.equal(f.pinned, true);
  // 一年没刷新也不衰减（strengthAt 恒 1）
  assert.equal(strengthAt({ ...f, lastRefreshedAt: Date.now() - 365 * DAY_MS }, Date.now()), 1);
  // 置信度再低也不归档
  assert.equal(shouldArchive({ ...f, certainty: 'stated', lastRefreshedAt: Date.now() - 365 * DAY_MS }, Date.now()), false);
  // list 原样带回
  const item = store.list({ actor: 'u', scope: 'global' }).items.find((x) => x.factId === f.factId);
  assert.equal(item.pinned, true);
});

test('分档红线：denied/inferred/other 不受 pinned 影响；self+stated/confirmed 恒常驻', () => {
  assert.equal(tierOf({ type: 'fact', subject: 'self', certainty: 'stated', pinned: true }), 'resident');
  assert.equal(tierOf({ type: 'fact', subject: 'self', certainty: 'confirmed', pinned: true, expiresAt: Date.now() + DAY_MS }), 'resident');
  assert.equal(tierOf({ type: 'fact', subject: 'other', certainty: 'stated', pinned: true }), 'index');
  assert.equal(tierOf({ type: 'fact', subject: 'self', certainty: 'inferred', pinned: true }), 'index');
  assert.equal(tierOf({ type: 'fact', subject: 'self', certainty: 'denied', pinned: true }), 'never');
  assert.equal(tierOf({ type: 'taboo', subject: 'self', certainty: 'stated', pinned: true, theme: null }), 'index');
});

test('常驻优先级：置顶排最前（4 > 安全/健康 3）', () => {
  const pinned = residentPriority({ pinned: true, text: '普通偏好' });
  const safety = residentPriority({ text: '我对花生过敏' });
  assert.equal(pinned, 4);
  assert.equal(safety, 3);
});

test('置顶切换走 CAS：版本 +1、历史可追溯、陈旧版本冲突、可取消', () => {
  const f = store.save('u2', { text: '重要：每天上午先核对排期', scope: 'global' }).fact;
  const v1 = f.version;
  const pin = pinFact(store, 'u2', f.factId, v1, true);
  assert.equal(pin.ok, true);
  assert.equal(pin.fact.pinned, true);
  assert.equal(pin.fact.version, v1 + 1);
  // 陈旧版本 → conflict
  assert.equal(pinFact(store, 'u2', f.factId, v1, false).code, 'conflict');
  // 取消置顶
  const unpin = pinFact(store, 'u2', f.factId, v1 + 1, false);
  assert.equal(unpin.ok, true);
  assert.equal(unpin.fact.pinned, false);
  assert.equal(unpin.fact.version, v1 + 2);
  const history = store.getMemoryHistory({ actor: 'u2', factId: f.factId });
  assert.equal(history.ok, true);
  assert.equal(history.versions.length, 3);
});

test('setMemoryMode mode=pin 走授权入口（demo 模式放行）', () => {
  const f = store.save('u3', { text: '置顶入口测试', scope: 'global' }).fact;
  const r = setMemoryMode(store, 'u3', f.factId, { mode: 'pin', version: f.version, pinned: true });
  assert.equal(r.ok, true);
  assert.equal(r.fact.pinned, true);
  const again = setMemoryMode(store, 'u3', f.factId, { mode: 'pin', version: f.version + 1, pinned: false });
  assert.equal(again.ok, true);
  assert.equal(again.fact.pinned, false);
});
