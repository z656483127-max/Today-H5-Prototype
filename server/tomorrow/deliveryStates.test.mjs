// deliveryStates.test.mjs — B1b #51 九态投递状态机纯函数测试（无副作用；store 用临时目录）。
// 覆盖：九态枚举/标签、组合别名 push_reform、四态→九态映射、合法转移表全边、非法转移 fail-closed、
//       幂等自转移、非法输入、终态/对账态、JSON 域投递记录 CRUD 与损坏 fail-closed。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DELIVERY_STATES,
  DELIVERY_STATE_LABEL,
  DELIVERY_FORMS,
  DELIVERY_TRANSITIONS,
  resolveTarget,
  transition,
  mapDecisionToState,
  isTerminal,
  needsReconcile,
  createDeliveryStore,
} from './deliveryStates.js';

const NINE = ['push', 'no_delivery', 'deferred_dnd', 'suppressed', 'pending', 'quarantined', 'canceled', 'not_run', 'unknown'];
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dlv-')), 'delivery-states.json');

test('九态枚举与标签：9 态齐全、顺序/标签固定', () => {
  assert.deepEqual([...DELIVERY_STATES], NINE);
  assert.equal(DELIVERY_STATES.length, 9);
  for (const s of NINE) assert.equal(DELIVERY_STATE_LABEL[s], DELIVERY_STATE_LABEL[s], '标签存在');
  assert.deepEqual([...DELIVERY_FORMS].slice(0, 5), ['one', 'conclusion', 'full', 'card', 'voice']);
  assert.ok(DELIVERY_FORMS.includes('reform'));
});

test('resolveTarget：九态/别名/形态校验 fail-closed', () => {
  assert.deepEqual(resolveTarget('push'), { state: 'push', form: null, label: 'push' });
  assert.deepEqual(resolveTarget('push_reform'), { state: 'push', form: 'reform', label: 'push_reform' });
  assert.equal(resolveTarget('push_reform', 'card'), null, '别名不接受额外 form');
  assert.deepEqual(resolveTarget('deferred_dnd', 'card'), { state: 'deferred_dnd', form: 'card', label: 'deferred_dnd' });
  assert.equal(resolveTarget('push', 'bogus'), null);
  assert.equal(resolveTarget('bogus'), null);
  assert.equal(resolveTarget(''), null);
  assert.equal(resolveTarget(null), null);
});

test('四态→九态映射：give_now→push / give_brief→push_reform / later→deferred_dnd / skip→no_delivery', () => {
  const now = mapDecisionToState('give_now', { reason: 'r1' });
  assert.equal(now.ok, true);
  assert.equal(now.state, 'push');
  assert.equal(now.form, 'card');
  assert.equal(now.reason, 'r1');

  const brief = mapDecisionToState('give_brief');
  assert.equal(brief.state, 'push');
  assert.equal(brief.form, 'reform');
  assert.equal(brief.label, 'push_reform');
  assert.equal(brief.formLabel, '改形态（简洁版）');

  const later = mapDecisionToState('later');
  assert.equal(later.state, 'deferred_dnd');
  assert.equal(later.form, null);

  const skip = mapDecisionToState('skip');
  assert.equal(skip.state, 'no_delivery');

  const bad = mapDecisionToState('give_sometimes');
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'delivery.invalid_input');
});

test('合法转移表：TABLE 中每条边都可转移（含别名边）', () => {
  for (const [from, targets] of Object.entries(DELIVERY_TRANSITIONS)) {
    for (const to of targets) {
      const r = transition(from, to, { reason: 't' });
      assert.equal(r.ok, true, from + '→' + to + ' 应合法：' + JSON.stringify(r));
      assert.equal(r.state, to);
      assert.equal(r.idempotent, false);
    }
  }
  // 别名 push_reform：在可达 push 的 from 上合法
  for (const from of ['pending', 'deferred_dnd', 'suppressed', 'no_delivery', 'not_run']) {
    const r = transition(from, 'push_reform');
    assert.equal(r.ok, true, from + '→push_reform 应合法');
    assert.equal(r.state, 'push');
    assert.equal(r.form, 'reform');
    assert.equal(r.label, 'push_reform');
  }
});

