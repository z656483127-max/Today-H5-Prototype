// lib/chat-sse-heartbeat.test.mjs —— 第一批 #12 SSE 心跳验收（15s ping 帧，冻结契约 ds-wire-e1 零回退）
// 基线：master 39b293e。
// 契约（本文件按此验收 app/api/chat/route.js 的 heartbeat 帧）：
//   ① 长流保活：SSE 流存活期间按间隔发 `event: heartbeat\ndata: {"t":<epoch ms>}\n\n` 保活帧；
//     帧格式与既有分块同构（event 行 + 单行合法 JSON data 行），t 为有限递增毫秒数；
//   ② 零回退：heartbeat 只新增帧，不改既有事件（turn.started/message.delta/turn.completed/emotion.updated）
//     的字段集与相对顺序；短流（< 间隔）不产生任何 heartbeat 帧——冻结反例 ds-wire-e1 第 5 组护栏仍绿；
//   ③ 响应头不变：Content-Type 仍 text/event-stream; charset=utf-8、Cache-Control 仍 private, no-store, no-transform；
//   ④ 存储不变：messageStore 读回仍恰 2 条、键集与正文不变。
// 间隔用 SSE_HEARTBEAT_MS 调参（生产缺省 15s；本文件长流用例设 250ms 加速，短流用例走缺省 15s）。
// 运行（仓库根）：node --test lib/chat-sse-heartbeat.test.mjs
// 注：本文件未登记进 p5 清单（package.json p5TestFiles / scripts/p5-manifest.json 不在本批写域），
//     由调用方显式运行；登记动作见任务报告。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

// ---------------- 隔离环境（真实路由 + 真实存储全落临时目录；模型 HTTP 由替身拦截） ----------------
const OWNER = 'chat-heartbeat-owner';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-heartbeat-'));
Object.assign(process.env, {
  STORE_BACKEND: 'json',
  STORE_DATA_DIR: path.join(tmp, 'store'),
  LEGACY_STORE_DIR: path.join(tmp, 'legacy'),
  TOMORROW_MESSAGES_PATH: path.join(tmp, 'messages.json'),
  TOMORROW_MEMORY_PATH: path.join(tmp, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(tmp, 'tomorrow-state.json'),
  P5_STORE_PATH: path.join(tmp, 'p5.sqlite'),
  TOMORROW_DEMO_ACTOR: OWNER,
  P5_SESSION_SECRET: 'chat-heartbeat-secret',
  TOMORROW_DEMO_SESSION: '1',
  SCHEDULER_ENABLED: '0',
  REAL_MODEL_ENABLED: '1',
  TOMORROW_EXTRACT_MODEL: '0',
  DEEPSEEK_BASE_URL: 'https://provider.invalid',
  DEEPSEEK_API_KEY: 'sk-heartbeat-stub',
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.SSE_HEARTBEAT_MS; // 缺省 15s（短流用例口径）
for (const dir of [process.env.STORE_DATA_DIR, process.env.LEGACY_STORE_DIR]) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
}

// 真实 app 路由经 '@/' 别名与 next/server 解析；测试进程内挂解析钩子（与 ds-wire-e1 同法）。
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') {
      return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(ROOT, specifier.slice(2));
      for (const candidate of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return next(specifier, context);
  },
});

test.after(() => {
  try { hook.deregister(); } catch { /* ignore */ }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});

const { issueSession } = await import('../server/p5/auth.js');
const { createMessageStore } = await import('../server/tomorrow/messageStore.js');
const { POST } = await import('../app/api/chat/route.js');

const TOKEN = issueSession(OWNER);
assert.equal(typeof TOKEN, 'string', '夹具：P5_SESSION_SECRET 已配置，issueSession 必须能签发会话');

const MODEL_BASE = 'https://provider.invalid/chat/completions';
const ASSISTANT_TEXT = '收到。';

const preview = (value, max = 500) => {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    if (text === undefined) return String(value);
    return text.length > max ? text.slice(0, max) + '…' : text;
  } catch { return String(value); }
};

