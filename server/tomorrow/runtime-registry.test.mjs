// Agent 底座第一期（能力注册表 + 统一入口 invoke）：登记完整性、漏登记守卫、入口八步（开关/主体/归属/参数/确认/预算/超时/记账留痕）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry, invoke, validateCapability, checkArgs, runtimeV1Enabled } from './runtime/registry.js';
import { buildCatalog } from './runtime/catalog.js';
import { TOOLS, MEMORY_TOOLS, AGENT_TOOLS } from '../../lib/tools.js';
import { skillToolNames, skillToolDefinitions } from '../../lib/skills.js';
import { EXECUTOR_TOOLS } from './agentTasks/tools.js';

const DEFS = () => ({ chatTools: [...TOOLS, ...MEMORY_TOOLS, ...AGENT_TOOLS], skillTools: skillToolDefinitions(), executorTools: EXECUTOR_TOOLS });

const cap = (over = {}) => ({
  name: 'demo_echo', kind: 'tool', surfaces: ['chat'], description: '回声', risk: 'read', confirm: 'external_only',
  schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
  cost: { unit: 'call', price: 0.01, dailyCap: 2 }, timeoutMs: 1000, flag: 'TOMORROW_DEMO_ECHO', enabled: (e) => e.TOMORROW_DEMO_ECHO !== '0',
  run: async ({ text }) => ({ ok: true, text }), ...over,
});

test('漏登记守卫：lib/tools.js 三组工具、技能、后台执行者工具，名字全在注册表里，且每条都有风险/计费/超时', () => {
  const reg = buildCatalog(DEFS());
  const want = [...TOOLS, ...MEMORY_TOOLS, ...AGENT_TOOLS, ...EXECUTOR_TOOLS].map((d) => d.function.name).concat(skillToolNames());
  const missing = [...new Set(want)].filter((n) => !reg.get(n));
  assert.deepEqual(missing, [], '新加工具必须在 runtime/catalog.js 登记');
  for (const c of reg.list()) assert.deepEqual(validateCapability(c), [], c.name);
  assert.ok(reg.get('task_create').risk === 'self_write' && reg.get('weather_get').risk === 'read');
  for (const n of ['event_create', 'routine_create', 'artifact_generate', 'update_memory', 'forget_memory']) {
    assert.equal(reg.get(n).risk, 'self_write', n + ' 是写入口，不能标成 read');
    assert.equal(reg.get(n).idempotent, false, n + ' 不是幂等读操作');
  }
  for (const n of skillToolNames()) {
    assert.equal(reg.get(n).risk, 'self_write', n + ' 会写任务/产物，不能标成 read');
  }
  assert.ok(reg.get('ds_ocr') && reg.get('ds_ocr').cost.unit === 'page', '全家桶也登记（计费/留痕用）');
});

test('toolsFor：按主体与开关给模型工具列表；suite/internal 不进列表；关开关即消失', () => {
  const reg = buildCatalog(DEFS());
  const chat = reg.toolsFor('chat').map((t) => t.function.name);
  assert.ok(chat.includes('task_create') && !chat.includes('web_fetch') && !chat.includes('ds_ocr'));
  const agent = reg.toolsFor('agent').map((t) => t.function.name);
  assert.ok(agent.includes('web_fetch') && agent.includes('memory_search') && !agent.includes('task_create'));
  const r = createRegistry().register(cap());
  assert.equal(r.toolsFor('chat', { env: { TOMORROW_DEMO_ECHO: '0' } }).length, 0);
  assert.equal(r.toolsFor('chat', { env: {} }).length, 1);
});

test('登记不完整 / 重名直接拒收', () => {
  assert.throws(() => createRegistry().register(cap({ risk: 'whatever' })), /risk/);
  assert.throws(() => createRegistry().register(cap({ cost: undefined })), /cost/);
  assert.throws(() => createRegistry().register(cap()).register(cap()), /重名/);
});

