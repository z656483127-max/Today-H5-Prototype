// M05 三计数纯函数验收：shouldBumpObservation（UPDATE 判定）+ truncateEventText（热度榜截断）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldBumpObservation, truncateEventText } from './counts.js';

test('shouldBumpObservation：changes===0（INSERT OR IGNORE 幂等命中）→ true', () => {
  assert.equal(shouldBumpObservation(0), true);
  assert.equal(shouldBumpObservation('0'), true);
  assert.equal(shouldBumpObservation(0n), true);
});

test('shouldBumpObservation：changes>0（新插入）→ false', () => {
  assert.equal(shouldBumpObservation(1), false);
  assert.equal(shouldBumpObservation(3), false);
  assert.equal(shouldBumpObservation('1'), false);
});

test('shouldBumpObservation：非数值/缺省输入不误判为命中', () => {
  assert.equal(shouldBumpObservation(undefined), false);
  assert.equal(shouldBumpObservation(null), false);
  assert.equal(shouldBumpObservation(NaN), false);
});

test('truncateEventText：超长截断加省略号，短文本原样，null 原样', () => {
  assert.equal(truncateEventText('短文本'), '短文本');
  assert.equal(truncateEventText('a'.repeat(80)), 'a'.repeat(80));
  assert.equal(truncateEventText('a'.repeat(81)), 'a'.repeat(80) + '…');
  assert.equal(truncateEventText(null), null);
});
