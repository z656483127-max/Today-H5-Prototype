// chat-memory-injection.test.mjs —— C5 记忆注入反例（DSH 第一批交付）
// 基线：43788ec（锁定）。
// 目标：用【替身捕获实际发给供应商的请求体】断言三件事：
//   ① 两个账号的数据不串（A 的记忆不进 B 的请求）
//   ② denied 内容不出现在模型请求里
//   ③ 内部索引折叠时：保留当前用户输入 + 省略条数可核对
// 替身方式：本地 HTTP stub 冒充 DeepSeek（DEEPSEEK_BASE_URL 指向它），捕获 POST /chat/completions 的 body。
// 只用合成数据。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c5inj-'));

// ---- 1) 本地 stub：冒充供应商，捕获请求体 ----
const captured = [];
const stub = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    try { captured.push({ url: req.url, body: JSON.parse(raw || '{}') }); } catch (_) { captured.push({ url: req.url, body: raw }); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '（替身回复）收到。' } }], usage: { prompt_tokens: 12, completion_tokens: 4 } }));
  });
});
await new Promise((r) => stub.listen(0, '127.0.0.1', r));
const STUB_PORT = stub.address().port;

process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.TOMORROW_STATE_PATH = path.join(dir, 'tomorrow-state.json');
process.env.TOMORROW_MEMORY_PATH = path.join(dir, 'memory.json');
process.env.TOMORROW_MESSAGES_PATH = path.join(dir, 'messages.json');
process.env.P5_SESSION_SECRET = 'c5-test-secret';
process.env.TOMORROW_DEMO_SESSION = '1';
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
// 替身接线：模型客户端走 stub；gate 允许真实模式；假 key 满足 sk- 前缀
process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + STUB_PORT;
process.env.DEEPSEEK_API_KEY = 'sk-c5-test-fake';
process.env.REAL_MODEL_ENABLED = '1';
process.env.TOMORROW_EXTRACT_MODEL = '0';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

const auth = await import(pathToFileURL(path.join(ROOT, 'server', 'p5', 'auth.js')).href);
const memoryMod = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'memory.js')).href);
const chatRoute = await import(pathToFileURL(path.join(ROOT, 'app', 'api', 'chat', 'route.js')).href);

const TOKEN_A = auth.issueSession('c5-actor-a');
const TOKEN_B = auth.issueSession('c5-actor-b');

