// lib/chat-guard-g7.test.mjs —— 第一批 #16 chat 输出守卫 G7 验收（敏感词/格式 + deliver() 单点）
// 基线：master 39b293e。
// 契约（本文件按此验收 server/tomorrow/chat/reply.js 的 G7 守卫）：
//   G7 与 riskGuards.js G1-G6 同一纯函数框架（violation 形状 {guard,code,message,...}、
//   {ok, violations, safeText} 返回契约、fail-closed）。守聊天输出面：
//     敏感词：内部引导/守卫机制串（【意图路由· / 【说话风格： / 【任务缺件】 / 守卫文本 等）不得出现在正文；
//     格式：工具调用语法串（<tool_call> / <|tool_call|>）不得泄露为正文。
//   处置：命中片段整段摘除（不整体杀轮、不重写普通表达）；发生过滤时发一次 chat.guard 观察事件 +
//   返回对象带 guard 摘要；干净回复零变化（无 chat.guard 事件、返回对象无 guard 键、字节级透传）。
//   单点：generateReply 的 4 个输出分支（①规则回执/澄清 ②原生流 ③工具跟进流 ④裁决正文分片/兜底流）
//   全部经 deliver() 发射 message.delta；保存正文 === 用户所见正文（重放不二次泄露）。
// 运行（仓库根）：node --test lib/chat-guard-g7.test.mjs
// 注：本文件未登记进 p5 清单（package.json p5TestFiles / scripts/p5-manifest.json 不在本批写域），
//     由调用方显式运行；登记动作见任务报告。
import test from 'node:test';
import assert from 'node:assert/strict';

// ---- 隔离环境：必须在动态 import 产品模块之前设置（lib/llm.js 在加载时读 key/base）----
process.env.REAL_MODEL_ENABLED = '1';
process.env.DEEPSEEK_API_KEY = 'sk-g7-stub';
process.env.DEEPSEEK_BASE_URL = 'https://provider.invalid';
process.env.TOMORROW_CHAT_NATIVE_STREAM = '0'; // 单测默认关，原生流分支单独开

const {
  guardChatText, createChatOutputGuard, generateReply, CHAT_GUARD_VERSION,
} = await import('../server/tomorrow/chat/reply.js');

const preview = (value, max = 400) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch { return String(value); }
};
const joinedDeltas = (events) => events.filter(([e]) => e === 'message.delta').map(([, d]) => d.delta).join('');

// ==================================================================================
// 1) guardChatText 纯函数：干净透传 / 敏感词摘除 / 格式串摘除 / 多处命中 / 非字符串
// ==================================================================================
test('G7-1 guardChatText 纯函数：干净透传零变化，敏感词与工具语法整段摘除', () => {
  const clean = guardChatText('收到。今天先缓一下，我们再一起看。');
  assert.equal(clean.ok, true, '干净文本必须 ok');
  assert.deepEqual(clean.violations, [], '干净文本不得有违规');
  assert.equal(clean.safeText, '收到。今天先缓一下，我们再一起看。', '干净文本字节级透传');

  const sensitive = guardChatText('好的【意图路由·任务】直接建');
  assert.equal(sensitive.ok, false);
  assert.equal(sensitive.violations.length, 1);
  assert.equal(sensitive.violations[0].guard, 'G7');
  assert.equal(sensitive.violations[0].code, 'g7.internal_guide');
  assert.equal(sensitive.violations[0].kind, 'sensitive');
  assert.equal(sensitive.safeText, '好的任务】直接建', '命中片段整段摘除，其余文本原样保留');

  const tool = guardChatText('a<tool_call>b<|tool_call|>c');
  assert.equal(tool.ok, false);
  assert.equal(tool.violations.length, 2);
  assert.ok(tool.violations.every((v) => v.code === 'g7.tool_syntax' && v.kind === 'format'));
  assert.equal(tool.safeText, 'abc', '工具调用语法串全部摘除');

  const multi = guardChatText('【意图路由·文档】你【说话风格：直接】他说');
  assert.equal(multi.violations.length, 2, '多处命中逐条记录');
  assert.ok(!multi.safeText.includes('【意图路由'), '摘除后不含内部机制串');
  assert.ok(!multi.safeText.includes('【说话风格：'), '摘除后不含风格段头');

  assert.equal(guardChatText('').ok, true, '空输入 ok（空输出由上层既有空回复门禁兜底）');
  assert.equal(guardChatText(null).ok, true, '非字符串按空处理');
  assert.equal(guardChatText(undefined).safeText, '');
});

