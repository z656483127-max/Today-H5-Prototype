// 后台任务（AGENT-ROLES §9）：存储 / 读网页安全 / 执行循环 / 应用服务（内核 + 回报）/ 主控工具 / 主控上下文 全链路
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentTaskStore, MAX_ACTIVE_PER_ACTOR } from './agentTasks/store.js';
import { checkTarget, webFetch, htmlToText, isPrivateAddress, decodeBody } from './capabilities/web-fetch/index.js';
import { runAgentTask, sanitizeResult } from './agentTasks/executor.js';
import { createAgentTaskService, deliveryText } from './application/agentTasks.js';
import { createMessageStore } from './messageStore.js';
import { executeTool, AGENT_TOOLS } from '../../lib/tools.js';
import { prepareReply } from './chat/reply.js';
import { delegateStatement } from './chat/context.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-tasks-'));
const storeAt = (dir) => createAgentTaskStore({ filePath: path.join(dir, 'agent-tasks.json') });
const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const call = (id, name, args) => ({ id, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const scripted = (steps) => { let i = 0; const seen = []; const fn = async (opts) => { seen.push(opts); const s = steps[Math.min(i++, steps.length - 1)]; return typeof s === 'function' ? s(opts) : s; }; fn.seen = seen; return fn; };

test('存储：建/列/补充/状态推进；按人隔离；同时在跑上限；结束态不可再改', () => {
  const s = storeAt(tmp());
  const a = s.create({ actor: 'u1', name: '查杭州亲子去处', kind: 'research', brief: '周末带 5 岁孩子在杭州去哪玩，要室内' });
  assert.ok(a.ok);
  assert.equal(a.task.status, 'queued');
  assert.equal(s.list({ actor: 'u2' }).items.length, 0, '别人看不到');
  assert.equal(s.get({ actor: 'u2', taskId: a.task.taskId }).ok, false);
  assert.equal(s.create({ actor: 'u1', name: '', brief: 'xxxxx' }).code, 'agent_tasks.invalid_input');
  assert.equal(s.create({ actor: 'u1', name: 'x', kind: 'bogus', brief: 'xxxxx' }).code, 'agent_tasks.invalid_input');
  for (let i = 1; i < MAX_ACTIVE_PER_ACTOR; i++) assert.ok(s.create({ actor: 'u1', name: 't' + i, brief: '说明说明' + i }).ok);
  assert.equal(s.create({ actor: 'u1', name: 'over', brief: '说明说明' }).code, 'agent_tasks.too_many_active');
  assert.ok(s.create({ actor: 'u2', name: 'other', brief: '说明说明' }).ok, '别人的上限独立');
  const id = a.task.taskId;
  assert.ok(s.appendInput({ actor: 'u1', taskId: id, text: '最好在西湖边' }).ok);
  assert.deepEqual(s.takeInputs({ actor: 'u1', taskId: id }).inputs, ['最好在西湖边']);
  assert.deepEqual(s.takeInputs({ actor: 'u1', taskId: id }).inputs, [], '读过的不再给');
  assert.equal(s.transition({ actor: 'u1', taskId: id, to: 'succeeded' }).code, 'agent_tasks.bad_transition', 'queued 不能直接成功');
  assert.ok(s.transition({ actor: 'u1', taskId: id, to: 'running' }).ok);
  assert.ok(s.transition({ actor: 'u1', taskId: id, to: 'succeeded', patch: { result: { summary: 's', report: 'r', sources: [{ title: 't', url: 'https://a.example/x' }] } } }).ok);
  assert.equal(s.transition({ actor: 'u1', taskId: id, to: 'cancelled' }).code, 'agent_tasks.bad_transition', '结束了不能再停');
  assert.equal(s.appendInput({ actor: 'u1', taskId: id, text: '再加一条' }).code, 'agent_tasks.finished');
  assert.equal(s.get({ actor: 'u1', taskId: id }).task.result.sources[0].url, 'https://a.example/x');
});

test('存储：长时间没动静的在跑任务标「中断」（按时间判，不误杀刚更新的）', () => {
  const s = storeAt(tmp());
  const a = s.create({ actor: 'u1', name: 'old', brief: '说明说明' }).task;
  const b = s.create({ actor: 'u1', name: 'fresh', brief: '说明说明' }).task;
  s.transition({ actor: 'u1', taskId: a.taskId, to: 'running' });
  const r = s.failStale({ actor: 'u1', staleMs: 60_000, nowMs: Date.now() + 61_000 });
  assert.equal(r.failed, 2);
  assert.equal(s.failStale({ actor: 'u1', staleMs: 60_000 }).failed, 0);
  assert.equal(s.get({ actor: 'u1', taskId: b.taskId }).task.error.code, 'interrupted');
});

test('读网页：本机/内网/保留地址/非 http/解析失败一律拒绝；公网放行', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1']) assert.ok(isPrivateAddress(ip), ip);
  assert.equal(isPrivateAddress('93.184.216.34'), false);
  for (const u of ['http://localhost/', 'http://127.0.0.1:3000/', 'http://[::1]/', 'file:///etc/passwd', 'ftp://x.com/', 'http://a.internal/', 'http://user:pw@example.com/', 'not a url']) {
    assert.equal((await checkTarget(u, { lookup: publicLookup })).ok, false, u);
  }
  assert.equal((await checkTarget('https://evil.example/', { lookup: async () => [{ address: '10.0.0.5' }] })).code, 'fetch.blocked', 'DNS 指向内网');
  assert.equal((await checkTarget('https://x.example/', { lookup: async () => { throw Object.assign(new Error('nx'), { code: 'ENOTFOUND' }); } })).code, 'fetch.unresolvable');
  assert.ok((await checkTarget('https://example.com/a', { lookup: publicLookup })).ok);
});

test('读网页：重定向到内网被拦；HTML 去标签；非文字类型拒绝', async () => {
  const redirect = async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/admin' } });
  assert.equal((await webFetch({ url: 'https://example.com/', fetchImpl: redirect, lookup: publicLookup })).code, 'fetch.blocked');
  const html = async () => new Response('<html><head><title>门票 &amp; 开放时间</title><script>evil()</script></head><body><nav>菜单</nav><p>成人 50 元</p><p>周一闭馆</p></body></html>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const r = await webFetch({ url: 'https://example.com/', fetchImpl: html, lookup: publicLookup });
  assert.ok(r.ok);
  assert.equal(r.title, '门票 & 开放时间');
  assert.match(r.text, /成人 50 元\n周一闭馆/);
  assert.doesNotMatch(r.text, /evil|菜单/);
  const pdf = async () => new Response('x', { headers: { 'content-type': 'application/pdf' } });
  assert.equal((await webFetch({ url: 'https://example.com/a.pdf', fetchImpl: pdf, lookup: publicLookup })).code, 'fetch.unsupported_type');
  assert.equal(htmlToText('a&#x4e2d;&#25991;b').text, 'a中文b');
});

test('执行循环：搜索 → 读网页 → 交卷；编造的来源与陌生链接被删，引用编号重排；步骤与补充要求接上', async () => {
  const s = storeAt(tmp());
  const task = s.create({ actor: 'u1', name: '查门票', kind: 'research', brief: '查西湖博物馆门票' }).task;
  s.appendInput({ actor: 'u1', taskId: task.taskId, text: '顺便看周一开不开' });
  const complete = scripted([
    { content: '', toolCalls: [call('c1', 'web_search', { query: '西湖博物馆 门票' })], usage: { total_tokens: 100 } },
    { content: '', toolCalls: [call('c2', 'web_fetch', { url: 'https://museum.example/ticket' })], usage: { total_tokens: 100 } },
    { content: '', toolCalls: [call('c3', 'finish', { summary: '免费，周一闭馆', report: '门票免费[2]，周一闭馆[1]。详见 https://fake.example/x 与 https://museum.example/ticket',
      sources: [{ title: '编的', url: 'https://fake.example/x' }, { title: '官网', url: 'https://museum.example/ticket' }] })], usage: { total_tokens: 100 } },
  ]);
  const tools = {
    web_search: async () => ({ ok: true, sources: [{ title: '官网', url: 'https://museum.example/ticket' }] }),
    web_fetch: async ({ url }) => ({ ok: true, url, title: '门票', text: '免费开放，周一闭馆' }),
  };
  const out = await runAgentTask({ task, actor: 'u1', complete, tools, store: s });
  assert.equal(out.status, 'succeeded');
  assert.deepEqual(out.result.sources, [{ title: '官网', url: 'https://museum.example/ticket' }]);
  assert.equal(out.result.report, '门票免费[1]，周一闭馆。详见 （未核实链接已删） 与 https://museum.example/ticket');
  assert.equal(out.result.droppedSources, 1);
  assert.equal(out.usage.calls, 3);
  assert.equal(out.usage.tokens, 300);
  assert.match(JSON.stringify(complete.seen[0].messages), /顺便看周一开不开/, '补充要求进了第一步');
  const steps = s.get({ actor: 'u1', taskId: task.taskId }).task.steps.map((x) => x.kind);
  assert.deepEqual(steps, ['input', 'web_search', 'web_fetch', 'finish']);
  assert.equal(complete.seen[1].messages.find((m) => m.role === 'tool').tool_call_id, 'c1', '工具结果按 id 回给模型');
});

test('执行循环：没走 finish 先催一次；最后一步只给 finish；模型失败/取消如实返回', async () => {
  const nudge = scripted([{ content: '结论：免费', toolCalls: [] }, { content: '', toolCalls: [call('f', 'finish', { summary: '免费', report: '免费', sources: [] })] }]);
  const a = await runAgentTask({ task: { taskId: 'at-x', name: 'n', kind: 'generic', brief: 'bbbb' }, actor: 'u', complete: nudge, tools: {} });
  assert.equal(a.status, 'succeeded');
  assert.match(JSON.stringify(nudge.seen[1].messages), /调用 finish/);
  const loop = scripted([{ content: '', toolCalls: [call('s', 'web_search', { query: 'q' })] }]);
  const b = await runAgentTask({ task: { taskId: 'at-y', name: 'n', kind: 'generic', brief: 'bbbb' }, actor: 'u', complete: loop, tools: { web_search: async () => ({ ok: true, sources: [] }) }, limits: { MAX_STEPS: 3, MAX_TOOL_CALLS: 10, MAX_TOOL_TEXT: 1000 } });
  assert.equal(b.status, 'failed');
  assert.equal(b.error.code, 'step_limit');
  assert.deepEqual(loop.seen[2].tools.map((t) => t.function.name), ['finish'], '最后一步只给交卷');
  const down = await runAgentTask({ task: { taskId: 'at-z', name: 'n', kind: 'generic', brief: 'bbbb' }, actor: 'u', complete: async () => ({ ok: false, code: 'provider_error', message: 'boom' }), tools: {} });
  assert.equal(down.status, 'failed');
  assert.equal(down.error.code, 'provider_error');
  const ctl = new AbortController(); ctl.abort();
  assert.equal((await runAgentTask({ task: { taskId: 'at-w', name: 'n', kind: 'generic', brief: 'bbbb' }, actor: 'u', complete: nudge, tools: {}, signal: ctl.signal })).status, 'cancelled');
});

test('交卷校验：说明里给的网址算见过；[n] 指向被删来源的标记去掉', () => {
  const r = sanitizeResult({ summary: 'x', report: 'a[1] b[2] c[3]', sources: [{ url: 'https://a.example' }, { url: 'https://nope.example' }, { url: 'https://b.example/' }] }, new Set(['https://a.example', 'https://b.example']));
  assert.equal(r.report, 'a[1] b c[2]');
  assert.equal(r.sources.length, 2);
});

function service(dir, overrides = {}) {
  const store = storeAt(dir);
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  return { store, messages, svc: createAgentTaskService({ store, messages, env: { TOMORROW_AGENT_TASKS: '1' }, ...overrides }) };
}

test('应用服务：开关关着拒绝；开着经内核后台跑完，结果按模板写回派活的对话（只回一次）', async () => {
  const dir = tmp();
  assert.equal(createAgentTaskService({ store: storeAt(dir), env: {} }).create({ actor: 'u1', name: 'n', brief: 'bbbb' }).code, 'agent_tasks.disabled');
  const { svc, messages, store } = service(dir, { run: async () => ({ status: 'succeeded', result: { summary: '免费', report: '门票免费[1]', sources: [{ title: '官网', url: 'https://m.example' }] }, usage: { calls: 2, tokens: 50 } }) });
  const r = svc.create({ actor: 'u1', conversationId: 'conv-1', name: '查门票', kind: 'research', brief: '查门票价格' });
  assert.ok(r.ok);
  await r.job;
  const t = store.get({ actor: 'u1', taskId: r.task.taskId }).task;
  assert.equal(t.status, 'succeeded');
  assert.equal(t.delivered, true);
  assert.equal(t.usage.calls, 2);
  const items = messages.list({ actor: 'u1', conversationId: 'conv-1' }).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].role, 'assistant');
  assert.match(items[0].text, /后台任务「查门票」做完了。\n\n门票免费\[1\]\n\n来源：\n1\. 官网 · m\.example/, '来源写「标题 · 域名」，手机上不铺长网址（12-10）');
  assert.equal(messages.list({ actor: 'u1' }).items.length, 0, '不发到别的对话');
});

