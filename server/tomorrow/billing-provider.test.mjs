import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-provider-meter-'));
const owner = 'billing-provider-test';
const openai = 'https://model.invalid/chat/completions';
const anthropic = 'https://search.invalid/v1/messages';
const tavily = 'https://tavily.invalid/search';
const billingDb = path.join(dir, 'billing.sqlite');

Object.assign(process.env, {
  STORE_BACKEND: 'json', STORE_DATA_DIR: path.join(dir, 'store'), LEGACY_STORE_DIR: path.join(dir, 'legacy'),
  TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'), TOMORROW_MESSAGES_PATH: path.join(dir, 'messages.json'),
  TOMORROW_STATE_PATH: path.join(dir, 'state.json'), P5_STORE_PATH: path.join(dir, 'p5.sqlite'),
  TOMORROW_DEMO_ACTOR: owner, P5_SESSION_SECRET: 'local-provider-fixture', TOMORROW_DEMO_SESSION: '1',
  TOMORROW_AUTHN_ENABLED: '0', SCHEDULER_ENABLED: '0', REAL_MODEL_ENABLED: '1', TOMORROW_EXTRACT_MODEL: '0',
  DEEPSEEK_BASE_URL: 'https://model.invalid', DEEPSEEK_API_KEY: 'sk-local-billing-fixture',
  TOMORROW_BILLING_ENABLED: '1', TOMORROW_BILLING_DB: billingDb,
  TOMORROW_BILLING_CHAT_RUNS_LIMIT: '3',
  TOMORROW_BILLING_DEEPSEEK_SEARCH_REQUESTS_LIMIT: '8',
  TOMORROW_BILLING_TAVILY_CREDITS_LIMIT: '4',
});

const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/server') {
      const target = path.join(root, 'node_modules', 'next', 'server.js');
      return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    if (specifier.startsWith('@/')) {
      const base = path.join(root, specifier.slice(2));
      for (const file of [base, base + '.js', path.join(base, 'index.js')]) {
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return { url: pathToFileURL(file).href, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
});
after(() => {
  hook.deregister();
  globalThis.__todaySqlite?.close();
  delete globalThis.__todaySqlite;
  fs.rmSync(dir, { recursive: true, force: true });
});

const { issueSession } = await import('../p5/auth.js');
const { POST } = await import('../../app/api/chat/route.js');
const { billingRemaining } = await import('./usageLedger.js');
const { deepseekSearch, tavilySearch, searchPaidCapability } = await import('./capabilities/search-paid/index.js');
const token = issueSession(owner);

function capture(t, endpoint, response) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), endpoint, 'fetch must stay inside the named provider substitute');
    assert.equal(options.redirect, process.env.TOMORROW_BILLING_ENABLED === '1' ? 'error' : undefined,
      'metered POST sends must disable redirect re-dispatch');
    const body = JSON.parse(options.body);
    calls.push(body);
    return response(body);
  });
  return calls;
}

function states(dimension, actor = owner, dbPath = process.env.TOMORROW_BILLING_DB) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('SELECT state FROM billing_dispatches WHERE actor = ? AND dimension = ? ORDER BY rowid')
      .all(actor, dimension).map((row) => row.state);
  } finally {
    db.close();
  }
}

function quota(dimension, actor = owner, env = process.env) {
  const result = billingRemaining({ actor, env });
  assert.equal(result.ok, true);
  const { used, reserved, remaining } = result.dimensions[dimension];
  return { used, reserved, remaining };
}

async function submit(turnId) {
  const response = await POST(new Request('http://local/api/chat', {
    method: 'POST',
    headers: { 'x-p5-session': token, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '本地计费验收，不外呼', conversationId: 'billing-test', turnId, noTools: true }),
  }));
  assert.equal(response.status, 200);
  return new Map((await response.text()).trim().split('\n\n').filter(Boolean).map((chunk) => {
    const [event, data] = chunk.split('\n');
    return [event.slice(7), JSON.parse(data.slice(6))];
  }));
}

test('billing off: the existing provider path works without creating a billing database', async (t) => {
  process.env.TOMORROW_BILLING_ENABLED = '0';
  try {
    const calls = capture(t, openai, () => Response.json({ choices: [{ message: { content: '旧路径可用。' } }] }));
    const events = await submit('off');
    assert.equal(events.get('turn.completed')?.messageId, 'assistant-off');
    assert.equal(calls.length, 1);
    assert.equal(fs.existsSync(billingDb), false);
  } finally {
    process.env.TOMORROW_BILLING_ENABLED = '1';
  }
});