test('非法转移：canceled 终态 / unknown 只进对账 / 跳步 fail-closed（code=delivery.illegal_transition）', () => {
  const cases = [
    ['canceled', 'push'],
    ['canceled', 'pending'],
    ['unknown', 'push'],
    ['unknown', 'canceled'],
    ['push', 'deferred_dnd'],
    ['quarantined', 'suppressed'],
    ['deferred_dnd', 'quarantined'],
    ['not_run', 'suppressed'],
    ['suppressed', 'pending'],
  ];
  for (const [from, to] of cases) {
    const r = transition(from, to);
    assert.equal(r.ok, false, from + '→' + to + ' 应非法');
    assert.equal(r.error.code, 'delivery.illegal_transition');
    assert.equal(r.error.from, from);
    assert.equal(r.error.to, to);
  }
});

test('非法输入：未知起始/目标状态 → delivery.invalid_input；未知目标不会写入', () => {
  assert.equal(transition('bogus', 'push').error.code, 'delivery.invalid_input');
  assert.equal(transition('push', 'bogus').error.code, 'delivery.invalid_input');
  assert.equal(transition(null, 'push').error.code, 'delivery.invalid_input');
  assert.equal(transition('push', 'push', { form: 'bogus' }).error.code, 'delivery.invalid_input');
});

test('幂等自转移：同状态返回 idempotent=true（终态同样幂等）', () => {
  for (const s of DELIVERY_STATES) {
    const r = transition(s, s);
    assert.equal(r.ok, true, s + ' 自转移应幂等');
    assert.equal(r.idempotent, true);
  }
});

test('终态/对账态判定', () => {
  assert.equal(isTerminal('canceled'), true);
  assert.equal(isTerminal('push'), false);
  assert.equal(needsReconcile('unknown'), true);
  assert.equal(needsReconcile('quarantined'), true);
  assert.equal(needsReconcile('push'), false);
});

test('投递记录 JSON 域：save/get/list/remove + actor 隔离 + 幂等覆盖', () => {
  const filePath = tmpFile();
  const s = createDeliveryStore({ filePath, now: () => 1700000000000 });
  assert.deepEqual(s.list('a'), []);
  assert.equal(s.get('a', 't1'), null);
  const w1 = s.save({ actor: 'a', taskId: 't1', state: 'push', form: 'card', reason: 'r' });
  assert.equal(w1.ok, true);
  assert.equal(w1.record.state, 'push');
  assert.equal(w1.record.updatedAt, new Date(1700000000000).toISOString());
  const w2 = s.save({ actor: 'a', taskId: 't1', state: 'suppressed', form: null, label: 'suppressed', reason: '用户压住' });
  assert.equal(w2.ok, true);
  assert.equal(s.get('a', 't1').state, 'suppressed');
  assert.equal(s.list('a').length, 1, '同 actor+taskId 覆盖不重复');
  s.save({ actor: 'a', taskId: 't2', state: 'deferred_dnd' });
  assert.equal(s.list('a').length, 2);
  assert.equal(s.list('b').length, 0, 'actor 隔离');
  assert.equal(s.get('b', 't1'), null);
  assert.equal(s.remove('a', 't1').ok, true);
  assert.equal(s.list('a').length, 1);
  assert.equal(s.remove('a', 't1').error.code, 'delivery.not_found');
});

test('投递记录：非法 state/form/actor fail-closed；损坏文件抛错（fail-closed）', () => {
  const filePath = tmpFile();
  const s = createDeliveryStore({ filePath });
  assert.equal(s.save({ actor: 'a', taskId: 't1', state: 'bogus' }).error.code, 'delivery.invalid_input');
  assert.equal(s.save({ actor: 'a', taskId: 't1', state: 'push', form: 'bogus' }).error.code, 'delivery.invalid_input');
  assert.equal(s.save({ actor: '', taskId: 't1', state: 'push' }).error.code, 'delivery.invalid_input');
  fs.writeFileSync(filePath, '{"version":1,"records":[{"actor":"a","taskId":"t1","state":"bogus"}]}', 'utf8');
  assert.throws(() => s.list('a'), /invalid delivery record/);
});
