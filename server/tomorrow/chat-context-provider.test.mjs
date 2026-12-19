import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tomorrowPageSource } from '../../scripts/lib/page-source.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-context-provider-'));
const actor = 'context-test-owner';
const memoryPath = path.join(dir, 'memory.json');
const provider = 'https://provider.invalid/chat/completions';
Object.assign(process.env, {
  STORE_BACKEND:'json', STORE_DATA_DIR:path.join(dir,'store'), LEGACY_STORE_DIR:path.join(dir,'legacy'),
  TOMORROW_MEMORY_PATH:memoryPath, TOMORROW_MESSAGES_PATH:path.join(dir,'messages.json'),
  TOMORROW_STATE_PATH:path.join(dir,'state.json'), P5_STORE_PATH:path.join(dir,'p5.sqlite'),
  TOMORROW_DEMO_ACTOR:actor, P5_SESSION_SECRET:'local-context-test', TOMORROW_DEMO_SESSION:'1',
  SCHEDULER_ENABLED:'0', REAL_MODEL_ENABLED:'1', TOMORROW_EXTRACT_MODEL:'0',
  // 本文件逐条核对「聊天请求」本身；后台记忆管家（P1：标敏感度/复核规则槽位）、检索注（M2）与抽取模型一样关掉，
  // 免得后台请求混进捕获（它们有自己的测试 memory-steward / memory-gloss-warmup；INF-01 下调 gloss 门槛后，
  // 历史超过 3000 字就会每轮写注，本文件的长历史用例会因此多出一次后台模型请求）。
  TOMORROW_MEMORY_STEWARD:'0',
  TOMORROW_MEMORY_GLOSS:'0',
  DEEPSEEK_BASE_URL:'https://provider.invalid', DEEPSEEK_API_KEY:'sk-c5-stub',
  // S1 扩容后默认窗口 200k；本文件验的是"预算紧时 full→lean→none 的降级契约"，钉回小窗口来验（cc 2026-12-07）
  TOMORROW_CHAT_CONTEXT_WINDOW:'16000',
});
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') {
      return { url:pathToFileURL(path.join(root,'node_modules','next','server.js')).href,shortCircuit:true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(root,specifier.slice(2));
      for (const candidate of [base,base+'.js',path.join(base,'index.js')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url:pathToFileURL(candidate).href,shortCircuit:true };
        }
      }
    }
    return next(specifier,context);
  },
});
after(() => hook.deregister());

const { issueSession } = await import('../p5/auth.js');
const { createMessageStore } = await import('./messageStore.js');
const { createSuppressionStore } = await import('./suppression.js');
const { chatBudget, estimateTextTokens } = await import('../ports/contextBudget.js');
const { POST } = await import('../../app/api/chat/route.js');
const token = issueSession(actor);
const { inputBudget, maxOutput } = chatBudget();
const ownHit = '【命中末尾记号】';
const facts = [
  { actor, factId:'f-own', version:1, scope:'global', expiresAt:null, certainty:'inferred', domain:'合同',
    text:'合同'+'谈'.repeat(76)+ownHit },
  { actor, factId:'f-denied', version:1, scope:'global', expiresAt:null, certainty:'denied', domain:'合同', text:'【已拒绝内容】' },
  { actor:'other', factId:'f-private', version:1, scope:'global', expiresAt:null, certainty:'stated', domain:'合同', text:'【别的账号内容】' },
];
function seedMemories() {
  fs.writeFileSync(memoryPath, JSON.stringify({ version:1, facts }));
}
function seedHistory(conversationId) {
  const messages = createMessageStore();
  for (let i=0;i<5;i++) {
    for (const role of ['user','assistant']) {
      const write = messages.append({ actor, conversationId, id:role+'-old-'+i, role, text:'旧'+i+'：'+'甲'.repeat(1800) });
      assert.equal(write.ok,true);
    }
  }
}
function capture(t, reply) {
  const calls = [];
  t.mock.method(globalThis,'fetch',async (url,options) => {
    assert.equal(String(url),provider,'only the model stub may be called');
    const body = JSON.parse(options.body);
    calls.push(body);
    if (reply) return reply(body,calls.length);
    return Response.json({ choices:[{message:{content:'收到。'}}] });
  });
  return calls;
}
async function submit(conversationId, text, { turnId = 'now', noTools = true } = {}) {
  const res = await POST(new Request('http://local/api/chat',{
    method:'POST', headers:{'x-p5-session':token,'content-type':'application/json'},
    body:JSON.stringify({text,conversationId,turnId,noTools}),
  }));
  assert.equal(res.status,200);
  return (await res.text()).split('\n\n').filter(Boolean).map(chunk => {
    const [type,data] = chunk.split('\n');
    return [type.slice(7),JSON.parse(data.slice(6))];
  });
}
const event = (events,name) => events.find(([type]) => type===name)?.[1];

