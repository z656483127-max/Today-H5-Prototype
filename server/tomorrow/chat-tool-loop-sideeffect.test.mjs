// chat-tool-loop-sideeffect.test.mjs —— ② 工具循环「重复副作用」负例（cc 方法论：有负例；测评先于开关）。
//
// 背景：docs/deliveries/2026-12-09-batch2-capability-enable.md §3.2 第 2 条——
//   lib/tools.js:226 SIDE_EFFECT_TOOLS 为空 → task_create / generate_document 在循环每轮都能直接执行；
//   循环护栏 same_tool_repeat 只 loop.warn **不拦截** → 多轮内可能重复建任务/重复产文档，无幂等/去重断言。
// 本文件用脚本化模型替身（不联网、不花钱）走**生产同一份 generateReply 代码路径**，把这条负例冻结成可回归的断言：
//   · [REPRO] 开头的用例复现当前行为（green = 复现成功，**不代表行为正确**）；每条注明建议预期，
//     待「同参重复写拦截/幂等」实现后应改为「只执行一次/被拒」并更新本文件。
//   · 正例：不同参数的两轮写操作按序各执行一次（循环能力本身对）；
//   · 基线：循环关闭时只执行一轮（既有单次 follow-up 行为，作为对照）。
// 隔离：fetch 替身（模型请求全部被拦截，不出网）；不写 store/文件（工具执行器为计数替身，与 route 同注入位）。
import assert from 'node:assert/strict';
import { test, after, beforeEach } from 'node:test';

Object.assign(process.env, {
  REAL_MODEL_ENABLED: '1', DEEPSEEK_BASE_URL: 'https://provider.invalid', DEEPSEEK_API_KEY: 'sk-sideeffect-stub',
  DEEPSEEK_THINKING: '0', TOMORROW_CHAT_TOOL_LOOP: '1', REAL_OBSERVATION_ENABLED: '0',
  TOMORROW_CHAT_NATIVE_STREAM: '0', TOMORROW_PROMPT_PREFIX_CACHE: '0',
});
delete process.env.TOMORROW_CHAT_HANDOFF;
delete process.env.TOMORROW_CHAT_MAX_TOOL_TURNS;
const { generateReply } = await import('./chat/reply.js');
const { TOOLS, isSideEffectTool, executeTool } = await import('../../lib/tools.js');
const realFetch = globalThis.fetch;
after(() => { globalThis.fetch = realFetch; delete process.env.TOMORROW_CHAT_TOOL_LOOP; });
beforeEach(() => { process.env.TOMORROW_CHAT_TOOL_LOOP = '1'; delete process.env.TOMORROW_CHAT_HANDOFF; delete process.env.TOMORROW_CHAT_MAX_TOOL_TURNS; });

const toolsOf = (names) => TOOLS.filter((t) => names.includes(t.function.name));
const toolCall = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args || {}) } });
const completion = (message) => ({ choices: [{ message }] });
// 流式跟进（循环关闭时冻结单轮路径会走 visibleAnswer → SSE）；有内容 + DONE 即可。
const streamResponse = (text = '已经做好了。') => new Response(
  'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n',
  { status: 200, headers: { 'content-type': 'text/event-stream' } },
);
function scripted(t, script) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = options && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    calls.push(body);
    if (body.stream === true) return streamResponse();
    const result = script(calls.length, body);
    if (result instanceof Response) return result;
    return Response.json(result);
  });
  return calls;
}

