// personAtlas.test.mjs —— B2.5 #61 人群图谱 L0-L3 测试。
// 覆盖：空态四层 null+note、L0/L1 自述写入后快照读到、L2 minObs 门槛（未达 null/达到落值）、
//       L3 实时合成（scene+最新信号联动，精力/专注 null）、updateFromObservation 累计、非法自述拒绝。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { atlasSnapshot, recordSelfStatement, updateFromObservation } from './personAtlas.js';
import { createProfileStore } from './personProfile.js';
import { createSceneStore } from './sceneContext.js';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-'));
  const profileStore = createProfileStore({ filePath: path.join(dir, 'p.json'), now: () => 1700000000000 });
  const sceneStore = createSceneStore({ filePath: path.join(dir, 's.json'), now: () => 1700000000000 });
  return { profileStore, sceneStore };
}

test('空态：四层全 null + note 与 rule', () => {
  const { profileStore, sceneStore } = setup();
  const a = atlasSnapshot({ profileStore, sceneStore, actor: 'u1' });
  assert.equal(a.object, 'atlas');
  assert.equal(a.rule, '人群图谱（规则版）· 各层无证据为 null 不猜测');
  assert.equal(a.sampleCount, 0);
  assert.deepEqual(a.L0.cause, { power: null, encouragement: null, pressure: null });
  assert.equal(a.L0.note, '仅用户自述，绝不推断');
  assert.equal(a.L1.fourSelf, null);
  assert.ok(a.L1.note.includes('红线4'));
  assert.deepEqual(a.L2.trait, { cognitiveNeed: null, openness: null, conscientiousness: null, rhythm: null });
  assert.ok(a.L2.note.includes('样本不足'));
  assert.deepEqual(a.L3.state, { emotion: null, context: null, energy: null, focus: null });
  assert.ok(a.L3.note.includes('实时合成'));
});

test('L0/L1 自述写入：快照读到，note 标注用户自述', () => {
  const { profileStore, sceneStore } = setup();
  const r1 = recordSelfStatement(profileStore, 'u1', { layer: 'L1', fourSelf: '真我' });
  assert.equal(r1.ok, true);
  const r0 = recordSelfStatement(profileStore, 'u1', { layer: 'L0', cause: { power: '权力主导', pressure: '高压' } });
  assert.equal(r0.ok, true);
  const a = atlasSnapshot({ profileStore, sceneStore, actor: 'u1' });
  assert.equal(a.L1.fourSelf, '真我');
  assert.equal(a.L1.note, '用户自述（四我卡位）');
  assert.equal(a.L0.cause.power, '权力主导');
  assert.equal(a.L0.cause.pressure, '高压');
  assert.equal(a.L0.cause.encouragement, null);
});

test('L2 minObs 门槛：未达不落值（null），达到后按弱先验落值', () => {
  const { profileStore, sceneStore } = setup();
  const pattern = '这件事的意义在于长期的认知边界与共识';
  for (let i = 0; i < 4; i++) updateFromObservation(profileStore, 'u1', { signals: { tone: null, length: 'long', abstraction: 'abstract', rhythm: null } });
  let a = atlasSnapshot({ profileStore, sceneStore, actor: 'u1' });
  assert.equal(a.sampleCount, 4);
  assert.equal(a.L2.trait.cognitiveNeed, null, '4/5 未达门槛不落值');
  assert.ok(a.L2.note.includes('4/5'));
  updateFromObservation(profileStore, 'u1', { signals: { tone: null, length: 'long', abstraction: 'abstract', rhythm: null } });
  a = atlasSnapshot({ profileStore, sceneStore, actor: 'u1' });
  assert.equal(a.sampleCount, 5);
  assert.equal(a.L2.trait.cognitiveNeed, 'conceptual', '5/5 达到门槛按抽象占比落值');
  assert.ok(a.L2.note.includes('弱先验'));
});

test('L3 实时合成：scene + 最新信号联动；精力/专注恒 null', () => {
  const { profileStore, sceneStore } = setup();
  sceneStore.set('u1', 'commute');
  updateFromObservation(profileStore, 'u1', { signals: { tone: 'strong', length: 'long', abstraction: 'abstract', rhythm: null } });
  const a = atlasSnapshot({ profileStore, sceneStore, actor: 'u1' });
  assert.equal(a.L3.state.context, 'commute');
  assert.equal(a.L3.state.emotion, 'elevated');
  assert.equal(a.L3.state.energy, null);
  assert.equal(a.L3.state.focus, null);
});

test('非法自述拒绝：坏 layer / 空 fourSelf / 空 L0', () => {
  const { profileStore } = setup();
  assert.equal(recordSelfStatement(profileStore, 'u1', { layer: 'L2', x: 1 }).ok, false);
  assert.equal(recordSelfStatement(profileStore, 'u1', { layer: 'L1', fourSelf: '  ' }).ok, false);
  assert.equal(recordSelfStatement(profileStore, 'u1', { layer: 'L0', cause: {} }).ok, false);
  const ok = recordSelfStatement(profileStore, 'u1', { layer: 'L1', fourSelf: '自我' });
  assert.equal(ok.ok, true);
});

test('观察累计上限与 actor 隔离（复用 profileStore 语义）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-'));
  const profileStore = createProfileStore({ filePath: path.join(dir, 'p.json'), now: () => 1700000000000, maxObservations: 3 });
  for (let i = 0; i < 5; i++) updateFromObservation(profileStore, 'u1', { signals: { tone: null } });
  assert.equal(profileStore.get('u1').observations.length, 3, '上限裁剪');
  assert.equal(profileStore.get('u2').observations.length, 0, 'actor 隔离');
});

test('快照纯读：不改 store 内容', () => {
  const { profileStore, sceneStore } = setup();
  updateFromObservation(profileStore, 'u1', { signals: { tone: 'mild' } });
  const before = JSON.stringify(profileStore.get('u1'));
  atlasSnapshot({ profileStore, sceneStore, actor: 'u1' });
  assert.equal(JSON.stringify(profileStore.get('u1')), before);
});