// ==================================================================================
// 2) createChatOutputGuard 流式守卫：跨分片边界容忍（敏感串被流分片切开也不漏）
// ==================================================================================
test('G7-2 流式守卫跨分片容忍：长前缀暂扣、补全后整段摘除、flush 冲刷尾巴', () => {
  const g = createChatOutputGuard();
  assert.equal(g.push('你好【意'), '你好', '『【意』是敏感串前缀：只发出安全前缀「你好」');
  assert.equal(g.push('图路由·任务】然后'), '任务】然后', '补齐后整段摘除，仅余其后文本');
  assert.equal(g.push('继续'), '继续');
  assert.equal(g.flush(), '', 'flush 冲刷暂留尾巴（此处无尾巴）');
  const summary = g.summary();
  assert.equal(summary.version, CHAT_GUARD_VERSION);
  assert.equal(summary.filtered, true);
  assert.deepEqual(summary.guards, ['G7']);
  assert.equal(summary.violations.length, 1, '跨分片的敏感串只记一次违规');
  assert.equal(summary.violations[0].code, 'g7.internal_guide');

  // 工具语法跨分片
  const g2 = createChatOutputGuard();
  assert.equal(g2.push('<'), '', '『<』是工具语法前缀：暂扣');
  assert.equal(g2.push('tool_call>'), '', '补齐后整段摘除');
  assert.equal(g2.push('done'), 'done');
  assert.equal(g2.flush(), '');
  assert.equal(g2.summary().violations.length, 1);
  assert.equal(g2.summary().violations[0].code, 'g7.tool_syntax');

  // 干净流：零扣留、零违规
  const g3 = createChatOutputGuard();
  assert.equal(g3.push('收到。'), '收到。');
  assert.equal(g3.push('谢谢。'), '谢谢。');
  assert.equal(g3.flush(), '');
  const s3 = g3.summary();
  assert.equal(s3.filtered, false);
  assert.deepEqual(s3.violations, []);
});

// ==================================================================================
// 3) 分支① 规则回执/澄清：deliver() 单点 + 过滤事件 + 返回 guard 摘要
// ==================================================================================
test('G7-3 分支①规则回执：questions 含内部机制串 → 摘除 + chat.guard 恰一次 + guard 摘要', async () => {
  const reply = {
    messages: [], maxTokens: 300, model: { provider: 'deepseek', requestMode: 'rule' },
    tools: undefined, included: [], toolContext: null, thinking: undefined, asks: [],
    questions: ['【意图路由·任务】请直接说', '第二问'],
  };
  const events = [];
  const emit = (event, data) => events.push([event, data]);
  const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {} });

  assert.equal(result.ok, true);
  assert.equal(result.mode, 'rule');
  assert.ok(!result.text.includes('【意图路由'), '保存正文必须是被过滤后的文本：' + preview(result.text));
  assert.equal(result.text, '任务】请直接说\n第二问', '命中片段摘除、其余逐字保留');
  assert.ok(result.guard, '发生过滤时返回对象必须带 guard 摘要');
  assert.equal(result.guard.filtered, true);
  assert.deepEqual(result.guard.guards, ['G7']);
  assert.equal(result.guard.violations.length, 1);

  const guardEvents = events.filter(([e]) => e === 'chat.guard');
  assert.equal(guardEvents.length, 1, '过滤发生 chat.guard 观察事件恰一次');
  assert.equal(guardEvents[0][1].version, CHAT_GUARD_VERSION);
  assert.deepEqual(guardEvents[0][1].guards, ['G7']);
  assert.equal(guardEvents[0][1].filtered, true);

  const deltas = events.filter(([e]) => e === 'message.delta');
  assert.ok(deltas.length > 0, '规则回执必须仍有 message.delta');
  for (const [, d] of deltas) assert.deepEqual(Object.keys(d).sort(), ['delta'], 'message.delta 字段集不变');
  assert.ok(!joinedDeltas(events).includes('【意图路由'), '用户看到的流里不得出现内部机制串');
});

// ==================================================================================
// 4) 分支① 干净回执零变化：无 chat.guard 事件、返回对象无 guard 键
// ==================================================================================
test('G7-4 干净回复零变化：无 chat.guard 事件、无 guard 键、字节级透传', async () => {
  const reply = {
    messages: [], maxTokens: 300, model: { provider: 'deepseek', requestMode: 'rule' },
    tools: undefined, included: [], toolContext: null, thinking: undefined, asks: [],
    questions: ['这轮要做什么？'],
  };
  const events = [];
  const emit = (event, data) => events.push([event, data]);
  const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {} });

  assert.equal(result.ok, true);
  assert.equal(result.text, '这轮要做什么？');
  assert.equal('guard' in result, false, '干净回复不得新增 guard 键');
  assert.equal(events.filter(([e]) => e === 'chat.guard').length, 0, '干净回复不得发 chat.guard 事件');
  assert.equal(joinedDeltas(events), '这轮要做什么？');
});

