// D2 回流修正：处置状态机（disposition 轴，与 executionStatus 分离）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextStatus, applyDisposition } from './taskDisposition.js';
import { expectedActor, guardOwner } from './actor.js';

function fakeStore(disposition) {
  const row = { id: 'task-1', name: 't', status: 'succeeded', disposition };
  return { tasks: {
    get: (id) => (id === 'task-1' ? { ...row } : null),
    update: (id, patch) => { if (patch.disposition !== undefined) row.disposition = patch.disposition; if (patch.status !== undefined) row.status = patch.status; return { ok: true }; },
  } };
}

test('处置转换：pending→done / pending→deferred / done→pending / deferred→pending', () => {
  assert.deepEqual(nextStatus('pending', 'complete'), { ok: true, status: 'done' });
  assert.deepEqual(nextStatus('pending', 'defer'), { ok: true, status: 'deferred' });
  assert.deepEqual(nextStatus('done', 'restore'), { ok: true, status: 'pending' });
  assert.deepEqual(nextStatus('deferred', 'restore'), { ok: true, status: 'pending' });
});

test('③ 取消转换：pending→cancelled / deferred→cancelled / cancelled 幂等；done→cancel 409；cancelled→restore 409（终态）', () => {
  assert.deepEqual(nextStatus('pending', 'cancel'), { ok: true, status: 'cancelled' });
  assert.deepEqual(nextStatus('deferred', 'cancel'), { ok: true, status: 'cancelled' });
  assert.deepEqual(nextStatus('cancelled', 'cancel'), { ok: true, status: 'cancelled', unchanged: true });
  assert.deepEqual(nextStatus('done', 'cancel'), { error: 'illegal_transition' });
  assert.deepEqual(nextStatus('cancelled', 'restore'), { error: 'illegal_transition' });
  assert.deepEqual(nextStatus('cancelled', 'complete'), { error: 'illegal_transition' });
  assert.deepEqual(nextStatus('weird', 'cancel'), { error: 'illegal_transition' });
  assert.deepEqual(nextStatus('pending', 'nope'), { error: 'illegal_action' });
});

test('③ 取消跨轴写入：disposition=cancelled 且 executionStatus(status)=canceled（isOpenTask 闭合判据）', () => {
  const st = fakeStore('pending');
  const r = applyDisposition(st, 'task-1', 'cancel');
  assert.equal(r.status, 200);
  const row = st.tasks.get('task-1');
  assert.equal(row.disposition, 'cancelled');
  assert.equal(row.status, 'canceled', '取消同时闭合执行轴');
});

test('处置幂等：同 disposition 同 action → unchanged，不写库', () => {
  let writes = 0;
  const store = { tasks: { get: () => ({ id: 'task-1', disposition: 'done' }), update: () => { writes++; return { ok: true }; } } };
  const r = applyDisposition(store, 'task-1', 'complete');
  assert.equal(r.status, 200);
  assert.equal(r.unchanged, true);
  assert.equal(writes, 0);
});

test('处置非法：done→defer 409；deferred→complete 409；未知 409；非法 action 400；缺任务 404', () => {
  assert.equal(applyDisposition(fakeStore('done'), 'task-1', 'defer').status, 409);
  assert.equal(applyDisposition(fakeStore('deferred'), 'task-1', 'complete').status, 409);
  assert.equal(applyDisposition(fakeStore('weird'), 'task-1', 'complete').status, 409);
  assert.equal(applyDisposition(fakeStore('pending'), 'task-1', 'bogus').status, 400);
  assert.equal(applyDisposition(fakeStore('pending'), 'task-404', 'complete').status, 404);
});

test('处置写入失败 → 500，不返回成功', () => {
  const store = { tasks: { get: () => ({ id: 'task-1', disposition: 'pending' }), update: () => ({ ok: false, error: 'db down' }) } };
  assert.equal(applyDisposition(store, 'task-1', 'complete').status, 500);
});

test('F6：处置只写 disposition，不改 executionStatus', () => {
  const st = fakeStore('pending');
  const r = applyDisposition(st, 'task-1', 'complete');
  assert.equal(r.status, 200);
  assert.equal(st.tasks.get('task-1').status, 'succeeded', 'executionStatus 不受处置影响');
  assert.equal(st.tasks.get('task-1').disposition, 'done');
});

test('单 owner 边界：无会话 401 / 非预期 actor 403 / 预期 actor 通过', () => {
  assert.equal(guardOwner({ ok: false, error: 'x' }).status, 401);
  assert.equal(guardOwner({ ok: true, actor: 'bob' }).status, 403);
  assert.equal(guardOwner({ ok: true, actor: expectedActor() }).ok, true);
});
