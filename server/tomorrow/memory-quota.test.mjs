// P1-1 配额上限（2026-12-13，xagent limits 口径：属主条目 ≤2000，测试注入更小值）：
// 只挡新建，不挡更新/更正；删到上限以下可继续记。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createMemoryStore } from './memory.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-quota-'));
const store = createMemoryStore({ filePath: path.join(dir, 'memory.json'), now: () => Date.now(), fts: false, factsCap: 3 });

test('上限拦截：3 条封顶，第 4 条 quota_exceeded；更新不受限', () => {
  for (const t of ['甲', '乙', '丙']) {
    assert.equal(store.save('u', { text: '记住' + t, scope: 'global' }).ok, true);
  }
  const blocked = store.save('u', { text: '记住丁', scope: 'global' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'quota_exceeded');
  assert.match(blocked.message, /3 条\/账号/);
  // 更新既有条目不占新配额
  const first = store.list({ actor: 'u', scope: 'global' }).items[0];
  assert.equal(store.save('u', { factId: first.factId, version: first.version, text: '记住甲（改）', scope: 'global' }).ok, true);
  assert.equal(store.list({ actor: 'u', scope: 'global' }).items.length, 3);
});

test('删到上限以下可继续记', () => {
  const items = store.list({ actor: 'u', scope: 'global' }).items;
  assert.equal(store.removeForce('u', items[0].factId).ok, true);
  assert.equal(store.save('u', { text: '记住戊', scope: 'global' }).ok, true);
  assert.equal(store.list({ actor: 'u', scope: 'global' }).items.length, 3);
});

test('上限按账号隔离', () => {
  for (const t of ['一', '二', '三']) store.save('v', { text: '记住' + t, scope: 'global' });
  const blocked = store.save('v', { text: '记住四', scope: 'global' });
  assert.equal(blocked.code, 'quota_exceeded');
  // 别的账号不受影响
  assert.equal(store.save('w', { text: '记住我', scope: 'global' }).ok, true);
});
