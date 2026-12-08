// server.test.mjs —— 语音桥 N-02 回归（DSH xv6 安全纵深 2026-12-07）：默认路由不得匿名。
// 旧代码：不带 turn_routing 的 session.start 完全不调 authorize——匿名 WS 直接建 Qwen ASR 上游（花服务端 key），
// 终稿后开火山 TTS 并以空 token 调 /api/chat（demo 模式即数据外泄）。新代码：session.start 全分支先鉴权，
// 失败 voice.unauthorized 并关连接；provider 连接一律在鉴权之后创建。
// 2026-12-08 B8 收尾：Origin 闸收紧——无 Origin 一律拒绝（浏览器 WS 必带 Origin），
// *.trycloudflare.com / *.r?.cpolar.* 等公网临时隧道默认移出白名单；两者各留一个默认关闭的显式 env 放行开关。
// 用注入的假 Asr/Tts/chat/authorize 复现，不连任何真实 provider，也不需要主服务在跑。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clientProtocol, makeOriginAllowed } from './server.mjs';

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
// 内测/本地浏览器的正常 Origin（回环任意端口放行）；测试默认带它，专门验「无 Origin」的用例显式置空。
const BROWSER_ORIGIN = 'http://localhost:3000';

class FakeWs {
  constructor() { this.handlers = new Map(); this.sent = []; this.closed = false; this.readyState = 1; }
  on(ev, cb) { if (!this.handlers.has(ev)) this.handlers.set(ev, []); this.handlers.get(ev).push(cb); return this; }
  send(data) { this.sent.push(data); }
  close() { this.closed = true; this.readyState = 3; }
  async emit(ev, ...args) { for (const cb of this.handlers.get(ev) || []) await cb(...args); }
  messages() { return this.sent.filter((d) => typeof d === 'string').map((d) => JSON.parse(d)); }
}

function harness({ authorize = async () => false, chat, req = { origin: BROWSER_ORIGIN }, protocol = {} } = {}) {
  const ws = new FakeWs();
  const calls = { authorize: [], asrs: [], tts: [], chat: [] };
  class Asr {
    constructor(handlers) { this.handlers = handlers; calls.asrs.push(this); }
    append() {} commit() {} finish() {} close() {}
  }
  class Tts {
    constructor(handlers) { this.handlers = handlers; calls.tts.push(this); }
    sendText(text) { this.text = text; } finish() {} cancel() {} close() {}
  }
  const fakeChat = async (opts) => { calls.chat.push(opts); if (chat) await chat(opts); };
  clientProtocol(ws, { headers: { cookie: '', ...req } }, {
    Asr, Tts, chat: fakeChat,
    authorize: async (...args) => { const ok = await authorize(...args); calls.authorize.push({ args, ok }); return ok; },
    ...protocol,
  });
  const start = (msg) => ws.emit('message', Buffer.from(JSON.stringify(msg)), false);
  return { ws, calls, start };
}