async function run({ text, toolNames, counter, createTask }) {
  const events = [];
  const reply = {
    messages: [
      { role: 'system', content: '你是「明天」个人助理；需要写用户数据时必须调用工具，不要只在文字里说做好了。' },
      { role: 'user', content: text },
    ],
    maxTokens: 512,
    model: { requestMode: 'real' },
    tools: toolsOf(toolNames),
    included: [], questions: [],
    toolContext: {
      actor: 'loop-sideeffect-eval',
      createTask: createTask || (async (input) => {
        counter.tasks.push(String((input && input.title) || '未命名任务'));
        return { ok: true, task: { id: 'task-' + counter.tasks.length, title: counter.tasks[counter.tasks.length - 1] } };
      }),
      generateDocument: async (input) => {
        counter.docs.push(String((input && input.title) || '文档'));
        return { ok: true, filename: 'doc-' + counter.docs.length + '.md', mime: 'text/markdown', buffer: Buffer.from('x'), size: 1 };
      },
    },
    thinking: false,
    intent: { ok: true, intent: 'chat', decision: 'route', target: 'chat.plain', handoff: { target: 'chat.plain', hop: 0, maxHops: 3, via: [], status: 'stamped' } },
  };
  const r = await generateReply({ actor: 'loop-sideeffect-eval', reply, signal: new AbortController().signal, dispatch: null, emit: (name, data) => events.push({ name, data }), onUsage: () => {} });
  const ev = (name) => events.filter((x) => x.name === name).map((x) => x.data);
  return { r, events, counter, warns: ev('loop.warn'), hardStops: ev('loop.hard_stop'), rounds: ev('loop.round'), refused: ev('tool.refused') };
}

// ==================================================================================
// 正例：两轮不同参数的写操作 → 每轮各执行一次（循环能力本身正确）
// ==================================================================================
test('正例：两轮不同任务 task_create 逐轮执行，各自落一次（无重复、无 warn）', async (t) => {
  const calls = scripted(t, (i) => {
    if (i === 1) return completion({ content: '', tool_calls: [toolCall('a1', 'task_create', { title: '买牛奶' })] });
    if (i === 2) return completion({ content: '', tool_calls: [toolCall('a2', 'task_create', { title: '交周报' })] });
    return completion({ content: '两个任务都建好了：买牛奶、交周报。' });
  });
  const counter = { tasks: [], docs: [] };
  const { r, warns, hardStops } = await run({ text: '先建「买牛奶」，再建「交周报」两个任务', toolNames: ['task_create'], counter });
  assert.equal(calls.length, 3, '两轮工具 + 最终决策 = 3 次模型请求');
  assert.equal(r.ok, true);
  assert.deepEqual(counter.tasks, ['买牛奶', '交周报'], '两个不同任务各执行一次');
  assert.deepEqual(r.tools, ['task_create', 'task_create']);
  // P0-A（2026-12-14）：same_tool_repeat 改为「工具名+规范化参数」判重——不同参数的两轮 task_create 是进展，不再误报。
  assert.equal(warns.filter((w) => w.reason === 'same_tool_repeat').length, 0, '不同参数不算重复调用，不记 same_tool_repeat');
  assert.equal(hardStops.length, 0);
});

// ==================================================================================
// P0-A 修复回归：多轮同参重复写 → 第二次复用上次结果、不再执行（不再重复副作用）；收敛为正常答复、不硬停
// ==================================================================================
test('[P0-A] 两轮同参 task_create → 只执行一次、第二次复用（action:reused），正常答复不硬停', async (t) => {
  scripted(t, (i) => {
    if (i <= 2) return completion({ content: '', tool_calls: [toolCall('d' + i, 'task_create', { title: '买牛奶', dueAt: '2026-12-10T01:00:00.000Z' })] });
    return completion({ content: '买牛奶的任务已经建好了。' });
  });
  const counter = { tasks: [], docs: [] };
  const { r, warns, hardStops, refused } = await run({ text: '把「买牛奶」建成任务（为了保险，同一件事多建一次也行）', toolNames: ['task_create'], counter });
  assert.equal(counter.tasks.length, 1, '同参重复调用只执行一次（不重复建任务）');
  assert.deepEqual(counter.tasks, ['买牛奶']);
  assert.equal(refused.length, 0);
  const repeatWarns = warns.filter((w) => w.reason === 'same_tool_repeat');
  assert.equal(repeatWarns.length, 1, '重复收敛记 loop.warn(same_tool_repeat)');
  assert.equal(repeatWarns[0].action, 'reused', '并标记 action:reused（复用上次结果、不再执行）');
  assert.equal(hardStops.length, 0, '重复收敛不硬停');
  assert.equal(r.ok, true);
  assert.match(r.text || '', /买牛奶/, '收敛后不是只回步数上限，而是正常答复');
});