// SSE 解析：冻结格式 `event: <name>\ndata: <json>\n\n`。
function parseSse(raw) {
  const events = [];
  for (const chunk of String(raw).split('\n\n')) {
    if (!chunk.trim()) continue;
    const lines = chunk.split('\n');
    const eventLine = lines.find((line) => line.startsWith('event: '));
    const dataLine = lines.find((line) => line.startsWith('data: '));
    let data;
    try {
      data = dataLine === undefined ? undefined : JSON.parse(dataLine.slice('data: '.length));
    } catch (error) {
      assert.fail('SSE 数据行不是合法 JSON（分块契约被破坏）：' + String(error.message || error).split('\n')[0] + '；块=' + preview(chunk));
    }
    events.push({ chunk, event: eventLine === undefined ? null : eventLine.slice('event: '.length), data });
  }
  return events;
}

let serial = 0;
// 真实 POST /api/chat：模型替身按 delayMs 延迟回复（长流用例靠它把流拖过心跳间隔）。
async function chat(text, { delayMs = 0, heartbeatMs = null } = {}, t) {
  if (heartbeatMs !== null) process.env.SSE_HEARTBEAT_MS = String(heartbeatMs);
  else delete process.env.SSE_HEARTBEAT_MS;
  const conv = 'hb-conv-' + ++serial;
  const tid = 'hb-turn-' + serial;
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    assert.equal(String(url), MODEL_BASE, '本文件只允许被拦截的模型替身（不得真联网）：实际 URL=' + preview(url));
    calls.push(String(url));
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
    return new Response(JSON.stringify({ choices: [{ message: { content: ASSISTANT_TEXT } }] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  const response = await POST(new Request('http://local/api/chat', {
    method: 'POST',
    headers: { 'x-p5-session': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({ text, conversationId: conv, turnId: tid, noTools: true }),
  }));
  const raw = await response.text();
  return { response, raw, events: parseSse(raw), conversationId: conv, turnId: tid, calls };
}

// 既有对话事件（不含 heartbeat）的冻结顺序：turn.started → message.delta… → turn.completed →（emotion.updated）。
function assertLegacySequence(events, turnId, label) {
  const legacy = events.filter((item) => item.event !== 'heartbeat');
  const names = legacy.map((item) => item.event);
  assert.equal(names[0], 'turn.started', label + '：首事件必须仍为 turn.started，实际=' + preview(names));
  const last = names.at(-1);
  assert.ok(
    last === 'turn.completed' || last === 'emotion.updated',
    label + '：末事件必须仍为 turn.completed 或 emotion.updated，实际=' + preview(last),
  );
  const completedIndex = names.indexOf('turn.completed');
  assert.ok(completedIndex > 0, label + '：turn.completed 必须存在');
  assert.ok(names.slice(1, completedIndex).every((n) => n === 'message.delta'), label + '：turn.started 与 turn.completed 之间只允许 message.delta');
  const emotionIndex = names.indexOf('emotion.updated');
  if (emotionIndex >= 0) {
    assert.ok(emotionIndex > completedIndex, label + '：emotion.updated 必须仍位于 turn.completed 之后');
    assert.equal(emotionIndex, names.length - 1, label + '：emotion.updated 后不得再出现既有事件');
  }
  const started = legacy[0].data;
  assert.deepEqual(Object.keys(started).sort(), ['memories', 'model', 'turnId', 'userMessageId'], label + '：turn.started 顶层字段集不变');
  assert.equal(started.turnId, turnId, label + '：turn.started.turnId 对齐本轮');
  const deltas = legacy.filter((item) => item.event === 'message.delta');
  for (const item of deltas) {
    assert.deepEqual(Object.keys(item.data).sort(), ['delta'], label + '：message.delta 顶层字段集必须仍恰为 {delta}');
  }
  assert.equal(deltas.map((item) => item.data.delta).join(''), ASSISTANT_TEXT, label + '：message.delta 拼接仍等于助手正文「' + ASSISTANT_TEXT + '」');
  const completed = legacy.find((item) => item.event === 'turn.completed').data;
  assert.deepEqual(Object.keys(completed).sort(), ['chars', 'messageId', 'model', 'tools', 'turnId'], label + '：turn.completed 顶层字段集不变');
  assert.equal(completed.turnId, turnId);
  assert.equal(completed.chars, ASSISTANT_TEXT.length);
  return { legacy, deltas };
}

// ==================================================================================
// 1) 长流保活：慢模型把流拖过心跳间隔 → 至少 1 帧 heartbeat，格式/递增性/既有事件序列全护栏
// ==================================================================================
test('SSE-HB-1 长流保活（红→绿）：慢回复期间按间隔出 heartbeat 帧，格式同构、t 递增、既有事件序列零回退', async (t) => {
  const { response, events, turnId } = await chat('今天星期三', { delayMs: 900, heartbeatMs: 250 }, t);

  assert.equal(response.status, 200, '路由响应必须仍为 200');
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8', 'Content-Type 不变');
  assert.equal(response.headers.get('cache-control'), 'private, no-store, no-transform', 'Cache-Control 不变');

  // 每个 SSE 块必须是冻结的两行格式（heartbeat 帧同构）。
  for (const item of events) {
    assert.match(item.chunk, /^event: [A-Za-z][A-Za-z0-9._-]*\ndata: \{/, 'SSE 分块格式被破坏：' + preview(item.chunk));
  }

  // 心跳帧：数量上界防失控、t 有限递增、data 恰为 {t}。
  const heartbeats = events.filter((item) => item.event === 'heartbeat');
  assert.ok(heartbeats.length >= 1, '长流（900ms / 间隔 250ms）必须至少 1 帧 heartbeat，实际=' + heartbeats.length);
  assert.ok(heartbeats.length <= 20, '心跳帧数量异常（间隔失控？）：' + heartbeats.length);
  let lastT = -Infinity;
  for (const item of heartbeats) {
    assert.deepEqual(Object.keys(item.data).sort(), ['t'], 'heartbeat data 必须恰为 {t}，实际=' + preview(item.data));
    assert.ok(Number.isFinite(item.data.t), 'heartbeat.t 必须是有限毫秒数');
    assert.ok(item.data.t > lastT, 'heartbeat.t 必须严格递增（保活帧带真实时钟）');
    lastT = item.data.t;
  }

  // 既有事件序列（剔除 heartbeat 后）与冻结契约完全一致。
  assertLegacySequence(events, turnId, '长流');
});

// ==================================================================================
// 2) 短流零心跳（ds-wire-e1 兼容口径）：缺省 15s 间隔 + 即时回复 → 一个 heartbeat 都不许有
// ==================================================================================
test('SSE-HB-2 短流零心跳（冻结兼容）：缺省 15s 间隔下即时回复不产生 heartbeat，事件序列与 ds-wire-e1 护栏一致', async (t) => {
  const { response, events, conversationId, turnId } = await chat('今天星期三，我吃了米饭', { delayMs: 0, heartbeatMs: null }, t);

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/event-stream; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'private, no-store, no-transform');

  const heartbeats = events.filter((item) => item.event === 'heartbeat');
  assert.equal(heartbeats.length, 0, '短流不得产生任何 heartbeat 帧（冻结反例 ds-wire-e1 第 5 组事件类型护栏）');

  const { legacy } = assertLegacySequence(events, turnId, '短流');
  const allowed = ['turn.started', 'message.delta', 'turn.completed', 'emotion.updated'];
  for (const item of legacy) {
    assert.ok(allowed.includes(item.event), '出现约定外事件类型 ' + preview(item.event));
  }

  // 消息存储读回不变：恰 2 条、键集不变、正文不变。
  const listed = createMessageStore().list({ actor: OWNER, conversationId });
  assert.equal(listed.ok, true, 'messageStore.list 必须成功：' + preview(listed));
  const items = listed.items.slice().sort((left, right) => left.seq - right.seq);
  assert.equal(items.length, 2, '一轮对话仍恰 2 条消息');
  const [user, assistant] = items;
  assert.deepEqual(Object.keys(user).sort(), ['id', 'role', 'seq', 'text', 'ts'], '用户消息键集不变');
  assert.deepEqual(Object.keys(assistant).sort(), ['id', 'mode', 'role', 'seq', 'text', 'ts'], '助手消息键集不变');
  assert.equal(user.id, 'user-' + turnId);
  assert.equal(assistant.id, 'assistant-' + turnId);
  assert.equal(user.text, '今天星期三，我吃了米饭');
  assert.equal(assistant.text, ASSISTANT_TEXT);
  assert.equal(assistant.mode, 'real');
});
