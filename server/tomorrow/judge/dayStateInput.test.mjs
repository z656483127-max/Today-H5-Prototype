// dayStateInput.test.mjs —— day_state → judge 输入增量验收（纯函数、零 IO、零模型调用）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { dayStateToJudge } from './dayStateInput.js';

test('G4 关系：relationRecent.persons → relationPersons 补充，过滤非字符串，保留 existing 原键', () => {
  const out = dayStateToJudge({
    dayStateValues: { relationRecent: { persons: ['张总', null, '', '小李'], channel: 'chat', at: '2026-11-30T10:00:00.000Z' } },
    existing: { context: 'work', relation: 'core' },
  });
  assert.deepEqual(out.relationPersons, ['张总', '小李']);
  assert.equal(out.relation, 'core', '不覆盖已有关系层级');
  assert.equal(out.context, 'work');
});

test('G4 关系：与已有 relationPersons 合并去重', () => {
  const out = dayStateToJudge({
    dayStateValues: { relationRecent: { persons: ['小李', '小王'] } },
    existing: { relationPersons: ['小李', '老周'] },
  });
  assert.deepEqual(out.relationPersons, ['小李', '老周', '小王']);
});

test('G6 容量：累/没睡好 → tight；已设容量（含 null）不覆盖', () => {
  assert.equal(dayStateToJudge({ dayStateValues: { bodyState: { value: '没睡好' } } }).capacity, 'tight');
  assert.equal(dayStateToJudge({ dayStateValues: { bodyState: { value: '好累' } } }).capacity, 'tight');
  assert.equal(dayStateToJudge({ dayStateValues: { bodyState: { value: '浑身没劲' } } }).capacity, 'tight');
  assert.equal(dayStateToJudge({ dayStateValues: { bodyState: { value: '没睡好' } }, existing: { capacity: 'ok' } }).capacity, 'ok', '显式容量不被覆盖');
  assert.equal(dayStateToJudge({ dayStateValues: { bodyState: { value: '没睡好' } }, existing: { capacity: null } }).capacity, 'tight', 'null 视为未设');
  assert.equal(dayStateToJudge({ dayStateValues: { bodyState: { value: '心情不错' } } }).capacity, undefined, '非累/没睡好不倾向');
});

test('G5 语气：亲口说的情绪 → soft:true；无情绪不产信号', () => {
  assert.equal(dayStateToJudge({ dayStateValues: { mood: { value: '焦虑', at: '2026-11-30T08:00:00.000Z' } } }).soft, true);
  assert.equal(dayStateToJudge({ dayStateValues: {} }).soft, undefined);
  assert.equal(dayStateToJudge({ dayStateValues: { mood: { value: '' } } }).soft, undefined);
});

test('G7 时机：interrupted ≥2 → later + 今天少打扰；不足 2 不变；已设时机不覆盖', () => {
  const a = dayStateToJudge({ dayStateValues: { interrupted: { count: 2 } } });
  assert.equal(a.timing, 'later');
  assert.equal(a.timingWhy, '今天少打扰');
  assert.equal(dayStateToJudge({ dayStateValues: { interrupted: { count: 1 } } }).timing, undefined);
  const b = dayStateToJudge({ dayStateValues: { interrupted: { count: 3 } }, existing: { timing: 'no' } });
  assert.equal(b.timing, 'no', '显式时机不被覆盖');
  assert.equal(b.timingWhy, undefined);
});

test('合并：四项同时命中全量合并（existing 打底 + 增量覆盖）', () => {
  const out = dayStateToJudge({
    dayStateValues: {
      relationRecent: { persons: ['小王'] },
      bodyState: { value: '太累' },
      mood: { value: '低落' },
      interrupted: { count: 4 },
    },
    existing: { context: 'home' },
  });
  assert.deepEqual(out, { context: 'home', relationPersons: ['小王'], capacity: 'tight', soft: true, timing: 'later', timingWhy: '今天少打扰' });
});

test('纯度：不修改入参；空输入返回独立新对象', () => {
  const dayStateValues = { relationRecent: { persons: ['甲'] }, bodyState: { value: '累死' }, mood: { value: '烦躁' }, interrupted: { count: 2 } };
  const existing = { capacity: 'full', timing: 'yes' };
  const before = JSON.stringify({ dayStateValues, existing });
  const out = dayStateToJudge({ dayStateValues, existing });
  assert.equal(JSON.stringify({ dayStateValues, existing }), before, '入参不被修改');
  assert.notEqual(out, existing, '返回新对象而非原引用');
  assert.deepEqual(dayStateToJudge(), {});
  assert.deepEqual(dayStateToJudge({ existing: { context: 'work' } }), { context: 'work' });
});
