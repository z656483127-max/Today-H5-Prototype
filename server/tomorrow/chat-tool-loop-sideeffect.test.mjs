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
const { TOOLS, isSideEffectTool } = await import('../../lib/tools.js');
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

async function run({ text, toolNames, counter }) {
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
      createTask: async (input) => {
        counter.tasks.push(String((input && input.title) || '未命名任务'));
        return { ok: true, task: { id: 'task-' + counter.tasks.length, title: counter.tasks[counter.tasks.length - 1] } };
      },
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