const mk = (body, token) => new Request('http://local/api/chat', {
  method: 'POST',
  headers: { 'x-p5-session': token, 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

// 消费 SSE 直到完成，返回 { status, events, text }
// 基线事实（43788ec）：/api/chat 与 /api/tomorrow/* 走 M0 单 owner 边界（server/tomorrow/actor.js），
// 非预期 actor 一律 403。因此两个账号的"数据分区"验证方式 = 按 test 切换 TOMORROW_DEMO_ACTOR
// （expectedActor 每次调用读 env），各自验证"我自己的请求里只有自己的记忆"。
async function callChat(body, token, actor) {
  process.env.TOMORROW_DEMO_ACTOR = actor;
  const res = await chatRoute.POST(mk(body, token));
  const status = res.status;
  let txt = '';
  try { txt = await res.text(); } catch (_) {}
  // SSE 标准格式：event: <名称>\n data: <json>\n\n —— 事件名在 event 行，不在 JSON 里
  const events = [];
  let cur = '';
  for (const line of txt.split('\n')) {
    if (line.startsWith('event: ')) cur = line.slice(7).trim();
    else if (line.startsWith('data: ')) {
      try { events.push({ type: cur, ...JSON.parse(line.slice(6)) }); } catch (_) {}
    }
  }
  const text = events.filter((e) => e && e.type === 'message.delta').map((e) => e.delta || '').join('');
  return { status, events, text, raw: txt };
}

function lastRequestBody() {
  const hits = captured.filter((c) => String(c.url || '').includes('/chat/completions'));
  return hits.length ? hits[hits.length - 1].body : null;
}
function allRequestText() {
  return captured.map((c) => JSON.stringify(c.body || '')).join('\n');
}

test.before(() => { captured.length = 0; });
test.after(() => {
  try { stub.close(); } catch (_) {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
});

test('① 账号隔离：A 的记忆不出现在 B 的模型请求里', async () => {
  const mem = memoryMod.createMemoryStore();
  const r = mem.save('c5-actor-a', { text: 'C5-A私密记忆甲', scope: 'global', certainty: 'stated', source: '合成数据' });
  assert.ok(r && r.ok, 'A 记忆写入应成功');

  captured.length = 0;
  const a = await callChat({ text: '随便聊聊', conversationId: 'main', turnId: 't-a-1' }, TOKEN_A, 'c5-actor-a');
  const bodyA = lastRequestBody();
  assert.ok(bodyA, 'A 的请求应到达替身（' + a.status + '）');
  const textA = JSON.stringify(bodyA);
  assert.ok(textA.includes('C5-A私密记忆甲'), 'A 自己的记忆应进入 A 的请求');

  captured.length = 0;
  const b = await callChat({ text: '随便聊聊', conversationId: 'main', turnId: 't-b-1' }, TOKEN_B, 'c5-actor-b');
  // 每轮聊天后 A 自己的后台记忆任务（A2 维护：作废判断+检索注；B4 画像预写）是异步的，可能恰好落在 B 的时间窗里，
  // 它们带 A 的记忆是对的（只为 A 服务、结果只写 A）。所以按请求区分：B 的聊天请求（非 JSON 后台任务、最后一条 user 是 B 的话）
  // 一条也不能带 A 的记忆；窗口里其余带 A 记忆的请求只能是 JSON 后台记忆任务。
  const chats = captured.filter((c) => String(c.url || '').includes('/chat/completions'));
  const isBackground = (c) => !!(c.body && c.body.response_format && c.body.response_format.type === 'json_object');
  const isBChat = (c) => { if (isBackground(c)) return false; const m = (c.body && c.body.messages) || []; const u = m.filter((x) => x.role === 'user').pop(); return !!u && String(u.content).includes('随便聊聊'); };
  const bodyB = [...chats].reverse().find(isBChat)?.body || null;
  assert.ok(bodyB, 'B 的请求应到达替身（' + b.status + '）');
  const textB = JSON.stringify(bodyB);
  assert.ok(!textB.includes('C5-A私密记忆甲'), '❌ 账号串了：A 的记忆进入了 B 的请求');
  for (const c of chats) {
    if (JSON.stringify(c.body || '').includes('C5-A私密记忆甲')) assert.ok(isBackground(c), '❌ 账号串了：B 的窗口里出现带 A 记忆的聊天请求');
  }
});

test('② denied 记忆不进入模型请求', async () => {
  const mem = memoryMod.createMemoryStore();
  const r = mem.save('c5-actor-a', { text: 'C5-A已否认记忆乙', scope: 'global', certainty: 'denied', source: '合成数据' });
  assert.ok(r && r.ok);

  captured.length = 0;
  const a = await callChat({ text: '随便聊聊', conversationId: 'main', turnId: 't-a-2' }, TOKEN_A, 'c5-actor-a');
  const body = lastRequestBody();
  assert.ok(body, '请求应到达替身（' + a.status + '）');
  assert.ok(!JSON.stringify(body).includes('C5-A已否认记忆乙'), '❌ denied 内容进入了模型请求');
});

test('④ 检索命中的记忆确实进入模型请求（区分「检索测试通过」与「生产注入正确」）', async () => {
  const mem = memoryMod.createMemoryStore();
  const r = mem.save('c5-actor-a', { text: 'C5-检索命中记忆：用户喜欢喝美式咖啡', scope: 'global', certainty: 'stated', source: '合成数据' });
  assert.ok(r && r.ok);
  captured.length = 0;
  const a = await callChat({ text: '我想喝点咖啡，有什么建议', conversationId: 'main', turnId: 't-a-4' }, TOKEN_A, 'c5-actor-a');
  const body = lastRequestBody();
  assert.ok(body, '请求应到达替身（' + a.status + '）');
  const text = JSON.stringify(body);
  assert.ok(text.includes('美式咖啡'), '❌ 检索命中的记忆没有进入模型请求（检索/注入断链）');
});

test('③ 记忆索引折叠：保留当前输入并报告省略条数', async () => {
  const mem = memoryMod.createMemoryStore();
  // 同主题条目超过三条会折叠，验证这个统计不会丢。
  // certainty 用 inferred：这些条目走索引档（stated 会常驻，常驻已渲染的事实不再进索引——⑥ 去重），
  // 折叠统计验证的是索引段本身，与常驻段无关。
  for (let i = 0; i < 12; i++) {
    mem.save('c5-actor-a', { text: 'C5-长记忆-' + i + '-' + '号'.repeat(200), scope: 'global', certainty: 'inferred', source: '合成数据' });
  }
  captured.length = 0;
  const userText = 'C5当前输入必须保留';
  const a = await callChat({ text: userText, conversationId: 'main', turnId: 't-a-3' }, TOKEN_A, 'c5-actor-a');
  const body = lastRequestBody();
  assert.ok(body, '请求应到达替身（' + a.status + '）');
  const text = JSON.stringify(body);
  assert.ok(text.includes(userText), '当前用户输入应保留在请求里');
  // 这里验证的是记忆索引本身的折叠。组合上下文预算另由 provider 专项校验。
  const started = a.events.find((e) => e && e.type === 'turn.started');
  const stats = started && started.memories;
  assert.ok(stats?.indexOmitted > 0, '应报告折叠省略的记忆条数');
});

test('账号 cookie 经 /api/chat 收到 SSE，只将本人的助手名称和记忆传给本地供应商替身', async () => {
  const { provisionAccount, loginAccount, sessionCookie } = await import('./authn/index.js');
  const { setPersona } = await import('./persona.js');
  const mem = memoryMod.createMemoryStore();
  process.env.TOMORROW_AUTHN_ENABLED = '1';
  process.env.TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK = '1';
  const url = 'http://127.0.0.1/api/chat';
  try {
    for (const [username, name, other] of [['account-a', '松木助手', '浅湾助手'], ['account-b', '浅湾助手', '松木助手']]) {
      const credentials = { username, password: 'synthetic-client-passphrase' };
      const created = await provisionAccount(credentials);
      assert.equal(created.ok, true);
      const login = await loginAccount(credentials);
      assert.equal(login.ownerId, created.ownerId);
      assert.equal(setPersona(null, login.ownerId, { name }).ok, true);
      assert.equal(mem.save(login.ownerId, { text: name + '的专用记忆', scope: 'global' }).ok, true);
      const cookie = sessionCookie(new Request(url), login.token).split(';')[0];
      captured.length = 0;
      const res = await chatRoute.POST(new Request(url, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', 'x-requested-with': 'fetch' },
        body: JSON.stringify({ text: '请告诉我你的名字', noTools: true, conversationId: 'main', turnId: 'same-turn' }),
      }));
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type'), /text\/event-stream/);
      assert.match(await res.text(), /event: turn\.completed/);
      const system = lastRequestBody()?.messages[0]?.content;
      assert.ok(system?.includes('你的名字：' + name));
      assert.ok(system.includes(name + '的专用记忆'));
      assert.ok(!system.includes(other));
    }
  } finally {
    delete process.env.TOMORROW_AUTHN_ENABLED;
    delete process.env.TOMORROW_AUTHN_ALLOW_HTTP_LOOPBACK;
  }
});
