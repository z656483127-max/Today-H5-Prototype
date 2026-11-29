// capacityInfer.test.mjs — B2 #49 容量推断纯函数测试（无副作用；日志用临时目录）。
// 覆盖：三档全分支 + 边界（pending=5 满 / pending=3 紧 / done=8 满 / scene=rest 够）、basis 只列事实、
//      非法输入 fail-closed、capacityNoteOf 衔接 #63 注记（满→one / 紧→保持 / 够→不改）、日志 JSON 域 CRUD 与损坏 fail-closed。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CAPACITY_LEVELS,
  CAPACITY_LABEL,
  CAPACITY_THRESHOLDS,
  CAPACITY_SCENES,
  inferCapacity,
  capacityNoteOf,
  createCapacityLog,
} from './capacityInfer.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cap-')), 'capacity-log.json');

test('常量：三档/标签/阈值/场景与 #38 场景枚举对齐', () => {
  assert.deepEqual([...CAPACITY_LEVELS], ['enough', 'tight', 'full']);
  assert.deepEqual({ ...CAPACITY_LABEL }, { enough: '够', tight: '紧', full: '满' });
  assert.deepEqual({ ...CAPACITY_THRESHOLDS }, { pendingFull: 5, pendingTight: 3, doneFull: 8 });
  assert.deepEqual([...CAPACITY_SCENES], ['work', 'commute', 'home', 'rest']);
});

test('三档规则：够 / 紧 / 满（含边界值）', () => {
  const enough = inferCapacity({ pendingCount: 0, todayDoneCount: 0, scene: 'work', hour: 10 });
  assert.equal(enough.ok, true);
  assert.equal(enough.capacity, 'enough');
  assert.equal(enough.label, '够');

  const tight3 = inferCapacity({ pendingCount: 3, todayDoneCount: 0, scene: 'work', hour: 10 });
  assert.equal(tight3.capacity, 'tight');
  const tight4 = inferCapacity({ pendingCount: 4, todayDoneCount: 0, scene: 'work', hour: 10 });
  assert.equal(tight4.capacity, 'tight');

  const full5 = inferCapacity({ pendingCount: 5, todayDoneCount: 0, scene: 'work', hour: 10 });
  assert.equal(full5.capacity, 'full', 'pending=5 边界→满');
  const fullDone8 = inferCapacity({ pendingCount: 0, todayDoneCount: 8, scene: 'work', hour: 10 });
  assert.equal(fullDone8.capacity, 'full', 'done=8 边界→满');
  const done7 = inferCapacity({ pendingCount: 0, todayDoneCount: 7, scene: 'work', hour: 10 });
  assert.equal(done7.capacity, 'enough');
});

test('scene=rest 优先→够（即使计数超阈值）', () => {
  const r = inferCapacity({ pendingCount: 10, todayDoneCount: 20, scene: 'rest', hour: 23 });
  assert.equal(r.capacity, 'enough');
  assert.match(r.reason, /休息/);
  // 其它场景不覆盖满/紧
  assert.equal(inferCapacity({ pendingCount: 10, todayDoneCount: 0, scene: 'commute' }).capacity, 'full');
  assert.equal(inferCapacity({ pendingCount: 3, todayDoneCount: 0, scene: 'home' }).capacity, 'tight');
});

test('basis 只列输入事实（不推断），thresholds/rule/honesty 诚实标注', () => {
  const r = inferCapacity({ pendingCount: 4, todayDoneCount: 2, scene: 'commute', hour: 9 });
  assert.deepEqual(r.basis, { pendingCount: 4, todayDoneCount: 2, scene: 'commute', hour: 9 });
  assert.deepEqual(Object.keys(r.basis).sort(), ['hour', 'pendingCount', 'scene', 'todayDoneCount']);
  assert.equal(r.thresholds.pendingFull, 5);
  assert.match(r.rule, /规则版容量推断/);
  assert.match(r.honesty, /非真实精力感知/);
  assert.match(r.honesty, /不做能力判断/);
  assert.ok(!/精力(好|差)|专注力(不行|差)|能力(丧失|不行)/.test(r.reason), 'reason 不得输出能力判断：' + r.reason);
});

