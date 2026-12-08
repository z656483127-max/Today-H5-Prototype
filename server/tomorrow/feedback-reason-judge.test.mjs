// feedback-reason-judge.test.mjs —— DSH 2026-12-08 P0-5（采集→判断审计 #5/#6）回归：
//   生产唯一 12 项"分类"枚举是卡片反馈原因码（cardFeedbackReasons.js），此前只落库/展示，判断层只消费
//   kind(not_interested/dismiss)/rating——「内容有误 / 缺事实依据 / 与我无关 / 选得过多 / 紧急程度不当…」
//   在分类→判断处丢失（收而不判）。
//   修后：12 类原因归成 5 条归属轴并给出推送动作，接进判断层：feedbackSignals 聚合原因码 →
//   shouldDowngrade/feedbackPushOf 按归因决定降档还是跳过 → 影子/feedPolicy 影响"推不推"（可撤回）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CARD_FEEDBACK_REASONS } from './cardFeedbackReasons.js';
import {
  FEEDBACK_REASON_ATTRIBUTION, FEEDBACK_AXIS_LABEL, feedbackAttributionOf, feedbackAttributionFor,
  feedbackSignalsOf, shouldDowngrade, feedbackPushOf, SIGNAL_WINDOW_MS,
} from './judge/feedbackSignals.js';
import { shadowFor, topicKey, topicTextOfTask } from './feedbackShadow.js';
import { finalizeFeed } from './judge/feedPolicy.js';
import { createFeedbackStore } from './feedback.js';

const NOW = Date.parse('2026-12-08T10:00:00Z');
const DAY = 24 * 3600 * 1000;
let seq = 0;
function fb(theme, kind, reasonCode, createdAt = NOW - 1000) {
  seq += 1;
  const rec = { feedbackId: 'fb-' + seq, theme, kind, actor: 'demo', createdAt: new Date(createdAt).toISOString() };
  if (reasonCode !== undefined) rec.reasonCode = reasonCode;
  return rec;
}
const taskA = { result: { items: [{ what: '把合作方案发给王总确认' }] }, description: '明天下午把合作方案发给王总确认' };
const theme = topicKey(topicTextOfTask(taskA));

test('P0-5 12 类全集：判断层归因表与卡片反馈原因枚举逐项同源（12/12，无漏无多）', () => {
  assert.equal(Object.keys(CARD_FEEDBACK_REASONS).length, 12, '卡片反馈原因必须恰好 12 项');
  assert.deepEqual(Object.keys(FEEDBACK_REASON_ATTRIBUTION).sort(), Object.keys(CARD_FEEDBACK_REASONS).sort());
  for (const code of Object.keys(CARD_FEEDBACK_REASONS)) {
    const attr = FEEDBACK_REASON_ATTRIBUTION[code];
    assert.ok(['content', 'relevance', 'volume', 'presentation', 'timing', 'product'].includes(attr.axis), code);
    assert.ok(['skip', 'brief', 'none'].includes(attr.action), code);
    assert.ok(FEEDBACK_AXIS_LABEL[attr.axis], code + ' 必须有中文归属名');
    const one = feedbackAttributionOf([code]);
    assert.equal(one.axis, attr.axis);
    assert.equal(one.action, attr.action);
  }
});

test('P0-5 归属规则：内容/相关性 → 不推(skip)；选量偏多/表述/紧急程度 → 降档(brief)；嫌少/产品问题 → 不改(none)', () => {
  const expect = {
    incorrect: ['content', 'skip'], unsupported_fact: ['content', 'skip'], incoherent: ['content', 'skip'],
    irrelevant: ['relevance', 'skip'], over_selected: ['volume', 'brief'], under_selected: ['volume', 'none'],
    poor_wording: ['presentation', 'brief'], wrong_urgency_expression: ['timing', 'brief'],
    bug: ['product', 'none'], effect: ['product', 'none'], unresolved: ['product', 'none'], non_actionable: ['product', 'none'],
  };
  for (const [code, [axis, action]] of Object.entries(expect)) {
    const a = feedbackAttributionOf([code]);
    assert.deepEqual([a.axis, a.action], [axis, action], code);
  }
  // 多个原因 → 取最强动作（skip > brief > none）：codes 只保留最强动作的原因码，counts 保留全部；非法码忽略
  const mixed = feedbackAttributionOf(['poor_wording', 'incorrect', 'not_a_reason', 'bug']);
  assert.equal(mixed.action, 'skip');
  assert.deepEqual(mixed.codes, ['incorrect']);
  assert.deepEqual(Object.keys(mixed.counts).sort(), ['bug', 'incorrect', 'poor_wording'].sort());
  assert.equal(mixed.counts.incorrect, 1);
  assert.equal(feedbackAttributionOf([]), null);
  assert.equal(feedbackAttributionOf(['bogus']), null);
});

test('P0-5 信号聚合：原因码计数进 signal；老反馈（无原因码）口径不变', () => {
  const signals = feedbackSignalsOf({
    now: NOW,
    feedbacks: [
      fb(theme, 'not_interested', 'incorrect'),
      fb(theme, 'dismiss', 'poor_wording'),
      fb(theme, 'not_interested'), // 老反馈：只 kind
      fb(theme, 'rating', undefined), // rating 不计原因
    ],
  });
  const sig = signals[theme];
  assert.equal(sig.notInterested, 2);
  assert.equal(sig.dismissed, 1);
  assert.deepEqual(sig.reasonCodes, { incorrect: 1, poor_wording: 1 });
  assert.deepEqual(feedbackAttributionFor(sig).codes, ['incorrect'], '多原因取最强动作（内容有误 skip 压过表述 brief）');
  assert.equal(feedbackAttributionFor(sig).counts.poor_wording, 1);
  assert.equal(feedbackAttributionFor({ notInterested: 1, lastAt: NOW }), null, '无原因码 → 归因 null（走老口径）');
});

