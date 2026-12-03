import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as ledger from './usageLedger.js';

const exec = promisify(execFile);

test('administrator reconciliation verifies all five release-gate cases through the HTTP handlers', async t => {
  const setup = fixture(t, { TOMORROW_BILLING_CHAT_RUNS_LIMIT: '2', TOMORROW_AUTHN_ENABLED: '1',
    BOOTSTRAP_ADMIN_USERNAME: 'billing-pilot-admin' });
  setup.env.TOMORROW_AUTHN_DB = path.join(path.dirname(setup.env.TOMORROW_BILLING_DB), 'accounts.sqlite');
  const previous = Object.fromEntries(Object.keys(setup.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, setup.env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const { provisionAccount, loginAccount } = await import('./authn/index.js');
  const { GET } = await import('../../app/api/admin/billing/route.js');
  const { POST } = await import('../../app/api/admin/billing/[recordId]/[action]/route.js');
  const password = 'synthetic-billing-gate-password';
  const users = [];
  for (const username of ['billing-pilot-admin', 'billing-pilot-user']) {
    const account = must(await provisionAccount({ username, password }, { env: setup.env }));
    const loggedIn = must(await loginAccount({ username, password }, { env: setup.env }));
    users.push({ owner: account.ownerId, cookie: 'tomorrow_session=' + loggedIn.token });
  }
  const [admin, ordinary] = users;
  const root = 'https://tomorrow.test/api/admin/billing';
  const key = (owner, id) => Buffer.from(JSON.stringify([owner, id])).toString('base64url');
  const get = (params, cookie = admin.cookie) =>
    GET(new Request(root + '?' + new URLSearchParams(params), { headers: { cookie } }));
  const post = (id, action, body = {}, cookie = admin.cookie) =>
    POST(new Request(root + '/' + id + '/' + action, {
      method: 'POST', headers: { cookie, 'x-requested-with': 'fetch', 'content-type': 'application/json' },
      body: JSON.stringify({ reason: '虚构验收供应商凭据', ...body }),
    }), { params: Promise.resolve({ recordId: id, action }) });
  const seed = (id, unknown = true) => {
    must(setup.begin(id));
    if (unknown) must(setup.settle(id, 'unknown'));
    return key(ownerA, id);
  };
  const SQL = process.getBuiltinModule('node:sqlite').DatabaseSync;
  const inspect = work => {
    const db = new SQL(setup.env.TOMORROW_BILLING_DB);
    try { return work(db); } finally { db.close(); }
  };

  await t.test('断线待核对可按 owner/requestId 查出；结算一次，重复返回已处理', async () => {
    const id = seed('drop-confirmed');
    const listed = must(await (await get({ owner: ownerA, requestId: 'drop-confirmed', state: 'pending' })).json());
    assert.deepEqual(listed.records.map(row => [row.recordId, row.owner, row.state]), [[id, ownerA, 'unknown']]);
    const first = must(await (await post(id, 'settle', { owner: ownerA })).json());
    assert.equal(first.usage.state, 'confirmed');
    assert.equal(first.audit.operator, admin.owner);
    assert.equal(first.audit.decision, 'settle');
    assert.equal(first.audit.reason, '虚构验收供应商凭据');
    assert.ok(Number.isSafeInteger(first.audit.decidedAt));
    const again = must(await (await post(id, 'settle', { reason: '第二次请求依据' })).json());
    assert.equal(again.message, '已处理');
    assert.equal(again.duplicate, true);
    assert.deepEqual(again.audit, first.audit);
    assert.equal((await post(id, 'release')).status, 409);
    assert.equal(inspect(db => db.prepare('SELECT COUNT(*) AS n FROM billing_reconciliations').get().n), 1);
    dimension(setup.remaining(), 'chat_runs', 2, 1, 0);
  });

  await t.test('断线 release 后当天额度可用于新请求', async () => {
    const id = seed('drop-release');
    dimension(setup.remaining(), 'chat_runs', 2, 1, 1);
    const response = await post(id, 'release');
    assert.equal(response.status, 200);
    assert.equal(must(await response.json()).usage.state, 'not_sent');
    assert.equal(must(await (await post(id, 'release')).json()).duplicate, true);
    dimension(setup.remaining(), 'chat_runs', 2, 1, 0);
    must(setup.begin('retry-with-new-id'));
  });

  await t.test('普通用户拿到他人 ID 也看不到存在性，管理员指定错误 owner 返回 403', async () => {
    const id = key(ownerA, 'retry-with-new-id');
    assert.equal((await get({ owner: ownerA }, ordinary.cookie)).status, 403);
    const known = await post(id, 'settle', {}, ordinary.cookie);
    const absent = await post(key(ownerA, 'missing'), 'settle', {}, ordinary.cookie);
    assert.equal(known.status, 403);
    assert.equal(absent.status, 403);
    assert.deepEqual(await known.json(), await absent.json());
    assert.equal((await post(id, 'settle', { owner: ordinary.owner })).status, 403);
  });

  await t.test('仍在生成的请求禁止手工处理，预占保留', async () => {
    const id = key(ownerA, 'retry-with-new-id');
    for (const action of ['settle', 'release']) {
      const response = await post(id, action);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, 'billing.in_progress');
    }
    dimension(setup.remaining(), 'chat_runs', 2, 1, 1);
    must(setup.settle('retry-with-new-id', 'not_sent'));
  });

  await t.test('账本或审计写入出错，核对状态和额度同时回滚', async () => {
    const id = seed('drop-rollback');
    for (const [table, verb] of [['billing_periods', 'UPDATE'], ['billing_reconciliations', 'INSERT']]) {
      inspect(db => db.exec('CREATE TRIGGER reject_gate BEFORE ' + verb + ' ON ' + table
        + " BEGIN SELECT RAISE(ABORT, 'fixture failure'); END;"));
      try {
        assert.equal((await post(id, 'settle')).status, 503);
        const result = must(await (await get({ owner: ownerA, requestId: 'drop-rollback' })).json());
        assert.equal(result.records[0].state, 'unknown');
        dimension(setup.remaining(), 'chat_runs', 2, 1, 1);
        assert.equal(inspect(db => db.prepare('SELECT COUNT(*) AS n FROM billing_reconciliations WHERE request_id = ?')
          .get('drop-rollback').n), 0);
      } finally {
        inspect(db => db.exec('DROP TRIGGER reject_gate'));
      }
    }
    assert.equal((await post(id, 'settle')).status, 200);
    dimension(setup.remaining(), 'chat_runs', 2, 2, 0);
  });
});
const ownerA = 'owner-billing-fixture-a';
const ownerB = 'owner-billing-fixture-b';
const time = Date.parse('2026-12-01T15:59:59.900Z');
const tomorrow = Date.parse('2026-12-01T16:00:00.100Z');
const metrics = {
  chat_runs: 'TOMORROW_BILLING_CHAT_RUNS_LIMIT',
  deepseek_search_requests: 'TOMORROW_BILLING_DEEPSEEK_SEARCH_REQUESTS_LIMIT',
  tavily_credits: 'TOMORROW_BILLING_TAVILY_CREDITS_LIMIT',
};

function fixture(t, extra = {}) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'tomorrow-billing-'));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const env = {
    TOMORROW_BILLING_ENABLED: '1',
    TOMORROW_BILLING_DB: path.join(temporary, 'billing.sqlite'),
    TOMORROW_USAGE_PATH: path.join(temporary, 'legacy-usage.json'),
    [metrics.chat_runs]: '4',
    [metrics.deepseek_search_requests]: '3',
    [metrics.tavily_credits]: '5',
    ...extra,
  };
  const common = { env, now: time, actor: ownerA };
  return {
    env,
    begin: (requestId, dimension = 'chat_runs', units = 1, options = {}) =>
      ledger.beginUsageDispatch({ ...common, requestId, dimension, units, ...options }),
    settle: (requestId, state, actualUnits, options = {}) =>
      ledger.settleUsageDispatch({ ...common, requestId, state,
        ...(actualUnits === undefined ? {} : { actualUnits }), ...options }),
    remaining: (options = {}) => ledger.billingRemaining({ ...common, ...options }),
  };
}