test('禁提与禁提库读取失败，均不向聊天供应商提交已保存的主题事实', async t => {
  seedMemories();
  const suppression = createSuppressionStore();
  const calls = capture(t);
  const prompt = () => calls.at(-1).messages.find(m => m.role === 'system').content;
  await submit('before-suppression', '请看合同');
  assert.ok(prompt().includes(ownHit));
  assert.equal(suppression.create({actor,scope:'theme',topic:facts[0].text,reason:'确认禁提'}).ok,true);
  await submit('with-suppression', '请看合同');
  assert.ok(!prompt().includes(ownHit));
  fs.writeFileSync(suppression.filePath, 'unreadable');
  try {
    const result = await submit('unavailable-suppression', '请看合同');
    assert.equal(event(result,'turn.started').memories.fallbackReason,'memory_unavailable');
    assert.ok(!prompt().includes(ownHit));
  } finally { fs.unlinkSync(suppression.filePath); }
});

test('供应商分块边界不改变正文，SSE、落盘和重放逐字一致', async t => {
  const text = '  İHello world\n  item\n\n';
  const model = '  İHello<tool_call>omit</tool_call> world\n  item<|tool_call|>omit<|end_tool_call|>\n\n';
  let pieces;
  const calls = capture(t, body => {
    if (!body.stream) return Response.json({ choices: [{ message: { content: '' } }] });
    return new Response(pieces.map(content => 'data: ' + JSON.stringify({choices:[{delta:{content}}]}) + '\n\n').join('') + 'data: [DONE]\n\n');
  });
  for (const [i, chunks] of [[model], Array.from(model), [model.slice(0, 4), model.slice(4)]].entries()) {
    pieces = chunks;
    const conversation = 'layout-' + i;
    const join = events => events.filter(([k]) => k === 'message.delta').map(([,d]) => d.delta).join('');
    const first = await submit(conversation, '格式样例');
    assert.ok(event(first, 'turn.completed'));
    assert.equal(join(first), text);
    const saved = createMessageStore().list({ actor, conversationId: conversation });
    assert.equal(saved.items.find(item => item.role === 'assistant').text, text);
    assert.equal(join(await submit(conversation, '格式样例')), text);
  }
  assert.equal(calls.length, 6);
});
function budgetOf(body) {
  const messageCost = body.messages.reduce((n,m) => n+estimateTextTokens(m.content),0);
  return messageCost+(body.tools ? estimateTextTokens(JSON.stringify(body.tools)) : 0);
}

test('实际供应商请求：预算足走 full，按需正文有证据并排除其他账号和 denied',async t => {
  seedMemories();
  const calls = capture(t);
  const events = await submit('context-full','请看合同');
  assert.equal(calls.length,1);
  assert.equal(calls[0].max_tokens,maxOutput);
  const sys = calls[0].messages[0].content;
  assert.ok(sys.includes('【记忆索引】'));
  // B2（cc 2026-12-08）：拼接改按稳定性排（常驻 → 索引 → 本轮查到的 → 当前时间），按需段在索引之后
  const retrievedPart = sys.split('【本轮查到的记忆】')[1] || '';
  const indexPart = sys.split('【记忆索引】')[1].split('【本轮查到的记忆】')[0];
  assert.ok(retrievedPart.includes(ownHit) && !indexPart.includes(ownHit),'专有标记只可出现在按需记忆段');
  assert.ok(!sys.includes('【已拒绝内容】') && !sys.includes('【别的账号内容】'));
  const status = event(events,'turn.started').memories;
  assert.equal(status.mode,'full');
  assert.equal(status.fallbackReason,null);
  assert.equal(status.retrievedCount,1);
  assert.equal(event(events,'turn.completed').messageId,'assistant-now');
});

