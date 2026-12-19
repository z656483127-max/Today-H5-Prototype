import assert from 'node:assert/strict';
import { test } from 'node:test';
import { routeIntent, routeIntentStamped, routeIdOf, ROUTE_HANDOFF_LIMIT } from './intentRouter.js';

// A-K8 handoff 回执验收（OpenBot 四不变量参考，2026-12-05）：
// ①结构化 ask（A-K7 既有，不回退）②部署端盖戳（routeId/handoff：目标+时间戳+hop 计数）
// ③depth 防环（hop 上限 + via 回环断言，超限拒绝而非截断）④失败 hop 显式回执（不静默）。
// 契约红线：不传 meta 时 routeIntent / routeIntentStamped 输出与 A-K7 完全一致（现有 intentRouter.test.mjs 不回退）。

// 模型环境必须在首次动态 import reply.js（lib/llm.js 加载时捕获 KEY/BASE）之前就绪；
// node --test 每个文件独立进程，文件级设置不影响其它测试文件；结束前恢复。
const ENV_KEYS = ['REAL_MODEL_ENABLED', 'DEEPSEEK_API_KEY', 'DEEPSEEK_BASE_URL'];
const SAVED_ENV = {};
for (const k of ENV_KEYS) SAVED_ENV[k] = process.env[k];
Object.assign(process.env, { REAL_MODEL_ENABLED: '1', DEEPSEEK_API_KEY: 'sk-c5-stub', DEEPSEEK_BASE_URL: 'https://provider.invalid' });
test.after(() => {
  for (const k of ENV_KEYS) { if (SAVED_ENV[k] === undefined) delete process.env[k]; else process.env[k] = SAVED_ENV[k]; }
});

const FIXED = 1750000000000;
const META = (extra = {}) => ({ turnId: 'turn-1', conversationId: 'conv-1', hop: 0, maxHops: ROUTE_HANDOFF_LIMIT, via: [], nowMs: FIXED, ...extra });

test('A-K8 部署端盖戳：meta 存在时输出 routeId + handoff（路由目标/时间戳/hop 计数），且确定性、无 meta 不回退', () => {
  // 2026-12-14：一次性时间+事件/提醒 → Event（events.create）；显式建任务仍是 Task（tasks.create）
  const task = routeIntentStamped('建个任务：周三前把方案定稿', META());
  assert.equal(task.ok, true);
  assert.equal(task.intent, 'task');
  assert.equal(task.target, 'tasks.create');
  assert.equal(task.decision, 'route');
  assert.ok(['ak7-task-explicit', 'ak7-task-time-action'].includes(task.reasonCode));
  assert.match(task.routeId, /^rt-[0-9a-z]+$/, 'routeId 是确定性关联编号');
  assert.equal(task.routeId, routeIdOf(META(), 'tasks.create'), 'routeId 由部署端坐标+目标确定性派生');
  assert.deepEqual(task.handoff, {
    target: 'tasks.create', hop: 0, maxHops: ROUTE_HANDOFF_LIMIT, stampedAt: FIXED, via: [], status: 'stamped',
  }, 'handoff = 部署端盖戳（目标+时间戳+hop 计数），模型不可自定');
  // 纯函数确定性：同一 meta 两次结果完全一致（含盖戳）。
  assert.deepEqual(routeIntentStamped('建个任务：周三前把方案定稿', META()), task);

  // 提醒类 → 建日程并挂提醒（events.create），handoff 同样盖戳
  const ev = routeIntentStamped('明天下午三点提醒我开会', META());
  assert.equal(ev.ok, true);
  assert.equal(ev.intent, 'event');
  assert.equal(ev.target, 'events.create');
  assert.equal(ev.handoff.target, 'events.create');
  assert.equal(ev.handoff.status, 'stamped');
  assert.equal(ev.routeId, routeIdOf(META(), 'events.create'));

  const doc = routeIntentStamped('生成一份项目PPT', META({ hop: 2 }));
  assert.equal(doc.target, 'documents.generate');
  assert.equal(doc.formatHint, 'pptx');
  assert.equal(doc.handoff.hop, 2);
  assert.equal(doc.handoff.stampedAt, FIXED);
  assert.equal(doc.handoff.status, 'stamped');

  const memory = routeIntentStamped('我养了一只猫', META({ hop: 1, via: ['chat.plain'] }));
  assert.equal(memory.target, 'memory.append');
  assert.equal(memory.memoryKind, 'fact');
  assert.deepEqual(memory.handoff.via, ['chat.plain'], 'via 原样透出本链已访问目标');

  const ask = routeIntentStamped('明天下午三点', META());
  assert.equal(ask.decision, 'ask');
  assert.equal(ask.ok, true);
  assert.equal(ask.target, null);
  assert.ok(ask.routeId, '反问判定也盖戳（routeId 关联本轮回执）');
  assert.equal(ask.handoff.target, null);
  assert.equal(ask.handoff.status, 'stamped');

  const chat = routeIntentStamped('今天天气怎么样', META());
  assert.equal(chat.intent, 'chat');
  assert.equal(chat.target, 'chat.plain');
  assert.equal(chat.handoff.target, 'chat.plain');
  assert.equal(chat.handoff.status, 'stamped');

  // 自定义 maxHops 由部署端决定：hop===maxHops 放行，hop>maxHops 拒绝。
  assert.equal(routeIntentStamped('生成一份项目PPT', META({ maxHops: 2, hop: 2 })).ok, true);
  assert.equal(routeIntentStamped('生成一份项目PPT', META({ maxHops: 2, hop: 3 })).ok, false);

  // 契约红线：无 meta 时与 A-K7 输出完全一致（shape/确定性不回退）。
  const A7_KEYS = ['ok', 'intent', 'decision', 'target', 'reasonCode', 'reason', 'confidence', 'asks', 'formatHint', 'memoryKind'];
  for (const text of ['生成一份项目PPT', '明天下午三点提醒我开会', '我养了一只猫', '今天天气怎么样', '明天下午三点', '', '   ']) {
    const plain = routeIntent(text);
    assert.deepEqual(Object.keys(plain).sort(), [...A7_KEYS].sort(), text);
    assert.equal(plain.routeId, undefined, text + '：无 meta 不得出现 routeId');
    assert.deepEqual(routeIntentStamped(text), plain, text + '：routeIntentStamped 无 meta 时等于 routeIntent');
    assert.deepEqual(routeIntent(text), routeIntent(text), text);
  }
});