test('invoke：未登记 / 开关关 / 主体不对 / 无归属 / 参数不对 → 明确错误、不执行', async () => {
  let ran = 0;
  const reg = createRegistry().register(cap({ run: async () => { ran++; return { ok: true }; } }));
  const base = { actor: 'own-1', surface: 'chat', env: {} };
  assert.equal((await invoke(reg, 'nope', {}, base)).code, 'capability.unknown');
  assert.equal((await invoke(reg, 'demo_echo', { text: 'a' }, { ...base, env: { TOMORROW_DEMO_ECHO: '0' } })).code, 'capability.disabled');
  assert.equal((await invoke(reg, 'demo_echo', { text: 'a' }, { ...base, surface: 'agent' })).code, 'capability.surface');
  assert.equal((await invoke(reg, 'demo_echo', { text: 'a' }, { ...base, actor: '' })).code, 'capability.no_actor');
  assert.equal((await invoke(reg, 'demo_echo', {}, base)).code, 'capability.invalid_args');
  assert.equal((await invoke(reg, 'demo_echo', { text: 1 }, base)).code, 'capability.invalid_args');
  assert.equal((await invoke(reg, 'demo_echo', { text: 'a', x: 1 }, base)).code, 'capability.invalid_args');
  assert.equal(ran, 0);
});

test('invoke：对外发出的能力先给确认提案，确认后才执行', async () => {
  let ran = 0;
  const reg = createRegistry().register(cap({ risk: 'external', run: async () => { ran++; return { ok: true }; } }));
  const ctx = { actor: 'own-1', surface: 'chat', env: {} };
  const r = await invoke(reg, 'demo_echo', { text: '发给老板' }, ctx);
  assert.equal(r.code, 'capability.needs_confirm'); assert.deepEqual(r.proposal.args, { text: '发给老板' }); assert.equal(ran, 0);
  assert.equal((await invoke(reg, 'demo_echo', { text: '发给老板' }, { ...ctx, confirmed: true })).ok, true); assert.equal(ran, 1);
});

test('invoke：每日上限、超时、执行器注入、记账与留痕', async () => {
  const counts = {}; const records = []; const events = [];
  const usage = { count: (a, n) => counts[a + n] || 0, record: (r) => { records.push(r); counts[r.actor + r.name] = (counts[r.actor + r.name] || 0) + 1; } };
  const reg = createRegistry().register(cap()).register(cap({ name: 'demo_slow', cost: { unit: 'call', price: 0 }, timeoutMs: 30, run: () => new Promise(() => {}) }));
  const ctx = { actor: 'own-1', surface: 'chat', env: {}, usage, emit: (e, d) => events.push([e, d]), runId: 'run-1', step: 2 };
  assert.deepEqual(await invoke(reg, 'demo_echo', { text: 'hi' }, ctx), { ok: true, text: 'hi' });
  await invoke(reg, 'demo_echo', { text: 'hi' }, ctx);
  assert.equal((await invoke(reg, 'demo_echo', { text: 'hi' }, ctx)).code, 'capability.budget_exceeded', '第 3 次超每日 2 次上限');
  assert.equal(records.length, 2); assert.equal(records[0].costYuan, 0.01);
  const keep = setTimeout(() => {}, 2000);
  assert.equal((await invoke(reg, 'demo_slow', { text: 'x' }, ctx)).code, 'capability.timeout');
  clearTimeout(keep);
  const injected = await invoke(reg, 'demo_echo', { text: 'x' }, { ...ctx, usage: null, runners: { demo_echo: async () => ({ ok: true, text: '注入的' }) } });
  assert.equal(injected.text, '注入的');
  const ev = events.find(([e, d]) => e === 'capability.invoked' && d.ok);
  assert.ok(ev && ev[1].runId === 'run-1' && ev[1].step === 2 && ev[1].costYuan === 0.01);
  assert.equal(runtimeV1Enabled({}), false, '第一期开关默认关：主链行为不变');
});

test('checkArgs：enum / 类型 / 必填', () => {
  const s = { type: 'object', properties: { f: { type: 'string', enum: ['a', 'b'] }, n: { type: 'integer' } }, required: ['f'] };
  assert.equal(checkArgs(s, { f: 'a', n: 2 }), null);
  assert.match(checkArgs(s, { f: 'c' }), /不在/);
  assert.match(checkArgs(s, { f: 'a', n: 1.5 }), /integer/);
});

