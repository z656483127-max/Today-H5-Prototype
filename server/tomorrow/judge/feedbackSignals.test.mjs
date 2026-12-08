// feedbackSignals.test.mjs —— 反馈回流信号聚合与降档判定（学习闭环最后一环）。
// 覆盖：按 theme 聚合三类计数、lastAt、7 天窗口外忽略、shouldDowngrade 判定（含 7 天外/空信号）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { feedbackSignalsOf, shouldDowngrade, SIGNAL_WINDOW_MS } from './feedbackSignals.js';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const DAY = 24 * 3600 * 1000;

let seq = 0;
function fb(theme, kind, createdAt, rating) {
  seq += 1;
  const rec = { feedbackId: 'fb-' + seq, theme, kind, actor: 'demo', createdAt: new Date(createdAt).toISOString() };
  if (rating) rec.rating = rating;
  return rec;
}

test('feedbackSignalsOf：按 theme 聚合 notInterested/dismissed/ratedDown 计数', () => {
  const signals = feedbackSignalsOf({
    now: NOW,
    feedbacks: [
      fb('topic-a', 'not_interested', NOW - 1000),
      fb('topic-a', 'not_interested', NOW - 2000),
      fb('topic-a', 'dismiss', NOW - 3000),
      fb('topic-a', 'rating', NOW - 4000, 'down'),
      fb('topic-a', 'rating', NOW - 5000, 'up'), // rating up 不计 ratedDown
      fb('topic-b', 'not_interested', NOW - 1000),
    ],
  });
  const a = signals['topic-a'];
  assert.equal(a.notInterested, 2);
  assert.equal(a.dismissed, 1);
  assert.equal(a.ratedDown, 1);
  const b = signals['topic-b'];
  assert.equal(b.notInterested, 1);
  assert.equal(b.dismissed, 0);
  assert.equal(b.ratedDown, 0);
});

test('feedbackSignalsOf：lastAt 为窗口内最近一次反馈时间', () => {
  const signals = feedbackSignalsOf({
    now: NOW,
    feedbacks: [fb('topic-a', 'not_interested', NOW - 5000), fb('topic-a', 'dismiss', NOW - 1000)],
  });
  assert.equal(signals['topic-a'].lastAt, NOW - 1000);
});

test('feedbackSignalsOf：7 天窗口外忽略（不计数、不建键）', () => {
  const signals = feedbackSignalsOf({
    now: NOW,
    feedbacks: [
      fb('topic-old', 'not_interested', NOW - 8 * DAY),
      fb('topic-fresh', 'not_interested', NOW - 6 * DAY),
    ],
  });
  assert.equal(signals['topic-old'], undefined); // 8 天前被忽略
  assert.equal(signals['topic-fresh'].notInterested, 1); // 6 天前仍在窗口内
});

test('feedbackSignalsOf：空/缺 theme/非法时间不聚合', () => {
  const signals = feedbackSignalsOf({
    now: NOW,
    feedbacks: [
      fb(null, 'not_interested', NOW), // theme 空 → 跳过
      { feedbackId: 'x', theme: 'topic-x', kind: 'not_interested', actor: 'demo', createdAt: 'not-a-date' }, // 非法时间 → 跳过
      { kind: 'not_interested' }, // 缺 theme → 跳过
    ],
  });
  assert.deepEqual(signals, {});
});

test('shouldDowngrade：notInterested>=1 且 7 天内 → true', () => {
  const signal = { notInterested: 1, dismissed: 0, ratedDown: 0, lastAt: NOW - 2 * DAY };
  assert.equal(shouldDowngrade({ signal, now: NOW }), true);
});

test('shouldDowngrade：无 notInterested / 超 7 天 / 空信号 → false', () => {
  assert.equal(shouldDowngrade({ signal: { notInterested: 0, dismissed: 1, ratedDown: 1, lastAt: NOW - DAY }, now: NOW }), false);
  assert.equal(shouldDowngrade({ signal: { notInterested: 1, lastAt: NOW - 8 * DAY }, now: NOW }), false);
  assert.equal(shouldDowngrade({ signal: null, now: NOW }), false);
  assert.equal(shouldDowngrade({ now: NOW }), false);
});

test('shouldDowngrade：7 天窗口边界（恰在 7 天前不算）', () => {
  const boundary = { notInterested: 1, lastAt: NOW - SIGNAL_WINDOW_MS };
  assert.equal(shouldDowngrade({ signal: boundary, now: NOW }), false, '恰好 7 天前 → 不在窗口内');
  const justInside = { notInterested: 1, lastAt: NOW - SIGNAL_WINDOW_MS + 1000 };
  assert.equal(shouldDowngrade({ signal: justInside, now: NOW }), true, '7 天内 → 降档');
});