test('非法输入 fail-closed（code=capacity.invalid_input）', () => {
  const bad = [
    null, undefined, 'x', [],
    { pendingCount: -1, todayDoneCount: 0 },
    { pendingCount: 1.5, todayDoneCount: 0 },
    { pendingCount: '3', todayDoneCount: 0 },
    { pendingCount: 0, todayDoneCount: -2 },
    { pendingCount: 0, todayDoneCount: 0, scene: 'bogus' },
    { pendingCount: 0, todayDoneCount: 0, hour: 24 },
    { pendingCount: 0, todayDoneCount: 0, hour: -1 },
    { pendingCount: 0, todayDoneCount: 0, hour: 1.2 },
  ];
  for (const input of bad) {
    const r = inferCapacity(input);
    assert.equal(r.ok, false, JSON.stringify(input));
    assert.equal(r.error.code, 'capacity.invalid_input');
  }
  // hour 可省略/null；scene 可省略（默认 work）
  assert.equal(inferCapacity({ pendingCount: 0, todayDoneCount: 0 }).capacity, 'enough');
  assert.equal(inferCapacity({ pendingCount: 0, todayDoneCount: 0, hour: null }).ok, true);
});

test('capacityNoteOf：满→一句话（changed=true，注明整合挂接、不改 briefForm）', () => {
  const r = capacityNoteOf('full', { form: 'full' });
  assert.equal(r.ok, true);
  assert.equal(r.form, 'one');
  assert.equal(r.changed, true);
  assert.match(r.note, /一句话/);
  assert.match(r.note, /整合批挂接/);
  assert.match(r.note, /不改 briefForm\.js/);
  assert.match(r.reasonSuffix, /容量=满/);
  assert.equal(r.integration.target, 'briefForm.selectForm');
  assert.equal(r.integration.status, 'pending');
  // 已经是 one → 不改
  const same = capacityNoteOf('full', { form: 'one' });
  assert.equal(same.form, 'one');
  assert.equal(same.changed, false);
  // form 缺省 → 建议 one
  assert.equal(capacityNoteOf('full').form, 'one');
});

test('capacityNoteOf：紧→保持简报（不改 form）；够→不改', () => {
  const tight = capacityNoteOf('tight', { form: 'conclusion' });
  assert.equal(tight.form, 'conclusion');
  assert.equal(tight.changed, false);
  assert.match(tight.note, /保持简报/);
  assert.match(tight.reasonSuffix, /容量=紧/);
  const enough = capacityNoteOf('enough', { form: 'card' });
  assert.equal(enough.form, 'card');
  assert.equal(enough.changed, false);
  assert.equal(enough.note, null);
  assert.equal(enough.reasonSuffix, '');
  assert.equal(capacityNoteOf('enough').form, null);
});

test('capacityNoteOf：非法容量 fail-closed', () => {
  for (const c of [null, '', 'bogus', 0]) {
    const r = capacityNoteOf(c);
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'capacity.invalid_input');
  }
});

test('容量日志 JSON 域：record/list + actor 隔离 + 上限裁剪 + 非法输入', () => {
  const filePath = tmpFile();
  const log = createCapacityLog({ filePath, now: () => 1700000000000, max: 3 });
  assert.deepEqual(log.list('a').entries, []);
  const r1 = log.record({ actor: 'a', capacity: 'tight', pendingCount: 3, todayDoneCount: 1, scene: 'work', hour: 10, basis: { pendingCount: 3 } });
  assert.equal(r1.ok, true);
  assert.equal(r1.entry.at, new Date(1700000000000).toISOString());
  log.record({ actor: 'b', capacity: 'full' });
  log.record({ actor: 'a', capacity: 'enough' });
  log.record({ actor: 'a', capacity: 'full' });
  log.record({ actor: 'a', capacity: 'tight' });
  const a = log.list('a');
  assert.equal(a.entries.length, 3, 'max 裁剪到 3');
  assert.equal(a.entries[a.entries.length - 1].capacity, 'tight');
  assert.equal(log.list('b').entries.length, 1, 'actor 隔离');
  assert.equal(log.record({ actor: '', capacity: 'full' }).error.code, 'capacity.invalid_input');
  assert.equal(log.record({ actor: 'a', capacity: 'bogus' }).error.code, 'capacity.invalid_input');
});

test('容量日志：损坏文件 fail-closed', () => {
  const filePath = tmpFile();
  const log = createCapacityLog({ filePath });
  fs.writeFileSync(filePath, '{"version":1,"entries":[{"actor":"a","capacity":"bogus"}]}', 'utf8');
  assert.throws(() => log.list('a'), /invalid capacity entry/);
});