test('能力用量账：按账号×日×能力计次/失败/费用，可查；接 invoke 后每日上限跨进程生效', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { createCapUsage } = await import('./runtime/capUsage.js');
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'capu-')) };
  const u = createCapUsage({ env });
  const reg = createRegistry().register(cap());
  const ctx = { actor: 'own-1', surface: 'chat', env: {}, usage: u };
  await invoke(reg, 'demo_echo', { text: 'a' }, ctx); await invoke(reg, 'demo_echo', { text: 'b' }, ctx);
  const again = createCapUsage({ env }); // 新实例（等同重启）仍读到用量
  assert.equal((await invoke(reg, 'demo_echo', { text: 'c' }, { ...ctx, usage: again })).code, 'capability.budget_exceeded');
  const rows = again.rows({ actor: 'own-1' });
  assert.equal(rows.length, 1); assert.equal(rows[0].n, 2); assert.equal(rows[0].costYuan, 0.02);
});

test('聊天主链接线：开关开时 beginChat 给 toolContext 注入 invokeTool（走注册表），reply 优先走它；开关关 = 原样', async () => {
  const fs = await import('node:fs');
  const { withRuntime } = await import('./application/chat.js');
  const tc = { actor: 'own-1' };
  assert.equal(withRuntime({ actor: 'own-1' }, tc, { env: {} }), tc, '开关关：toolContext 原样返回');
  const on = withRuntime({ actor: 'own-1', signal: AbortSignal.timeout(5000) }, tc, { env: { TOMORROW_RUNTIME_V1: '1' }, usage: { count: () => 0, record: () => {} } });
  assert.equal(typeof on.invokeTool, 'function'); assert.notEqual(on, tc, '不改入口层传进来的对象');
  const bad = await on.invokeTool('no_such_tool', {}, {});
  assert.equal(bad.code, 'capability.unknown');
  const refused = await on.invokeTool('task_create', {}, {});
  assert.equal(refused.code, 'capability.invalid_args', '参数按登记的 schema 校验');
  const reply = fs.readFileSync(new URL('./chat/reply.js', import.meta.url), 'utf8');
  assert.match(reply, /viaRuntime \? await toolContext\.invokeTool\(name, args, \{ emit \}\) : await executeTool\(name, args, toolContext \|\| undefined\)/);
  const purge = fs.readFileSync(new URL('./application/ownerPurge.js', import.meta.url), 'utf8');
  assert.match(purge, /capability-usage\.json/);
});

test('后台任务：开关开时搜索/读网页/查记忆按工具名包进统一入口（主体 agent、参数校验、用量入账）；关 = 不包', async () => {
  const { runtimeAgentTools } = await import('./application/agentTasks.js');
  assert.equal(runtimeAgentTools({ actor: 'own-1', env: {} }), null, '开关关：不包');
  const recs = []; const usage = { count: () => 0, record: (r) => recs.push(r) };
  const runners = { web_search: async ({ query }) => ({ ok: true, results: [{ url: 'https://a.com', title: query }] }), web_fetch: async () => ({ ok: false, message: '打不开' }) };
  const tools = runtimeAgentTools({ actor: 'own-1', env: { TOMORROW_RUNTIME_V1: '1' }, usage, runners });
  assert.deepEqual(Object.keys(tools).sort(), ['web_fetch', 'web_search']);
  const r = await tools.web_search({ query: '杭州亲子' }, { signal: AbortSignal.timeout(2000) });
  assert.equal(r.ok, true); assert.equal(r.results[0].title, '杭州亲子', '执行器结果原样带回（执行器拿到的仍是原参数）');
  const f = await tools.web_fetch({ url: 'https://a.com' }, {});
  assert.deepEqual([f.ok, f.code, f.message], [false, 'capability.failed', '打不开'], '失败原因原样保留、补统一 code');
  assert.equal((await tools.web_search({}, {})).code, 'capability.invalid_args', '缺 query 不执行');
  assert.deepEqual(recs.map((x) => [x.name, x.ok]), [['web_search', true], ['web_fetch', false]]);
});

