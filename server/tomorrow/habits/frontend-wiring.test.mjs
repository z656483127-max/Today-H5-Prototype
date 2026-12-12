// P1 习惯/目标（2026-12-12）：前端接线门 —— 今天页打卡 + 目标进度、我的页摘要。
// 口径：只读整页源码（scripts/lib/page-source.mjs：HTML + CSS + 6 个页面脚本），不跑浏览器；
// 断言锁住「端点路径 / 打卡与撤销同一路径 / 服务端算 streak 前端不自算 / 我的页入口」这些接线事实。
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { tomorrowHtmlSource, tomorrowPageSource } from '../../../scripts/lib/page-source.mjs';

const page = tomorrowPageSource();
const html = tomorrowHtmlSource();

test('今天页接线：renderToday 调 hgRenderToday，读 /api/tomorrow/habits 与 /api/tomorrow/goals', () => {
  assert.match(page, /renderAsk\(\);\s*\n\s*hgRenderToday\(\);/);
  assert.ok(page.includes('TomorrowAPI.get("/api/tomorrow/habits")'));
  assert.ok(page.includes('TomorrowAPI.get("/api/tomorrow/goals")'));
  assert.ok(page.includes('function hgRenderToday()'));
});

test('打卡与撤销：同一 checkin 路径，POST 打卡 / DELETE 撤销；新增走 habits|goals 集合端点', () => {
  assert.ok(page.includes('"/api/tomorrow/habits/" + encodeURIComponent(habit.id) + "/checkin"'));
  assert.match(page, /habit\.checkedToday \? apiSend\("DELETE", path\) : apiSend\("POST", path, \{\}\)/);
  assert.ok(page.includes('apiSend("POST", "/api/tomorrow/habits", { name: name })'));
  assert.ok(page.includes('apiSend("POST", "/api/tomorrow/goals", { name: name, target: target })'));
  // 失败必须如实说（不静默假装成功）
  assert.match(page, /showToast\("没打上：" \+ apiErr\(res\)\)/);
  assert.match(page, /showToast\("没加上：" \+ apiErr\(res\)\)/);
});

test('卡片是运行时注入（tomorrow.html 行数门不涨），开关关/两次都失败 → 整卡隐藏不显示假数据', () => {
  assert.ok(!html.includes('habitsGoalsCard'), '习惯卡不得写进 tomorrow.html（运行时注入）');
  assert.ok(page.includes('card = document.createElement("section")'));
  assert.ok(page.includes('card.id = "habitsGoalsCard"'));
  assert.match(page, /if\(!habits && !goals\)\{ card\.hidden = true; return; \}/);
  assert.ok(page.includes('hgEmpty'));
});

test('热力图与进度：90 天格子由服务端 heatmap 画（7×13 网格 + aria），目标百分比/剩余天数直接用服务端 progress', () => {
  assert.ok(page.includes('grid-template-rows:repeat(7,10px)'));
  assert.ok(page.includes('近 90 天打卡热力图'));
  assert.ok(page.includes('d.checked'));
  assert.ok(page.includes('g.progress.pct'));
  assert.ok(page.includes('g.daysLeft'));
  // 前端不自算 streak / 进度（服务端唯一口径）
  assert.ok(!page.includes('function streakOf'), '前端不得自算 streak');
  assert.ok(!page.includes('function progressOf'), '前端不得自算目标进度');
});

test('我的页：goTab("mine") 调 window.__tmRenderHabitGoals("mine")，摘要含今日打卡/最长连续/目标平均进度', () => {
  assert.ok(page.includes('if(name === "mine" && typeof window.__tmRenderHabitGoals === "function"){ window.__tmRenderHabitGoals("mine"); }'));
  assert.ok(page.includes('window.__tmRenderHabitGoals = function(where)'));
  assert.ok(page.includes('document.querySelector("#page-mine .profile")'));
  assert.ok(page.includes('data-hg-today'));
  assert.ok(page.includes('今天已打卡'));
  assert.ok(page.includes('最长连续'));
  assert.ok(page.includes('目标平均进度'));
});
