// personProfile.test.mjs —— B2 #39 人群四层推断纯函数测试（保守 null 红线4）。
// 覆盖：状态层 情绪/场合 联动（精力/专注恒 null）、表现层 <minObs 全 null 与 ≥minObs 推导、
//       结构层 样本不足 null 且仅认用户自述、成因层 绝不推断仅存自述、空态全 null、不 mutate、store 累计与损坏 fail-closed。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPersonProfile, createProfileStore, DEFAULT_MIN_OBS } from './personProfile.js';
import { extractSignals } from './signalExtract.js';

const obs = (n, pattern) => Array.from({ length: n }, (_, i) => ({ date: '2026-11-2' + (i % 10) + 'T10:00:00.000Z', signals: extractSignals({ text: pattern }).signals }));

test('状态层：情绪=tone 联动、场合=scene 联动；精力/专注恒 null（无证据不猜）', () => {
  const p = buildPersonProfile({
    signals: { signals: { tone: 'strong', length: 'long', abstraction: 'abstract', rhythm: null }, confidence: 'high' },
    scene: 'rest',
  });
  assert.equal(p.state.emotion, 'elevated');
  assert.equal(p.state.context, 'rest');
  assert.equal(p.state.energy, null);
  assert.equal(p.state.focus, null);
});

test('状态层：无信号无 scene → 全 null', () => {
  const p = buildPersonProfile({});
  assert.deepEqual(p.state, { emotion: null, context: null, energy: null, focus: null });
});

test('表现层：<minObs 观察 → 认知需求/节律 null（保守）', () => {
  const p = buildPersonProfile({ observations: obs(4, '这件事的意义在于长期的认知边界'), minObs: 5 });
  assert.equal(p.trait.cognitiveNeed, null);
  assert.equal(p.trait.rhythm, null);
  assert.equal(p.trait.openness, null);
  assert.equal(p.trait.conscientiousness, null);
  assert.equal(p.sampleCount, 4);
});

test('表现层：≥minObs 观察 → 认知需求按抽象占比推导，节律按去重天数', () => {
  const mixed = [
    ...obs(3, '这件事的意义在于长期的认知边界与共识'),
    ...obs(2, '明天上午10点开会，把表格发给客户'),
  ];
  const p = buildPersonProfile({ observations: mixed, minObs: 5 });
  assert.equal(p.sampleCount, 5);
  assert.ok(['conceptual', 'concrete', 'mixed'].includes(p.trait.cognitiveNeed));
  assert.ok(['regular', 'irregular'].includes(p.trait.rhythm));
});

test('结构层：样本不足一律 null（红线4）；仅认用户自述', () => {
  assert.equal(buildPersonProfile({ observations: obs(10, 'x') }).structure.fourSelf, null);
  const p = buildPersonProfile({ selfStatements: { fourSelf: '真我' } });
  assert.equal(p.structure.fourSelf, '真我');
});

test('成因层：绝不推断——无自述恒 null，有自述仅透传', () => {
  const none = buildPersonProfile({ observations: obs(20, 'x') });
  assert.deepEqual(none.cause, { power: null, encouragement: null, pressure: null });
  const p = buildPersonProfile({ selfStatements: { cause: { power: '权力主导', encouragement: null, pressure: '高压' } } });
  assert.equal(p.cause.power, '权力主导');
  assert.equal(p.cause.encouragement, null);
  assert.equal(p.cause.pressure, '高压');
});

test('空态全 null + rule 与 minObs 字段', () => {
  const p = buildPersonProfile({});
  assert.equal(p.rule, '规则版推断·样本不足为 null 不猜测');
  assert.equal(p.minObs, DEFAULT_MIN_OBS);
  assert.deepEqual(p.state, { emotion: null, context: null, energy: null, focus: null });
  assert.deepEqual(p.trait, { cognitiveNeed: null, openness: null, conscientiousness: null, rhythm: null });
  assert.equal(p.structure.fourSelf, null);
});

test('纯函数：输入不被改写', () => {
  const input = { signals: { signals: { tone: 'mild' } }, scene: 'work', observations: obs(2, 'x'), selfStatements: { fourSelf: '自我' } };
  const frozen = JSON.stringify(input);
  buildPersonProfile(input);
  assert.equal(JSON.stringify(input), frozen);
});

test('store：观察累计上限、actor 隔离、自述写入、损坏 fail-closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'profile-'));
  const file = path.join(dir, 'p.json');
  const store = createProfileStore({ filePath: file, now: () => 1700000000000, maxObservations: 3 });
  assert.deepEqual(store.get('u1').observations, []);
  store.appendObservation('u1', { signals: { tone: 'mild' } });
  store.appendObservation('u1', { signals: { tone: 'strong' } });
  store.appendObservation('u1', { signals: { tone: null } });
  store.appendObservation('u1', { signals: { tone: 'mild' } });
  assert.equal(store.get('u1').observations.length, 3, '上限裁剪');
  assert.equal(store.get('u2').observations.length, 0, '异 actor 隔离');
  const r = store.setSelfStatements('u1', { fourSelf: '真我', cause: { power: '权力' } });
  assert.equal(r.selfStatements.fourSelf, '真我');
  assert.equal(store.get('u1').selfStatements.cause.power, '权力');
  fs.writeFileSync(file, '{broken', 'utf8');
  assert.throws(() => createProfileStore({ filePath: file }).get('u1'));
});