test('实际供应商请求：五轮长历史触发 lean，保留最新完整输入与命中证据',async t => {
  seedMemories();
  seedHistory('context-long');
  const calls = capture(t);
  const latest = '现在问合同：'+'新'.repeat(1700)+'末尾';
  const events = await submit('context-long',latest);
  assert.equal(calls.length,1);
  const body = calls[0];
  const stats = event(events,'turn.started').memories;
  assert.equal(stats.mode,'lean');
  assert.equal(stats.fallbackApplied,true);
  assert.equal(stats.fallbackReason,'context_budget');
  assert.ok(stats.budget.omittedMessages>0);
  assert.equal(stats.budget.estimatedInputTokens,budgetOf(body));
  assert.ok(budgetOf(body)<=inputBudget);
  assert.equal(body.messages.at(-1).content,latest);
  assert.ok(!body.messages.some(m=>m.content.startsWith('旧0：')));
  assert.ok(body.messages[0].content.includes(ownHit));
  assert.ok(!body.messages[0].content.includes('【记忆索引】'));
  assert.ok(event(events,'turn.completed'));
  const replayed = await submit('context-long',latest);
  assert.equal(event(replayed,'turn.completed').replayed,true);
  assert.equal(calls.length,1);
});

test('记忆存储损坏明确降级，保留当前输入且不覆盖损坏文件',async t => {
  fs.writeFileSync(memoryPath,'broken-memory-test');
  const calls = capture(t);
  const events = await submit('context-corrupt','这句话仍然应该送达');
  assert.equal(calls.length,1);
  const status = event(events,'turn.started').memories;
  assert.equal(status.mode,'none');
  assert.equal(status.fallbackReason,'memory_unavailable');
  assert.equal(status.fallbackApplied,true);
  assert.equal(calls[0].messages.at(-1).content,'这句话仍然应该送达');
  assert.equal(fs.readFileSync(memoryPath,'utf8'),'broken-memory-test');
  assert.ok(event(events,'turn.completed'));
});

test('旧工具链的后续流式请求也保留最新提问、只用一条 system 且符合预算',async t => {
  seedMemories();
  seedHistory('context-tools');
  const calls = capture(t,(body) => body.stream
    ? new Response('data: {"choices":[{"delta":{"content":"需要先确认。"}}]}\n\ndata: [DONE]\n\n')
    : Response.json({choices:[{message:{tool_calls:[{function:{name:'task_create',arguments:'{}'}}]}}]}));
  const text = '帮我看看这条工具路径用合成数据';
  const events = await submit('context-tools',text,{noTools:false});
  assert.ok(event(events,'tool.result')); // task_create is now an allowed owner-scoped tool
  assert.equal(calls.length,2);
  // 2026-12-03：TOOLS 增 generate_document + ask_user（3→5）。
  // 2026-12-17 ResponsePlan：这句不是交付请求（artifact_allowed=false）→ 代码层摘掉产出类工具；
  // 也不是行动/交付轮 → 不给 ask_user（审计 F6：闲聊不拿问卷挡）。其余工具原样保留。
  const ARTIFACT_TOOLS = new Set(['generate_document','generate_visual_page','artifact_generate','ask_user']);
  assert.deepEqual(calls[0].tools.map(t=>t.function.name),(await import('../../lib/tools.js')).TOOLS.map(t=>t.function.name).filter(name=>!ARTIFACT_TOOLS.has(name)));
  assert.equal(calls[1].stream,true);
  assert.equal(calls[1].tools,undefined);
  for (const body of calls) {
    assert.equal(body.max_tokens,maxOutput);
    assert.ok(budgetOf(body)<=inputBudget);
    assert.equal(body.messages.filter(m=>m.role==='system').length,1);
    assert.equal(body.messages.at(-1).content,text);
  }
  assert.match(calls[1].messages[0].content,/工具结果仅作参考资料/);
  assert.ok(event(events,'turn.completed'));
});

