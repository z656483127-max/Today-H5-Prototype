import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openStore } from './store.js';
import { enqueue, simulateRun } from './dispatch.js';
import { confirm, complete, cancel, expire } from './followup.js';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p5-n10-'));
  const db = openStore(path.join(dir, 'p5.db'));
  return { db };
}
const prop = { id: 'p1', eventIds: ['e1'], route: 'fast', action: 'card', reason: 'r', policyVersion: 'v1', status: 'approved', approvalRequired: false, permissionsRequired: [] };

test('N10 权限拒绝：approved 但 authorizedBy 为空 → 入队被拒（fail-closed）', () => {
  const { db } = tmpDb();
  const r = enqueue(db, prop, { authorizedBy: '', dest: 'sim-queue' });
  assert.equal(r.ok, false);
});

test('N10 跨用户隔离：非 owner 无法 enrich / confirm', () => {
  const { db } = tmpDb();
  const q = enqueue(db, prop, { authorizedBy: 'alice', dest: 'sim-queue' });
  assert.equal(simulateRun(db, q.queueId, { user: 'bob' }).ok, false, 'bob 不能 enrich alice 的队列');
  assert.equal(simulateRun(db, q.queueId, { user: 'alice' }).ok, true);
  assert.equal(confirm(db, q.queueId, { user: 'bob' }).ok, false, 'bob 不能 confirm');
});

test('N10 跟进主路径：processed→confirm(awaiting)→complete(followed_up)', () => {
  const { db } = tmpDb();
  const q = enqueue(db, prop, { authorizedBy: 'alice', dest: 'sim-queue' });
  simulateRun(db, q.queueId, { user: 'alice' });
  assert.equal(confirm(db, q.queueId, { user: 'alice' }).status, 'awaiting');
  assert.equal(complete(db, q.queueId, { user: 'alice' }).status, 'followed_up');
});

test('N10 取消路径：processed→cancel(cancelled)；非 owner 取消被拒', () => {
  const { db } = tmpDb();
  const q = enqueue(db, prop, { authorizedBy: 'alice', dest: 'sim-queue' });
  simulateRun(db, q.queueId, { user: 'alice' });
  assert.equal(cancel(db, q.queueId, { user: 'bob' }).ok, false);
  assert.equal(cancel(db, q.queueId, { user: 'alice' }).status, 'cancelled');
});

test('N10 超时：awaiting 超过 ttl → timeout；非 awaiting 不受影响', () => {
  const { db } = tmpDb();
  const q = enqueue(db, prop, { authorizedBy: 'alice', dest: 'sim-queue' });
  simulateRun(db, q.queueId, { user: 'alice' });
  confirm(db, q.queueId, { user: 'alice' });
  // 人为回拨 created_at 到 2 小时前以触发超时
  db.prepare("UPDATE queue SET created_at=? WHERE id=?").run(new Date(Date.now() - 7200e3).toISOString(), q.queueId);
  const r = expire(db, 60 * 60 * 1000);
  assert.ok(r.expired >= 1);
  assert.equal(db.prepare('SELECT status FROM queue WHERE id=?').get(q.queueId).status, 'timeout');
});


test('N10 缺省身份：省略 user 的 simulateRun/confirm/cancel 一律被拒（Codex P1 修复）', () => {
  const { db } = tmpDb();
  const q = enqueue(db, prop, { authorizedBy: 'alice', dest: 'sim-queue' });
  assert.equal(simulateRun(db, q.queueId).ok, false, '无 user 不可 enrich');
  assert.equal(simulateRun(db, q.queueId, {}).ok, false, '空对象同样被拒');
  assert.equal(simulateRun(db, q.queueId, { user: 'alice' }).ok, true);
  assert.equal(confirm(db, q.queueId).ok, false, '无 user 不可 confirm');
  assert.equal(cancel(db, q.queueId).ok, false, '无 user 不可 cancel');
});
test('N10 状态机越权动作被拒：queued 直接 complete / awaiting 重复 complete', () => {
  const { db } = tmpDb();
  const q = enqueue(db, prop, { authorizedBy: 'alice', dest: 'sim-queue' });
  assert.equal(complete(db, q.queueId, { user: 'alice' }).ok, false, 'queued 不可 complete');
  simulateRun(db, q.queueId, { user: 'alice' });
  confirm(db, q.queueId, { user: 'alice' });
  complete(db, q.queueId, { user: 'alice' });
  assert.equal(complete(db, q.queueId, { user: 'alice' }).ok, false, '重复 complete 被拒');
});