function must(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function reject(result, code, status) {
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.code, code);
  assert.equal(result.status, status);
}

function dimension(result, metric, limit, used, reserved) {
  const buckets = must(result).dimensions;
  const { periodStart, periodEnd, ...actual } = buckets[metric];
  assert.ok(Number.isFinite(Date.parse(periodStart)));
  assert.ok(Number.isFinite(Date.parse(periodEnd)));
  assert.deepEqual(actual, { limit, used, reserved, remaining: limit - used - reserved });
  return { periodStart, periodEnd };
}

function installNextHook() {
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return {
        url: pathToFileURL(path.join(repo, 'node_modules', 'next', 'server.js')).href, shortCircuit: true,
      };
      if (specifier.startsWith('@/')) {
        const base = path.join(repo, specifier.slice(2));
        for (const filename of [base, base + '.js', path.join(base, 'index.js')]) {
          if (fs.existsSync(filename) && fs.statSync(filename).isFile()) {
            return { url: pathToFileURL(filename).href, shortCircuit: true };
          }
        }
      }
      return nextResolve(specifier, context);
    },
  });
}

function localEnvironment(t, entries) {
  const before = Object.fromEntries(Object.keys(entries).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(entries)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

async function remoteProcess(code, env) {
  const { stdout } = await exec(process.execPath, ['--input-type=module', '-e', code], {
    env: { ...process.env, ...env, BILLING_TEST_LEDGER: new URL('./usageLedger.js', import.meta.url).href },
    timeout: 15000,
    windowsHide: true,
  });
  return JSON.parse(stdout.trim());
}

test('关态不读配置或账本，保留原用量文件', (t) => {
  const { env, begin, settle, remaining } = fixture(t, { TOMORROW_BILLING_ENABLED: '0' });
  const legacyRaw = '{"version":1,"actors":{}}\n';
  fs.writeFileSync(env.TOMORROW_USAGE_PATH, legacyRaw);
  const noStorageAccess = { ...env };
  Object.defineProperty(noStorageAccess, 'TOMORROW_BILLING_DB', {
    get() { throw new Error('disabled billing should not read its storage configuration'); },
  });
  for (const flag of [undefined, '0']) {
    noStorageAccess.TOMORROW_BILLING_ENABLED = flag;
    assert.equal(ledger.billingEnabled(noStorageAccess), false);
    const opened = must(begin('disabled', 'chat_runs', 1, { env: noStorageAccess }));
    assert.equal(opened.enabled, false);
    assert.equal(opened.shouldDispatch, true);
    assert.equal(must(settle('disabled', 'confirmed', 1, { env: noStorageAccess })).enabled, false);
    assert.equal(must(remaining({ env: noStorageAccess })).enabled, false);
  }
  assert.equal(fs.existsSync(env.TOMORROW_BILLING_DB), false);
  assert.equal(fs.readFileSync(env.TOMORROW_USAGE_PATH, 'utf8'), legacyRaw);
});

test('GET usage 关态 JSON 与旧行为同字节，开态只增加当前账号三维余额', async (t) => {
  const { env, begin } = fixture(t);
  localEnvironment(t, {
    ...env, TOMORROW_AUTHN_ENABLED: undefined, TOMORROW_BILLING_ENABLED: '0',
    TOMORROW_DEMO_ACTOR: 'demo-operator', P5_SESSION_SECRET: 'billing-route-fixture-only',
    SCHEDULER_ENABLED: '0',
  });
  installNextHook();
  const { issueSession } = await import('../p5/auth.js');
  const { GET } = await import('../../app/api/tomorrow/usage/route.js');
  const request = () => new Request('http://localhost/api/tomorrow/usage?actor=' + ownerB, {
    headers: { 'x-p5-session': issueSession('demo-operator') },
  });
  const cost = must(ledger.recordUsage({ actor: 'demo-operator', kind: 'chat', inputTokens: 1000, env }));
  assert.equal(cost.cost, 0.002);
  const originalBytes = fs.readFileSync(env.TOMORROW_USAGE_PATH);
  const off = await GET(request());
  assert.equal(off.status, 200);
  const oldBody = {
    object: 'usage', totalCost: 0.002, events: 1,
    byKind: {
      chat: { n: 1, inputTokens: 1000, outputTokens: 0, cost: 0.002 },
      search: { n: 0, inputTokens: 0, outputTokens: 0, cost: 0 },
      asr: { n: 0, seconds: 0, cost: 0 },
      tts: { n: 0, chars: 0, cost: 0 },
    },
    note: '只统计真实调用（mock 不计）；成本按官方峰时价估算，仅作成本归因参考',
  };
  assert.equal(await off.text(), JSON.stringify(oldBody));
  assert.equal(fs.existsSync(env.TOMORROW_BILLING_DB), false);
  process.env.TOMORROW_BILLING_ENABLED = '1';
  const now = Date.now();
  must(begin('route-owner-a', 'chat_runs', 1, { actor: 'demo-operator', now }));
  must(begin('route-owner-b', 'chat_runs', 3, { actor: ownerB, now }));
  const on = await GET(request());
  assert.equal(on.status, 200);
  const { billing, ...current } = await on.json();
  assert.deepEqual(current, oldBody);
  assert.deepEqual([billing.used, billing.reserved], [0, 1]);
  const entry = billing.dimensions.chat_runs;
  assert.deepEqual([entry.limit, entry.used, entry.reserved, entry.remaining], [4, 0, 1, 3]);
  assert.deepEqual(Object.keys(billing.dimensions).sort(), Object.keys(metrics).sort());

  // A read after rollback still uses the previous response and leaves both stores untouched.
  const billedBytes = fs.readFileSync(env.TOMORROW_BILLING_DB);
  process.env.TOMORROW_BILLING_ENABLED = '0';
  const after = await GET(request());
  assert.equal(await after.text(), JSON.stringify(oldBody));
  assert.deepEqual(fs.readFileSync(env.TOMORROW_USAGE_PATH), originalBytes);
  assert.deepEqual(fs.readFileSync(env.TOMORROW_BILLING_DB), billedBytes);
});

test('三维余额由 limit、used、reserved 派生；额度不足只拦对应维度和账号', (t) => {
  const { begin, remaining, settle } = fixture(t);
  const summary = remaining();
  assert.deepEqual(Object.keys(summary.dimensions).sort(), Object.keys(metrics).sort());
  for (const [metric, limit] of [['chat_runs', 4], ['deepseek_search_requests', 3], ['tavily_credits', 5]]) {
    dimension(summary, metric, limit, 0, 0);
  }
  must(begin('chat-blocks', 'chat_runs', 4));
  reject(begin('chat-over', 'chat_runs'), 'billing.quota_exceeded', 429);
  must(begin('ds-independent', 'deepseek_search_requests', 3));
  must(begin('tavily-independent', 'tavily_credits', 5));
  must(begin('chat-owner-b', 'chat_runs', 2, { actor: ownerB }));
  dimension(remaining(), 'chat_runs', 4, 0, 4);
  dimension(remaining(), 'deepseek_search_requests', 3, 0, 3);
  dimension(remaining(), 'tavily_credits', 5, 0, 5);
  dimension(remaining({ actor: ownerB }), 'chat_runs', 4, 0, 2);
  reject(settle('chat-over', 'confirmed', 1), 'billing.not_found', 404);
});

test('owner + requestId 幂等；逆序与冲突保持额度和另一账号状态', (t) => {
  const { begin, remaining, settle } = fixture(t);
  const id = 'same-request';
  reject(settle(id, 'confirmed', 1), 'billing.not_found', 404);
  assert.equal(must(begin(id, 'tavily_credits', 3)).shouldDispatch, true);
  assert.equal(must(begin(id, 'tavily_credits', 3, { actor: ownerB })).shouldDispatch, true);
  const replay = must(begin(id, 'tavily_credits', 3));
  assert.equal(replay.duplicate, true);
  assert.equal(replay.shouldDispatch, false);
  reject(begin(id, 'tavily_credits', 2), 'billing.conflict', 409);
  reject(begin(id, 'chat_runs', 3), 'billing.conflict', 409);
  const confirmed = must(settle(id, 'confirmed', 2));
  assert.equal(confirmed.usage.state, 'confirmed');
  assert.equal(confirmed.usage.actualUnits, 2);
  assert.equal(must(settle(id, 'confirmed', 2)).duplicate, true);
  reject(settle(id, 'confirmed', 1), 'billing.conflict', 409);
  reject(settle(id, 'not_sent'), 'billing.conflict', 409);
  assert.equal(must(begin(id, 'tavily_credits', 3)).shouldDispatch, false);
  dimension(remaining(), 'tavily_credits', 5, 2, 0);
  dimension(remaining({ actor: ownerB }), 'tavily_credits', 5, 0, 3);
  assert.equal(must(settle(id, 'not_sent', undefined, { actor: ownerB })).usage.state, 'not_sent');
  assert.equal(must(settle(id, 'not_sent', undefined, { actor: ownerB })).duplicate, true);
  reject(settle(id, 'confirmed', 1, { actor: ownerB }), 'billing.conflict', 409);
  dimension(remaining({ actor: ownerB }), 'tavily_credits', 5, 0, 0);
});

test('发送不明与超额实际用量保留原预占，确证后才结算或释放', (t) => {
  const { begin, remaining, settle } = fixture(t);
  must(begin('unknown-dispatch', 'deepseek_search_requests', 2));
  assert.equal(must(settle('unknown-dispatch', 'unknown')).usage.state, 'unknown');
  assert.equal(must(settle('unknown-dispatch', 'unknown')).duplicate, true);
  assert.equal(must(begin('unknown-dispatch', 'deepseek_search_requests', 2)).shouldDispatch, false);
  reject(begin('cannot-use-unknown-credit', 'deepseek_search_requests', 2), 'billing.quota_exceeded', 429);
  dimension(remaining(), 'deepseek_search_requests', 3, 0, 2);

  must(begin('overreported-actual', 'tavily_credits', 2));
  reject(settle('overreported-actual', 'confirmed', 3), 'billing.usage_exceeds_reservation', 409);
  const ambiguous = must(begin('overreported-actual', 'tavily_credits', 2));
  assert.equal(ambiguous.shouldDispatch, false);
  assert.equal(ambiguous.usage.state, 'unknown');
  dimension(remaining(), 'tavily_credits', 5, 0, 2);
  assert.equal(must(settle('unknown-dispatch', 'not_sent')).usage.state, 'not_sent');
  assert.equal(must(settle('overreported-actual', 'confirmed', 1)).usage.state, 'confirmed');
  dimension(remaining(), 'deepseek_search_requests', 3, 0, 0);
  dimension(remaining(), 'tavily_credits', 5, 1, 0);
});

test('处理跨上海自然日的回执，独立进程从磁盘读回原周期结算', async (t) => {
  const { env, begin, remaining, settle } = fixture(t);
  const hold = must(begin('cross-midnight', 'chat_runs', 3));
  assert.deepEqual(
    [hold.usage.periodStart, hold.usage.periodEnd],
    ['2026-11-30T16:00:00.000Z', '2026-12-01T16:00:00.000Z'],
  );
  dimension(remaining({ now: tomorrow }), 'chat_runs', 4, 0, 0);
  assert.equal(must(settle('cross-midnight', 'confirmed', 2, { now: tomorrow })).usage.periodStart, hold.usage.periodStart);
  dimension(remaining({ now: tomorrow }), 'chat_runs', 4, 0, 0);
  const stored = await remoteProcess([
    'const {billingRemaining} = await import(process.env.BILLING_TEST_LEDGER);',
    'console.log(JSON.stringify(billingRemaining({actor:process.env.BILLING_TEST_ACTOR,now:Number(process.env.BILLING_TEST_NOW)})));',
  ].join('\n'), { ...env, BILLING_TEST_ACTOR: ownerA, BILLING_TEST_NOW: String(time) });
  dimension(stored, 'chat_runs', 4, 2, 0);
});

test('两个独立 SQLite 连接同时申请一个剩余额度，只有一个可外发', async (t) => {
  const { env, begin, remaining } = fixture(t, { [metrics.chat_runs]: '1' });
  must(begin('initialize-schema', 'chat_runs', 1, { actor: ownerB }));
  const source = [
    'const {beginUsageDispatch} = await import(process.env.BILLING_TEST_LEDGER);',
    'const result=beginUsageDispatch({actor:process.env.BILLING_TEST_ACTOR,requestId:process.env.BILLING_TEST_REQUEST,dimension:"chat_runs",units:1,now:Number(process.env.BILLING_TEST_NOW)});',
    'console.log(JSON.stringify(result));',
  ].join('\n');
  const pair = await Promise.all(['race-first', 'race-second'].map((id) => remoteProcess(source, {
    ...env, BILLING_TEST_ACTOR: ownerA, BILLING_TEST_REQUEST: id, BILLING_TEST_NOW: String(time),
  })));
  assert.equal(pair.filter((result) => result.ok && result.shouldDispatch).length, 1, JSON.stringify(pair));
  reject(pair.find((result) => !result.ok), 'billing.quota_exceeded', 429);
  dimension(remaining(), 'chat_runs', 1, 0, 1);
});

test('坏配置和坏数据库显式失败，不创建额度、不覆盖原数据', (t) => {
  const { env, begin, remaining, settle } = fixture(t);
  const bad = { ...env, [metrics.chat_runs]: '2.5' };
  reject(begin('bad', 'chat_runs', 1, { env: bad }), 'billing.invalid_config', 503);
  assert.equal(fs.existsSync(env.TOMORROW_BILLING_DB), false);
  reject(begin('fractional', 'chat_runs', 1.5), 'billing.invalid_input', 400);
  reject(begin('unknown-dimension', 'made-up'), 'billing.invalid_input', 400);

  const invalidDb = Buffer.from('not a SQLite database');
  fs.writeFileSync(env.TOMORROW_BILLING_DB, invalidDb);
  reject(remaining(), 'billing.storage_error', 503);
  reject(ledger.usageSummary({ actor: ownerA, env, now: time }), 'billing.storage_error', 503);
  reject(ledger.sweepStaleUsageDispatches({ actor: ownerA, env, now: time }), 'billing.storage_error', 503);
  reject(begin('bad-database'), 'billing.storage_error', 503);
  reject(settle('bad-database', 'confirmed', 1), 'billing.storage_error', 503);
  assert.deepEqual(fs.readFileSync(env.TOMORROW_BILLING_DB), invalidDb);
});

test('超时核对限定账号和十分钟边界；空库与关态扫描均不建库', (t) => {
  const { env, begin } = fixture(t);
  const at = time + 600_000;
  const sweep = (actor, now, options = {}) => ledger.sweepStaleUsageDispatches({ actor, env, now, ...options });
  assert.equal(must(sweep(ownerA, at)).changed, 0);
  reject(sweep(undefined, at), 'billing.invalid_input', 400);
  reject(sweep(ownerA, at, { timeoutMs: -1 }), 'billing.invalid_input', 400);
  assert.equal(fs.existsSync(env.TOMORROW_BILLING_DB), false);
  for (const actor of [ownerA, ownerB]) must(begin('stale', 'chat_runs', 1, { actor }));
  assert.equal(must(sweep(ownerA, at - 1)).changed, 0);
  assert.equal(must(sweep(ownerA, at, { env: { ...env, TOMORROW_BILLING_ENABLED: '0' } })).enabled, false);
  assert.equal(must(sweep(ownerA, at)).changed, 1);
  assert.equal(must(sweep(ownerA, at)).changed, 0);
  assert.equal(must(sweep(ownerB, at)).changed, 1);
});

test('下一次实际申领自动收口上一账期的遗留预占，晚到的回执仍结回原期', (t) => {
  const { env, begin, settle } = fixture(t);
  const later = time + 600_001;
  must(begin('previous', 'chat_runs', 4));
  must(begin('current', 'chat_runs', 2, { now: later }));
  const replay = must(begin('previous', 'chat_runs', 4, { now: time }));
  assert.deepEqual([replay.shouldDispatch, replay.usage.state], [false, 'unknown']);
  must(settle('previous', 'confirmed', 3, { now: later }));
  const snapshot = (now) => must(ledger.usageSummary({ actor: ownerA, env, now })).billing;
  const firstDay = snapshot(time);
  const nextDay = snapshot(later);
  assert.deepEqual([firstDay.used, firstDay.reserved], [3, 0]);
  assert.deepEqual([nextDay.used, nextDay.reserved], [0, 2]);
});