test('chat decision and answer stream share one reservation and completed turn replay sends nothing', async (t) => {
  const calls = capture(t, openai, ({ stream }) => {
    assert.deepEqual(quota('chat_runs'), { used: 0, reserved: 1, remaining: 2 });
    return stream
      ? new Response('data: {"choices":[{"delta":{"content":"流已完成。"},"finish_reason":"stop"}]}\n\ndata:[DONE]')
      : Response.json({ choices: [{ message: { content: '' } }] });
  });
  assert.ok((await submit('complete')).get('turn.completed'));
  assert.deepEqual(calls.map((body) => body.stream), [false, true]);
  assert.deepEqual(quota('chat_runs'), { used: 1, reserved: 0, remaining: 2 });
  assert.equal((await submit('complete')).get('turn.completed')?.replayed, true);
  assert.equal(calls.length, 2);
});

test('chat timeout and incomplete stream retain reservations; rerunning a turn never dispatches again', async (t) => {
  const calls = capture(t, openai, ({ stream, messages }) => {
    if (messages.at(-1).content !== '本地计费验收，不外呼') throw new Error('unexpected prompt');
    if (calls.length === 1) throw new Error('provider connection timed out');
    return stream
      ? new Response('data: {"choices":[{"delta":{"content":"部分回答"}}]}\n\n')
      : Response.json({ choices: [{ message: { content: '' } }] });
  });
  const timeout = await submit('timeout');
  assert.equal(timeout.get('turn.failed')?.retryable, false);
  assert.equal(timeout.has('turn.completed'), false);
  assert.equal((await submit('timeout')).get('turn.failed')?.code, 'billing.reconciliation_required');
  assert.equal(calls.length, 1);

  const truncated = await submit('truncated');
  assert.equal(truncated.get('turn.failed')?.code, 'billing.reconciliation_required');
  assert.equal(truncated.has('turn.completed'), false);
  assert.equal((await submit('truncated')).get('turn.failed')?.code, 'billing.reconciliation_required');
  assert.equal(calls.length, 3);
  assert.deepEqual(quota('chat_runs'), { used: 1, reserved: 2, remaining: 0 });
  assert.deepEqual(states('chat_runs'), ['confirmed', 'unknown', 'unknown']);
  assert.equal((await submit('no-quota')).get('turn.failed')?.code, 'billing.quota_exceeded');
  assert.equal(calls.length, 3);
});

test('chat rejects empty or erroneous replies even if a stream still sends DONE', async (t) => {
  const previous = process.env.TOMORROW_BILLING_DB;
  process.env.TOMORROW_BILLING_DB = path.join(dir, 'invalid-provider-replies.sqlite');
  try {
    const calls = capture(t, openai, ({ stream }) => {
      if (calls.length === 1) {
        return Response.json({ error: { message: 'bad provider reply' }, choices: [{ message: { content: 'not real' } }] });
      }
      if (!stream) return Response.json({ choices: [{ message: { content: '' } }] });
      if (calls.length === 3) return new Response('data: [DONE]\n\n');
      return new Response('data: {"choices":[{"delta":{"content":"片段"},"finish_reason":"stop"}]}\n\n' +
        'data: {"error":{"message":"provider failed"}}\n\ndata: [DONE]\n\n');
    });
    for (const turn of ['bad-nonstream', 'empty-stream', 'bad-stream']) {
      const events = await submit(turn);
      assert.equal(events.get('turn.failed')?.code, 'billing.reconciliation_required');
      assert.equal(events.has('turn.completed'), false);
    }
    assert.equal(calls.length, 5);
    assert.deepEqual(states('chat_runs'), ['unknown', 'unknown', 'unknown']);
  } finally {
    process.env.TOMORROW_BILLING_DB = previous;
  }
});

test('a confirmed provider call cannot redispatch when the assistant message cannot be saved', async (t) => {
  const previous = process.env.TOMORROW_BILLING_DB;
  process.env.TOMORROW_BILLING_DB = path.join(dir, 'message-recovery.sqlite');
  const lock = process.env.TOMORROW_MESSAGES_PATH + '.lock';
  try {
    const calls = capture(t, openai, () => {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx' });
      return Response.json({ choices: [{ message: { content: '已生成，存储暂时忙。' } }] });
    });
    const events = await submit('save-failure');
    assert.equal(events.get('turn.failed')?.code, 'billing.reconciliation_required');
    assert.equal(events.get('turn.failed')?.retryable, false);
    assert.equal(events.has('turn.completed'), false);
    fs.rmSync(lock);
    assert.equal((await submit('save-failure')).get('turn.failed')?.code, 'billing.duplicate_dispatch');
    assert.equal(calls.length, 1);
    assert.deepEqual(states('chat_runs'), ['confirmed']);
  } finally {
    fs.rmSync(lock, { force: true });
    process.env.TOMORROW_BILLING_DB = previous;
  }
});

