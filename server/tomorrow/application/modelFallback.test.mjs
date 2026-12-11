// 模型降级记账 + 聊天自动降级验收（G2 能力层 · 2026-12-11，DSH）
// 契约：
//   ① 模拟主模型 503 连续失败 → 聊天（generateReply，走 lib/llm.complete 决策）自动用次级型号成功；
//   ② 降级进运行账本（runtime/runLedger step.name='model.fallback'）与用量账（usage 事件的 fallback 归因，
//      0 token / 0 元，不重复计费）；
//   ③ 开关关（TOMORROW_MODEL_FALLBACK=0）→ 行为与改动前一致：显式 provider_error，账本无降级记录。
// 隔离：临时 STORE_DATA_DIR / run-ledger / usage.json；本地 provider 替身，不联网。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g2-fallback-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.TOMORROW_RUN_LEDGER_PATH = path.join(dir, 'run-ledger.json');
process.env.TOMORROW_USAGE_PATH = path.join(dir, 'usage.json');
process.env.REAL_MODEL_ENABLED = '1';
process.env.DEEPSEEK_API_KEY = 'sk-g2-fallback-test';
process.env.DEEPSEEK_CHAT_MODEL = 'deepseek-chat';
process.env.DEEPSEEK_CHAT_FALLBACK_MODEL = 'deepseek-flash';
process.env.LLM_RETRY_DELAYS_MS = '0,0,0';
process.env.LLM_CIRCUIT_FAILURE_THRESHOLD = '9';
process.env.TOMORROW_MODEL_FALLBACK = '1';
process.env.TOMORROW_CHAT_NATIVE_STREAM = '0';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

let script = [];
const bodies = [];
const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    try { bodies.push(JSON.parse(raw)); } catch { bodies.push(null); }
    const step = script[Math.min(bodies.length - 1, script.length - 1)];
    const entry = typeof step === 'function' ? step() : step;
    const { status = 500, body = '{"error":"boom"}' } = entry || {};
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(body);
  });
});
const port = await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
process.env.DEEPSEEK_BASE_URL = 'http://127.0.0.1:' + port;

const llm = await import('../../../lib/llm.js');
const { generateReply } = await import('../chat/reply.js');
const { createModelFallbackRecorder } = await import('./modelFallback.js');
const { runWithModelFallback } = await import('../contracts/modelFallback.js');
const { createRunLedger } = await import('../runtime/runLedger.js');
const { usageSummary } = await import('../usageLedger.js');

test.after(() => {
  try { server.closeAllConnections?.(); } catch { /* 已断开 */ }
  try { server.close(); } catch { /* 已关闭 */ }
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 占用时留给系统临时目录 */ }
});

const chatCompletion = (content) => JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 } });
const FAIL = { status: 503, body: '{"error":"unavailable"}' };
const models = () => bodies.map((b) => b && b.model);
const reset = (next) => { script = next; bodies.length = 0; llm.resetCircuitBreaker(); };

function makeReply() {
  return {
    messages: [{ role: 'user', content: '你好' }], maxTokens: 100,
    model: { provider: 'deepseek', requestMode: 'real' },
    tools: undefined, included: [], toolContext: null, thinking: false, questions: [],
  };
}

function readUsageEvents() {
  const raw = JSON.parse(fs.readFileSync(process.env.TOMORROW_USAGE_PATH, 'utf8'));
  return Object.values(raw.actors || {}).flatMap((a) => a.events || []);
}

// ==================================================================================
// ①+② 聊天自动降级 + 两本账
// ==================================================================================
test('聊天：主模型 503×3 → 自动走次级模型成功；运行账有 model.fallback，用量账有降级归因而无重复计费', async () => {
  reset([FAIL, FAIL, FAIL, { status: 200, body: chatCompletion('降级后的聊天回复') }]);
  const actor = 'g2-chat-fallback';
  const runId = 'turn-g2-fallback-1';
  const events = [];
  const usage = [];
  const ledger = createRunLedger({ env: process.env });
  const recorder = createModelFallbackRecorder({ actor, runId, surface: 'chat', env: process.env, ledger });

  const result = await runWithModelFallback(recorder, () => generateReply({
    actor, reply: makeReply(), signal: new AbortController().signal, dispatch: null,
    emit: (event, data) => events.push([event, data]), onUsage: (u) => usage.push(u),
  }));

  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.text, '降级后的聊天回复', '聊天正文来自次级型号');
  assert.deepEqual(models(), ['deepseek-chat', 'deepseek-chat', 'deepseek-chat', 'deepseek-flash'], '主型号重试耗尽后才换次级型号');
  assert.ok(events.some(([event]) => event === 'message.delta'), '回复照常流给前端');

  const run = ledger.get({ actor, runId });
  assert.ok(run, '降级必须进运行账');
  const step = run.steps.find((s) => s.name === 'model.fallback');
  assert.ok(step, '运行账有 model.fallback 一步');
  assert.equal(step.ok, true);
  assert.equal(step.code, 'upstream_http_503', '降级原因 = 主型号 503');
  assert.equal(step.units, 16, '记次级型号回执 token 数（运行账元数据）');

  const eventsInUsage = readUsageEvents().filter((e) => e.fallback);
  assert.equal(eventsInUsage.length, 1, '用量账有且只有一条降级归因');
  assert.equal(eventsInUsage[0].fallback.from, 'deepseek-chat');
  assert.equal(eventsInUsage[0].fallback.to, 'deepseek-flash');
  assert.equal(eventsInUsage[0].fallback.reason, 'upstream_http_503');
  assert.equal(eventsInUsage[0].inputTokens, 0, '不重复计 token');
  assert.equal(eventsInUsage[0].outputTokens, 0);
  assert.equal(eventsInUsage[0].cost, 0, '不重复计费（本轮真实 token 由 turn.js 原口径记一次）');
  const summary = usageSummary({ actor, env: process.env });
  assert.equal(summary.totalCost, 0, '降级归因不额外产生成本');
});

