// B2 #42 自主发问测试：模板选择（信号字段）、拒答 4 类路径、quota 联动（truth 附第 N 次说明）、ask-log 台账。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectSignals, pickQuestion, handleRefusal, REFUSAL_PATHS, createAskLog, ASK_TEMPLATES } from './proactiveAsk.js';

test('detectSignals：句长短/抽象词/时间词/主张句', () => {
  assert.deepEqual(detectSignals('尽快'), { short: true, abstract: true, timeWord: true, claim: false });
  assert.deepEqual(detectSignals('明天上午整理季度报表数据'), { short: false, abstract: false, timeWord: true, claim: false });
  assert.deepEqual(detectSignals('我认为这个方案可行'), { short: false, abstract: false, timeWord: false, claim: true });
  assert.deepEqual(detectSignals('供应商报价大概还行'), { short: false, abstract: true, timeWord: false, claim: false });
  assert.deepEqual(detectSignals(''), { short: false, abstract: false, timeWord: false, claim: false });
});

test('pickQuestion：模板选择——抽象词用概念、句长短不问深挖（轻量跟进）、时间词问时机、主张问依据、兜底确认', () => {
  const a = pickQuestion({ text: '供应商报价大概还行', topic: '供应商报价' });
  assert.equal(a.templateId, 'concept');
  assert.ok(a.question.includes('具体例子'), a.question);
  const s = pickQuestion({ text: '尽快', topic: '尽快' });
  assert.equal(s.templateId, 'concept', '抽象优先于短句');
  const t = pickQuestion({ text: '明天整理季度报表' });
  assert.equal(t.templateId, 'timing');
  assert.ok(t.question.includes('什么时候'), t.question);
  const c = pickQuestion({ text: '我认为这个方案可行' });
  assert.equal(c.templateId, 'evidence');
  assert.ok(c.question.includes('依据'), c.question);
  const f = pickQuestion({ text: '报价单' });
  assert.equal(f.templateId, 'followup', '句长短 → 不问深挖');
  const d = pickQuestion({ text: '把季度报表整理好发我一份' });
  assert.equal(d.templateId, 'confirm');
  assert.equal(a.rule, '规则版发问（模板+信号规则，非真实 AI 判断）');
  assert.equal(a.phase, 'accommodate');
});

test('pickQuestion：quota 联动——truth 阶段附「第 N 次」说明', () => {
  const acc = pickQuestion({ text: '尽快', quota: { phase: 'accommodate', timesAsked: 2 } });
  assert.equal(acc.phase, 'accommodate');
  assert.equal(acc.note, '');
  const truth = pickQuestion({ text: '尽快', quota: { phase: 'truth', timesAsked: 3 } });
  assert.equal(truth.phase, 'truth');
  assert.equal(truth.note, '第 3 次问同一主题：必须说真话');
  const n4 = pickQuestion({ text: 'x', quota: { phase: 'truth', timesAsked: 4 } });
  assert.ok(n4.note.includes('第 4 次'));
});

test('handleRefusal：4 类路径动作与非法类型拒绝', () => {
  assert.deepEqual(handleRefusal({ type: 'direct', topic: 'X' }), {
    ok: true, type: 'direct', topic: 'X', action: 'remember_boundary',
    note: REFUSAL_PATHS.direct.note, rule: '规则版拒答处理（非真实 AI 判断）',
  });
  assert.equal(handleRefusal({ type: 'polite' }).action, 'rephrase_angle');
  assert.equal(handleRefusal({ type: 'distract' }).action, 'save_position_no_followup');
  assert.equal(handleRefusal({ type: 'silent' }).action, 'reschedule_not_repeat');
  const bad = handleRefusal({ type: 'shout' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'invalid_input');
});

test('createAskLog：追加/读取/损坏 fail-closed', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'asklog-'));
  const filePath = path.join(dir, 'ask-log.json');
  const log = createAskLog({ filePath });
  const a = log.append('alice', { topic: 'X', refusal_type: 'direct', action: 'remember_boundary', note: 'n' });
  assert.equal(a.ok, true);
  assert.equal(a.entry.id, 'ask-0');
  const list = log.list();
  assert.equal(list.ok, true);
  assert.equal(list.entries.length, 1);
  assert.equal(list.entries[0].actor, 'alice');
  fs.writeFileSync(filePath, 'broken');
  assert.equal(log.list().ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
});
