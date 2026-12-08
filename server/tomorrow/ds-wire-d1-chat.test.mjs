// Production D1 contract: route -> chat admission -> memory worth judgment.
// Isolated stores and provider stub. Never calls a real provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wire-d1-chat-'));
Object.assign(process.env, {
  STORE_BACKEND: 'json', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'), TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'feedback.json'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  P5_SESSION_SECRET: 'isolated-wire-d1-secret', TOMORROW_DEMO_SESSION: '1', TOMORROW_DEMO_ACTOR: 'wire-d1-owner', SCHEDULER_ENABLED: '0',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '1', REAL_MODEL_ENABLED: '1', TOMORROW_EXTRACT_MODEL: '1',
  DEEPSEEK_BASE_URL: 'https://wire-d1.invalid', DEEPSEEK_API_KEY: 'sk-test-provider-stub',
});
delete process.env.TOMORROW_AUTHN_ENABLED;
delete process.env.TOMORROW_BILLING_ENABLED;
const hook = registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'next/server') return { url: pathToFileURL(path.join(root, 'node_modules/next/server.js')).href, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const base = path.join(root, specifier.slice(2));
    for (const file of [base, base + '.js', path.join(base, 'index.js')]) {
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return { url: pathToFileURL(file).href, shortCircuit: true };
    }
  }
  return next(specifier, context);
} });
const { POST } = await import('../../app/api/chat/route.js');
const { issueSession } = await import('../p5/auth.js');
const { resetMemoryJudgeStats } = await import('./memory/judgeModel.js');
const token = issueSession('wire-d1-owner');
let serial = 0;
test.after(async () => {
  const { ensureSqlite } = await import('../store/sqlite.js');
  ensureSqlite().close();
  hook.deregister();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});
async function exercise(t, text, modelResult) {
  resetMemoryJudgeStats();
  let judgmentCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), 'https://wire-d1.invalid/chat/completions');
    const body = JSON.parse(options.body);
    const judgment = body.messages[0].content.includes('值得未来保留');
    if (judgment) judgmentCalls++;
    const extraction = body.messages[0].content.includes('"memories"');
    const content = judgment ? JSON.stringify(modelResult) : extraction ? JSON.stringify({ memories: [] }) : '收到。';
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { headers: { 'content-type': 'application/json' } });
  });
  const id = 'wire-d1-' + ++serial;
  const response = await POST(new Request('http://local/api/chat', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-p5-session': token },
    body: JSON.stringify({ text, conversationId: id, turnId: id, noTools: true }),
  }));
  assert.equal(response.status, 200);
  const events = (await response.text()).split('\n\n').filter(Boolean).map(chunk => {
    const lines = chunk.split('\n');
    return { event: lines.find(s => s.startsWith('event: '))?.slice(7), data: JSON.parse(lines.find(s => s.startsWith('data: ')).slice(6)) };
  });
  assert.equal(events.filter(e => e.event === 'turn.completed').length, 1);
  assert.equal(events.filter(e => e.event === 'turn.failed').length, 0);
  const admission = events.find(e => e.event === 'memory.admission');
  assert.ok(admission, 'production admission receipt must be emitted');
  assert.ok(events.findIndex(e => e.event === 'turn.completed') < events.indexOf(admission));
  return { judgmentCalls, admission: admission.data };
}
test('D1 production clear fact uses rules with zero judgment provider calls', async t => {
  const result = await exercise(t, '我对花生过敏', { worth: true });
  assert.equal(result.judgmentCalls, 0);
  assert.equal(result.admission.ok, true);
  assert.equal(result.admission.mode, 'rule');
});
test('D1 production ambiguous text (judge chain, TOMORROW_EXTRACT_JUDGE=1) invokes judgment once and respects no-memory decision', async t => {
  process.env.TOMORROW_EXTRACT_JUDGE = '1';
  try {
    const result = await exercise(t, '我最近在考虑要不要换工作', { worth: false, confidence: 0.7 });
    assert.equal(result.judgmentCalls, 1);
    assert.equal(result.admission.ok, true);
    assert.equal(result.admission.added, 0);
    assert.equal(result.admission.mode, 'model');
  } finally { delete process.env.TOMORROW_EXTRACT_JUDGE; }
});
test('D1 production ambiguous text (default single extraction) makes no judgment call; empty extraction admits nothing', async t => {
  const result = await exercise(t, '我最近在考虑要不要换工作', { worth: true, confidence: 0.9 });
  assert.equal(result.judgmentCalls, 0);
  assert.equal(result.admission.ok, true);
  assert.equal(result.admission.added, 0);
  assert.equal(result.admission.mode, 'model');
});
test('D1 production unavailable judgment remains explicit after a successful chat', async t => {
  process.env.TOMORROW_EXTRACT_MODEL = '0';
  try {
    const result = await exercise(t, '我最近在考虑要不要换工作', null);
    assert.equal(result.judgmentCalls, 0);
    assert.equal(result.admission.ok, false);
    assert.equal(result.admission.code, 'memory.judge_model_unavailable');
  } finally { process.env.TOMORROW_EXTRACT_MODEL = '1'; }
});