test('N-02 默认路由（无 turn_routing）匿名 → voice.unauthorized，且不建 ASR/TTS、不调 chat、关连接', async () => {
  const { ws, calls, start } = harness(); // 默认 authorize 返回 false（＝主服务拒绝匿名）
  await start({ type: 'session.start', mode: 'realtime', session_token: '' });
  assert.equal(calls.authorize.length, 1, '默认路由必须先调 authorize（旧代码 0 次）');
  assert.equal(calls.authorize[0].args[0], '', '无 token');
  assert.equal(calls.authorize[0].args[1], 'main', '默认路由用 main 会话做只读鉴权');
  assert.equal(calls.asrs.length, 0, '鉴权失败不得创建 ASR 上游');
  assert.equal(calls.tts.length, 0, '鉴权失败不得创建 TTS 上游');
  assert.equal(calls.chat.length, 0, '鉴权失败不得触达 /api/chat');
  assert.ok(!ws.messages().some((m) => m.code === 'voice.origin_denied'), '合法回环 Origin 应通过 Origin 闸，走鉴权拒绝');
  assert.ok(ws.messages().some((m) => m.type === 'error' && m.code === 'voice.unauthorized'), JSON.stringify(ws.messages()));
  assert.equal(ws.closed, true, '鉴权失败必须关连接');

  // 再用真实默认 authorize（canUseConversation）验一次：无 token/cookie 时本地直接判 false（不需要主服务在线），
  // 证明「匿名默认路由」在真实代码路径上也被拒，而不只是注入的假 authorize。
  const rawWs = new FakeWs();
  let rawAsr = 0;
  class RawAsr { constructor() { rawAsr += 1; } append() {} commit() {} finish() {} close() {} }
  class RawTts { constructor() {} sendText() {} finish() {} cancel() {} close() {} }
  clientProtocol(rawWs, { headers: { origin: BROWSER_ORIGIN, cookie: '' } }, { Asr: RawAsr, Tts: RawTts, chat: async () => {} });
  await rawWs.emit('message', Buffer.from(JSON.stringify({ type: 'session.start', mode: 'realtime' })), false);
  assert.equal(rawAsr, 0, '真实 authorize 路径不得建 ASR 上游');
  assert.ok(rawWs.messages().some((m) => m.type === 'error' && m.code === 'voice.unauthorized'), JSON.stringify(rawWs.messages()));
});

test('N-02 默认路由鉴权抛错（主服务不可用）→ voice.session_unavailable，不建 provider', async () => {
  const { ws, calls, start } = harness({ authorize: async () => { throw new Error('main down'); } });
  await start({ type: 'session.start', mode: 'realtime' });
  assert.equal(calls.asrs.length, 0);
  assert.equal(calls.tts.length, 0);
  assert.ok(ws.messages().some((m) => m.type === 'error' && m.code === 'voice.session_unavailable'), JSON.stringify(ws.messages()));
});

test('N-02 client 路由仍按 conversation_id 鉴权；失败同样不建 provider', async () => {
  const { ws, calls, start } = harness();
  await start({ type: 'session.start', mode: 'realtime', turn_routing: 'client', conversation_id: 'conv-1' });
  assert.equal(calls.authorize.length, 1);
  assert.equal(calls.authorize[0].args[1], 'conv-1', 'client 路由必须带真实 conversation_id 校验归属');
  assert.equal(calls.asrs.length, 0);
  assert.equal(ws.closed, true);
});

test('N-02 不误伤：默认路由鉴权通过后照常建 ASR → session.ready → 终稿触发 TTS/chat（旧客户端链路保留）', async () => {
  const { ws, calls, start } = harness({ authorize: async () => true });
  await start({ type: 'session.start', mode: 'realtime', session_token: 'tk-valid' });
  assert.equal(calls.authorize.length, 1);
  assert.equal(calls.asrs.length, 1, '鉴权通过后才创建 ASR');
  assert.ok(ws.messages().some((m) => m.type === 'session.ready'), JSON.stringify(ws.messages()));
  // ASR 终稿 = 服务端路由：桥自己开 TTS 并以会话 token 调 /api/chat
  calls.asrs[0].handlers.onFinal('item-1', '请把房租标记为已完成');
  await tick();
  assert.equal(calls.tts.length, 1, '终稿后创建 TTS');
  assert.equal(calls.chat.length, 1, '终稿后调用 /api/chat');
  assert.equal(calls.chat[0].sessionToken, 'tk-valid', 'chat 必须带已鉴权会话 token');
  assert.equal(calls.chat[0].text, '请把房租标记为已完成');
});

