// 自然说法自动派活（P1，2026-12-10）：
// 复现口径（manual-test-cc交接线）：说「帮我查一下明天北京的天气」→ 1.66s 直接答、tools=[]，
// 还编「只能查上海」。根因不是没给工具（delegateStatement 命中，AGENT_TOOLS 已给），而是模型自由裁量不调。
// 修复：强查询说法 + 真实网络主题 → 规则直接派 agent_task_create（不走模型）；提示词同时禁止编造能力限制。
// 负例红线：「帮我查下我的记忆 / 我的任务 / 一公里等于多少米」不得派后台任务。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lookup-dispatch-'));
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_AUTHN_ENABLED = '0';
process.env.TOMORROW_AGENT_TASKS = '1';
delete process.env.TOMORROW_AGENT_AUTO_DISPATCH;
fs.mkdirSync(process.env.STORE_DATA_DIR, { recursive: true });

test.after(() => {
  // Windows：sqlite 句柄没释放时 rmSync 会 EPERM（测试断言已全部跑完，清理失败不该让用例红）。
  try { globalThis.__todaySqlite?.close?.(); } catch { /* ignore */ }
  delete globalThis.__todaySqlite;
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const { autoLookupPlan, lookupNameOf, lookupBriefOf } = await import('./chat/lookupDispatch.js');
const { prepareReply, generateReply } = await import('./chat/reply.js');
const { prepareOwnerReply } = await import('./chat/context.js');

const historyOf = (text) => [{ role: 'user', content: text }];
const fakeAgentTasks = () => {
  const calls = [];
  return {
    calls,
    ctx: {
      agentTasks: {
        enabled: () => true,
        contextText: () => '',
        create: async (input) => {
          calls.push(input);
          return { ok: true, task: { taskId: 'at-auto-1', name: input.name, status: 'queued' } };
        },
      },
    },
  };
};

/* ---------- ① 纯规则：该派 / 不该派 ---------- */

test('① 强查询 + 真实网络主题 → 派 research；name/brief 自包含', () => {
  const plan = autoLookupPlan('帮我查一下明天北京的天气');
  assert.ok(plan, '「帮我查一下…天气」必须判为要派后台任务');
  assert.equal(plan.kind, 'research');
  assert.equal(plan.name, '明天北京的天气查询');
  assert.match(plan.brief, /^用户原话：帮我查一下明天北京的天气/);
  assert.match(plan.brief, /真实网页来源/, '执行者看不到对话，brief 必须要求真实来源');
  assert.ok(plan.name.length <= 24);

  assert.ok(autoLookupPlan('查一下下周末上海的高铁票'));
  assert.ok(autoLookupPlan('帮我查查明天北京限行'));
  assert.ok(autoLookupPlan('麻烦搜一下今天的热搜'));
  assert.match(lookupBriefOf('查一下今天热搜'), /查一下今天热搜/);
  assert.match(lookupNameOf('帮我查一下明天北京的天气'), /明天北京的天气/);
});

test('① 负例：记忆/任务/日程/常识/评价/非查询动词 不派（P1 明确点名「帮我查下我的记忆」不算）', () => {
  assert.equal(autoLookupPlan('帮我查下我的记忆'), null, '记忆查询走记忆工具，不派后台任务');
  assert.equal(autoLookupPlan('帮我查一下我的任务'), null);
  assert.equal(autoLookupPlan('帮我查一下明天的日程'), null);
  assert.equal(autoLookupPlan('帮我查一下一公里等于多少米'), null, '常识不需要联网');
  assert.equal(autoLookupPlan('帮我查一下这个文件'), null);
  assert.equal(autoLookupPlan('今天天气真好'), null);
  assert.equal(autoLookupPlan('调查一下明天天气'), null, '「调查」不是联网查询请求');
  assert.equal(autoLookupPlan('帮我查一下我的订单'), null);
  assert.equal(autoLookupPlan('今天好累'), null);
  assert.equal(autoLookupPlan(''), null);
});

/* ---------- ② prepareReply：规则模式 + 不误伤普通聊天 ---------- */

test('② prepareReply：强查询 + 已接后台执行器 → requestMode=rule、带 autoDispatch；没接执行器不触发', () => {
  const { ctx } = fakeAgentTasks();
  const on = prepareReply({ history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  assert.equal(on.model.requestMode, 'rule');
  assert.ok(on.autoDispatch, '必须带 autoDispatch 计划');
  assert.equal(on.autoDispatch.kind, 'research');

  const off = prepareReply({ history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true });
  assert.equal(off.autoDispatch, undefined, '没有 agentTasks 执行器时不能假装派活');
  assert.notEqual(off.model.requestMode, 'rule');

  const noAgent = prepareReply({ history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, memory: null, noTools: true, toolContext: ctx });
  assert.equal(noAgent.autoDispatch, undefined, '后台任务开关没开（agentTools=false）时走模型');
});

test('② prepareReply：记忆/任务负例仍是模型路径（记忆工具可用）；提示词禁止编造能力限制', () => {
  const { ctx } = fakeAgentTasks();
  const mem = prepareReply({ history: historyOf('帮我查下我的记忆'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  assert.equal(mem.autoDispatch, undefined);
  assert.notEqual(mem.model.requestMode, 'rule');

  const guide = prepareReply({ history: historyOf('明天北京天气怎么样'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  assert.match(guide.messages[0].content, /只能查某个地方/, '提示词要明确不要编造能力限制');
  assert.match(guide.messages[0].content, /我可以派后台去查，要吗/, '没把握时给明确选项');
});

test('② 开关 TOMORROW_AGENT_AUTO_DISPATCH=0 可关（默认开）', () => {
  const { ctx } = fakeAgentTasks();
  process.env.TOMORROW_AGENT_AUTO_DISPATCH = '0';
  try {
    const off = prepareReply({ history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
    assert.equal(off.autoDispatch, undefined);
  } finally {
    delete process.env.TOMORROW_AGENT_AUTO_DISPATCH;
  }
});

test('② 复合请求不抢跑：查完顺便建提醒 / 写成报告 仍走任务·文档路由，不自动派活', () => {
  const { ctx } = fakeAgentTasks();
  const taskish = prepareReply({ history: historyOf('帮我查一下明天北京天气，然后提醒我带伞'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  assert.equal(taskish.intent.intent, 'task');
  assert.equal(taskish.autoDispatch, undefined, '有时间+动作的复合请求由模型按 task_create 处理');
  const docish = prepareReply({ history: historyOf('帮我查一下明天北京天气，写成一份报告'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  assert.equal(docish.intent.intent, 'document');
  assert.equal(docish.autoDispatch, undefined);
});

/* ---------- ③ generateReply：真正执行 agent_task_create + 确定性回执 ---------- */

test('③ generateReply：直接派任务、回执「已派出…查完发到这个对话」，事件顺序 tool.started→tool.result→delta', async () => {
  const { ctx, calls } = fakeAgentTasks();
  const reply = prepareReply({ history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  const events = [];
  const out = await generateReply({
    actor: 'u1', reply, signal: new AbortController().signal, dispatch: null,
    emit: (event, data) => events.push({ event, data }), onUsage: () => {},
  });
  assert.equal(calls.length, 1, '必须只派一次');
  assert.equal(calls[0].kind, 'research');
  assert.match(calls[0].brief, /真实网页来源/);
  assert.match(out.text, /已派出后台任务「明天北京的天气查询」/);
  assert.match(out.text, /做完结果会自动发到这个对话/);
  assert.doesNotMatch(out.text, /查不到|只能查/, '绝不能再说「查不到 / 只能查上海」');
  assert.deepEqual(out.tools, ['agent_task_create']);
  const types = events.map((e) => e.event);
  assert.equal(types[0], 'tool.started');
  assert.ok(types.indexOf('tool.result') > 0);
  assert.ok(types.indexOf('message.delta') > types.indexOf('tool.result'));
  assert.equal(events.find((e) => e.event === 'tool.started').data.via, 'rule');
  const auto = events.find((e) => e.event === 'agent.auto_dispatch');
  assert.ok(auto && auto.data.ok === true && auto.data.name === '明天北京的天气查询');
  assert.equal(events.find((e) => e.event === 'chat.claim'), undefined, '真派成功不得补「没派成功」更正');
});

test('③ 规则自动派活在注入 runtime 时走 invokeTool，不绕统一入口', async () => {
  const calls = [];
  const invoked = [];
  const ctx = {
    agentTasks: {
      enabled: () => true,
      contextText: () => '',
      create: async (input) => { calls.push(input); return { ok: true, task: { taskId: 'at-direct', name: input.name } }; },
    },
    invokeTool: async (name, args, { emit } = {}) => {
      invoked.push({ name, args, viaEmit: typeof emit });
      return { ok: true, text: '已派出后台任务「明天北京的天气查询」，做完结果会自动发到这个对话', data: { name: '明天北京的天气查询' } };
    },
  };
  const reply = prepareReply({ history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  assert.ok(reply.autoDispatch, '必须带自动派活计划');
  const events = [];
  const out = await generateReply({
    actor: 'u1', reply, signal: new AbortController().signal, dispatch: null,
    emit: (event, data) => events.push({ event, data }), onUsage: () => {},
  });
  assert.equal(calls.length, 0, 'runtime 注入时不能再直接走 agentTasks.create（绕过记账/留痕）');
  assert.equal(invoked.length, 1);
  assert.equal(invoked[0].name, 'agent_task_create');
  assert.equal(invoked[0].args.kind, 'research');
  assert.equal(invoked[0].viaEmit, 'function', '必须把本轮 emit 传进统一入口，capability.invoked/账本才有一轮 runId 归属');
  assert.match(out.text, /已派出后台任务「明天北京的天气查询」/);
  assert.deepEqual(out.tools, ['agent_task_create']);
  const auto = events.find((e) => e.event === 'agent.auto_dispatch');
  assert.ok(auto && auto.data.ok === true);
});

test('③ 派活失败如实说「没派成」，不退回凭记忆答', async () => {
  const ctx = { agentTasks: { enabled: () => true, contextText: () => '', create: async () => ({ ok: false, code: 'agent_tasks.disabled', message: '后台任务功能没开' }) } };
  const reply = prepareReply({ history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, toolContext: ctx });
  const out = await generateReply({
    actor: 'u1', reply, signal: new AbortController().signal, dispatch: null,
    emit: () => {}, onUsage: () => {},
  });
  assert.match(out.text, /没派成/);
  assert.match(out.text, /后台任务功能没开/);
  assert.deepEqual(out.tools, []);
});

/* ---------- ④ prepareOwnerReply 接线：env 开关 + 工具上下文 ---------- */

test('④ prepareOwnerReply：后台任务开关开着且注入了执行器 → 自动派活；记忆查询不派', () => {
  const { ctx } = fakeAgentTasks();
  const actor = 'lookup-owner';
  const on = prepareOwnerReply({ actor, text: '帮我查一下明天北京的天气', history: historyOf('帮我查一下明天北京的天气'), taskTurns: null, replay: null, noTools: true, toolContext: ctx, conversationId: 'main' });
  assert.ok(on.autoDispatch, '从入口到 prepareReply 的接线必须让自动派活生效');
  const mem = prepareOwnerReply({ actor, text: '帮我查下我的记忆', history: historyOf('帮我查下我的记忆'), taskTurns: null, replay: null, noTools: true, toolContext: ctx, conversationId: 'main' });
  assert.equal(mem.autoDispatch, undefined);
});