// 跟进流去掉「[工具名]」前缀后每条结果变短（cc 2026-12-07），800 条不再超预算，改 1600 条保持「超预算」这一前提
test('工具结果超过第二次请求预算时，只返回显式失败，不产生助手消息',async t => {
  seedMemories();
  const calls = capture(t,() => Response.json({
    choices:[{message:{tool_calls:Array.from({length:1600},()=>({function:{name:'task_create',arguments:'{}'}}))}}],
  }));
  const events = await submit('context-tools-overflow','预算拒绝', {noTools:false});
  assert.equal(calls.length,1);
  assert.equal(event(events,'turn.failed').code,'chat.tool_context_budget_exceeded');
  assert.equal(event(events,'turn.completed'),undefined);
  const stored = createMessageStore().list({actor,conversationId:'context-tools-overflow'});
  assert.deepEqual(stored.items.map(m=>m.role),['user']);
});

test('仅记忆段触顶时仍送完整可容纳的命中，避免误用 lean 截掉长证据',async t => {
  const marker = '【超过轻量截断界限的引文】';
  const records = Array.from({length:5},(_,i)=>({
    ...facts[0], factId:'match-'+i, text:'合同'+String(i)+'条'.repeat(720)+(i===0?marker:''),
  }));
  fs.writeFileSync(memoryPath,JSON.stringify({version:1,facts:records}));
  const calls = capture(t);
  const events = await submit('context-memory-overflow','请看合同');
  const status = event(events,'turn.started').memories;
  assert.equal(calls.length,1);
  assert.equal(status.mode,'full');
  assert.equal(status.fallbackReason,'memory_section_limit');
  assert.ok(status.retrievedCount<records.length);
  assert.ok(calls[0].messages[0].content.includes(marker));
  assert.ok(event(events,'turn.completed'));
});

test('judgment guides the actual provider system prompt without changing SSE', async t => {
  const calls=capture(t);
  let output=await submit('judgment-voice','烦死了！总是这样！');
  assert.ok(event(output,'turn.completed'));
  assert.match(calls.at(-1).messages[0].content,/先接住/);
  output=await submit('judgment-gaps','把客厅装一下吧');
  assert.ok(event(output,'turn.completed'));
  assert.match(calls.at(-1).messages[0].content,/任务缺件.*澄清问题/);
  output=await submit('judgment-neutral','早上好');
  assert.ok(event(output,'turn.completed'));
  assert.doesNotMatch(calls.at(-1).messages[0].content,/【此刻状态】|【任务缺件】/);
});

test('judgment applies corrected task fields and omits guidance for a status report', async t => {
  const calls = capture(t);
  const prompt = () => calls.at(-1).messages[0].content;
  const current = 'judgment-corrections';
  await submit(current, '把客厅装一下吧。', { turnId: 'plan' });
  await submit(current, '标准：能安全入住；执行人：小张；验收人：小李', { turnId: 'labels' });
  assert.doesNotMatch(prompt(), /什么样才算合格|最后由谁验收/);
  const changed = await submit(current, '验收人：暂未确定。', { turnId: 'corrected' });
  assert.ok(event(changed, 'turn.completed'));
  assert.equal(event(changed, 'turn.completed').turnId, 'corrected');
  assert.match(prompt(), /最后由谁验收/);
  assert.doesNotMatch(prompt(), /什么样才算合格/);
  await submit('judgment-status', '计划已经交付了，晚安。');
  assert.doesNotMatch(prompt(), /【任务缺件】/);
});

test('judgment guides the provider for concrete next steps and explicit self-questioning', async t => {
  const calls = capture(t);
  for (const [turnId, text, instruction] of [
    ['clear', '我不干了，下周去新公司报到。', /只摆已知事实/],
    ['aware', '我不干了……你说我是不是该再忍忍？', /顺着用户已经察觉/],
  ]) {
    const output = await submit('judgment-voice-acceptance', text, { turnId });
    assert.ok(event(output, 'turn.completed'));
    assert.match(calls.at(-1).messages[0].content, instruction);
  }
});

