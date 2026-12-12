// P1 复盘/统计（2026-12-12）：四指标 + 热力图 + 趋势纯函数验收 —— 口径、空数据、跨周归属、去重、习惯兼容。
// 隔离：纯函数，零 IO；窗口用固定时间戳算好，事实用业务日字符串直接构造。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveWindow, windowsEndingAt } from './period.js';
import {
  computeStats, heatLevelOf, heatmapOf, habitStatsOf, isEmptyStats, memoryStatsOf,
  rateOf, scheduleStatsOf, scorecardOf, taskStatsOf, trendOf,
} from './stats.js';

const SH = 'Asia/Shanghai';
const NOW = Date.parse('2026-12-10T12:00:00+08:00'); // 周四，所在周 12-07 ~ 12-13
const WEEK = resolveWindow('week', NOW, SH);
const MONTH = resolveWindow('month', NOW, SH);
const emptyFacts = { tasks: [], memories: [], events: [], habits: [], checkins: [] };

test('比率：分母 0 → null（不是 NaN/0）；四舍五入到 4 位；超过 1 封顶；负数非法 → null', () => {
  assert.equal(rateOf(0, 0), null);
  assert.equal(rateOf(1, 0), null);
  assert.equal(rateOf(0, 5), 0);
  assert.equal(rateOf(1, 3), 0.3333);
  assert.equal(rateOf(2, 3), 0.6667);
  assert.equal(rateOf(3, 2), 1);
  assert.equal(rateOf(-1, 2), null);
  assert.equal(rateOf('x', 2), null);
});

test('任务完成率：完成只认 completedDay；涉及 = 本期创建 ∪ 到期 ∪ 完成（去重）；历史 done 无完成时间不计', () => {
  const facts = {
    ...emptyFacts,
    tasks: [
      { id: 't1', createdDay: '2026-12-07', dueDay: null, completedDay: '2026-12-08' }, // 完成
      { id: 't2', createdDay: '2026-12-09', dueDay: null, completedDay: null }, // 创建未完成
      { id: 't3', createdDay: '2026-11-20', dueDay: null, completedDay: '2026-12-09' }, // 以前创建、本期完成
      { id: 't4', createdDay: '2026-11-20', dueDay: null, completedDay: null }, // 与本期无关
      { id: 't5', createdDay: '2026-10-01', dueDay: '2026-12-11', completedDay: null }, // 本期到期
      { id: 't6', createdDay: '2026-11-01', dueDay: null, completedDay: null }, // 历史 done 无完成时间 → 不计
    ],
  };
  const stats = taskStatsOf(facts, WEEK);
  assert.deepEqual(stats, { done: 2, total: 4, rate: 0.5 });
});

test('任务去重：同一条任务「创建+到期+完成」都在本期只算 1 条、完成 1 条', () => {
  const facts = {
    ...emptyFacts,
    tasks: [{ id: 'same', createdDay: '2026-12-07', dueDay: '2026-12-08', completedDay: '2026-12-08' }],
  };
  assert.deepEqual(taskStatsOf(facts, WEEK), { done: 1, total: 1, rate: 1 });
});

test('跨周归属：周日完成归本周、周一完成归下一周；窗口外完成不计入', () => {
  const facts = {
    ...emptyFacts,
    tasks: [
      { id: 'sun', createdDay: '2026-12-07', completedDay: '2026-12-13' }, // 本周日
      { id: 'mon', createdDay: '2026-12-07', completedDay: '2026-12-14' }, // 下周一
    ],
  };
  const week = taskStatsOf(facts, WEEK);
  assert.equal(week.done, 1);
  assert.equal(week.total, 2); // 两条都在本周创建 → 都在分母
  assert.equal(week.rate, 0.5);
  const nextWeek = resolveWindow('week', Date.parse('2026-12-15T12:00:00+08:00'), SH);
  const next = taskStatsOf(facts, nextWeek);
  assert.equal(next.done, 1); // mon 在下周完成
  assert.equal(next.total, 1); // 下周围只有 mon（完成归期）
  assert.equal(next.rate, 1);
});