test('A-K8 depth 防环·hop 上限：hop>maxHops → 显式 route_failed 回执（拒绝而非截断，不静默）', () => {
  const r = routeIntentStamped('生成一份项目PPT', META({ hop: ROUTE_HANDOFF_LIMIT + 1 }));
  assert.equal(r.ok, false, '超限路由必须失败');
  assert.equal(r.decision, 'route_failed');
  assert.equal(r.intent, null);
  assert.equal(r.target, null);
  assert.equal(r.reasonCode, 'ak7-hop-limit-exceeded');
  assert.match(r.reason, /hop=4/);
  assert.match(r.reason, /上限/);
  assert.match(r.reason, /不静默|死循环/);
  assert.deepEqual(r.asks, []);
  assert.equal(r.formatHint, null);
  assert.equal(r.memoryKind, null);
  assert.deepEqual(r.handoff, {
    target: null, hop: 4, maxHops: ROUTE_HANDOFF_LIMIT, stampedAt: FIXED, via: [], status: 'refused',
  }, '失败回执的 handoff.status=refused，hop/上限/时间戳全部盖好');
  assert.match(r.routeId, /^rt-[0-9a-z]+$/, '失败回执也带 routeId，供 route.failed 事件关联');

  // hop === 上限仍放行（第 maxHops+1 跳才拒绝）。
  const atLimit = routeIntentStamped('生成一份项目PPT', META({ hop: ROUTE_HANDOFF_LIMIT }));
  assert.equal(atLimit.ok, true);
  assert.equal(atLimit.decision, 'route');
  assert.equal(atLimit.handoff.status, 'stamped');

  // 守卫先于分类：空输入 + hop 超限同样拒绝（不因“无意图”漏过链深封顶）。
  assert.equal(routeIntentStamped('', META({ hop: 5 })).reasonCode, 'ak7-hop-limit-exceeded');
  // maxHops 边界：hop 1 > maxHops 0 → 拒绝。
  const zero = routeIntentStamped('生成一份项目PPT', META({ maxHops: 0, hop: 1 }));
  assert.equal(zero.ok, false);
  assert.equal(zero.handoff.maxHops, 0);
});