// ==================================================================================
// ③ 开关关：行为完全一致（显式失败、无降级账）
// ==================================================================================
test('开关关：主模型 503×3 → 显式 provider_error；运行账无降级步、用量账无降级归因', async () => {
  process.env.TOMORROW_MODEL_FALLBACK = '0';
  const fallbackEventsBefore = readUsageEvents().filter((e) => e.fallback).length;
  try {
    reset([FAIL, FAIL, FAIL, { status: 200, body: chatCompletion('不该走到这里') }]);
    const actor = 'g2-chat-off';
    const runId = 'turn-g2-off-1';
    const ledger = createRunLedger({ env: process.env });
    const recorder = createModelFallbackRecorder({ actor, runId, surface: 'chat', env: process.env, ledger });
    const result = await runWithModelFallback(recorder, () => generateReply({
      actor, reply: makeReply(), signal: new AbortController().signal, dispatch: null,
      emit: () => {}, onUsage: () => {},
    }));
    assert.equal(result.ok, false);
    assert.equal(result.code, 'provider_error', '关着时错误码/文案与改动前一致');
    assert.equal(models().length, 3, '只有主型号 3 次重试');
    assert.equal(models().every((m) => m === 'deepseek-chat'), true);
    assert.equal(ledger.get({ actor, runId }), null, '关着时运行账不出现降级步');
    assert.equal(readUsageEvents().filter((e) => e.fallback).length, fallbackEventsBefore, '关着时用量账零新增降级归因');
  } finally {
    process.env.TOMORROW_MODEL_FALLBACK = '1';
  }
});

// ==================================================================================
// 记录器本身：失败也记运行账、不记用量；缺 actor 不崩
// ==================================================================================
test('记录器：次级也失败 → 运行账记 ok:false；用量账不记；缺上下文的直接调 llm 不崩', async () => {
  const actor = 'g2-recorder';
  const ledger = createRunLedger({ env: process.env });
  const runId = 'turn-g2-fallback-fail';
  const record = createModelFallbackRecorder({ actor, runId, ledger, env: process.env });
  const fallbackEventsBefore = readUsageEvents().filter((e) => e.fallback).length;
  assert.equal(record({ from: 'deepseek-chat', to: 'deepseek-flash', role: 'chat', reason: 'upstream_http_503', ok: false, ms: 12 }), true);
  const step = ledger.get({ actor, runId }).steps[0];
  assert.equal(step.name, 'model.fallback');
  assert.equal(step.ok, false);
  assert.equal(step.units, 0);
  assert.equal(readUsageEvents().filter((e) => e.fallback).length, fallbackEventsBefore, '失败不写用量账');

  // 没有 ALS 上下文（后台脚本直接调 llm）时降级仍工作、记账静默跳过（不崩、不伪造账）
  reset([FAIL, FAIL, FAIL, { status: 200, body: chatCompletion('无上下文的降级') }]);
  const direct = await llm.complete({ messages: [{ role: 'user', content: 'x' }] });
  assert.equal(direct.ok, undefined);
  assert.equal(direct.content, '无上下文的降级');
  assert.equal(direct.fallback.to, 'deepseek-flash');
  assert.equal(readUsageEvents().filter((e) => e.fallback).length, fallbackEventsBefore, '没有上下文就不落账');
});

// ==================================================================================
// 接线锁：聊天入口把整轮挂进降级上下文（L4 记账口），llm 在降级时上报
// ==================================================================================
test('接线锁：application/chat.js 每轮挂 runWithModelFallback + createModelFallbackRecorder；lib/llm.js 降级时 reportModelFallback', () => {
  const chat = fs.readFileSync(path.join(HERE, 'chat.js'), 'utf8');
  assert.match(chat, /import \{ runWithModelFallback \} from '\.\.\/contracts\/modelFallback\.js';/);
  assert.match(chat, /import \{ createModelFallbackRecorder \} from '\.\/modelFallback\.js';/);
  assert.match(chat, /return runWithModelFallback\(recordModelFallback, \(\) => runChatInner\(/);
  const llmSource = fs.readFileSync(path.join(HERE, '..', '..', '..', 'lib', 'llm.js'), 'utf8');
  assert.match(llmSource, /reportModelFallback\(\{/);
  assert.match(llmSource, /export function modelFallbackEnabled\(env = process\.env\)/);
  const contract = fs.readFileSync(path.join(HERE, '..', 'contracts', 'modelFallback.js'), 'utf8');
  assert.match(contract, /AsyncLocalStorage/);
});