test('chat uses explicit reflection and trade-offs while leaving ambiguous remarks unclassified', async t => {
  const calls = capture(t);
  for (const [turnId, text, guidance] of [
    ['reflection', '可能是我自己太较真了。', /顺着用户已经察觉/],
    ['tradeoff', '两个方案各有利弊，我还得掂量。', /只摆已知事实/],
    ['outburst', '这破工作我一天都待不下去了。', /先接住/],
    ['ambiguous', '别管我了，真的。', null],
  ]) {
    const output = await submit('judgment-voice-precision', text, { turnId });
    assert.equal(event(output, 'turn.completed')?.turnId, turnId);
    const system = calls.at(-1).messages[0].content;
    if (guidance) assert.match(system, guidance);
    else assert.doesNotMatch(system, /【此刻状态】|【任务缺件】/u);
  }
});

test('multi-turn natural answers stop repeated questions and complete the checklist', async t => {
  const calls = capture(t);
  const prompt = () => calls.at(-1).messages[0].content;
  await submit('multiturn-natural', '把客厅装一下吧', { turnId: 'a' });
  // 2026-12-17 ResponsePlan：一轮只问一个阻塞问题（标准优先），不再一次端出「合格标准 + 谁验收」两问。
  assert.match(prompt(), /什么样才算合格/);
  assert.doesNotMatch(prompt(), /最后由谁验收/);
  await submit('multiturn-natural', '简单弄弄，我自己验收', { turnId: 'b' });
  assert.doesNotMatch(prompt(), /什么样才算合格|最后由谁验收/);
  assert.match(prompt(), /谁负责推进/);
  const result = await submit('multiturn-natural',
    '我来负责；需求方：我们一家；问题：动线拥挤；现状：还没施工；顾虑：尽量保留地板', { turnId: 'c' });
  assert.equal(event(result, 'turn.completed')?.turnId, 'c');
  assert.doesNotMatch(prompt(), /【任务缺件】/);
});

test('multi-turn task and conversation boundaries isolate earlier requirements', async t => {
  const calls = capture(t);
  const prompt = () => calls.at(-1).messages[0].content;
  await submit('multiturn-isolation', '把客厅装一下吧。标准：能安全入住', { turnId: 'a' });
  assert.doesNotMatch(prompt(), /什么样才算合格/);
  await submit('multiturn-isolation', '这个项目推进一下', { turnId: 'b' });
  assert.match(prompt(), /什么样才算合格/);
  const modelHistory = calls.at(-1).messages.filter(message => message.role !== 'system').map(message => message.content);
  assert.deepEqual(modelHistory, ['这个项目推进一下']);
  await submit('multiturn-isolation', '对了，换个事', { turnId: 'c' });
  assert.doesNotMatch(prompt(), /【任务缺件】/);
  await submit('multiturn-other', '标准是能验收，我自己验收', { turnId: 'd' });
  assert.doesNotMatch(prompt(), /【任务缺件】/);
});

test('clarifications replace unordered, incomplete or extra provider output before SSE', async t => {
  const calls = capture(t, () => Response.json({
    choices: [{ message: { content: '另外，你确定只要简单弄弄吗？', tool_calls: [
      { function: { name: 'unexpected_tool', arguments: '{}' } },
    ] } }],
  }));
  await submit('clarification-contract', '把客厅装一下吧', { turnId: 'a', noTools: false });
  const events = await submit('clarification-contract', '就简单弄弄，我自己验收', { turnId: 'b', noTools: false });
  assert.equal(event(events, 'turn.completed')?.turnId, 'b');
  assert.equal(calls.at(-1).tools, undefined);
  // 2026-12-17 ResponsePlan：一轮最多一个阻塞问题（标准、执行人优先；受众/问题等可选槽不再成串追问）。
  assert.equal(events.filter(([type]) => type === 'message.delta').map(([, data]) => data.delta).join(''),
    '谁负责推进？');
  assert.equal(events.some(([type]) => type.startsWith('tool.')), false);
});