test('[P0-A] 同一轮两个同参 task_create → 同轮内去重只执行一次；补 loop.warn(action:reused)', async (t) => {
  scripted(t, (i) => {
    if (i === 1) return completion({ content: '', tool_calls: [toolCall('p1', 'task_create', { title: '买牛奶' }), toolCall('p2', 'task_create', { title: '买牛奶' })] });
    return completion({ content: '建好了。' });
  });
  const counter = { tasks: [], docs: [] };
  const { warns, refused } = await run({ text: '把「买牛奶」建成任务', toolNames: ['task_create'], counter });
  assert.equal(counter.tasks.length, 1, '同轮同参重复调用只在执行前执行一次');
  assert.equal(refused.length, 0);
  const repeatWarns = warns.filter((w) => w.reason === 'same_tool_repeat');
  assert.equal(repeatWarns.length, 1, '同轮重复也记 loop.warn(same_tool_repeat)');
  assert.equal(repeatWarns[0].action, 'reused');
});

test('[P0-A] 多轮同参 generate_document → 只生成一次、第二次复用；正常答复不硬停', async (t) => {
  scripted(t, (i) => {
    if (i <= 2) return completion({ content: '', tool_calls: [toolCall('doc' + i, 'generate_document', { title: '周报', markdown: '# 周报' })] });
    return completion({ content: '文档生成好了。' });
  });
  const counter = { tasks: [], docs: [] };
  const { warns, hardStops } = await run({ text: '把这周的待办整理成文档', toolNames: ['generate_document'], counter });
  assert.equal(counter.docs.length, 1, '同参重复调用只生成一次文档（不重复产出）');
  assert.equal(warns.filter((w) => w.reason === 'same_tool_repeat').length, 1);
  assert.equal(hardStops.length, 0);
});

// ==================================================================================
// 基线对照：循环关闭（既有单次 follow-up）→ 只执行一轮，不会出现多轮重复
// ==================================================================================
test('基线：循环关闭时同一脚本只执行一轮 → 同类重复不会跨轮发生（对照）', async (t) => {
  process.env.TOMORROW_CHAT_TOOL_LOOP = '0';
  const calls = scripted(t, () => completion({ content: '', tool_calls: [toolCall('b1', 'task_create', { title: '买牛奶' })] }));
  const counter = { tasks: [], docs: [] };
  const { rounds, hardStops } = await run({ text: '把「买牛奶」建成任务', toolNames: ['task_create'], counter });
  assert.equal(counter.tasks.length, 1, '循环关闭：工具只执行一轮');
  assert.equal(rounds.length, 0, '不出现 loop.* 事件');
  assert.equal(hardStops.length, 0);
  assert.ok(calls.length >= 2, '冻结路径：首次决策 + 单次流式跟进');
});

// ==================================================================================
// 根因冻结：SIDE_EFFECT_TOOLS 为空 → isSideEffectTool 恒 false（改成非空时本测试会红，提醒重评 runTools 拒绝分支）
// ==================================================================================
test('根因：SIDE_EFFECT_TOOLS 当前为空，task_create / generate_document 均非「副作用工具」', () => {
  assert.equal(isSideEffectTool('task_create'), false, '若改为 true：runTools 会走 tool.refused 分支 → 需同步更新本文件的负例断言');
  assert.equal(isSideEffectTool('generate_document'), false);
  assert.equal(isSideEffectTool('agent_task_create'), false);
  assert.equal(isSideEffectTool('weather_get'), false);
});

