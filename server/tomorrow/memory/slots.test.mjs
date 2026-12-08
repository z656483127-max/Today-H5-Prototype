// 记忆槽位对账：搬家/换工作/改名/饮食计划——新说法让旧记忆失效或标出过时（不删、可追溯）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { slotsOf, slotValues, reconcileSlots, factTextWithSlotNote } from './slots.js';
import { createMemoryStore } from '../memory.js';

test('槽位识别：日常自述', () => {
  assert.deepEqual(slotsOf('我叫小林，在杭州做产品经理').sort(), ['city', 'job', 'name']);
  assert.deepEqual(slotsOf('用户已搬到上海居住。'), ['city']);
  assert.deepEqual(slotsOf('我最近在减肥，晚上不吃主食'), ['diet']);
  assert.deepEqual(slotsOf('我对花生过敏'), [], '过敏是累加的事实，不是会被替换的槽');
});

test('对账判定：全覆盖 supersede / 部分 outdate / 无关 null', () => {
  assert.deepEqual(reconcileSlots('我搬到上海了', '我住在杭州'), { op: 'supersede', slots: ['city'] });
  assert.deepEqual(reconcileSlots('我搬到上海了', '我叫小林，在杭州做产品经理'), { op: 'outdate', slots: ['city'] });
  assert.equal(reconcileSlots('我对花生过敏', '我住在杭州'), null);
  assert.equal(factTextWithSlotNote({ text: '我叫小林，在杭州做产品经理', outdatedSlots: ['city'] }), '我叫小林，在杭州做产品经理（其中所在城市已有更新说法，以新的为准）');
});

test('记忆库：搬家后旧住址失效（不删、不再可见），组合旧记忆保留并标过时；他人与非 self 不受影响', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-slots-'));
  let t = Date.parse('2026-12-01T03:00:00Z');
  const m = createMemoryStore({ filePath: path.join(dir, 'memory.json'), now: () => t, fts: false });
  const save = (actor, text, extra = {}) => m.save(actor, { text, scope: 'global', certainty: 'confirmed', ...extra });
  const combo = save('u1', '我叫小林，在杭州做产品经理').fact;
  const home = save('u1', '我住在杭州').fact; // 后说的单条住址：组合记忆的城市标过时（不整体失效）
  save('u2', '我住在杭州');
  save('u1', '我妈住在杭州', { subject: 'other' });
  t += 60_000;
  const r = save('u1', '用户已搬到上海居住。');
  assert.deepEqual(r.slotUpdates.map((u) => u.op).sort(), ['outdate', 'supersede']);
  const texts = (actor) => m.list({ actor, scope: 'global' }).items.map((f) => f.text).sort();
  assert.ok(!texts('u1').includes('我住在杭州'), '旧住址不再可见');
  assert.ok(texts('u1').includes('我叫小林，在杭州做产品经理'), '组合记忆保留（名字/工作不丢）');
  assert.ok(texts('u1').includes('我妈住在杭州'), '别人的住址不受影响');
  assert.deepEqual(texts('u2'), ['我住在杭州'], '他人不受影响');
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'memory.json'), 'utf8'));
  const oldHome = raw.facts.find((f) => f.factId === home.factId);
  assert.equal(oldHome.supersededBy, r.fact.factId, '失效不删，可追溯到新说法');
  assert.deepEqual(raw.facts.find((f) => f.factId === combo.factId).outdatedSlots, ['city']);
});

test('「在X做/上班」的X是单位不是城市：不误判城市槽、不把住址判失效（cc 2026-12-08 B4 真机交叉验证）', () => {
  assert.deepEqual(slotValues('我在一家电商公司做产品经理'), { job: '产品经理' });
  assert.equal(reconcileSlots('我在一家电商公司做产品经理', '我住在杭州西湖区'), null);
  assert.deepEqual(slotValues('我在公司上班'), {});
  assert.deepEqual(slotValues('我现在在杭州上班'), { city: '杭州' }, '「现在在」不把「在」吃进城市名');
  assert.equal(reconcileSlots('我现在在杭州上班', '我在杭州工作'), null, '同城复述不算更新');
  assert.equal(reconcileSlots('我搬到上海了', '我住在杭州西湖区').op, 'supersede');
});