test('N-02 不误伤：client 路由鉴权通过 → session.ready 带 turn_routing=client，ASR 终稿只回传不自动 chat', async () => {
  const { ws, calls, start } = harness({ authorize: async () => true });
  await start({ type: 'session.start', mode: 'realtime', session_token: 'tk-valid', turn_routing: 'client', conversation_id: 'conv-9' });
  assert.equal(calls.asrs.length, 1);
  calls.asrs[0].handlers.onReady(); // client 路由的 session.ready 由 ASR 上游就绪后回
  const ready = ws.messages().find((m) => m.type === 'session.ready');
  assert.ok(ready, JSON.stringify(ws.messages()));
  assert.equal(ready.turn_routing, 'client');
  assert.equal(ready.conversation_id, 'conv-9');
  calls.asrs[0].handlers.onFinal('item-2', '你好');
  await tick();
  assert.equal(calls.chat.length, 0, 'client 路由由客户端决定是否 tts.speak，桥不自动 chat');
  assert.ok(ws.messages().some((m) => m.type === 'asr.final' && m.text === '你好'), JSON.stringify(ws.messages()));
});

test('N-02 Origin 闸仍先于鉴权：非白名单 Origin → voice.origin_denied，authorize 不被调用', async () => {
  const { ws, calls, start } = harness({ authorize: async () => true, req: { origin: 'https://evil.example' } });
  await start({ type: 'session.start', mode: 'realtime', session_token: 'tk-valid' });
  assert.equal(calls.authorize.length, 0);
  assert.equal(calls.asrs.length, 0);
  assert.ok(ws.messages().some((m) => m.type === 'error' && m.code === 'voice.origin_denied'), JSON.stringify(ws.messages()));
});

// ---- B8（2026-12-08 收尾核对）：Origin 闸收紧 ----

test('B8 无 Origin 一律拒绝：即使鉴权本会通过也先 origin_denied，不调 authorize、不建 provider、关连接', async () => {
  // 旧代码 `if (!o) return true` 让无 Origin 的 WS 直接进鉴权；浏览器 WS 握手必带 Origin，
  // 无 Origin 只可能来自非浏览器脚本，默认必须拒绝。
  const { ws, calls, start } = harness({
    authorize: async () => true, req: {},
    protocol: { originAllowed: makeOriginAllowed({}) }, // 生产默认策略（不设任何放行开关）
  });
  await start({ type: 'session.start', mode: 'realtime', session_token: 'tk-valid', turn_routing: 'client', conversation_id: 'conv-1' });
  assert.equal(calls.authorize.length, 0, 'Origin 闸先于鉴权：无 Origin 时 authorize 不得被调用');
  assert.equal(calls.asrs.length, 0, '无 Origin 不得创建 ASR 上游');
  assert.equal(calls.tts.length, 0, '无 Origin 不得创建 TTS 上游');
  assert.equal(calls.chat.length, 0);
  assert.ok(ws.messages().some((m) => m.type === 'error' && m.code === 'voice.origin_denied'), JSON.stringify(ws.messages()));
  assert.equal(ws.closed, true, '无 Origin 必须关连接');

  // 生产默认布线（不注入策略，走 clientProtocol 默认 makeOriginAllowed(env)）同样必须拒绝无 Origin
  const prod = harness({ authorize: async () => true, req: {} });
  await prod.start({ type: 'session.start', mode: 'realtime', session_token: 'tk-valid' });
  assert.equal(prod.calls.authorize.length, 0, '生产默认策略下无 Origin 也不得进鉴权');
  assert.ok(prod.ws.messages().some((m) => m.type === 'error' && m.code === 'voice.origin_denied'), JSON.stringify(prod.ws.messages()));

  // 空字符串/缺失同样按「无 Origin」处理；回环 Origin 不用开关也放行（不误伤正常浏览器）
  assert.equal(makeOriginAllowed({})(''), false);
  assert.equal(makeOriginAllowed({})(undefined), false);
  assert.equal(makeOriginAllowed({})('http://127.0.0.1:8091'), true);
});