test('chat with real provider disabled does not consume or reserve quota', async (t) => {
  const calls = capture(t, openai, () => assert.fail('mock chat must be zero-cost'));
  process.env.REAL_MODEL_ENABLED = '0';
  try {
    assert.ok((await submit('mock')).get('turn.completed'));
    assert.equal(calls.length, 0);
    assert.deepEqual(quota('chat_runs'), { used: 1, reserved: 2, remaining: 0 });
  } finally {
    process.env.REAL_MODEL_ENABLED = '1';
  }
});

const searchEnv = {
  ...process.env, DEEPSEEK_SEARCH_BASE_URL: 'https://search.invalid', DEEPSEEK_SEARCH_MAX_USES: '5',
  TAVILY_API_KEY: 'local-tavily-fixture', TAVILY_BASE_URL: 'https://tavily.invalid',
};
const sourceBlock = {
  type: 'web_search_tool_result',
  content: [{ type: 'web_search_result', url: 'https://example.invalid/source', title: '合成来源' }],
};

test('DeepSeek holds max_uses, settles actual tool calls, and avoids duplicate/unknown or no-credential calls', async (t) => {
  const actor = 'user-search';
  const calls = capture(t, anthropic, (body) => {
    assert.equal(body.tools[0].max_uses, 5);
    assert.equal(quota('deepseek_search_requests', actor, searchEnv).reserved, 5);
    return calls.length === 1
      ? Response.json({ content: [sourceBlock], usage: { server_tool_use: { web_search_requests: 2 } } })
      : Response.json({ content: [sourceBlock] });
  });
  const options = { actor, env: searchEnv, query: '测试', requestId: 'search-1', tier: 'basic' };
  const confirmed = await searchPaidCapability.run(options);
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.usage.searchRequests, 2);
  assert.deepEqual(quota('deepseek_search_requests', actor, searchEnv), { used: 2, reserved: 0, remaining: 6 });
  assert.equal((await searchPaidCapability.run(options)).code, 'billing.duplicate_dispatch');
  assert.equal((await deepseekSearch({ ...options, requestId: 'search-2' })).code, 'billing.reconciliation_required');
  assert.equal((await deepseekSearch({ ...options, requestId: 'search-2' })).code, 'billing.reconciliation_required');
  assert.equal((await deepseekSearch({ ...options, requestId: 'search-3' })).code, 'billing.quota_exceeded');
  const unconfigured = await deepseekSearch({ ...options, requestId: 'search-4', env: { ...searchEnv, DEEPSEEK_API_KEY: '' } });
  assert.equal(unconfigured.ok, false);
  assert.match(unconfigured.message, /未配置/);
  assert.deepEqual(quota('deepseek_search_requests', actor, searchEnv), { used: 2, reserved: 5, remaining: 1 });
  assert.deepEqual(states('deepseek_search_requests', actor), ['confirmed', 'unknown']);
  assert.equal(calls.length, 2);
});

test('over-reported search usage remains unknown; finalization cannot settle again at the reserved amount', async (t) => {
  const actor = 'overreported-search';
  const calls = capture(t, anthropic, () => Response.json({
    content: [sourceBlock], usage: { server_tool_use: { search_requests: 6 } },
  }));
  const input = { actor, env: searchEnv, query: '超预占', requestId: 'over-report' };
  assert.equal((await deepseekSearch(input)).code, 'billing.usage_exceeds_reservation');
  assert.equal((await deepseekSearch(input)).code, 'billing.reconciliation_required');
  assert.deepEqual(states('deepseek_search_requests', actor), ['unknown']);
  assert.deepEqual(quota('deepseek_search_requests', actor, searchEnv), { used: 0, reserved: 5, remaining: 3 });
  assert.equal(calls.length, 1);
});

test('Tavily uses actual outgoing depth for credits, independent from token usage', async (t) => {
  const actor = 'user-tavily';
  const calls = capture(t, tavily, () => Response.json({
    results: [{ url: 'https://example.invalid/source', content: '合成来源' }],
    response: { token_usage: { total_tokens: 100 } },
  }));
  const options = { query: '测试', actor, env: searchEnv, requestId: 'tavily-1', searchDepth: 'advanced' };
  assert.equal((await tavilySearch(options)).ok, true);
  const existingTier = await searchPaidCapability.run({ ...options, requestId: 'tavily-2', tier: 'advanced' });
  assert.equal(existingTier.ok, true);
  assert.deepEqual(calls.map((body) => body.search_depth), ['advanced', 'basic']);
  assert.deepEqual(quota('tavily_credits', actor, searchEnv), { used: 3, reserved: 0, remaining: 1 });
  assert.equal((await tavilySearch({ ...options, requestId: 'tavily-3' })).code, 'billing.quota_exceeded');
  assert.equal(calls.length, 2);
});
