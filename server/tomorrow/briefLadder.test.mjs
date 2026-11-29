// B2.5 #56 长度阶梯：三档映射/容量强制 one/truncate 不截词/非法输入。
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { LADDERS, ladderOf, truncate } = await import('./briefLadder.js');

const text = {
  conclusion: '明天上午整理项目方案，下午联系供应商确认报价',
  evidence: ['原文：明天上午整理项目方案，下午联系供应商确认报价'],
  uncertainties: ['未提供具体时间点（仅到时段），未自动补出精确时间'],
};

test('B2.5 ladderOf：三档映射（one≤40 字 / brief 三段 / full 全文 / card·voice→full）', () => {
  const one = ladderOf({ form: 'one', text });
  assert.equal(one.ok, true);
  assert.equal(one.tier, 'one');
  assert.ok(one.ladder.one.length <= 40, '一句话 ≤40 字');
  const brief = ladderOf({ form: 'conclusion', text });
  assert.equal(brief.tier, 'brief');
  assert.equal(typeof brief.ladder.brief.conclusion, 'string');
  assert.equal(typeof brief.ladder.brief.evidence, 'string');
  assert.equal(typeof brief.ladder.brief.uncertainty, 'string');
  const full = ladderOf({ form: 'full', text });
  assert.equal(full.tier, 'full');
  assert.equal(full.ladder.full.conclusion, text.conclusion);
  assert.deepEqual(full.ladder.full.evidence, text.evidence);
  assert.equal(ladderOf({ form: 'card', text }).tier, 'full');
  assert.equal(ladderOf({ form: 'voice', text }).tier, 'full');
  assert.deepEqual(LADDERS, ['one', 'brief', 'full']);
});

test('B2.5 ladderOf：capacity=full 强制 one（integration 挂接 capacityNoteOf）', () => {
  const r = ladderOf({ form: 'full', capacity: 'full', text });
  assert.equal(r.ok, true);
  assert.equal(r.tier, 'one', '满 → 强制一句话（原形态 full）');
  assert.equal(r.capacity.forced, true);
  assert.ok(r.capacity.reasonSuffix.includes('容量=满'));
  assert.ok(r.capacity.integration.status === 'applied-in-ladder', 'integration 状态挂接');
  const o = ladderOf({ form: 'one', capacity: 'full', text });
  assert.equal(o.tier, 'one');
  const t = ladderOf({ form: 'full', capacity: 'tight', text });
  assert.equal(t.tier, 'full', '紧 → 不改档');
  assert.equal(t.capacity.forced, false);
  assert.ok(t.capacity.reasonSuffix.includes('保持简报'));
  const e = ladderOf({ form: 'full', capacity: 'enough', text });
  assert.equal(e.tier, 'full', '够 → 不改档');
  assert.equal(e.capacity.forced, false);
});

test('B2.5 ladderOf：brief 缺依据/不确定显式 null（不编造）', () => {
  const r = ladderOf({ form: 'conclusion', text: { conclusion: '只有结论', evidence: [], uncertainties: [] } });
  assert.equal(r.ok, true);
  assert.equal(r.ladder.brief.evidence, null);
  assert.equal(r.ladder.brief.uncertainty, null);
});

test('B2.5 truncate：按句切不截词、始终 ≤maxLen', () => {
  const long = '第一句话说完。第二句继续很长很长。第三句结尾。';
  const t = truncate(long, 12);
  assert.ok(t.length <= 12);
  assert.ok(t.endsWith('。') || t.endsWith('！') || t.endsWith('？'), '优先句末截断，不截词');
  const noBreak = 'abcdefghijklmnop';
  const t2 = truncate(noBreak, 6);
  assert.ok(t2.length <= 6);
  assert.equal(truncate('短', 10), '短', '不超长原样返回');
  assert.equal(truncate('', 5), '');
  assert.equal(truncate(null, 5), '');
});

test('B2.5 ladderOf：非法输入 fail-closed', () => {
  const badForm = ladderOf({ form: 'bogus', text });
  assert.equal(badForm.ok, false);
  assert.equal(badForm.error.code, 'ladder.invalid_form');
  const badCap = ladderOf({ form: 'full', capacity: 'overflow', text });
  assert.equal(badCap.ok, false);
  assert.equal(badCap.error.code, 'ladder.invalid_capacity');
  const noText = ladderOf({ form: 'full', text: null });
  assert.equal(noText.ok, false);
  assert.equal(noText.error.code, 'ladder.invalid_input');
});