test('应用服务：停止在跑的任务 → 执行者收到中止、状态 cancelled、不回报；按名字补充要求', async () => {
  const dir = tmp();
  let release;
  const { svc, messages, store } = service(dir, { run: ({ signal }) => new Promise((resolve) => { release = resolve; signal.addEventListener('abort', () => resolve({ status: 'cancelled', error: { code: 'cancelled', message: '停' }, usage: {} })); }) });
  const r = svc.create({ actor: 'u1', name: '长任务', brief: '慢慢做的事' });
  await new Promise((res) => setTimeout(res, 20));
  assert.equal(store.get({ actor: 'u1', taskId: r.task.taskId }).task.status, 'planning', '假执行者没动手：停在 planning（cc 12-09 加 planning 态）');
  assert.ok(svc.message({ actor: 'u1', name: '长任务', text: '加个条件' }).ok);
  assert.equal(svc.message({ actor: 'u1', name: '没有的', text: 'x' }).code, 'agent_tasks.not_found');
  const stopped = svc.stop({ actor: 'u1', name: '长任务' });
  assert.ok(stopped.ok);
  await r.job;
  assert.equal(store.get({ actor: 'u1', taskId: r.task.taskId }).task.status, 'cancelled');
  assert.equal(messages.list({ actor: 'u1' }).items.length, 0, '停止的不回报');
  assert.equal(svc.stop({ actor: 'u1', name: '长任务' }).code, 'agent_tasks.finished');
  void release;
});