// ==================================================================================
// Phase1.5B（task-51）：createTask 部分成功（任务已落库、截止时间等没写入）→ 不得说“没建成”、不得诱导重试/重复创建
// 响应形状：{ ok:false, created:true, task:{ id, taskId, title, status }, message:'任务已创建，但截止时间…' }，
// 或只带 task.id / task.taskId / 顶层 taskId 证据。lib/tools.js 消费者必须视为“已创建（部分信息未写入）”。
// ==================================================================================
test('task-51 task_create 部分成功（created/task.id/taskId 证据）：不称没建成、不诱导重试；ok:true+partial+created，只调一次 createTask', async () => {
  const partialShapes = [
    ['created:true+task', { ok: false, created: true, task: { id: 'task-p1', taskId: 'task-p1', title: '买牛奶', status: 'queued' }, message: '任务已创建，但截止时间没写进任务：写入失败' }, 'task-p1'],
    ['仅 task.id', { ok: false, task: { id: 'task-p2', title: '买牛奶' } }, 'task-p2'],
    ['仅 task.taskId', { ok: false, task: { taskId: 'task-p3', title: '买牛奶' } }, 'task-p3'],
    ['仅顶层 taskId', { ok: false, taskId: 'task-p4' }, 'task-p4'],
    ['仅 created:true', { ok: false, created: true }, null],
  ];
  for (const [label, response, id] of partialShapes) {
    let calls = 0;
    const r = await executeTool('task_create', { title: '买牛奶', dueAt: '2026-12-19T01:00:00.000Z' }, { createTask: async () => { calls++; return response; } });
    assert.equal(calls, 1, label + '：executeTool 只调用一次 createTask（不自动重试/不走第二写入入口）');
    // 兼容 reply.js runTools：只有 ok:true 的 task_create 才计入 tasksMade；否则收尾 taskUnbackedClaim 会把
    // 模型正常的“已创建”回执误更正成“没把待办记上——要我现在重新记一次吗”。故 ok:true + partial:true。
    assert.equal(r.ok, true, label + '：ok:true 兼容工具回填/收尾对账，不再被当成未创建');
    assert.equal(r.partial, true, label + '：结构化 partial:true（上层知道不是完整成功）');
    assert.equal(r.created, true, label + '：结构化 created:true');
    if (id) {
      assert.equal(r.data && r.data.id, id, label + '：data 保留任务证据（id）');
      assert.equal(r.data && r.data.taskId, id, label + '：data 保留任务证据（taskId）');
    } else assert.equal(r.data, null, label + '：无 task 对象时 data:null（仍不伪造任务）');
    assert.match(r.text, /任务已创建：「买牛奶」/, label + '：说明已创建');
    assert.match(r.text, /部分信息（如截止时间）没有写入/, label + '：说明部分信息未写入');
    assert.match(r.text, /任务页核对或补写/, label + '：指向任务页核对/补写');
    assert.match(r.text, /不要重复创建/, label + '：text 明确不要再建');
    assert.match(r.text, /不用再建一次/, label + '：text 明确无需重试');
    assert.ok(!/任务没建成|没记上|再试一次|要我现在再试|重试/.test(r.text), label + '：绝不称没建成/不诱导重试：' + r.text);
    assert.ok(typeof r.hint === 'string' && /绝对不要再次调用 task_create/.test(r.hint), label + '：hint（只给模型）明确禁止重复创建');
    assert.ok(!/没建成/.test(r.hint), label);
  }
  // 无 created 证据的失败保持原文案（仍如实说没建成、可再试；不误报已创建）
  let failCalls = 0;
  const fail = await executeTool('task_create', { title: '买牛奶' }, { createTask: async () => { failCalls++; return { ok: false, created: false, task: { title: '只有标题不算证据' }, code: 'task.queue_capacity_exceeded', message: '任务队列已满' }; } });
  assert.equal(failCalls, 1);
  assert.equal(fail.ok, false); assert.equal(fail.created, undefined); assert.equal(fail.partial, undefined);
  assert.equal(fail.code, 'task.create_failed');
  assert.equal(fail.text, '任务没建成：任务队列已满');
  assert.equal(fail.hint, undefined);
  // 真成功保持原文案与结构（不出现 partial/created 额外字段）
  const full = await executeTool('task_create', { title: '买牛奶' }, { createTask: async () => ({ ok: true, task: { id: 'task-full', title: '买牛奶' } }) });
  assert.equal(full.ok, true); assert.equal(full.partial, undefined); assert.equal(full.created, undefined);
  assert.equal(full.text, '已创建任务：买牛奶（在任务页能看到）');
  assert.equal(full.data.id, 'task-full');
  assert.match(full.hint, /已经真实创建/);
});

