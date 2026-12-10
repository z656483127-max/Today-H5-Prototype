// C 线 · 底座第三期接线单测（DSH 2026-12-10）：开关默认关（50 句简单句行为不变）/ 停 / 继续 / 一次完整计划。
// 走的是 application/planRuns.js 的真实入口（application/chat.js 里唯一那处调用就是它）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runPlannedTurn } from './application/planRuns.js';
import { createPlanStore } from './runtime/plan/store.js';
import { createRunLedger } from './runtime/runLedger.js';

// 与 scripts/dev/runtime-replay.cjs 同一批 50 句（A 线回放口径）：C5 用它们证明「简单句不出计划」。
const REPLAY_50 = [
  '明天下午三点提醒我给客户打电话', '我今天的任务有哪些', '把给客户打电话那个改到后天上午十点', '给客户打电话那个取消吧',
  '杭州明天天气怎么样', '最近有什么科技新闻', '帮我生成一份 Word 文档：本周工作周报', '做个可视化页面对比温泉和滑雪',
  '我之前说过女儿学什么乐器来着', '帮我调研一下杭州亲子游景点', '今天好累啊', '药吃了', '帮我做个Excel表格，列一下下周要做的事',
  '我对花生过敏，记住', '问我几个问题帮我规划周末', '周五晚上七点提醒我和老同学吃饭', '每周一早上九点提醒我写周报',
  '把明天的会议改到下午四点', '我那个报销的任务做完了', '帮我把买牛奶那个删了', '北京后天会下雨吗', '今天A股怎么样',
  '帮我查一下最新的iPhone价格', '把这周的进展做成PDF', '做一份季度报告的PPT，5页左右', '生成一张下周安排的时间线网页',
  '帮我写一份请假申请', '女儿钢琴八级是哪天', '我老婆喜欢什么花', '我上次让你提醒我什么来着', '帮我对比一下三家杭州亲子酒店',
  '后台查一下上海迪士尼最近的票价', '刚才那个调研进行到哪了', '把调研停了吧', '我今天心情不太好', '你觉得我该不该换工作',
  '给我讲个笑话', '我住在杭州西湖区', '以后别给我推荐健身的东西', '记住：我老婆叫王丽', '我儿子今年八岁',
  '你能帮我做什么', '早上好', '帮我规划一下下周的工作，问我几个问题', '明天要交报告', '这周末带孩子去哪玩',
  '我刚把药吃了', '帮我订明天的机票', '发个消息给王丽说我晚点到', '帮我整理一下这周的会议纪要',
];

function tempEnv(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-turn-'));
  return {
    dir,
    env: {
      TOMORROW_PLAN_V1: '1',
      TOMORROW_PLAN_STORE_PATH: path.join(dir, 'plan-runs.json'),
      TOMORROW_RUN_LEDGER_PATH: path.join(dir, 'run-ledger.json'),
      STORE_DATA_DIR: dir, /* 2026-12-11：隔离 agent-task 预算账本（否则一天多跑几遍全量就打满 20 次上限） */
      ...extra,
    },
  };
}

function fakeTurn(text, over = {}) {
  return {
    ok: true, actor: 'u1', conversationId: 'c1', turnId: 'turn-plan-1', text, noMemory: true, replay: null,
    user: { id: 'user-1' },
    emotion: () => ({ ok: true, basis: 'text', emotion: { tone: 'calm' } }),
    saveReply: (saved, mode) => ({ ok: true, item: { id: 'assistant-1', text: saved, mode } }),
    markInterrupted: () => {}, release: () => {},
    ...over,
  };
}

test('C5 开关默认关：复杂请求也不拆计划，一个事件都不发（行为与旧路径一致）', async () => {
  const { env } = tempEnv({ TOMORROW_PLAN_V1: '0' });
  const events = [];
  let saved = null;
  const turn = fakeTurn('杭州天气怎么样，再提醒我三点开会', { saveReply: (text) => { saved = text; return { ok: true, item: { id: 'a' } }; } });
  const handled = await runPlannedTurn({ input: {}, turn, emit: (e) => events.push(e), env });
  assert.equal(handled, false);
  assert.deepEqual(events, []);
  assert.equal(saved, null);
  assert.equal(fs.existsSync(env.TOMORROW_PLAN_STORE_PATH), false, '开关关着不该写计划状态');
});

