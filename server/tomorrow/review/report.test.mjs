// P1 复盘/统计（2026-12-12）：报告正文/模型输入/统计签名验收 —— 四指标入文、空数据诚实、不编数字、月度措辞。
// 隔离：纯函数，零 IO；stats 由 computeStats 用固定窗口+事实构造。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { resolveWindow, windowsEndingAt } from './period.js';
import { computeStats } from './stats.js';
import { formatDelta, formatPercent, promptPayload, ruleReport, statsSignature } from './report.js';

const SH = 'Asia/Shanghai';
const NOW = Date.parse('2026-12-10T12:00:00+08:00');
const WEEK = resolveWindow('week', NOW, SH);
const MONTH = resolveWindow('month', NOW, SH);
const EMPTY = { tasks: [], memories: [], events: [], habits: [], checkins: [] };

function statsOf(kind, window, facts) {
  return computeStats({ kind, window, windows: windowsEndingAt(window, kind === 'month' ? 6 : 8), facts });
}

const DATA_FACTS = {
  tasks: [
    { id: 't1', createdDay: '2026-12-07', completedDay: '2026-12-08' }, // 完成
    { id: 't2', createdDay: '2026-12-09', completedDay: null }, // 未完成
    { id: 't3', createdDay: '2026-11-20', completedDay: '2026-12-09' }, // 完成
  ],
  memories: [{ day: '2026-12-07' }, { day: '2026-12-09' }, { day: '2026-12-09' }, { day: '2026-12-10' }, { day: '2026-12-11' }],
  events: [{ day: '2026-12-07' }, { day: '2026-12-08' }, { day: '2026-12-09' }, { day: '2026-12-10' }, { day: '2026-12-11' }, { day: '2026-12-12' }],
  habits: [{ id: 'h1', freq: 'daily', createdDay: '2026-12-07' }],
  checkins: ['2026-12-07', '2026-12-09', '2026-12-11', '2026-12-12'].map((day) => ({ habitId: 'h1', day })),
};

test('百分比/点数差展示：null 显示「暂无/无法对比」，不显示假 0%', () => {
  assert.equal(formatPercent(null), '暂无');
  assert.equal(formatPercent(undefined), '暂无');
  assert.equal(formatPercent(0), '0%');
  assert.equal(formatPercent(0.6), '60%');
  assert.equal(formatPercent(0.5714), '57%');
  assert.equal(formatDelta(0.6, 0.5), '+10pp');
  assert.equal(formatDelta(0.5, 0.6), '-10pp');
  assert.equal(formatDelta(0.6, 0.6), '持平');
  assert.equal(formatDelta(null, 0.6), '无法对比');
  assert.equal(formatDelta(0.6, null), '无法对比');
});

test('规则版周报：四个数 + 每日明细 + 下一周计划都在，数字与统计一致', () => {
  const stats = statsOf('week', WEEK, DATA_FACTS);
  const text = ruleReport(stats);
  assert.match(text, /^## 本周复盘 · 2026-12-07 ~ 2026-12-13/);
  assert.match(text, /### 本周数据/);
  assert.match(text, /任务完成率：67%（完成 2 \/ 涉及 3）/);
  assert.match(text, /习惯打卡率：57%（打卡 4 \/ 应打 7）/);
  assert.match(text, /日程：6 条/);
  assert.match(text, /记忆新增：5 条/);
  assert.match(text, /### 每天/);
  assert.match(text, /- 12-07（周一）：完成 0 · 打卡 1 · 日程 1 · 记忆 1/);
  assert.match(text, /### 下一周计划/);
  assert.ok(text.includes('1 项任务没完成'), '未完成数应写进计划：' + text);
  assert.ok(text.includes('习惯还差 3 次'), '习惯缺口应写进计划：' + text);
});

test('规则版月报：本月/下月措辞；无每日活动就不出「每天」段', () => {
  const stats = statsOf('month', MONTH, EMPTY);
  const text = ruleReport(stats);
  assert.match(text, /^## 本月复盘 · 2026-12-01 ~ 2026-12-31/);
  assert.match(text, /### 本月数据/);
  assert.match(text, /### 下月计划/);
  assert.doesNotMatch(text, /### 每天/);
  assert.match(text, /这个月记录不多/);
});

test('空数据：规则版如实说「记录不多」，四指标显示「暂无」而不是 0%', () => {
  const stats = statsOf('week', WEEK, EMPTY);
  const text = ruleReport(stats);
  assert.match(text, /这周记录不多：任务 0 条、日程 0 条、记忆新增 0 条/);
  assert.match(text, /任务完成率：暂无（完成 0 \/ 涉及 0）/);
  // EMPTY.habits = [] 是「已接入但没习惯」；只有 null 才是「还没接入」。0/0 的诚实展示 = 暂无。
  assert.match(text, /习惯打卡率：暂无（打卡 0 \/ 应打 0）/);
  assert.match(text, /记录不多，下一周先记一件事/);
});

test('习惯未接入（null）：报告如实写「习惯还没接入」，模型输入不要求编打卡数', () => {
  const facts = { ...EMPTY, habits: null };
  const stats = statsOf('week', WEEK, facts);
  const text = ruleReport(stats);
  assert.match(text, /习惯还未接入|习惯还没接入|习惯未接入/);
  const payload = promptPayload(stats);
  assert.match(payload, /习惯：本期没有接入习惯数据（不要编造打卡数字）/);
});

test('模型输入：只含聚合数字与逐日计数，含上一期对比；不含任务标题/记忆原文', () => {
  const stats = statsOf('week', WEEK, DATA_FACTS);
  const payload = promptPayload(stats);
  assert.match(payload, /周期：本周（2026-12-07 ~ 2026-12-13）/);
  assert.match(payload, /任务：完成 2 \/ 涉及 3，完成率 67%/);
  assert.match(payload, /习惯：打卡 4 \/ 应打 7，打卡率 57%/);
  assert.match(payload, /日程：6 条/);
  assert.match(payload, /记忆新增：5 条/);
  assert.match(payload, /每日（完成\/打卡\/日程\/记忆）：/);
  assert.match(payload, /上一期对比：任务完成率 暂无 → 67%（无法对比）/);
  // 事实里没有标题/原文可选，payload 只从聚合数字来——不存在任何未在统计里的自由文本
  assert.doesNotMatch(payload, /t1|t2|t3/);
});

test('空数据模型输入：显式说明「记录不多、不要编数字」，不喂 0/0 让模型瞎编', () => {
  const payload = promptPayload(statsOf('month', MONTH, EMPTY));
  assert.match(payload, /周期：本月（2026-12-01 ~ 2026-12-31）/);
  assert.match(payload, /说明：本期几乎没有记录，请如实写「记录不多」，不要编数字/);
  assert.match(payload, /任务：完成 0 \/ 涉及 0，完成率 暂无/);
});

test('统计签名：同数字同签名；任一数字变化 → 签名变化；键序无关（固定数组）', () => {
  const a = statsOf('week', WEEK, DATA_FACTS);
  const b = statsOf('week', WEEK, DATA_FACTS);
  assert.equal(statsSignature(a.scorecard), statsSignature(b.scorecard));
  const changed = { ...a.scorecard, taskCompletion: { done: 3, total: 3, rate: 1 } };
  assert.notEqual(statsSignature(a.scorecard), statsSignature(changed));
  const withHabits = { ...a.scorecard, habitCheckin: { ...a.scorecard.habitCheckin, available: false, checked: 0, expected: 0, rate: null } };
  assert.notEqual(statsSignature(a.scorecard), statsSignature(withHabits));
});
