// C 线 · 底座第三期单测（DSH 2026-12-10）：复杂请求判定 / ≤5 步计划 / 按步 invoke + 运行账 / 每步验收与重试 / 回执如实。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectIntents, isComplexRequest, isStopCommand, isContinueCommand, PLAN_MAX_STEPS, planV1Enabled } from './detect.js';
import { buildPlan, extractCreateTitle, extractTaskName } from './planner.js';
import { verifyStep } from './verify.js';
import { executePlan } from './execute.js';
import { formatPlanReceipt } from './receipt.js';
import { createPlanStore } from './store.js';
import { createRegistry, invoke } from '../registry.js';
import { createRunLedger, traceEmit } from '../runLedger.js';

const COMPLEX = '杭州明天天气怎么样，再帮我列一下今天的任务，顺便提醒我下午三点给客户打电话';

function capOf(name, run) {
  return {
    name, kind: 'tool', surfaces: ['chat'], description: 'test', schema: { type: 'object', properties: {}, additionalProperties: true },
    risk: 'read', confirm: 'never', cost: { unit: 'call', price: 0, dailyCap: null }, timeoutMs: 2000, flag: null, run,
  };
}

function tempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-'));
  return { dir, env: { TOMORROW_PLAN_STORE_PATH: path.join(dir, 'plan-runs.json'), TOMORROW_RUN_LEDGER_PATH: path.join(dir, 'run-ledger.json') } };
}

test('C1 简单请求不出计划：回放里的单动作句子都不算复杂请求', () => {
  const simple = [
    '明天下午三点提醒我给客户打电话', '我今天的任务有哪些', '把给客户打电话那个改到后天上午十点', '给客户打电话那个取消吧',
    '杭州明天天气怎么样', '最近有什么科技新闻', '我之前说过女儿学什么乐器来着', '我那个报销的任务做完了',
    '帮我生成一份 Word 文档：本周工作周报', '帮我调研一下杭州亲子游景点', '帮我订明天的机票', '发个消息给王丽说我晚点到',
    '帮我规划一下下周的工作，问我几个问题', '我今天心情不太好',
  ];
  for (const text of simple) {
    assert.equal(isComplexRequest(text), false, text);
    assert.equal(buildPlan({ text, turnId: 't' }), null, text + ' 不应出计划');
  }
});

test('C1 复杂请求出 ≤5 步计划：步骤/能力/依赖都是 JSON 字段', () => {
  const intents = detectIntents(COMPLEX);
  assert.deepEqual(intents.map((i) => i.kind), ['weather_get', 'plan_task_list', 'task_create']);
  const plan = buildPlan({ text: COMPLEX, intents, dueAt: '2026-12-11T07:00:00.000Z', turnId: 'turn-1' });
  assert.ok(plan, '复杂请求必须出计划');
  assert.ok(plan.steps.length <= PLAN_MAX_STEPS);
  assert.deepEqual(plan.steps.map((s) => s.n), [1, 2, 3]);
  for (const step of plan.steps) {
    assert.ok(step.capability, '每步必须有执行能力');
    assert.ok(Array.isArray(step.dependsOn), '每步必须有依赖字段');
    assert.ok(step.action, '每步必须有给人看的动作名');
  }
  assert.equal(plan.steps[2].capability, 'task_create');
  assert.equal(plan.steps[2].args.title, '给客户打电话');
  assert.equal(plan.steps[2].args.dueAt, '2026-12-11T07:00:00.000Z');
  assert.equal(plan.planId.startsWith('plan-'), true);
});

test('C1 计划硬上限 5 步：动作再多也只排 5 步，多出的标 truncated', () => {
  const text = '杭州天气怎么样，最近科技新闻有哪些，列一下今天的任务，提醒我三点开会，把开会那个改到四点，我那个报销的任务做完了';
  assert.ok(detectIntents(text).length > PLAN_MAX_STEPS);
  const plan = buildPlan({ text, dueAt: '2026-12-11T07:00:00.000Z', turnId: 't' });
  assert.equal(plan.steps.length, PLAN_MAX_STEPS);
  assert.equal(plan.truncated, true);
});

test('C1 依赖只表达真实数据依赖：先列清单，再动清单里的事', () => {
  const plan = buildPlan({ text: '列一下今天的任务，我那个报销的任务做完了', turnId: 't' });
  assert.ok(plan);
  assert.deepEqual(plan.steps.map((s) => s.capability), ['plan_task_list', 'task_complete']);
  assert.deepEqual(plan.steps[1].dependsOn, [1]);
});

