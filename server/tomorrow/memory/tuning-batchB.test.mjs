// 批次 B 测试（2026-12-13）：一致意图优先（直写口径）+ 动态调配底座（tuning）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoCommitEnabled, splitForCommit, noRecordTurn } from './autoCommit.js';
import { TUNING_DEFAULTS, readTuning, tuningSnapshot } from './tuning.js';
import { assembleSystemDynamic } from './inject.js';

const FACT = (extra = {}) => ({ text: '我不吃辣', certainty: 'stated', subject: 'self', type: 'fact', evidence: '我不吃辣', ...extra });

test('意图优先（对齐 classifier.txt「存储意图不可被覆盖」）：自述直写进 commit，推断/问句/别再提仍待确认', () => {
  const { commit, pending } = splitForCommit([FACT()], '我不吃辣');
  assert.equal(commit.length, 1, '自述 stated 直写');
  assert.equal(pending.length, 0);
  const inferred = splitForCommit([FACT({ certainty: 'inferred' })], '我不吃辣');
  assert.equal(inferred.commit.length, 0, '推断不直写');
  assert.equal(inferred.pending.length, 1);
  const question = splitForCommit([FACT({ text: '我不吃辣吗？' })], '我不吃辣吗？');
  assert.equal(question.commit.length, 0, '问句不直写');
  const remind = splitForCommit([FACT({ text: '提醒我明天买辣条', type: 'taboo' })], '提醒我明天买辣条');
  assert.equal(remind.commit.length, 0, '禁忌/提醒模板不直写');
});

test('「别记/忘掉」整轮不记：noRecordTurn 命中且不落 commit', () => {
  assert.equal(noRecordTurn('忘掉这个，我离婚了'), true);
  const { commit } = splitForCommit([FACT({ text: '我离婚了' })], '忘掉这个，我离婚了');
  assert.equal(commit.length, 0);
});

test('直写开关口径：TOMORROW_MEMORY_AUTO_COMMIT=1 开；候选管线开启时不算开（两开关同开不生效）', () => {
  const env = { TOMORROW_MEMORY_AUTO_COMMIT: '1' };
  assert.equal(autoCommitEnabled(env), true);
  assert.equal(autoCommitEnabled({}), false);
  assert.equal(autoCommitEnabled({ TOMORROW_MEMORY_AUTO_COMMIT: '1', TOMORROW_CANDIDATE_PIPELINE_ENABLED: '1' }), false);
});

test('动态调配：未配=默认值（行为逐字不变）；JSON 覆盖生效；越界夹边界并标记 clamped', () => {
  const def = readTuning({});
  assert.deepEqual(def.values ? def.values : Object.fromEntries(Object.keys(TUNING_DEFAULTS).map((k) => [k, def[k]])), { ...TUNING_DEFAULTS });
  assert.equal(def.source, 'default');
  const env = readTuning({ TOMORROW_MEMORY_TUNING: '{"residentAboutYou":3,"indexLines":120}' });
  assert.equal(env.residentAboutYou, 3);
  assert.equal(env.indexLines, 120);
  assert.equal(env.source, 'env');
  const over = readTuning({ TOMORROW_MEMORY_TUNING: '{"residentAboutYou":999,"dynamicChars":1}' });
  assert.equal(over.residentAboutYou, 50, '夹到上界');
  assert.equal(over.dynamicChars, 800, '夹到下界');
  assert.equal(over.clamped, true);
  const bad = readTuning({ TOMORROW_MEMORY_TUNING: '{not json' });
  assert.equal(bad.clamped, true);
  assert.equal(bad.residentAboutYou, TUNING_DEFAULTS.residentAboutYou, '非法 JSON 回落默认');
});

test('动态调配接到注入：调小常驻上限后注入常驻条数真的变少', () => {
  const facts = Array.from({ length: 6 }, (_, i) => ({
    factId: 'f' + i, text: '偏好' + i, certainty: 'stated', subject: 'self', type: 'fact', topic: '',
  }));
  const prev = process.env.TOMORROW_MEMORY_TUNING;
  try {
    const base = assembleSystemDynamic({ residents: facts, allFacts: facts, nowText: 't' });
    const tight = (() => { process.env.TOMORROW_MEMORY_TUNING = '{"residentAboutYou":2}'; return assembleSystemDynamic({ residents: facts, allFacts: facts, nowText: 't' }); })();
    assert.ok(tight.stats.residentCount < base.stats.residentCount, '常驻条数随调配变小');
  } finally {
    if (prev === undefined) delete process.env.TOMORROW_MEMORY_TUNING; else process.env.TOMORROW_MEMORY_TUNING = prev;
  }
});

test('面板快照：值/默认/边界齐全', () => {
  const snap = tuningSnapshot({ TOMORROW_MEMORY_TUNING: '{"indexLines":20}' });
  assert.equal(snap.ok, true);
  assert.equal(snap.values.indexLines, 20);
  assert.equal(snap.defaults.indexLines, 40);
  assert.deepEqual(snap.bounds.indexLines, { min: 5, max: 200 });
});
