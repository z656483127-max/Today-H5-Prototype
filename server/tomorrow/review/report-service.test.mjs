// P1 复盘/统计（2026-12-12）：周报/月报生成服务验收 —— 模型优先、不可用回落规则版、prompt 版本、不返回空报告。
// 隔离：模型调用全部用注入 transport 假实现（不联网、不读 key）；纯异步单元测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { resolveWindow, windowsEndingAt } from './period.js';
import { computeStats } from './stats.js';
import { REVIEW_JOB_KIND, generateReviewReport, reviewPromptVersion, reviewSystemPrompt } from './reportService.js';
import { JOBS, WRITE_SCOPES } from '../kernel/jobs.js';

const SH = 'Asia/Shanghai';
const WEEK = resolveWindow('week', Date.parse('2026-12-10T12:00:00+08:00'), SH);
const STATS = computeStats({
  kind: 'week',
  window: WEEK,
  windows: windowsEndingAt(WEEK, 8),
  facts: {
    tasks: [{ id: 't1', createdDay: '2026-12-07', completedDay: '2026-12-08' }],
    memories: [{ day: '2026-12-09' }],
    events: [{ day: '2026-12-10' }],
    habits: [{ id: 'h1', freq: 'daily', createdDay: '2026-12-07' }],
    checkins: [{ habitId: 'h1', day: '2026-12-09' }],
  },
});

test('模型可用：用模型正文，source:model，记录模型名；system/user 都按统计拼装', async () => {
  const calls = [];
  const transport = async (opts) => {
    calls.push(opts);
    return { ok: true, content: '## 本周数据\n- 任务完成率：100%\n\n## 本周完成\n- 1 项\n\n## 卡在哪\n- 暂无\n\n## 下周计划\n- 保持', model: 'fake-model-1' };
  };
  const result = await generateReviewReport({ kind: 'week', stats: STATS, transport });
  assert.equal(result.ok, true);
  assert.equal(result.source, 'model');
  assert.equal(result.model, 'fake-model-1');
  assert.match(result.text, /## 本周数据/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].messages[0].role, 'system');
  assert.match(calls[0].messages[0].content, /本周数据/);
  assert.equal(calls[0].messages[1].role, 'user');
  assert.match(calls[0].messages[1].content, /任务：完成 1 \/ 涉及 1，完成率 100%/);
});

test('模型输出被 ``` 包裹时剥掉围栏，正文照常返回', async () => {
  const transport = async () => ({ ok: true, content: '```markdown\n## 本周数据\n- 任务完成率：100%\n```' });
  const result = await generateReviewReport({ kind: 'week', stats: STATS, transport });
  assert.equal(result.source, 'model');
  assert.match(result.text, /^## 本周数据/);
  assert.doesNotMatch(result.text, /```/);
});

test('模型不可用（mocked / ok:false / 抛错 / 空输出）→ 规则版兜底，绝不空报告', async () => {
  const cases = [
    [async () => ({ mocked: true }), 'model_not_enabled'],
    [async () => ({ ok: false, code: 'provider_timeout', message: 'timeout' }), 'provider_timeout'],
    [async () => { throw new Error('network down'); }, 'model_error'],
    [async () => ({ ok: true, content: '   ' }), 'model_empty_output'],
    [async () => null, 'model_empty_reply'],
  ];
  for (const [transport, degraded] of cases) {
    const result = await generateReviewReport({ kind: 'week', stats: STATS, transport });
    assert.equal(result.ok, true, degraded + ' 必须 ok:true（有兜底）');
    assert.equal(result.source, 'rule', degraded + ' 应为规则版');
    assert.equal(result.degraded, degraded);
    assert.ok(result.text && result.text.length > 20, '规则版正文不能为空');
    assert.match(result.text, /## 本周复盘/);
    assert.match(result.text, /任务完成率：100%/);
  }
});

test('统计缺失（防御）→ 直接规则兜底并标 stats_missing，不抛错', async () => {
  const result = await generateReviewReport({ kind: 'week', stats: null, transport: async () => ({ ok: true, content: 'x' }) });
  assert.equal(result.ok, true);
  assert.equal(result.source, 'rule');
  assert.equal(result.degraded, 'stats_missing');
});

test('提示词：周/月两套、沿用周报结构（本周完成/下周计划）；版本 = files.weekly_review@1.0.0 / monthly', () => {
  assert.match(reviewSystemPrompt('week'), /## 本周完成/);
  assert.match(reviewSystemPrompt('week'), /## 下周计划/);
  assert.match(reviewSystemPrompt('month'), /## 本月完成/);
  assert.match(reviewSystemPrompt('month'), /## 下月计划/);
  assert.equal(reviewPromptVersion('week'), 'files.weekly_review@1.0.0');
  assert.equal(reviewPromptVersion('month'), 'files.monthly_review@1.0.0');
});

test('内核登记：模型调用面封闭（content.review 作业已登记、入口=本模块、写权限=reports）', () => {
  assert.equal(REVIEW_JOB_KIND, 'content.review');
  const job = JOBS[REVIEW_JOB_KIND];
  assert.ok(job, 'content.review 必须登记进 kernel/jobs.js');
  assert.equal(job.role, 'chat');
  assert.equal(job.task, 'content');
  assert.equal(job.model, true);
  assert.equal(job.lane, 'inline');
  assert.ok(job.entry.includes('server/tomorrow/review/reportService.js'), '入口必须写本模块');
  assert.deepEqual(job.writes, ['reports']);
  assert.ok(WRITE_SCOPES.reports, 'reports 写权限必须登记');
  // 静态断言：入口走字面量 runJob('content.review')（archtest 按字面量核对，防改名/绕开登记表）
  const source = fs.readFileSync(new URL('./reportService.js', import.meta.url), 'utf8');
  assert.match(source, /runJob\('content\.review'/);
});

test('内核作业：预算闸拒绝 → 规则版兜底（degraded=budget_exhausted），不抛错', async () => {
  const { setBudgetGate } = await import('../kernel/scheduler.js');
  setBudgetGate(() => ({ ok: false, code: 'budget_exhausted' }));
  try {
    const result = await generateReviewReport({ kind: 'week', stats: STATS, transport: async () => ({ ok: true, content: '## x' }) });
    assert.equal(result.ok, true);
    assert.equal(result.source, 'rule');
    assert.equal(result.degraded, 'budget_exhausted');
  } finally {
    setBudgetGate(null);
  }
});