test('P0-5 判断层吃分类：内容类 → 降档/不推；产品类/嫌少 → 不因内容降档；7 天窗口仍生效', () => {
  const content = feedbackSignalsOf({ now: NOW, feedbacks: [fb(theme, 'not_interested', 'unsupported_fact')] })[theme];
  assert.equal(shouldDowngrade({ signal: content, now: NOW }), true);
  assert.equal(feedbackPushOf({ signal: content, now: NOW }), 'skip');

  const presentation = feedbackSignalsOf({ now: NOW, feedbacks: [fb(theme, 'dismiss', 'poor_wording')] })[theme];
  assert.equal(shouldDowngrade({ signal: presentation, now: NOW }), true);
  assert.equal(feedbackPushOf({ signal: presentation, now: NOW }), 'brief');

  const product = feedbackSignalsOf({ now: NOW, feedbacks: [fb(theme, 'dismiss', 'bug'), fb(theme, 'not_interested', 'unresolved')] })[theme];
  assert.equal(shouldDowngrade({ signal: product, now: NOW }), false, '产品问题/未解决不拿来做内容不推的理由');
  assert.equal(feedbackPushOf({ signal: product, now: NOW }), 'none');

  const under = feedbackSignalsOf({ now: NOW, feedbacks: [fb(theme, 'dismiss', 'under_selected')] })[theme];
  assert.equal(feedbackPushOf({ signal: under, now: NOW }), 'none', '嫌少（漏选）不该降档');

  const legacy = feedbackSignalsOf({ now: NOW, feedbacks: [fb(theme, 'not_interested')] })[theme];
  assert.equal(feedbackPushOf({ signal: legacy, now: NOW }), 'brief', '老反馈（无原因码）沿用降一档');

  const old = feedbackSignalsOf({ now: NOW, feedbacks: [fb(theme, 'not_interested', 'incorrect', NOW - SIGNAL_WINDOW_MS - 1)] })[theme];
  assert.equal(feedbackPushOf({ signal: old, now: NOW }), 'none', '7 天外不生效');
});

test('P0-5 影子回流按归因：内容类降档；表述类降档；产品类不压内容；反馈删除即恢复', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-5-shadow-'));
  try {
    const store = createFeedbackStore({ filePath: path.join(dir, 'state.json'), now: () => NOW });
    const rec = (id, kind, reasonCode) => store.recordFeedback({ feedbackId: id, taskId: 't1', theme, kind, actor: 'demo', reasonCode });
    assert.equal(rec('fb-content', 'not_interested', 'incorrect').ok, true);
    const content = shadowFor({ store, actor: 'demo', task: taskA, now: NOW + 1000 });
    assert.equal(content.downgraded, true);
    assert.equal(content.attribution.axis, 'content');
    assert.equal(content.push, 'skip');
    assert.equal(store.revokeFeedback({ feedbackId: 'fb-content', actor: 'demo' }).ok, true);
    assert.equal(shadowFor({ store, actor: 'demo', task: taskA, now: NOW + 1000 }).downgraded, false, '删反馈即恢复（可撤回）');

    assert.equal(rec('fb-product', 'not_interested', 'bug').ok, true);
    const product = shadowFor({ store, actor: 'demo', task: taskA, now: NOW + 1000 });
    assert.equal(product.downgraded, false, '产品问题归因不压内容推送');
    assert.equal(product.push, 'none');
    assert.match(product.reason, /产品/);
    assert.equal(store.revokeFeedback({ feedbackId: 'fb-product', actor: 'demo' }).ok, true);

    assert.equal(rec('fb-words', 'not_interested', 'poor_wording').ok, true);
    const words = shadowFor({ store, actor: 'demo', task: taskA, now: NOW + 1000 });
    assert.equal(words.downgraded, true);
    assert.equal(words.push, 'brief');
    assert.equal(words.attribution.axis, 'presentation');
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('P0-5 喂给 feedPolicy 的"不推"动作：内容类 → skip；老口径 → 仍只降一档；不传动作 → 原判定不变', () => {
  const mkItem = (id) => ({ id, title: id, decision: 'give_now', reason: '原始判定', judgment: { decision: 'give_now', verdict: 'keep', form: 'full', code: 'TEST', reasons: [] } });
  const skip = finalizeFeed([mkItem('t1')], {}, new Set(), new Map([['t1', feedbackAttributionOf(['incorrect'])]]));
  assert.equal(skip.items[0].decision, 'skip');
  assert.equal(skip.items[0].judgment.verdict, 'drop');
  assert.match(skip.items[0].reason, /内容有误/);
  assert.equal(skip.judgment.counts.drop, 1);
  assert.ok(skip.items[0].judgment.reasons.some((r) => r.code === 'feedback_reason_skip' && r.revocable === true));

  const legacy = finalizeFeed([mkItem('t1')], {}, new Set(['t1']));
  assert.equal(legacy.items[0].decision, 'give_brief', '老反馈（无原因码）只降一档');
  assert.equal(legacy.judgment.counts.keep, 0);
  assert.equal(legacy.judgment.counts.reform, 1);

  const untouched = finalizeFeed([mkItem('t1')], {}, new Set(), new Map());
  assert.equal(untouched.items[0].decision, 'give_now');
  assert.equal(untouched.judgment.counts.keep, 1);
});