test('A-K8 depth 防环·回环断言：目标已在本链 via → ak7-handoff-loop 拒绝，不形成 A→B→…→A', () => {
  const doc = routeIntentStamped('生成一份项目PPT', META({ hop: 1, via: ['chat.plain', 'documents.generate'] }));
  assert.equal(doc.ok, false);
  assert.equal(doc.decision, 'route_failed');
  assert.equal(doc.reasonCode, 'ak7-handoff-loop');
  assert.match(doc.reason, /documents\.generate/);
  assert.match(doc.reason, /防环|死循环/);
  assert.equal(doc.handoff.status, 'refused');
  assert.equal(doc.handoff.hop, 1);
  assert.ok(doc.handoff.via.includes('documents.generate'), 'via 保留回环证据');
  assert.match(doc.routeId, /^rt-/);

  const task = routeIntentStamped('建个任务：明天开会', META({ via: ['tasks.create'] }));
  assert.equal(task.reasonCode, 'ak7-handoff-loop');

  const chat = routeIntentStamped('今天天气怎么样', META({ via: ['chat.plain'] }));
  assert.equal(chat.reasonCode, 'ak7-handoff-loop', 'chat.plain 回跳同样拒绝');

  // via 不含当前目标 → 正常盖戳放行。
  const ok = routeIntentStamped('我养了一只猫', META({ hop: 2, via: ['documents.generate'] }));
  assert.equal(ok.ok, true);
  assert.equal(ok.target, 'memory.append');
  assert.equal(ok.handoff.status, 'stamped');
  assert.deepEqual(ok.handoff.via, ['documents.generate']);
});

test('A-K8 聊天流程：prepareReply 收到 hop 超上限/回环判定 → 显式路由失败回执（规则模式、不开工具、说出口）', async () => {
  const { prepareReply } = await import('./chat/reply.js');
  const base = { taskTurns: null, replay: null, memory: null, noTools: true, toolContext: null, thinking: undefined };

  // hop > 上限 → 显式“路由失败回执”，绝不静默（不调模型、不开工具）。
  const r = prepareReply({ ...base, history: [{ role: 'user', content: '生成一份项目PPT' }],
    routeMeta: { turnId: 't9', conversationId: 'c9', hop: 4, via: [], nowMs: FIXED } });
  assert.equal(r.ok, true);
  assert.equal(r.intent.ok, false);
  assert.equal(r.intent.decision, 'route_failed');
  assert.equal(r.intent.reasonCode, 'ak7-hop-limit-exceeded');
  assert.equal(r.model.requestMode, 'rule', '失败回执走规则模式，不叫模型');
  assert.equal(r.tools, undefined, '失败回执不开工具');
  assert.equal(r.questions.length, 1);
  assert.match(r.questions[0], /路由失败回执/);
  assert.match(r.questions[0], /hop=4/);
  assert.match(r.questions[0], /rt-/);
  assert.deepEqual(r.asks, []);
  assert.ok(r.routeReceipt, '回执对象随 reply 返回');
  assert.equal(r.routeReceipt.routeId, r.intent.routeId);
  assert.equal(r.routeReceipt.status, 'refused');
  assert.equal(r.routeReceipt.hop, 4);
  assert.equal(r.routeReceipt.maxHops, ROUTE_HANDOFF_LIMIT);
  assert.equal(r.routeReceipt.stampedAt, FIXED);
  assert.equal(r.routeReceipt.reasonCode, 'ak7-hop-limit-exceeded');
  assert.match(r.routeReceipt.message, /路由失败回执/);

  // 回环判定同样显式回执。
  const loop = prepareReply({ ...base, history: [{ role: 'user', content: '生成一份项目PPT' }],
    routeMeta: { hop: 1, via: ['documents.generate'], nowMs: FIXED } });
  assert.equal(loop.intent.decision, 'route_failed');
  assert.equal(loop.routeReceipt.reasonCode, 'ak7-handoff-loop');
  assert.match(loop.questions[0], /路由失败回执/);

  // 正常 hop 0：不产生回执，任务意图照常开工具且带盖戳。
  const normal = prepareReply({ ...base, history: [{ role: 'user', content: '建个任务：周三前把方案定稿' }],
    routeMeta: { hop: 0, nowMs: FIXED } });
  assert.equal(normal.routeReceipt, undefined);
  assert.equal(normal.intent.ok, true);
  assert.equal(normal.intent.intent, 'task');
  assert.equal(normal.intent.handoff.status, 'stamped');
  assert.match(normal.intent.routeId, /^rt-/);
  assert.ok(Array.isArray(normal.tools) && normal.tools.some((t) => t.function.name === 'task_create'));

  // 不传 routeMeta（生产默认路径）：仍默认盖戳（hop 0、部署端时间戳），不回退。
  const prod = prepareReply({ ...base, history: [{ role: 'user', content: '生成一份项目PPT' }] });
  assert.equal(prod.intent.intent, 'document');
  assert.equal(prod.intent.handoff.status, 'stamped');
  assert.equal(prod.intent.handoff.hop, 0);
  assert.equal(prod.intent.handoff.maxHops, ROUTE_HANDOFF_LIMIT);
  assert.ok(Number.isFinite(prod.intent.handoff.stampedAt));
  assert.match(prod.intent.routeId, /^rt-/);
});

