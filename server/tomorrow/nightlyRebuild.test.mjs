// M12 夜间记忆重建测试（node:test）：nightlyRebuildPlan / rebuildSummary 纯函数。
// 隔离：只构造 facts 数组，不读盘、不接定时器、不联网、不读写 .data/ 或 STORE_DATA_DIR。
// 覆盖：① 衰减分数<0.5 进 refresh ② 过期进 expire ③ 同主题>3 条多出的进 compress ④ 汇总文案不含评分。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nightlyRebuildPlan, rebuildSummary, MAX_PER_TOPIC } from './nightlyRebuild.js';
import { DAY_MS } from './memoryDecay.js';

const now = 10 * DAY_MS;

// 造 fact：默认新鲜、不衰减、不过期、无主题；patch 覆盖任意字段。
const fact = (factId, patch = {}) => ({
  factId,
  actor: 'demo',
  text: '记忆 ' + factId,
  scope: 'global',
  theme: null,
  domain: null,
  type: 'fact',
  decay: null,
  lastRefreshedAt: now,
  expiresAt: null,
  version: 1,
  ...patch,
});

// ── ① 衰减分数 < 0.5 进 refresh ──
test('衰减分数<0.5 进 refresh；新鲜/无系数/taboo 不进', () => {
  const facts = [
    fact('weak', { decay: Math.log(2), lastRefreshedAt: now - 2 * DAY_MS }), // exp(-ln2·2)=0.25 < 0.5
    fact('fresh', { decay: Math.log(2), lastRefreshedAt: now }),             // 1.0
    fact('no-decay', { decay: null, lastRefreshedAt: now - 99 * DAY_MS }),   // 不衰减 → 1
    fact('taboo', { type: 'taboo', decay: Math.log(2), lastRefreshedAt: now - 99 * DAY_MS }), // 恒 1
  ];
  const plan = nightlyRebuildPlan({ facts, now });
  assert.deepEqual(plan.refresh, ['weak'], '仅弱记忆进 refresh');
  assert.equal(plan.counts.refresh, 1, 'counts.refresh=1');
});

// ── ② 过期进 expire ──
test('expiresAt 已过（含等于 now）进 expire；未设/未到不进', () => {
  const facts = [
    fact('expired', { expiresAt: now - 1 }),
    fact('due-now', { expiresAt: now }), // store active 口径是 >now，等于即过期
    fact('future', { expiresAt: now + 1000 }),
    fact('never', { expiresAt: null }),
  ];
  const plan = nightlyRebuildPlan({ facts, now });
  assert.deepEqual(plan.expire, ['expired', 'due-now'], '过期的进 expire');
  assert.equal(plan.counts.expire, 2, 'counts.expire=2');
});

// ── ③ 同 theme/domain 超 3 条多出的进 compress ──
test('同 theme/domain 超过 3 条时第 4 条起进 compress；无主题不分组', () => {
  const facts = [
    fact('w1', { theme: 'work' }),
    fact('w2', { theme: 'work' }),
    fact('w3', { theme: 'work' }),
    fact('w4', { theme: 'work' }),
    fact('w5', { theme: 'work' }),
    fact('h1', { domain: 'health' }),
    fact('h2', { domain: 'health' }),
    fact('h3', { domain: 'health' }),
    fact('h4', { domain: 'health' }),
    fact('plain1', {}),
    fact('plain2', {}),
    fact('plain3', {}),
    fact('plain4', {}),
  ];
  const plan = nightlyRebuildPlan({ facts, now });
  assert.deepEqual(plan.compress, ['w4', 'w5', 'h4'], '多出的进 compress（theme 与 domain 均生效）');
  assert.equal(plan.counts.compress, 3, 'counts.compress=3');
  assert.equal(MAX_PER_TOPIC, 3, '每组保留上限为 3');
});

// ── ④ 汇总文案：一行、按数量、不含评分 ──
test('rebuildSummary 一行汇总，只报数量、不含评分数字', () => {
  const summary = rebuildSummary({ refresh: [], compress: [], expire: [], counts: { refresh: 2, compress: 1, expire: 1 } });
  assert.equal(summary, '今晚会刷新 2 条、压缩 1 条、清掉 1 条过期', '文案与示例一致');
  assert.ok(!summary.includes('\n'), '单行输出');
  assert.ok(!/\d\.\d/.test(summary), '不含小数评分');
  assert.equal(rebuildSummary({ counts: { refresh: 0, compress: 0, expire: 0 } }), '今晚记忆都很稳，没有需要刷新、压缩或清理的条目', '全零文案');
  assert.equal(rebuildSummary({ counts: { refresh: 0, compress: 0, expire: 1 } }), '今晚会清掉 1 条过期', '单项只报该项');
});

// ── 端到端：plan → summary 数量一致 ──
test('plan 与 summary 闭环：数量一致', () => {
  const facts = [
    fact('w1', { theme: 'work' }),
    fact('w2', { theme: 'work' }),
    fact('w3', { theme: 'work' }),
    fact('w4', { theme: 'work' }),
    fact('w5', { theme: 'work' }),
    fact('weak', { decay: Math.log(2), lastRefreshedAt: now - 2 * DAY_MS }),
    fact('expired', { expiresAt: now - 5 }),
  ];
  const plan = nightlyRebuildPlan({ facts, now });
  assert.deepEqual(plan.refresh, ['weak']);
  assert.deepEqual(plan.expire, ['expired']);
  assert.deepEqual(plan.compress, ['w4', 'w5']);
  assert.deepEqual(plan.counts, { refresh: 1, compress: 2, expire: 1 });
  assert.equal(rebuildSummary(plan), '今晚会刷新 1 条、压缩 2 条、清掉 1 条过期');
});