test('习惯打卡率（daily）：应打卡 = 窗口内活跃天数；打卡只算窗口内；创建日之前不算', () => {
  const facts = {
    ...emptyFacts,
    habits: [
      { id: 'h1', freq: 'daily', createdDay: '2026-12-07' },
      { id: 'h2', freq: 'daily', createdDay: '2026-12-10' }, // 周四创建 → 应打 4 天
    ],
    checkins: [
      { habitId: 'h1', day: '2026-12-07' },
      { habitId: 'h1', day: '2026-12-09' },
      { habitId: 'h1', day: '2026-12-13' },
      { habitId: 'h1', day: '2026-12-06' }, // 窗口外（同时也在 h1 创建前）
      { habitId: 'h2', day: '2026-12-11' },
      { habitId: 'h2', day: '2026-12-11' }, // 重复日不重复计
    ],
  };
  const stats = habitStatsOf(facts, WEEK);
  assert.equal(stats.available, true);
  assert.equal(stats.habits, 2);
  assert.equal(stats.expected, 7 + 4);
  assert.equal(stats.checked, 3 + 1);
  assert.equal(stats.rate, 0.3636);
});

test('习惯打卡率（weekly）：每 7 天算 1 次；超额打卡按应打卡数封顶（率不超过 100%）', () => {
  const facts = {
    ...emptyFacts,
    habits: [{ id: 'w1', freq: 'weekly', createdDay: '2026-12-07' }],
    checkins: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'].map((day) => ({ habitId: 'w1', day })),
  };
  const week = habitStatsOf(facts, WEEK);
  assert.equal(week.expected, 1);
  assert.equal(week.checked, 1);
  assert.equal(week.rate, 1);
  const month = habitStatsOf(facts, MONTH);
  // 月窗口 31 天，但习惯 12-07 才创建 → 活跃 25 天 → ceil(25/7)=4 次应打卡；4 次打卡 → 100%
  assert.equal(month.expected, 4);
  assert.equal(month.checked, 4);
  assert.equal(month.rate, 1);
});

test('习惯空数据：未接入（habits null）→ available:false / rate null；已接入但没习惯 → available:true / rate null；有习惯没打卡 → rate 0', () => {
  const unavailable = habitStatsOf({ ...emptyFacts, habits: null }, WEEK);
  assert.deepEqual(unavailable, { available: false, habits: 0, checked: 0, expected: 0, rate: null });
  const noneYet = habitStatsOf({ ...emptyFacts, habits: [] }, WEEK);
  assert.deepEqual(noneYet, { available: true, habits: 0, checked: 0, expected: 0, rate: null });
  const notChecked = habitStatsOf({ ...emptyFacts, habits: [{ id: 'h', freq: 'daily', createdDay: '2026-12-07' }] }, WEEK);
  assert.equal(notChecked.expected, 7);
  assert.equal(notChecked.checked, 0);
  assert.equal(notChecked.rate, 0);
});

test('日程 / 记忆新增：窗口内计数；窗口外不计', () => {
  const facts = {
    ...emptyFacts,
    events: [
      { day: '2026-12-07' }, { day: '2026-12-13' },
      { day: '2026-12-14' }, // 下周一
      { day: '2026-11-30' },
    ],
    memories: [
      { day: '2026-12-07' }, { day: '2026-12-10' }, { day: '2026-12-10' },
      { day: '2026-12-20' },
    ],
  };
  assert.deepEqual(scheduleStatsOf(facts, WEEK), { count: 2 });
  assert.deepEqual(memoryStatsOf(facts, WEEK), { count: 3 });
});

test('热力图：恒 = 窗口天数、升序、逐日计数与 level 对应（0/1/2/3-4/≥5 → 0/1/2/3/4）', () => {
  const facts = {
    ...emptyFacts,
    tasks: [{ id: 'a', createdDay: '2026-12-07', completedDay: '2026-12-08' }],
    memories: [{ day: '2026-12-08' }, { day: '2026-12-08' }],
    events: [{ day: '2026-12-08' }, { day: '2026-12-08' }],
    checkins: [{ habitId: 'h', day: '2026-12-08' }],
  };
  const heatmap = heatmapOf(facts, WEEK);
  assert.equal(heatmap.length, 7);
  assert.deepEqual(heatmap.map((row) => row.day), WEEK.days);
  const active = heatmap.find((row) => row.day === '2026-12-08');
  assert.deepEqual(active, { day: '2026-12-08', tasksDone: 1, checkins: 1, scheduleCount: 2, memoriesAdded: 2, level: 4 });
  assert.equal(heatmap[0].level, 0);
  assert.equal(heatLevelOf(0), 0);
  assert.equal(heatLevelOf(1), 1);
  assert.equal(heatLevelOf(2), 2);
  assert.equal(heatLevelOf(3), 3);
  assert.equal(heatLevelOf(4), 3);
  assert.equal(heatLevelOf(5), 4);
  assert.equal(heatLevelOf(99), 4);
});