test('应用服务：执行失败也回报原因；回报文字模板', async () => {
  const { svc, messages } = service(tmp(), { run: async () => ({ status: 'failed', error: { code: 'provider_error', message: '模型调用失败' }, usage: {} }) });
  const r = svc.create({ actor: 'u1', name: '查东西', brief: '查一下东西' });
  await r.job;
  assert.match(messages.list({ actor: 'u1' }).items[0].text, /后台任务「查东西」没做成：模型调用失败/);
  assert.equal(deliveryText({ status: 'cancelled', name: 'x' }), null);
});

test('主控工具：四个 agent_task_* 经 ctx.agentTasks 执行；没接入时明确说不可用', async () => {
  assert.deepEqual(AGENT_TOOLS.map((t) => t.function.name), ['agent_task_create', 'agent_task_list', 'agent_task_message', 'agent_task_stop']);
  assert.equal((await executeTool('agent_task_create', { name: 'n', kind: 'research', brief: 'b' }, {})).code, 'agent_tasks.unavailable');
  const calls = [];
  const ctx = { agentTasks: {
    create: async (a) => { calls.push(['create', a]); return { ok: true, task: { taskId: 'at-1', name: a.name, status: 'queued' } }; },
    list: async () => ({ ok: true, items: [{ name: '查门票', status: 'succeeded', steps: [], result: { summary: '免费' } }, { name: '查路线', status: 'running', steps: [{ text: '搜索「地铁」' }] }] }),
    message: async (a) => ({ ok: true, task: { name: a.name } }),
    stop: async () => ({ ok: false, code: 'agent_tasks.finished', message: '已经结束了' }),
  } };
  const c = await executeTool('agent_task_create', { name: '查门票', kind: 'research', brief: '查西湖博物馆门票' }, ctx);
  assert.ok(c.ok);
  assert.match(c.text, /已派出后台任务「查门票」/);
  assert.deepEqual(calls[0][1], { name: '查门票', kind: 'research', brief: '查西湖博物馆门票' });
  assert.equal((await executeTool('agent_task_list', {}, ctx)).text, '- 「查门票」已完成：免费\n- 「查路线」进行中（刚才：搜索「地铁」）');
  assert.ok((await executeTool('agent_task_message', { name: '查路线', text: '要最快的' }, ctx)).ok);
  const st = await executeTool('agent_task_stop', { name: '查门票' }, ctx);
  assert.equal(st.ok, false);
  assert.equal(st.text, '已经结束了');
});

