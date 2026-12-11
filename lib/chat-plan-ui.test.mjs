// C 线 · 底座第三期 UI 单测（DSH 2026-12-10）：计划只读展示挂在 public/tomorrow-v4.js，
// 明确不动 public/tomorrow.html（E 线独占、行数闸只剩 1 行）。这里只做静态接线检查，不跑浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tomorrowPageSource, tomorrowHtmlSource } from '../scripts/lib/page-source.mjs';

const v4 = fs.readFileSync(new URL('../public/tomorrow-v4.js', import.meta.url), 'utf8');
const html = tomorrowPageSource();

test('C4 计划只读展示：挂在 tomorrow-v4.js（读 plan.* 事件画只读块，不改正文、不发请求）', () => {
  for (const marker of ['installPlanTap', 'data-plan-card', 'plan.created', 'plan.step', 'plan.done', 'plan.stopped', '说「停」可停', '/api/chat']) {
    assert.ok(v4.includes(marker), 'tomorrow-v4.js 缺计划展示接线：' + marker);
  }
  assert.ok(v4.includes('resp.clone()'), '只复制 SSE 流做只读解析，不消费原流');
  assert.ok(!/fetch\([^)]*\.plan/.test(v4), '计划展示不额外发请求');
});

test('C4 不动 tomorrow.html：html 里没有计划展示代码，行数闸仍 ≤11200', () => {
  assert.ok(!html.includes('data-plan-card'), '计划展示不能写进明天页 html（E 线独占）');
  assert.ok(!html.includes('plan.created'), '明天页 html 不应出现 plan.created 处理');
  const lines = tomorrowHtmlSource().split('\n').length;
  assert.ok(lines <= 11200, 'tomorrow.html 行数门 ≤11200，实际 ' + lines);
});