test('A-K8 失败回执说出口：generateReply 透出 route.failed 事件 + 回执文本，且绝不调用模型', async (t) => {
  const { prepareReply, generateReply } = await import('./chat/reply.js');
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('路由失败回执不得调用模型'); });
  const reply = prepareReply({
    history: [{ role: 'user', content: '生成一份项目PPT' }], taskTurns: null, replay: null, memory: null,
    noTools: true, toolContext: null, thinking: undefined,
    routeMeta: { turnId: 't-fail', conversationId: 'c-fail', hop: 9, via: [], nowMs: FIXED },
  });
  const events = [];
  const emit = (event, data) => events.push([event, data]);
  const result = await generateReply({
    actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {},
  });
  const failed = events.filter(([e]) => e === 'route.failed');
  assert.equal(failed.length, 1, '失败 hop 必须显式回执事件（不静默）');
  const receipt = failed[0][1];
  assert.equal(receipt.routeId, reply.routeReceipt.routeId);
  assert.equal(receipt.status, 'refused');
  assert.equal(receipt.reasonCode, 'ak7-hop-limit-exceeded');
  assert.equal(receipt.hop, 9);
  assert.equal(events.filter(([e]) => e === 'intent.route').length, 0, '拒绝判定不走 intent.route');
  const spoken = events.filter(([e]) => e === 'message.delta').map(([, d]) => d.delta).join('');
  assert.match(spoken, /路由失败回执/, '回执文案必须说出口');
  assert.match(spoken, /rt-/, '回执文案带 routeId');
  assert.equal(result.ok, true);
  assert.equal(result.mode, 'rule');
  assert.equal(result.routeReceipt.status, 'refused');
  assert.match(result.text, /路由失败回执/);
});