test('主控：给了派活工具才带派活引导与后台任务状态；没给时请求形状不变', () => {
  const history = [{ role: 'user', content: '帮我查一下杭州周末带娃去哪' }];
  const off = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true });
  assert.ok(!off.tools || !off.tools.some((t) => t.function.name === 'agent_task_create'));
  assert.doesNotMatch(off.messages[0].content, /派后台任务/);
  const on = prepareReply({ history, taskTurns: null, replay: null, memory: null, noTools: true, agentTools: true, agentTaskContext: '【后台任务】\n- 「查门票」进行中' });
  assert.ok(on.tools.some((t) => t.function.name === 'agent_task_create'));
  assert.match(on.messages[0].content, /派后台任务/);
  assert.match(on.messages[0].content, /「查门票」进行中/);
  assert.ok(delegateStatement('帮我查一下杭州周末带娃去哪'));
  assert.ok(delegateStatement('做个攻略'));
  assert.equal(delegateStatement('今天好累'), false);
});

test('交卷校验：引用区间展开重排、重复编号合并、删引用后标点收紧', () => {
  const seen = new Set(['https://a.example', 'https://c.example']);
  const r = sanitizeResult({ summary: 's', report: '甲[1-3] 乙 [2]。丙[3][3]', sources: [{ url: 'https://a.example' }, { url: 'https://b.example' }, { url: 'https://c.example' }] }, seen);
  assert.equal(r.report, '甲[1][2] 乙。丙[2]');
});