test('local clarification persists, replays, and uses no provider even with real mode enabled', async t => {
  const previous = process.env.TOMORROW_CHAT_RULE_CLARIFICATIONS;
  process.env.TOMORROW_CHAT_RULE_CLARIFICATIONS = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.TOMORROW_CHAT_RULE_CLARIFICATIONS;
    else process.env.TOMORROW_CHAT_RULE_CLARIFICATIONS = previous;
  });
  const calls = capture(t);
  const turns = [await submit('local-clarification', '把客厅装一下吧'), await submit('local-clarification', '把客厅装一下吧')];
  assert.equal(calls.length, 0);
  const done = turns.map(events => event(events, 'turn.completed'));
  assert.equal(done[0].model.requestMode, 'rule');
  assert.equal(done[1].model.requestMode, 'rule');
  assert.equal(done[0].messageId, done[1].messageId);
  assert.equal(done[1].replayed, true);
});

test('native answer sends a delta before the provider finishes', async t => {
  const previous = process.env.TOMORROW_CHAT_NATIVE_STREAM;
  const prevTools = process.env.TOMORROW_MEMORY_TOOLS;
  process.env.TOMORROW_CHAT_NATIVE_STREAM = '1';
  // 原生流只走「无工具」轮；本文件前面的用例给同一账号攒了很多记忆（索引有省略）→ B3 会给 memory_search，
  // 那一轮就按工具轮先决策再出字（设计如此）。这里测的是无工具轮的出字顺序，所以关掉记忆工具。
  process.env.TOMORROW_MEMORY_TOOLS = '0';
  t.after(() => {
    if (previous === undefined) delete process.env.TOMORROW_CHAT_NATIVE_STREAM;
    else process.env.TOMORROW_CHAT_NATIVE_STREAM = previous;
    if (prevTools === undefined) delete process.env.TOMORROW_MEMORY_TOOLS;
    else process.env.TOMORROW_MEMORY_TOOLS = prevTools;
  });
  const encode = value => new TextEncoder().encode(value);
  let upstream;
  const calls = capture(t, () => new Response(new ReadableStream({
    start(controller) {
      upstream = controller;
      controller.enqueue(encode('data: {"choices":[{"delta":{"content":"先到了"}}]}\n\n'));
    },
  })));
  const res = await POST(new Request('http://local/api/chat', {
    method: 'POST', headers: { 'x-p5-session': token, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '早上好', conversationId: 'native-stream-order', noTools: true }),
  }));
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  let received = '';
  try {
    while (!received.includes('先到了')) {
      const part = await reader.read();
      assert.equal(part.done, false);
      received += decoder.decode(part.value, { stream: true });
    }
    assert.equal(calls[0].stream, true);
    assert.doesNotMatch(received, /turn.completed/u);
    upstream.enqueue(encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
    upstream.close();
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      received += decoder.decode(part.value, { stream: true });
    }
    assert.match(received, /turn.completed/u);
  } finally { await reader.cancel(); }
});

test('long task context recovers answered fields beyond the model history window', async t => {
  const previous = process.env.TOMORROW_CHAT_LONG_TASK_CONTEXT;
  process.env.TOMORROW_CHAT_LONG_TASK_CONTEXT = '1';
  t.after(() => {
    if (previous === undefined) delete process.env.TOMORROW_CHAT_LONG_TASK_CONTEXT;
    else process.env.TOMORROW_CHAT_LONG_TASK_CONTEXT = previous;
  });
  const calls = capture(t);
  const conversationId = 'long-task-saved';
  const store = createMessageStore();
  for (const [i, text] of ['把客厅装一下吧', '就简单弄弄，我自己验收', ...Array(14).fill('今天天气真好')].entries()) {
    assert.equal(store.append({ actor, conversationId, id: 'old-' + i, text, role: 'user' }).ok, true);
  }
  await submit(conversationId, '继续装修');
  const system = calls.at(-1).messages[0].content;
  assert.match(system, /谁负责推进/u);
  assert.doesNotMatch(system, /什么样才算合格|最后由谁验收/u);
  // S1 扩容（对标 Today 整段会话进窗口）：16 条短消息现在整段在窗口里（此前只取最近 11 条，第 1 句落在窗口外）
  assert.equal(calls.at(-1).messages.some(message => message.content === '把客厅装一下吧'), true);
});