test('A-K8 执行结果回执：路由到任务/文档/记忆的执行回执带上 handoff 标识（同 routeId 关联）', async (t) => {
  const { prepareReply, generateReply } = await import('./chat/reply.js');
  // 模型替身：非流式请求按 nextToolCalls 返回工具调用（textMode 时返回纯文本），
  // 后续流式请求返回空流（回退为工具结果文案）。
  let nextToolCalls = [{ function: { name: 'task_create', arguments: '{"title":"开会"}' } }];
  let textMode = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), 'https://provider.invalid/chat/completions');
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    if (body.stream) {
      return new Response('data: [DONE]\n\n', { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (textMode) {
      return new Response(JSON.stringify({ choices: [{ message: { content: '好的，我记下了。' } }] }), { status: 200 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { tool_calls: nextToolCalls } }] }), { status: 200 });
  });

  const base = { taskTurns: null, replay: null, memory: null, noTools: true, toolContext: null, thinking: undefined };
  const runOf = async (reply) => {
    const events = [];
    const emit = (event, data) => events.push([event, data]);
    const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {} });
    return { events, result };
  };

  // —— 任务：intent.route / tool.result / 最终结果同 routeId，handoff 标识一路随行 ——
  const task = prepareReply({
    ...base, history: [{ role: 'user', content: '建个任务：周三前把方案定稿' }],
    toolContext: { createTask: async (args) => ({ ok: true, task: { id: 't1', title: args.title } }) },
    routeMeta: { turnId: 't-task', conversationId: 'c-task', hop: 1, via: [], nowMs: FIXED },
  });
  assert.equal(task.intent.handoff.target, 'tasks.create');
  assert.equal(task.intent.handoff.hop, 1);
  const taskRun = await runOf(task);
  const taskRoute = taskRun.events.find(([e]) => e === 'intent.route')[1];
  assert.equal(taskRoute.routeId, task.intent.routeId);
  assert.equal(taskRoute.handoff.status, 'stamped');
  assert.equal(taskRoute.handoff.target, 'tasks.create');
  assert.equal(taskRoute.handoff.stampedAt, FIXED);
  const taskTool = taskRun.events.find(([e]) => e === 'tool.result')[1];
  assert.ok(taskTool.handoff, '任务执行结果回执必须带 handoff 标识');
  assert.equal(taskTool.handoff.routeId, task.intent.routeId, 'tool.result 与 intent.route 同 routeId');
  assert.equal(taskTool.handoff.target, 'tasks.create');
  assert.equal(taskTool.handoff.hop, 1);
  assert.equal(taskRun.result.handoff.routeId, task.intent.routeId);
  assert.ok(taskRun.result.tools.includes('task_create'));

  // —— 文档：生成执行回执同样带 handoff ——
  const doc = prepareReply({
    ...base, history: [{ role: 'user', content: '生成一份项目PPT' }],
    toolContext: { generateDocument: async () => ({ ok: true, filename: 'a.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', buffer: Buffer.from('x') }) },
    routeMeta: { turnId: 't-doc', conversationId: 'c-doc', hop: 0, via: [], nowMs: FIXED },
  });
  nextToolCalls = [{ function: { name: 'generate_document', arguments: '{"format":"pptx","title":"T","markdown":"# x"}' } }];
  const docRun = await runOf(doc);
  const docRoute = docRun.events.find(([e]) => e === 'intent.route')[1];
  assert.equal(docRoute.handoff.target, 'documents.generate');
  const docTool = docRun.events.find(([e]) => e === 'tool.result')[1];
  assert.equal(docTool.handoff.routeId, doc.intent.routeId);
  assert.equal(docTool.handoff.target, 'documents.generate');
  assert.equal(docRun.result.handoff.routeId, doc.intent.routeId);

  // —— 记忆：无工具执行，路由判定回执与最终结果仍带 handoff ——
  textMode = true;
  const memory = prepareReply({
    ...base, history: [{ role: 'user', content: '我养了一只猫' }],
    routeMeta: { turnId: 't-mem', conversationId: 'c-mem', hop: 0, via: [], nowMs: FIXED },
  });
  const memRun = await runOf(memory);
  const memRoute = memRun.events.find(([e]) => e === 'intent.route')[1];
  assert.equal(memRoute.handoff.target, 'memory.append');
  assert.equal(memRun.events.filter(([e]) => e === 'tool.result').length, 0);
  assert.equal(memRun.result.handoff.routeId, memory.intent.routeId);
  assert.equal(memRun.result.handoff.target, 'memory.append');
  assert.match(memRun.result.text, /记下了/);
});

test('A-K8 普通聊天不产生 handoff 执行回执（chat.plain 无 tool.result.handoff，事件序列不新增）', async (t) => {
  const { prepareReply, generateReply } = await import('./chat/reply.js');
  t.mock.method(globalThis, 'fetch', async () => new Response(
    JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'task_create', arguments: '{}' } }] } }] }),
    { status: 200 },
  ));
  // 普通聊天（noTools:false 且非路由意图）即使模型返回工具调用，也不带 handoff 回执标识——
  // 既有 tool.result 契约不变（handoff 字段不出现）。
  const reply = prepareReply({
    history: [{ role: 'user', content: '帮我看看这条工具路径用合成数据' }], taskTurns: null, replay: null, memory: null,
    noTools: false, toolContext: { createTask: async () => ({ ok: true, task: { id: 't0', title: 'x' } }) }, thinking: undefined,
  });
  assert.equal(reply.intent.intent, 'chat');
  assert.equal(reply.intent.target, 'chat.plain');
  const events = [];
  const emit = (event, data) => events.push([event, data]);
  const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {} });
  const toolResult = events.find(([e]) => e === 'tool.result')[1];
  assert.equal(toolResult.handoff, undefined, '普通聊天不盖 handoff（既有契约不变）');
  assert.equal(result.handoff, null);
  assert.equal(events.filter(([e]) => e === 'intent.route').length, 0, '普通聊天不新增 intent.route 事件');
});