test('趋势：按窗口升序、当前窗口 = 最后一项且 current:true；空窗口 rate 为 null', () => {
  const windows = windowsEndingAt(WEEK, 3);
  const facts = {
    ...emptyFacts,
    tasks: [{ id: 'a', createdDay: '2026-12-08', completedDay: '2026-12-08' }],
  };
  const trend = trendOf(facts, windows);
  assert.equal(trend.length, 3);
  assert.deepEqual(trend.map((row) => row.current), [false, false, true]);
  assert.equal(trend[2].taskRate, 1);
  assert.equal(trend[2].taskDone, 1);
  assert.equal(trend[0].taskRate, null);
  assert.equal(trend[0].taskTotal, 0);
  assert.equal(trend[2].label, '2026-12-07 ~ 2026-12-13');
});

test('computeStats：空数据一次算清（四指标全空、rate 全 null、empty:true；不是 NaN）', () => {
  const stats = computeStats({ kind: 'week', window: WEEK, windows: windowsEndingAt(WEEK, 8), facts: emptyFacts });
  assert.equal(stats.kind, 'week');
  assert.deepEqual(stats.period, { startDay: '2026-12-07', endDay: '2026-12-13', label: '2026-12-07 ~ 2026-12-13', days: 7 });
  assert.deepEqual(stats.scorecard.taskCompletion, { done: 0, total: 0, rate: null });
  assert.deepEqual(stats.scorecard.habitCheckin, { available: true, habits: 0, checked: 0, expected: 0, rate: null });
  assert.deepEqual(stats.scorecard.scheduleCount, { count: 0 });
  assert.deepEqual(stats.scorecard.memoryAdded, { count: 0 });
  assert.equal(stats.heatmap.length, 7);
  assert.equal(stats.trend.length, 8);
  assert.equal(stats.empty, true);
  assert.equal(isEmptyStats(stats.scorecard), true);
  for (const key of ['taskCompletion', 'habitCheckin']) assert.equal(typeof stats.scorecard[key].rate, 'object');
});

test('computeStats：月窗口天数/趋势月数正确，非空数据 empty:false', () => {
  const facts = { ...emptyFacts, memories: [{ day: '2026-12-31' }] };
  const stats = computeStats({ kind: 'month', window: MONTH, windows: windowsEndingAt(MONTH, 6), facts });
  assert.equal(stats.heatmap.length, 31);
  assert.equal(stats.trend.length, 6);
  assert.equal(stats.scorecard.memoryAdded.count, 1);
  assert.equal(stats.empty, false);
});

test('scorecardOf 与 computeStats 同口径：同一事实重复算结果一致', () => {
  const facts = {
    ...emptyFacts,
    tasks: [{ id: 'a', createdDay: '2026-12-08', completedDay: '2026-12-08' }],
    memories: [{ day: '2026-12-08' }],
  };
  const once = scorecardOf(facts, WEEK);
  const stats = computeStats({ kind: 'week', window: WEEK, windows: [WEEK], facts });
  assert.deepEqual(stats.scorecard, once);
  assert.equal(stats.scorecard.taskCompletion.rate, 1);
  assert.equal(stats.empty, false);
});

// 修（2026-12-13 DSH，Codex 发现的风险二）：签名必须覆盖每日分布（heatmap）与上期对比（trend）。
// 只比汇总数字会让「同汇总、不同分布」命中旧缓存 → 返回过期正文。此用例守该回归。
test('statsSignature：同汇总不同分布必须不同签名（缓存过期正文回归）', async () => {
  const { statsSignature } = await import('./report.js');
  const scorecard = {
    taskCompletion: { done: 1, total: 2, rate: 0.5 },
    habitCheckin: { available: false, checked: 0, expected: 0, rate: null },
    scheduleCount: { count: 1 },
    memoryAdded: { count: 0 },
  };
  const monday = [{ day: '2026-12-07', tasksDone: 1, checkins: 0, scheduleCount: 1 }];
  const tuesday = [{ day: '2026-12-08', tasksDone: 1, checkins: 0, scheduleCount: 1 }];
  assert.notEqual(
    statsSignature(scorecard, { heatmap: monday }),
    statsSignature(scorecard, { heatmap: tuesday }),
    '同汇总、日程从周一挪到周二 → 签名必须不同（否则命中旧缓存）',
  );
  assert.equal(
    statsSignature(scorecard, { heatmap: monday }),
    statsSignature(scorecard, { heatmap: monday }),
    '相同分布 → 相同签名（缓存仍可用）',
  );
  assert.equal(typeof statsSignature(scorecard), 'string', '兼容旧调用（不传 stats）不抛');
});