test('B8 无 Origin 放行开关默认关，显式 VOICE_BRIDGE_ALLOW_NO_ORIGIN=1 才放行（放行后仍须鉴权）', async () => {
  // 纯函数：默认收紧，且只认 '1'（'0'/'true'/空 等一律不放行）
  for (const v of ['0', 'true', '', 'yes']) {
    assert.equal(makeOriginAllowed({ VOICE_BRIDGE_ALLOW_NO_ORIGIN: v })(''), false, '开关只认 1：' + JSON.stringify(v));
  }
  assert.equal(makeOriginAllowed({ VOICE_BRIDGE_ALLOW_NO_ORIGIN: '1' })(''), true, '显式开关=1 才放行无 Origin');

  // 接线：开关只放宽 Origin 闸，不放宽鉴权——无 Origin 的匿名连接仍 voice.unauthorized
  const { ws, calls, start } = harness({
    authorize: async () => false, req: {},
    protocol: { originAllowed: makeOriginAllowed({ VOICE_BRIDGE_ALLOW_NO_ORIGIN: '1' }) },
  });
  await start({ type: 'session.start', mode: 'realtime' });
  assert.equal(calls.authorize.length, 1, '开关放行 Origin 闸后仍必须走鉴权');
  assert.equal(calls.asrs.length, 0);
  assert.equal(calls.chat.length, 0);
  assert.ok(ws.messages().some((m) => m.type === 'error' && m.code === 'voice.unauthorized'), JSON.stringify(ws.messages()));
  assert.equal(ws.closed, true);
});

test('B8 公网临时隧道默认移出白名单：trycloudflare/cpolar 拒绝，VOICE_BRIDGE_ALLOW_TUNNEL=1 才放行', () => {
  const tunnelOrigins = ['https://abc-def.trycloudflare.com', 'https://abc.r1.cpolar.cn', 'https://abc.r12.cpolar.top'];
  const open = makeOriginAllowed({});
  for (const o of tunnelOrigins) assert.equal(open(o), false, '默认不得放行公网临时隧道：' + o);
  assert.equal(open('https://evil.example'), false, '任意公网 Origin 默认拒绝');
  // 开关只认 '1'
  assert.equal(makeOriginAllowed({ VOICE_BRIDGE_ALLOW_TUNNEL: '0' })('https://a.trycloudflare.com'), false);
  const withTunnel = makeOriginAllowed({ VOICE_BRIDGE_ALLOW_TUNNEL: '1' });
  for (const o of tunnelOrigins) assert.equal(withTunnel(o), true, '显式开关=1 才放行隧道：' + o);
  // 生产/公网入口仍走 TOMORROW_PUBLIC_ORIGIN 精确匹配，不需要隧道通配
  const deployed = makeOriginAllowed({ TOMORROW_PUBLIC_ORIGIN: 'https://app.example.com' });
  assert.equal(deployed('https://app.example.com'), true);
  assert.equal(deployed('https://app.example.com.evil.example'), false, '精确匹配不得被后缀绕过');
  // 回环/局域网（内测手机同网段）仍放行；隧道开关不影响「无 Origin」判断
  for (const o of ['http://127.0.0.1:3000', 'https://localhost:3443', 'http://192.168.1.23:3000']) assert.equal(open(o), true, o);
  assert.equal(makeOriginAllowed({ VOICE_BRIDGE_ALLOW_TUNNEL: '1' })(''), false, '隧道开关不放行无 Origin');
  assert.equal(makeOriginAllowed({ VOICE_BRIDGE_ALLOW_NO_ORIGIN: '1' })('https://abc.trycloudflare.com'), false, '无 Origin 开关不放行隧道');
});

test('B8 隧道 Origin 在 WS 链路上同样先于鉴权被拒：trycloudflare → origin_denied，authorize 不被调用', async () => {
  const { ws, calls, start } = harness({
    authorize: async () => true, req: { origin: 'https://abc-def.trycloudflare.com' },
    protocol: { originAllowed: makeOriginAllowed({}) },
  });
  await start({ type: 'session.start', mode: 'realtime', session_token: 'tk-valid' });
  assert.equal(calls.authorize.length, 0);
  assert.equal(calls.asrs.length, 0);
  assert.ok(ws.messages().some((m) => m.type === 'error' && m.code === 'voice.origin_denied'), JSON.stringify(ws.messages()));
  assert.equal(ws.closed, true);
});