test('全家桶记账：开关开才记（联网工具轮次 / Files API / OCR 页数），关 = 不写', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { recordSuiteUse, createCapUsage } = await import('./runtime/capUsage.js');
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'suite-')) };
  assert.equal(recordSuiteUse({ actor: 'own-1', name: 'ds_ocr', units: 3, env }), false);
  const on = { ...env, TOMORROW_RUNTIME_V1: '1' };
  assert.equal(recordSuiteUse({ actor: 'own-1', name: 'ds_ocr', units: 3, env: on }), true);
  recordSuiteUse({ actor: 'own-1', name: 'ds_files', ok: false, env: on });
  const rows = createCapUsage({ env }).rows({ actor: 'own-1' });
  assert.deepEqual(rows.map((r) => [r.name, r.n, r.fail, r.units]).sort(), [['ds_files', 1, 1, 1], ['ds_ocr', 1, 0, 3]]);
  const src = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(src('./application/chat.js'), /data\.suite === true\) recordSuiteUse\(\{ actor: input\.actor, name: 'ds_web_tools'/);
  for (const p of ['./application/chatFiles.js', './application/memoryFiles.js']) {
    assert.match(src(p), /recordSuiteUse\(\{ actor, name: 'ds_files', ok: officialOk, env \}\)/, p);
    assert.match(src(p), /name: 'ds_ocr', units: Number\(parsed\.billingPages \|\| parsed\.pages\) \|\| 1/, p);
  }
});

test('第二期运行账：统一入口每一步进账（runId=turnId / taskId），按 runId 能看逐步明细；管理员读口；不存参数原文', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { createRunLedger, traceEmit } = await import('./runtime/runLedger.js');
  const { runtimeAgentTools } = await import('./application/agentTasks.js');
  const { adminRuns } = await import('./application/runTrace.js');
  const { GET } = await import('../../app/api/admin/runs/route.js');
  const env = { STORE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'runl-')), TOMORROW_RUNTIME_V1: '1' };
  const ledger = createRunLedger({ env });
  const tools = runtimeAgentTools({ actor: 'own-1', env, runId: 'task-1', ledger, usage: { count: () => 0, record: () => {} },
    runners: { web_search: async () => ({ ok: true, results: [] }), web_fetch: async () => ({ ok: false, message: '打不开' }) } });
  await tools.web_search({ query: '我家住址是西湖区某某路' }, {}); await tools.web_fetch({ url: 'https://a.com' }, {});
  const run = ledger.get({ actor: 'own-1', runId: 'task-1' });
  assert.deepEqual(run.steps.map((s) => [s.n, s.name, s.ok, s.code]), [[1, 'web_search', true, null], [2, 'web_fetch', false, 'capability.failed']]);
  assert.deepEqual([run.surface, run.ok, run.fail], ['agent', 1, 1]);
  assert.doesNotMatch(JSON.stringify(run), /西湖区/, '不存参数原文');
  const seen = []; traceEmit({ actor: 'own-1', runId: 'turn-9', surface: 'chat', ledger, emit: (e) => seen.push(e) })('capability.invoked', { name: 'task_create', ok: true, ms: 5 });
  assert.deepEqual(seen, ['capability.invoked'], '原 emit 照常调用');
  assert.equal(ledger.list({ actor: 'own-1' }).length, 2);
  assert.equal(adminRuns({ runId: 'x', env }).code, 'runs.invalid_input');
  assert.equal(adminRuns({ ownerId: 'own-1', runId: 'nope', env }).code, 'runs.not_found');
  const denied = await GET(new Request('http://x/api/admin/runs'), {}, { requireAdmin: () => ({ ok: false, status: 401, code: 'admin.unauthorized', error: 'no' }) });
  assert.equal(denied.status, 401);
  const ok = await GET(new Request('http://x/api/admin/runs?owner=own-1&run=task-1'), {}, { requireAdmin: () => ({ ok: true }), adminRuns: (q) => adminRuns({ ...q, env }) });
  assert.equal((await ok.json()).run.steps.length, 2);
  const chat = fs.readFileSync(new URL('./application/chat.js', import.meta.url), 'utf8');
  assert.match(chat, /toolContext = withRuntime\(input, toolContext, \{ runId: turn\.turnId \}\)/);
});

test('超时口径：统一入口的超时必须长于执行器自己的超时（外层只兜底，不提前掐断）', async () => {
  const reg = buildCatalog(DEFS());
  const { WEB_FETCH_LIMITS } = await import('./capabilities/web-fetch/index.js');
  assert.ok(reg.get('web_search').timeoutMs > 60000, '搜索内层 60s');
  assert.ok(reg.get('web_fetch').timeoutMs > WEB_FETCH_LIMITS.TIMEOUT_MS);
  assert.ok(reg.get('weather_get').timeoutMs > 8000 && reg.get('news_search').timeoutMs > 6000);
});