test('C5 50 句回放：简单句开着计划也不出计划、不发事件', async () => {
  const { dir, env } = tempEnv();
  const events = [];
  try {
    for (const text of REPLAY_50) {
      const turn = fakeTurn(text, { turnId: 'turn-' + REPLAY_50.indexOf(text) });
      const handled = await runPlannedTurn({ input: {}, turn, emit: (e) => events.push(e), env });
      assert.equal(handled, false, '简单句不应拆计划：' + text);
    }
    assert.deepEqual(events, []);
    assert.equal(fs.existsSync(env.TOMORROW_PLAN_STORE_PATH), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('C5 noTools / 同轮重试 不吃计划（不越权、不重复写）', async () => {
  const { env } = tempEnv();
  const events = [];
  assert.equal(await runPlannedTurn({ input: { noTools: true }, turn: fakeTurn('杭州天气怎么样，再提醒我三点开会'), emit: (e) => events.push(e), env }), false);
  assert.equal(await runPlannedTurn({ input: {}, turn: fakeTurn('杭州天气怎么样，再提醒我三点开会', { replay: { id: 'assistant-1', text: '旧回复' } }), emit: (e) => events.push(e), env }), false);
  assert.deepEqual(events, []);
});

test('C4 说「停」：把暂停中的计划收口，回执如实列出未做的步骤，不再执行', async () => {
  const { dir, env } = tempEnv();
  const store = createPlanStore({ env });
  const plan = {
    planId: 'plan-stop', version: 1, request: '查天气并建提醒', maxSteps: 5,
    steps: [
      { n: 1, action: '查天气', capability: 'weather_get', args: {}, dependsOn: [] },
      { n: 2, action: '建提醒：开会', capability: 'task_create', args: { title: '开会' }, dependsOn: [] },
    ],
  };
  store.save({ actor: 'u1', conversationId: 'c1', planId: 'plan-stop', turnId: 'turn-old', status: 'paused', plan, results: [{ n: 1, capability: 'weather_get', status: 'done', attempt: 1, evidence: '多云 20℃' }] });
  const events = [];
  let saved = '';
  const turn = fakeTurn('停', { turnId: 'turn-stop', saveReply: (text, mode) => { saved = text; return { ok: true, item: { id: 'assistant-stop', mode } }; } });
  const handled = await runPlannedTurn({ input: {}, turn, emit: (e, d) => events.push([e, d]), env });
  assert.equal(handled, true);
  const names = events.map(([e]) => e);
  assert.deepEqual(names, ['turn.started', 'plan.stopped', 'message.delta', 'turn.completed', 'emotion.updated']);
  assert.match(saved, /已按你说的停/);
  assert.match(saved, /计划（共 2 步/);
  assert.match(saved, /1\. 查天气[^\n]*✅ 完成/);
  assert.match(saved, /2\. 建提醒：开会[^\n]*⏸ 停了/);
  assert.equal(store.latest({ actor: 'u1', conversationId: 'c1' }).status, 'stopped');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('C4 没有暂停中的计划时：「停」「继续」都还是普通聊天（不劫持）', async () => {
  const { env } = tempEnv();
  for (const text of ['停', '继续']) {
    const events = [];
    const handled = await runPlannedTurn({ input: {}, turn: fakeTurn(text), emit: (e) => events.push(e), env });
    assert.equal(handled, false, text);
    assert.deepEqual(events, []);
  }
});

test('C2/C3/C4 一次完整计划：每步走 invoke（runId=turnId）→ 进运行账 → 回执列计划与状态', async () => {
  const { dir, env } = tempEnv();
  const events = [];
  let saved = '';
  const toolContext = {
    createTask: async (input) => ({ ok: true, task: { id: 'task-1', title: input.title, status: 'queued', dueAt: input.dueAt || null } }),
    agentTasks: {
      enabled: () => true,
      contextText: () => '',
      create: async (input) => ({ ok: true, task: { taskId: 'agent-1', name: input.name, status: 'queued' } }),
      list: async () => ({ ok: true, items: [] }),
      message: async () => ({ ok: false }),
      stop: async () => ({ ok: false }),
    },
  };
  const turn = fakeTurn('提醒我三点开会，帮我调研一下杭州亲子游景点', { turnId: 'turn-full', saveReply: (text, mode) => { saved = text; return { ok: true, item: { id: 'assistant-full', mode } }; } });
  const handled = await runPlannedTurn({ input: { signal: new AbortController().signal }, turn, toolContext, emit: (e, d) => events.push([e, d]), env });
  assert.equal(handled, true);
  const byName = new Map(events.map(([e, d]) => [e, d]));
  const created = byName.get('plan.created');
  assert.ok(created && created.plan && created.plan.steps.length === 2, '必须发 plan.created（含计划 JSON）');
  for (const step of created.plan.steps) assert.ok(step.capability && Array.isArray(step.dependsOn));
  const completed = byName.get('turn.completed');
  assert.ok(completed && completed.messageId === 'assistant-full');
  assert.match(saved, /计划（共 2 步/);
  assert.match(saved, /1\. 建提醒：开会[^\n]*✅ 完成/);
  assert.match(saved, /2\. 派后台调研：杭州亲子游景点[^\n]*✅ 完成/);
  assert.match(saved, /每一步都是真执行过、有结果依据才写「完成」/);
  const run = createRunLedger({ env }).get({ actor: 'u1', runId: 'turn-full' });
  assert.ok(run, '运行账里必须有这次运行（runId=turnId）');
  assert.deepEqual(run.steps.map((s) => s.name), ['task_create', 'agent_task_create']);
  assert.equal(createPlanStore({ env }).latest({ actor: 'u1', conversationId: 'c1' }).status, 'completed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('C4 说「继续」：从停下的那步接着做（已做成的步骤不重做）', async () => {
  const { dir, env } = tempEnv();
  const store = createPlanStore({ env });
  const plan = {
    planId: 'plan-resume', version: 1, request: '查天气并列清单', maxSteps: 5,
    steps: [
      { n: 1, action: '查天气', capability: 'weather_get', args: {}, dependsOn: [] },
      { n: 2, action: '列任务清单', capability: 'plan_task_list', args: {}, dependsOn: [] },
    ],
  };
  store.save({ actor: 'u1', conversationId: 'c1', planId: 'plan-resume', turnId: 'turn-old', status: 'paused', plan, results: [{ n: 1, capability: 'weather_get', status: 'done', attempt: 1, evidence: '多云 20℃' }] });
  let saved = '';
  const events = [];
  const turn = fakeTurn('继续', { turnId: 'turn-resume', saveReply: (text, mode) => { saved = text; return { ok: true, item: { id: 'assistant-resume', mode } }; } });
  const handled = await runPlannedTurn({ input: { signal: new AbortController().signal }, turn, emit: (e, d) => events.push([e, d]), env });
  assert.equal(handled, true);
  const created = events.find(([e]) => e === 'plan.created');
  assert.ok(created && created[1].resumed === true, '续跑要标 resumed');
  assert.match(saved, /1\. 查天气[^\n]*✅ 完成/);
  assert.match(saved, /2\. 列任务清单[^\n]*(✅ 完成|➖ 无事可做)/); // 清单为空 = 无事可做（基座补全 #5）
  const run = createRunLedger({ env }).get({ actor: 'u1', runId: 'turn-resume' });
  assert.deepEqual(run.steps.map((s) => s.name), ['plan_task_list'], '只重跑没做成的那步');
  assert.equal(store.latest({ actor: 'u1', conversationId: 'c1' }).status, 'completed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('C5 开关已登记：TOMORROW_PLAN_V1 feature-flag 默认 0、存储路径已登记', () => {
  const registry = JSON.parse(fs.readFileSync(new URL('../../docs/env-registry.json', import.meta.url), 'utf8'));
  const flag = registry.vars.find((v) => v.name === 'TOMORROW_PLAN_V1');
  assert.equal(flag.category, 'feature-flag');
  assert.equal(flag.default, '0');
  assert.ok(registry.vars.some((v) => v.name === 'TOMORROW_PLAN_STORE_PATH' && v.category === 'storage-path'));
});