// ==================================================================================
// 5) 分支② 原生流：跨分片敏感串经真流式 deliver() 摘除
// ==================================================================================
test('G7-5 分支②原生流：敏感串跨 SSE 分片 → deliver() 摘除 + 事件序列护栏', async () => {
  process.env.TOMORROW_CHAT_NATIVE_STREAM = '1';
  try {
    const reply = {
      messages: [{ role: 'user', content: 'hi' }], maxTokens: 300, model: { provider: 'deepseek', requestMode: 'real' },
      tools: undefined, included: [], toolContext: null, thinking: undefined,
    };
    const events = [];
    const emit = (event, data) => events.push([event, data]);
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      assert.equal(String(url), 'https://provider.invalid/chat/completions');
      const body = JSON.parse(options.body);
      assert.equal(body.stream, true, '原生流分支必须走流式请求');
      return new Response(
        'data: {"choices":[{"delta":{"content":"【意"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"图路由·任务】好"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":"的"}}]}\n\n' +
        'data: {"choices":[{"delta":{"content":""},"finish_reason":"stop"}]}\n\n' +
        'data: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    };
    try {
      const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {} });
      assert.equal(result.ok, true);
      assert.equal(result.mode, 'real');
      assert.equal(result.text, '任务】好的', '跨分片敏感串整段摘除：' + preview(result.text));
      assert.ok(result.guard, '过滤必须带 guard 摘要');
      assert.equal(events.filter(([e]) => e === 'chat.guard').length, 1);
      assert.ok(!joinedDeltas(events).includes('【意图路由'), '流中不得出现内部机制串');
    } finally {
      globalThis.fetch = original;
    }
  } finally {
    process.env.TOMORROW_CHAT_NATIVE_STREAM = '0';
  }
});

// ==================================================================================
// 6) 分支③ 工具跟进流：工具结果后的追问流同样过 deliver() 单点
// ==================================================================================
test('G7-6 分支③工具跟进流：notes 存在 → 跟进流敏感串摘除，tools/handoff 语义不变', async () => {
  const reply = {
    messages: [{ role: 'user', content: '建个任务' }], maxTokens: 300, model: { provider: 'deepseek', requestMode: 'real' },
    tools: undefined, included: [], thinking: undefined,
    toolContext: { createTask: async (args) => ({ ok: true, task: { id: 't1', title: args.title } }) },
  };
  const events = [];
  const emit = (event, data) => events.push([event, data]);
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    assert.equal(String(url), 'https://provider.invalid/chat/completions');
    const body = JSON.parse(options.body);
    if (!body.stream) {
      return new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'task_create', arguments: '{"title":"开会"}' } }] } }] }), { status: 200 });
    }
    return new Response(
      'data: {"choices":[{"delta":{"content":"【意图路由·任务】"}}]}\n\n' +
      'data: {"choices":[{"delta":{"content":"好的"}}]}\n\n' +
      'data: [DONE]\n\n',
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );
  };
  try {
    const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {} });
    assert.equal(result.ok, true);
    assert.deepEqual(result.tools, ['task_create'], '工具执行名单语义不变');
    assert.equal(result.text, '任务】好的', '跟进流同样过守卫：' + preview(result.text));
    assert.ok(result.guard);
    assert.equal(events.filter(([e]) => e === 'chat.guard').length, 1);
    assert.equal(events.filter(([e]) => e === 'tool.result').length, 1, 'tool.result 事件不受影响');
    const toolResult = events.find(([e]) => e === 'tool.result')[1];
    assert.equal(toolResult.handoff, undefined, '普通聊天不盖 handoff（既有契约不变）');
  } finally {
    globalThis.fetch = original;
  }
});

// ==================================================================================
// 7) 分支④ 裁决正文分片：decision 正文（8 字分片）中的敏感串摘除
// ==================================================================================
test('G7-7 分支④裁决正文分片：完整回复正文分片发射前逐片过守卫', async () => {
  const reply = {
    messages: [{ role: 'user', content: '随便聊聊' }], maxTokens: 300, model: { provider: 'deepseek', requestMode: 'real' },
    tools: undefined, included: [], toolContext: null, thinking: undefined,
  };
  const events = [];
  const emit = (event, data) => events.push([event, data]);
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), 'https://provider.invalid/chat/completions');
    // 8 字分片会把「【意图路由·任务】」切在两片之间——守卫必须跨片摘除。
    return new Response(JSON.stringify({ choices: [{ message: { content: '好的。【意图路由·任务】明天再说' } }] }), { status: 200 });
  };
  try {
    const result = await generateReply({ actor: 'a', reply, signal: new AbortController().signal, dispatch: null, emit, onUsage: () => {} });
    assert.equal(result.ok, true);
    assert.ok(!result.text.includes('【意图路由'), '裁决正文中的内部机制串必须摘除：' + preview(result.text));
    assert.ok(result.guard);
    assert.equal(events.filter(([e]) => e === 'chat.guard').length, 1);
    assert.ok(!joinedDeltas(events).includes('【意图路由'));
  } finally {
    globalThis.fetch = original;
  }
});