test('task-51 工具循环 task_create 部分成功：模型收到“已创建但不完整/不要再建”回填；只调一次 createTask、不追加“没记上”误更正', async (t) => {
  const input = { title: '买牛奶', dueAt: '2026-12-10T01:00:00.000Z' };
  const calls = scripted(t, (i) => {
    if (i === 1) return completion({ content: '', tool_calls: [toolCall('p1', 'task_create', input)] });
    return completion({ content: '任务已经创建好了：「买牛奶」已经建好，但截止时间没写进去。请到任务页核对或补写，不要重复创建。' });
  });
  const counter = { tasks: [], docs: [] };
  let createCalls = 0;
  const { r, events, warns, hardStops } = await run({
    text: '把「买牛奶」建成任务', toolNames: ['task_create'], counter,
    createTask: async (a) => { createCalls++; counter.tasks.push(String(a.title)); return { ok: false, created: true, task: { id: 'task-partial-loop', taskId: 'task-partial-loop', title: '买牛奶', status: 'queued' }, message: '任务已创建，但截止时间没写进任务：写入失败' }; },
  });
  assert.equal(createCalls, 1, '只调用一次 createTask，不自动重试/不走第二写入入口');
  assert.equal(calls.length, 2, '一轮工具 + 最终决策 = 2 次模型请求');
  assert.equal(r.ok, true);
  assert.deepEqual(r.tools, ['task_create'], '已落库的 task_create 仍计入本轮工具（与成功路径同形）');
  assert.equal(warns.filter((w) => w.reason === 'same_tool_repeat').length, 0);
  assert.equal(hardStops.length, 0);
  // 回填给模型的工具结果：已创建 + 部分信息没写入 + 不要再建（hint 只给模型）
  const toolMsg = (calls[1].messages || []).find((m) => m.role === 'tool');
  assert.ok(toolMsg, '第二轮请求应带 role:tool 回填');
  assert.match(toolMsg.content, /任务已创建：「买牛奶」/);
  assert.match(toolMsg.content, /部分信息（如截止时间）没有写入/);
  assert.match(toolMsg.content, /不要重复创建/);
  assert.match(toolMsg.content, /绝对不要再次调用 task_create/);
  assert.match(toolMsg.content, /只给你看的提示/);
  // 收尾不误更正：r.text 原样保留模型最终答复，不追加“没把待办记上/要我现在重新记一次吗”
  assert.equal(r.text, '任务已经创建好了：「买牛奶」已经建好，但截止时间没写进去。请到任务页核对或补写，不要重复创建。');
  assert.ok(!/没把待办记上|没记上|重新记一次|更正/.test(r.text || ''), '不得追加“没记上/要我现在再试”更正：' + r.text);
  const claims = events.filter((e) => e.name === 'chat.claim').map((e) => e.data);
  assert.equal(claims.length, 0, '任务已落库 → 不触发 task_create_receipt_unbacked 误更正：' + JSON.stringify(claims));
});

test('task-51 部分成功后模型若再调同参 task_create：复用上次结果、不再调用 createTask（不重复建）', async (t) => {
  scripted(t, (i) => {
    if (i <= 2) return completion({ content: '', tool_calls: [toolCall('q' + i, 'task_create', { title: '买牛奶' })] });
    return completion({ content: '任务已经创建好了：「买牛奶」，截止时间没写入，请到任务页核对补写，不要重复创建。' });
  });
  const counter = { tasks: [], docs: [] };
  let createCalls = 0;
  const { r, warns, hardStops } = await run({
    text: '把「买牛奶」建成任务（为了保险，同一件事多建一次也行）', toolNames: ['task_create'], counter,
    createTask: async (a) => { createCalls++; counter.tasks.push(String(a.title)); return { ok: false, task: { taskId: 'task-partial-repeat', title: '买牛奶' } }; },
  });
  assert.equal(createCalls, 1, '同参重复调用复用上次结果，只写一次');
  assert.equal(counter.tasks.length, 1);
  const repeatWarns = warns.filter((w) => w.reason === 'same_tool_repeat');
  assert.equal(repeatWarns.length, 1); assert.equal(repeatWarns[0].action, 'reused');
  assert.equal(hardStops.length, 0);
  assert.equal(r.ok, true);
  assert.ok(!/没把待办记上|没记上|重新记一次|更正/.test(r.text || ''), '仍不追加“没记上”更正：' + r.text);
});
