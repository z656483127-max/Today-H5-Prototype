// TM3 前置回归：任务处置状态机 + 单 owner 边界（回流自验证仓 D2）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextStatus, applyDisposition } from './taskDisposition.js';
import { expectedActor, guardOwner } from './actor.js';

function fakeStore(status) {
  const row = { id: 'task-1', name: 't', status };
  return { tasks: {
    get: (id) => (id === 'task-1' ? { ...row } : null),
    update: (id, patch) => { row.status = patch.status; return { ok: true }; },
  } };
}

test('D2 转换：queued→done / queued→deferred / done→queued / deferred→queued', () => {
  assert.deepEqual(nextStatus('queued', 'complete'), { ok: true, status: 'done' });
  assert.deepEqual(nextStatus('queued', 'defer'), { ok: true, status: 'deferred' });
  assert.deepEqual(nextStatus('done', 'restore'), { ok: true, status: 'queued' });
  assert.deepEqual(nextStatus('deferred', 'restore'), { ok: true, status: 'queued' });
});

test('D2 幂等：同状态同 action → unchanged，且不写库', () => {
  let writes = 0;
  const store = { tasks: { get: () => ({ id: 'task-1', status: 'done' }), update: () => { writes++; return { ok: true }; } } };
  const r = applyDisposition(store, 'task-1', 'complete');
  assert.equal(r.status, 200);
  assert.equal(r.unchanged, true);
  assert.equal(writes, 0);
});

test('D2 非法：done→defer 409；deferred→complete 409；未知状态 409；非法 action 400；缺任务 404', () => {
  assert.equal(applyDisposition(fakeStore('done'), 'task-1', 'defer').status, 409);
  assert.equal(applyDisposition(fakeStore('deferred'), 'task-1', 'complete').status, 409);
  assert.equal(applyDisposition(fakeStore('running'), 'task-1', 'complete').status, 409);
  assert.equal(applyDisposition(fakeStore('queued'), 'task-1', 'bogus').status, 400);
  assert.equal(applyDisposition(fakeStore('queued'), 'task-404', 'complete').status, 404);
});

test('D2 写入失败 → 500，不返回成功', () => {
  const store = { tasks: { get: () => ({ id: 'task-1', status: 'queued' }), update: () => ({ ok: false, error: 'db down' }) } };
  assert.equal(applyDisposition(store, 'task-1', 'complete').status, 500);
});

test('D2 单 owner 边界：无会话 401 / 非预期 actor 403 / 预期 actor 通过', () => {
  assert.equal(guardOwner({ ok: false, error: 'x' }).status, 401);
  assert.equal(guardOwner({ ok: true, actor: 'bob' }).status, 403);
  assert.equal(guardOwner({ ok: true, actor: expectedActor() }).ok, true);
});