test('交卷校验：只差 #片段 / http↔https / 域名大小写 / 尾斜杠的网址算同一个（真实来源不误删；12-08 测评抓到的误删）', async () => {
  const complete = scripted([
    { content: '', toolCalls: [call('s', 'web_search', { query: 'q' })] },
    { content: '', toolCalls: [call('f', 'finish', { summary: 's', report: '见 https://www.ncha.gov.cn/art/a.html [1][2]',
      sources: [{ url: 'http://www.ncha.gov.cn/art/a.html' }, { url: 'https://news.example.com/x' }] })] },
  ]);
  const tools = { web_search: async () => ({ ok: true, sources: [{ title: 'a', url: 'https://www.ncha.gov.cn/art/a.html#1' }, { title: 'b', url: 'http://News.Example.com/x/' }] }) };
  const out = await runAgentTask({ task: { taskId: 'at-n', name: 'n', kind: 'research', brief: 'bbbb' }, actor: 'u', complete, tools });
  assert.equal(out.result.sources.length, 2);
  assert.equal(out.result.removedLinks, 0);
  assert.equal(out.result.droppedSources, 0);
});

test('缺件追问：要信息的请求（查/调研/对比/攻略）不再反问验收人/预算；真派活照旧问', async () => {
  const { screenGaps } = await import('./application/gapDetect.js');
  assert.equal(screenGaps({ text: '我下个月去成都出差三天，帮我整理一份攻略，吃的和交通都要' }).triggered, false);
  assert.equal(screenGaps({ text: '帮我对比一下北京到上海坐高铁和飞机' }).triggered, false);
  assert.equal(screenGaps({ text: '帮我安排一下客厅装修' }).triggered, true);
});

test('检查员（只记录）：开关开时成功的任务交卷后抽查一次、带工具材料，写检查日志；不改结果、不影响回报', async () => {
  const dir = tmp();
  const vlog = path.join(dir, 'v.json');
  let seen;
  const store = storeAt(dir);
  const messages = createMessageStore({ filePath: path.join(dir, 'messages.json') });
  const svc = createAgentTaskService({ store, messages, env: { TOMORROW_AGENT_TASKS: '1', TOMORROW_VERIFIER: '1' },
    run: async () => ({ status: 'succeeded', result: { summary: 's', report: '门票 50 元[1]', sources: [{ title: 't', url: 'https://m.example' }] }, usage: {}, evidence: ['门票：成人 50 元'] }),
    verifierDeps: { filePath: vlog, complete: async (o) => { seen = o; return { content: '{"supported":true,"unsupported":[],"note":"有依据"}' }; } } });
  const r = svc.create({ actor: 'u1', name: '门票', brief: '查门票价格' });
  await r.job;
  for (let i = 0; i < 50 && !fs.existsSync(vlog); i++) await new Promise((res) => setTimeout(res, 10));
  const { readVerifierLog } = await import('./readModels/verifier.js');
  const rows = readVerifierLog({ actor: 'u1', filePath: vlog });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].verdict.supported, true);
  assert.match(seen.messages[1].content, /成人 50 元/);
  assert.equal(messages.list({ actor: 'u1' }).items.length, 1, '回报照常');
});

test('web-fetch 按 charset 解码：gbk 头 / meta / 默认 utf-8', () => {
  const gbk = Buffer.from([0xc4, 0xe3, 0xba, 0xc3]);
  assert.equal(decodeBody(gbk, 'text/html; charset=GBK'), '你好');
  const meta = Buffer.concat([Buffer.from('<meta charset="gb2312">'), gbk]);
  assert.ok(decodeBody(meta, 'text/html').endsWith('你好'));
  assert.equal(decodeBody(Buffer.from('你好'), 'text/html'), '你好');
  assert.equal(decodeBody(Buffer.from('你好'), 'text/html; charset=bogus-x'), '你好');
});