test('C1 参数抠不出来就不排这一步（不替用户编任务名）', () => {
  const plan = buildPlan({ text: '提醒我三点开会，把那个取消', turnId: 't' });
  assert.equal(plan, null, '取消那一步抠不出任务名，只剩 1 步 → 不出计划');
  assert.equal(extractCreateTitle('提醒我下午三点给客户打电话'), '给客户打电话');
  assert.equal(extractTaskName('把给客户打电话那个改到后天上午十点', 'reschedule'), '给客户打电话');
});

test('C1 停/继续只认整句命令，开关默认关', () => {
  assert.equal(isStopCommand('停'), true);
  assert.equal(isStopCommand('停。'), true);
  assert.equal(isStopCommand('我停下来想了想'), false);
  assert.equal(isContinueCommand('继续'), true);
  assert.equal(isContinueCommand('继续讨论方案'), false);
  assert.equal(planV1Enabled({}), false);
  assert.equal(planV1Enabled({ TOMORROW_PLAN_V1: '0' }), false);
  assert.equal(planV1Enabled({ TOMORROW_PLAN_V1: '1' }), true);
});

test('C2 按步执行走统一入口：runId=turnId，每一步都进运行账', async () => {
  const { dir, env } = tempEnv();
  const ledger = createRunLedger({ env });
  const registry = createRegistry();
  registry.register(capOf('weather_get', async () => ({ ok: true, text: '杭州多云 8~15℃' })));
  registry.register(capOf('news_search', async () => ({ ok: true, text: '1. 某科技新闻' })));
  const seen = [];
  const runInvoke = (name, args, ctx = {}) => {
    seen.push({ name, step: ctx.step, runId: 'turn-9' });
    return invoke(registry, name, args, {
      actor: 'u1', surface: 'chat', runId: 'turn-9', step: ctx.step, env,
      emit: traceEmit({ actor: 'u1', runId: 'turn-9', surface: 'chat', ledger, emit: () => {} }),
    });
  };
  const plan = buildPlan({ text: '杭州天气怎么样，最近科技新闻有哪些', turnId: 'turn-9' });
  const results = await executePlan({ plan, invoke: runInvoke });
  assert.deepEqual(results.map((r) => r.status), ['done', 'done']);
  assert.deepEqual(seen.map((s) => s.name), ['weather_get', 'news_search']);
  assert.deepEqual(seen.map((s) => s.step), [1, 2]);
  const run = ledger.get({ actor: 'u1', runId: 'turn-9' });
  assert.ok(run, '运行账里必须有这次运行');
  assert.deepEqual(run.steps.map((s) => s.name), ['weather_get', 'news_search']);
  assert.equal(run.ok, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('C2 依赖没做成：后面那步不开始（skipped，不假装做过）', async () => {
  const plan = { steps: [
    { n: 1, capability: 'plan_task_list', args: {}, dependsOn: [] },
    { n: 2, capability: 'task_complete', args: { name: '报销' }, dependsOn: [1] },
  ] };
  const results = await executePlan({ plan, invoke: async () => ({ ok: false, code: 'capability.failed', message: '清单读不出来' }) });
  assert.equal(results[0].status, 'failed');
  assert.equal(results[1].status, 'skipped');
  assert.equal(results[1].attempt, 0);
});

test('C2 断流：当前步之后不再开始（stopped）', async () => {
  const controller = new AbortController();
  const plan = { steps: [
    { n: 1, capability: 'weather_get', args: {}, dependsOn: [] },
    { n: 2, capability: 'news_search', args: {}, dependsOn: [] },
  ] };
  const results = await executePlan({
    plan, signal: controller.signal,
    invoke: async () => { controller.abort(); return { ok: true, text: '晴' }; },
  });
  assert.equal(results[0].status, 'done');
  assert.equal(results[1].status, 'stopped');
});

test('C3 读操作不合格自动重试 1 次，成了记为第 2 次成功', async () => {
  let calls = 0;
  const plan = { steps: [{ n: 1, capability: 'news_search', args: {}, dependsOn: [] }] };
  const results = await executePlan({
    plan,
    invoke: async () => { calls += 1; return calls === 1 ? { ok: false, code: 'capability.failed', message: '源连不上' } : { ok: true, text: '3 条资讯' }; },
  });
  assert.equal(calls, 2);
  assert.equal(results[0].status, 'done');
  assert.equal(results[0].attempt, 2);
});

test('C3 写操作不重复写：失败只试 1 次，如实标没做成', async () => {
  let calls = 0;
  const plan = { steps: [{ n: 1, capability: 'task_create', args: { title: '开会' }, dependsOn: [] }] };
  const results = await executePlan({
    plan,
    invoke: async () => { calls += 1; return { ok: false, code: 'capability.failed', message: '任务存储不可用' }; },
  });
  assert.equal(calls, 1, '写操作不自动重试，避免写两遍');
  assert.equal(results[0].status, 'failed');
  assert.equal(results[0].attempt, 1);
});

test('C3 说成功却没写进去的条目 = 不算做成（假成功识别）', () => {
  assert.equal(verifyStep({ capability: 'task_create' }, { ok: true, text: '已经建好了' }).ok, false);
  assert.equal(verifyStep({ capability: 'task_create' }, { ok: true, text: '已经建好了', data: { task: { id: 't1', title: '开会' } } }).ok, true);
  assert.equal(verifyStep({ capability: 'weather_get' }, { ok: true }).ok, false);
  assert.equal(verifyStep({ capability: 'weather_get' }, { ok: true, text: '多云 20℃' }).ok, true);
});

test('C3/C4 回执只按真实结果写状态：没做成的步骤不出现「完成」', () => {
  const plan = { steps: [
    { n: 1, action: '查天气', capability: 'weather_get', dependsOn: [] },
    { n: 2, action: '列任务清单', capability: 'plan_task_list', dependsOn: [] },
    { n: 3, action: '建提醒：开会', capability: 'task_create', dependsOn: [] },
  ] };
  const results = [
    { n: 1, capability: 'weather_get', status: 'done', attempt: 1, evidence: '杭州多云 8~15℃' },
    { n: 2, capability: 'plan_task_list', status: 'failed', attempt: 2, code: 'capability.failed', reason: '清单读不出来' },
    { n: 3, capability: 'task_create', status: 'skipped', attempt: 0, reason: '前面的步骤没做成，这一步没有开始' },
  ];
  const text = formatPlanReceipt({ plan, results, mode: 'completed' });
  assert.match(text, /计划（共 3 步/);
  assert.match(text, /1\. 查天气[^\n]*✅ 完成/);
  assert.match(text, /2\. 列任务清单[^\n]*❌ 没做成/);
  assert.match(text, /3\. 建提醒：开会[^\n]*⏭ 没开始/);
  assert.doesNotMatch(text, /2\. 列任务清单[^\n]*完成/);
  assert.doesNotMatch(text, /3\. 建提醒：开会[^\n]*完成/);
  const paused = formatPlanReceipt({ plan, results: results.slice(0, 1), mode: 'paused' });
  assert.match(paused, /继续/);
  assert.match(paused, /停/);
});

test('存储：计划做到哪一步能续/能停（同一 planId 覆盖，状态可恢复）', () => {
  const { dir, env } = tempEnv();
  const store = createPlanStore({ env });
  const plan = { planId: 'plan-a', version: 1, steps: [{ n: 1, action: '查天气', capability: 'weather_get', dependsOn: [] }] };
  assert.equal(store.save({ actor: 'u1', conversationId: 'c1', planId: 'plan-a', turnId: 't1', status: 'paused', plan, results: [{ n: 1, capability: 'weather_get', status: 'stopped', attempt: 0 }] }), true);
  const paused = store.latest({ actor: 'u1', conversationId: 'c1' });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.plan.planId, 'plan-a');
  store.save({ actor: 'u1', conversationId: 'c1', planId: 'plan-a', turnId: 't2', status: 'completed', plan, results: [{ n: 1, capability: 'weather_get', status: 'done', attempt: 1, evidence: '晴' }] });
  const done = store.latest({ actor: 'u1', conversationId: 'c1' });
  assert.equal(done.status, 'completed');
  const stored = JSON.parse(fs.readFileSync(env.TOMORROW_PLAN_STORE_PATH, 'utf8'));
  assert.equal(stored.plans.filter((p) => p.planId === 'plan-a').length, 1, '同一 planId 只留一条');
  assert.equal(store.latest({ actor: 'u2', conversationId: 'c1' }), null, '不串号');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ── 基座补全 #5（2026-12-11）：无事可做 / 退避重试 / idempotent ──
import { backoffDelay } from './execute.js';
import { buildCatalog } from '../catalog.js';

test('#5 能力说无事可做 → done + noop，回执写「无事可做」，后续依赖照常开始', async () => {
  const plan = { steps: [
    { n: 1, action: '列清单', capability: 'plan_task_list', args: {} },
    { n: 2, action: '查天气', capability: 'weather_get', args: {}, dependsOn: [1] },
  ] };
  const invokeFn = async (cap) => (cap === 'plan_task_list'
    ? { ok: true, noop: true, text: '任务清单里没有未完成的事。', data: { total: 0, tasks: [] } }
    : { ok: true, text: '晴' });
  const results = await executePlan({ plan, invoke: invokeFn });
  assert.equal(results[0].status, 'done');
  assert.equal(results[0].noop, true);
  assert.equal(results[1].status, 'done');
  const text = formatPlanReceipt({ plan, results });
  assert.match(text, /1\. 列清单（plan_task_list） — ➖ 无事可做：任务清单里没有未完成的事/);
  assert.doesNotMatch(text, /❌/);
});

test('#5 写操作即使带 noop 也不算做成（防假成功）', () => {
  const v = verifyStep({ capability: 'task_create' }, { ok: true, noop: true, text: '' });
  assert.equal(v.ok, false);
});

test('#5 重试前退避：时长按 2 的幂增长、带抖动、不超剩余预算；用户停会提前结束', async () => {
  assert.equal(backoffDelay(1, { baseMs: 500, random: () => 1 }), 500);
  assert.equal(backoffDelay(2, { baseMs: 500, random: () => 1 }), 1000);
  assert.equal(backoffDelay(2, { baseMs: 500, random: () => 0 }), 500);
  assert.equal(backoffDelay(3, { baseMs: 500, random: () => 1, capMs: 300 }), 300);
  const waits = [];
  let calls = 0;
  const results = await executePlan({
    plan: { steps: [{ n: 1, action: '查天气', capability: 'weather_get', args: {} }] },
    invoke: async () => { calls += 1; return calls < 3 ? { ok: false, code: 'capability.timeout', message: '超时' } : { ok: true, text: '晴' }; },
    maxAttempts: 3, random: () => 1, sleep: async (ms) => { waits.push(ms); },
  });
  assert.deepEqual(waits, [500, 1000]);
  assert.equal(results[0].status, 'done');
  assert.equal(results[0].attempt, 3);
  const ac = new AbortController();
  const t0 = Date.now();
  const p = executePlan({
    plan: { steps: [{ n: 1, action: '查天气', capability: 'weather_get', args: {} }] },
    invoke: async () => ({ ok: false, code: 'capability.timeout', message: '超时' }),
    signal: ac.signal, backoffMs: 60000,
  });
  setTimeout(() => ac.abort(), 20);
  const r = await p;
  assert.ok(Date.now() - t0 < 5000, '停了就不再等退避');
  assert.equal(r[0].status, 'failed');
});

test('#5 重试资格看 idempotent：标了安全的写能力可重试，没标的写能力不重试', async () => {
  const failOnce = () => { let n = 0; return async () => { n += 1; return n === 1 ? { ok: false, code: 'capability.timeout', message: 'x' } : { ok: true, text: '好', data: { id: 't1' } }; }; };
  const plan = { steps: [{ n: 1, action: '完成任务', capability: 'task_complete', args: {} }] };
  const a = await executePlan({ plan, invoke: failOnce(), isIdempotent: () => true, sleep: async () => {} });
  assert.equal(a[0].status, 'done');
  const b = await executePlan({ plan, invoke: failOnce(), sleep: async () => {} });
  assert.equal(b[0].status, 'failed');
});

test('#5 目录：只读能力默认 idempotent，写能力默认不，task_complete 显式标安全；登记校验类型', () => {
  const def = (name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
  const reg = buildCatalog({ chatTools: [def('weather_get'), def('task_create'), def('task_complete')] });
  assert.equal(reg.get('weather_get').idempotent, true);
  assert.equal(reg.get('task_create').idempotent, false);
  assert.equal(reg.get('task_complete').idempotent, true);
  assert.throws(() => createRegistry().register({ ...reg.get('weather_get'), name: 'bad_cap', idempotent: 'yes' }), /idempotent/);
});
