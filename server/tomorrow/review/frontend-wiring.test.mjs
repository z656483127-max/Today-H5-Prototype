// P1 复盘/统计（2026-12-12）：前端接线门 —— 「我的」页「本周复盘」卡。
// 口径：只读整页源码（HTML + CSS + 6 个页面脚本，scripts/lib/page-source.mjs）与新增的 public/review-card.js，
// 不跑浏览器；断言锁住「端点路径 / 只在 #page-mine 注入 / 缺失或 stale 自动生成一次 / 失败隐藏 / 不自算口径 /
// 服务端口径唯一 / tomorrow.html 行数门」这些接线事实。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { tomorrowHtmlSource, tomorrowPageSource } from '../../../scripts/lib/page-source.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const html = tomorrowHtmlSource();
const page = tomorrowPageSource();
const script = fs.readFileSync(path.join(ROOT, 'public', 'review-card.js'), 'utf8');

test('接入：tomorrow.html 只加一个 script 标签（行数门 ≤11200 不涨），卡片不写进 HTML', () => {
  // B2：旧 defer 脚本已同序打成 hashed bundle；卡片仍只允许随页面加载一次（直连标签或 defer bundle 包含 review-card）。
  const rawTag = '<script src="/review-card.js" defer></script>';
  if (html.includes(rawTag)) {
    assert.equal(html.split(rawTag).length - 1, 1, '只允许引入一次');
  } else {
    const bundleRefs = [
      /data-tm-bundle="defer" src="(\/build\/classic\/classic-defer-[^"]+\.js)"/.exec(html)?.[1],
      /data-tm-lazy="defer-lazy" data-src="(\/build\/classic\/classic-defer-lazy-[^"]+\.js)"/.exec(html)?.[1],
    ].filter(Boolean);
    assert.ok(bundleRefs.length, 'tomorrow.html 必须通过 defer / defer-lazy bundle 引入 review-card.js');
    const bundle = bundleRefs.map((ref) => fs.readFileSync(path.join(ROOT, 'public', ref.replace(/^\//, '')), 'utf8')).join('\n');
    assert.ok(bundle.includes('reviewCard'), 'defer/defer-lazy bundle 必须包含 review-card.js');
  }
  assert.ok(!html.includes('reviewCard'), '卡片必须是运行时注入（不写进 tomorrow.html，行数门不涨）');
  assert.ok(html.split(/\r?\n/).length <= 11200, 'tomorrow.html 行数门 ≤11200');
});

test('注入点：只在「我的」页 #page-mine .profile 之后插卡，锚点不在就不出现（幂等）', () => {
  assert.ok(script.includes("document.querySelector('#page-mine .profile')"));
  assert.ok(script.includes('profile.parentNode.insertBefore(card, profile.nextSibling)'));
  assert.ok(script.includes("if (document.getElementById(CARD_ID)) return;"), '重复执行不重复插卡');
  assert.ok(!script.includes("querySelector('#page-today"), '不得插到其它页');
});

test('端点：周/月统计走 GET /api/tomorrow/stats/{weekly,monthly}，生成走 POST /api/tomorrow/review（kind=week|month）', () => {
  assert.ok(script.includes("'/api/tomorrow/stats/' + (kind === 'month' ? 'monthly' : 'weekly')"));
  assert.ok(script.includes("A.get('/api/tomorrow/stats/'"));
  assert.ok(script.includes("A.post('/api/tomorrow/review', { kind: state.kind, force: force === true })"));
  assert.ok(script.includes("var KINDS = { week: '本周', month: '本月' }"));
  assert.ok(script.includes('data-review-kind'), '有本周/本月切换按钮');
});

test('自动生成：没有报告或 stale 时自动发一次生成请求；已有新报告直接展示（不重复调模型）', () => {
  assert.match(script, /if \(data\.report && !data\.report\.stale\) \{/);
  assert.match(script, /renderReport\(data\.report\);\s*\n\s*return generate\(false\);/);
  assert.ok(script.includes('if (!nodes || state.generating) return Promise.resolve(false);'), '同一次渲染只生成一次');
});

test('失败语义：开关关/未登录/读取失败 → 整卡隐藏，不显示假数据；生成失败如实提示但保留真实统计', () => {
  assert.match(script, /if \(!data \|\| data\.object !== 'tomorrow-review-stats'\) \{[\s\S]*?nodes\.card\.hidden = true;/);
  assert.ok(script.includes("setLoading('这次没生成成功，统计数字仍是真的；稍后点「重新生成」再试。')"));
});

test('服务端口径唯一：前端只渲染服务端数字（rate/level/trend），不自算完成率/打卡率/热力图', () => {
  assert.ok(script.includes('percent(task.rate)'));
  assert.ok(script.includes('percent(habit.rate)'));
  assert.ok(script.includes('Number(row.level)'));
  assert.ok(script.includes('row.taskRate'));
  assert.ok(!script.includes('taskCompletion.done /'), '不得前端自算任务完成率');
  assert.ok(!script.includes('checked /'), '不得前端自算打卡率');
  assert.ok(!script.includes('function streakOf'), '前端不自算 streak');
  assert.ok(!script.includes('toISOString().slice(0, 10)'), '日界由服务端算，前端不折日');
});

test('展示：四个数（完成率/打卡率/日程/记忆新增）+ 7 天热力图 + 趋势 + 报告正文 + 重新生成入口', () => {
  for (const text of ['任务完成率', '习惯打卡率', '日程', '记忆新增', '每天', '趋势', '复盘正文', '重新生成']) {
    assert.ok(script.includes(text), '缺少展示文案：' + text);
  }
  assert.ok(script.includes("nodes.tiles.habit.value.textContent = '未接入'"), '习惯未接入要如实显示，不显示 0%');
  assert.ok(script.includes('report.text'), '报告正文来自服务端');
  assert.ok(script.includes('textContent = plainReportText(report.text)'), '报告正文经 Markdown 剥离后用 textContent 渲染（不拼 HTML）');
  assert.ok(script.includes('function plainReportText'), 'Markdown 剥离纯函数存在');
  assert.ok(!script.includes('reportBody.innerHTML'), '报告正文不得用 innerHTML');
});

test('页面脚本无外链依赖（public 脚本零 import），不破坏五层门禁', () => {
  assert.ok(script.trimStart().startsWith('/*'));
  assert.ok(script.includes('(function () {'));
  assert.ok(script.includes("'use strict'"));
  assert.ok(!/^\s*import\s/m.test(script), 'public 脚本不得引入模块（保持零 import）');
  assert.ok(page.includes('window.TomorrowAPI'), '页面提供 TomorrowAPI 读写助手（core.js）');
});