test('returning to A recovers its answers without sending B history', async t => {
  const calls = capture(t);
  const id = 'switch-a-b-a';
  await submit(id, '把客厅装一下吧，标准：保留地板，验收人：我', { turnId: 'a' });
  await submit(id, '换个事，帮我推进展台项目，标准：周五交付', { turnId: 'b' });
  await submit(id, '回到客厅装修', { turnId: 'back' });
  const messages = calls.at(-1).messages;
  assert.doesNotMatch(messages[0].content, /什么样才算合格|最后由谁验收/u);
  assert.match(messages[0].content, /谁负责推进/u);
  assert.ok(messages.some(item => item.content.includes('保留地板')));
  assert.ok(messages.every(item => !item.content.includes('周五交付')));
  await submit(id, '换个事，帮我装修卧室', { turnId: 'second' });
  await submit(id, '回到装修', { turnId: 'ambiguous' });
  assert.match(calls.at(-1).messages[0].content, /你想接着聊哪一个任务/u);
});

test('same-category tasks support precise names and one-word selection replies', async t => {
  const calls = capture(t);
  const id = 'two-rooms-return';
  await submit(id, '把客厅装一下吧，标准：保留地板', { turnId: 'a' });
  await submit(id, '换个事，帮我装修卧室，标准：保留衣柜', { turnId: 'b' });
  await submit(id, '回到客厅装修', { turnId: 'named' });
  const latest = () => calls.at(-1).messages.map(message => message.content).join('\n');
  assert.match(latest(), /保留地板/u);
  assert.doesNotMatch(latest(), /保留衣柜|哪一个任务/u);
  await submit(id, '回到装修', { turnId: 'ambiguous' });
  assert.match(latest(), /哪一个任务/u);
  await submit(id, '卧室', { turnId: 'selected' });
  assert.match(latest(), /保留衣柜/u);
  assert.doesNotMatch(latest(), /保留地板|什么样才算合格/u);
});

test('native stream error beats a valid-looking DONE without billing', async t => {
  const before = process.env.TOMORROW_CHAT_NATIVE_STREAM;
  process.env.TOMORROW_CHAT_NATIVE_STREAM = '1';
  t.after(() => {
    if (before === undefined) delete process.env.TOMORROW_CHAT_NATIVE_STREAM;
    else process.env.TOMORROW_CHAT_NATIVE_STREAM = before;
  });
  capture(t, () => new Response('data: {"choices":[{"delta":{"content":"部分回复"}}]}\n\nevent: error\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  const id = 'native-explicit-event-error';
  const events = await submit(id, '早上好');
  assert.ok(event(events, 'turn.failed'));
  assert.equal(event(events, 'turn.completed'), undefined);
  assert.ok(createMessageStore().list({ actor, conversationId:id }).items.every(item => item.role !== 'assistant'));
});

test('a missing named task cannot silently resume a different task in the same category', async t => {
  const calls = capture(t);
  const id = 'task-name-not-found';
  await submit(id, '把客厅装一下吧，标准：保留地板', { turnId: 'existing' });
  await submit(id, '回到厨房装修', { turnId: 'missing' });
  const prompt = calls.at(-1).messages;
  assert.match(prompt[0].content, /请说一下任务名称/);
  assert.ok(prompt.every(message => !message.content.includes('保留地板')));
});

test('Muse directs task selection and field answers into Chat before date heuristics', async () => {
  const html = tomorrowPageSource();
  const router = Function(html.slice(html.indexOf('  function wantsPlan(t)'), html.indexOf('  function serverRespond(')) + 'return wantsPlan;')();
  for (const text of ['标准：明天下午能验收', '回到明天的展台项目', '帮我把客厅装一下吧']) assert.equal(router(text), false);
  assert.equal(router('帮我现在整理展台物料清单'), false); // artifact requests go to server tools
  assert.equal(router('提醒我明天买牛奶'), true);
  const { trackTaskGaps } = await import('./application/gapDetect.js');
  assert.ok(trackTaskGaps(['帮我把客厅装一下吧']).questions.length > 0);
});
