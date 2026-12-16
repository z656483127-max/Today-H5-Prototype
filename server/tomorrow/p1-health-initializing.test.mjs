import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerHooks, createRequire } from 'node:module';

registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === 'next/server' ? 'next/server.js' : specifier, context);
  },
});
const { GET } = await import('../../app/api/health/route.js');
const loopWatch = createRequire(import.meta.url)('./loopWatch.cjs');


test('release detail is session protected and returns only version and the three actual switches', async t => {
  const dir = sandbox(t, 'sqlite');
  const env = {
    TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: path.join(dir, 'authn.sqlite'),
    TOMORROW_BUILD_SHA: 'cdef87342b', TOMORROW_CHAT_RULE_CLARIFICATIONS: '1',
    TOMORROW_CHAT_LONG_TASK_CONTEXT: '0', TOMORROW_CHAT_NATIVE_STREAM: '1',
    LOOP_ALERT_PATH: path.join(dir, 'loop-alerts.json'),
  };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const url = 'https://tomorrow.test/api/health?detail=1';
  assert.equal((await GET(new Request(url))).status, 401);
  const { provisionAccount, loginAccount } = await import('./authn/index.js');
  const credentials = { username: 'release-fixture', password: 'synthetic-release-password' };
  assert.equal((await provisionAccount(credentials, { env })).ok, true);
  const account = await loginAccount(credentials, { env });
  assert.ok(account.ok);
  // 2026-12-11 交接 §9：先记一条 [loop-watch] 告警，detail=1 的 alerts 字段应能读到
  const alertAt = Date.parse('2026-12-11T03:00:00Z');
  await loopWatch.reportLoopAlert(
    { name: 'brief_jobs', status: 'stale', ageMin: 45, staleAfterMin: 20 },
    { env, now: alertAt },
  );
  const request = () => new Request(url, { headers: { Cookie: 'tomorrow_session=' + account.token } });
  const response = await GET(request());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/u);
  const data = await response.json();
  // 接缝④：release 载荷扩展为 7 开关 + storage + scheduling（字段级断言，密钥只报是否配置）
  assert.equal(data.version, 'cdef873');
  assert.equal(data.flags.TOMORROW_CHAT_RULE_CLARIFICATIONS, true);
  assert.equal(data.flags.TOMORROW_CHAT_LONG_TASK_CONTEXT, false);
  assert.equal(data.flags.TOMORROW_CHAT_NATIVE_STREAM, true);
  assert.equal(typeof data.flags.FEED_BATCHES, 'boolean');
  assert.equal(typeof data.flags.CARD_SCHEMA_V2, 'boolean');
  assert.equal(typeof data.flags.MANAGE_BYPASS, 'boolean');
  assert.equal(typeof data.flags.JUDGE_IMPORTANCE_V2, 'boolean');
  assert.equal(typeof data.storage.backend, 'string');
  assert.equal(typeof data.storage.feedBatchesCursorSecret, 'boolean');
  assert.equal(typeof data.scheduling.schedulerEnabled, 'boolean');
  assert.equal(typeof data.scheduling.manageRecoveryPolling, 'boolean');
  // 交接 §9：alerts = loop-alerts.json 的最近告警 + webhook 是否配置（不暴露 URL）
  assert.equal(data.alerts.count, 1);
  assert.equal(data.alerts.items.length, 1);
  assert.equal(data.alerts.items[0].name, 'brief_jobs');
  assert.equal(data.alerts.items[0].status, 'stale');
  assert.match(data.alerts.items[0].message, /分钟没跑/);
  assert.equal(data.alerts.webhookConfigured, false);
  assert.equal(data.alerts.updatedAt, new Date(alertAt).toISOString());
  // P0-6（2026-12-14，additive）：detail=1 新增 work 只读观测；旧字段断言全部保留，新字段只校验结构合法（9 个非负整数）
  assert.ok(data.work && typeof data.work === 'object' && !Array.isArray(data.work), 'work 子段存在');
  for (const key of ['events', 'eventsDue', 'routines', 'routinesDue', 'artifacts',
    'reminderDeliveries', 'reminderDeliveryFailures', 'modelErrors', 'pendingExtraction']) {
    assert.ok(Number.isInteger(data.work[key]) && data.work[key] >= 0, 'work.' + key + ' 应为非负整数');
  }
  process.env.TOMORROW_CHAT_LONG_TASK_CONTEXT = '1';
  assert.equal((await (await GET(request())).json()).flags.TOMORROW_CHAT_LONG_TASK_CONTEXT, true);
});

function sandbox(t, backend) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-health-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  process.env.STORE_BACKEND = backend;
  process.env.STORE_DATA_DIR = root;
  return root;
}

async function check(expectedCode, expectedStatus) {
  const response = await GET();
  const body = await response.json();
  assert.equal(response.status, expectedCode, body.dbError);
  assert.equal(body.status, expectedStatus);
  assert.equal(body.backend, process.env.STORE_BACKEND);
  assert.equal(body.readOnly, true);
  if (expectedCode === 503) {
    assert.equal(body.db, 'error');
    assert.ok(body.dbError);
  } else {
    assert.equal(body.db, expectedStatus);
    assert.equal(body.dbError, null);
  }
  return body;
}

for (const [backend, filename] of [['json', 'app.db.json'], ['sqlite', 'app.sqlite']]) {
  test(backend + ' fresh directories stay untouched until a store operation initializes the database', async t => {
    const root = sandbox(t, backend);
    const dir = path.join(root, 'new', 'store');
    process.env.STORE_DATA_DIR = dir;
    await check(200, 'initializing');
    assert.deepEqual(fs.readdirSync(root), []);
    fs.mkdirSync(dir, { recursive: true });
    assert.equal((await check(200, 'initializing')).probe, null);
    assert.deepEqual(fs.readdirSync(dir), []);

    // Legacy and authentication stores can exist before the main database.
    fs.writeFileSync(path.join(dir, 'store.json'), '{}');
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const authDb = new DatabaseSync(path.join(dir, 'authn.sqlite'));
    authDb.exec('CREATE TABLE sessions(id TEXT)');
    authDb.close();
    await check(200, 'initializing');
    assert.deepEqual(fs.readdirSync(dir).sort(), ['authn.sqlite', 'store.json']);

    if (backend === 'json') {
      const { jsonStore } = await import('../store/json.js');
      jsonStore.briefs.list();
      const before = fs.readFileSync(path.join(dir, filename));
      assert.equal((await check(200, 'ok')).probe, null);
      assert.deepEqual(fs.readFileSync(path.join(dir, filename)), before);
    } else {
      const { ensureSqlite } = await import('../store/sqlite.js');
      const db = ensureSqlite();
      try {
        const tables = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table'").get().c;
        assert.ok(tables > 0);
        assert.deepEqual((await check(200, 'ok')).probe, { select1: true, tables });
      } finally {
        db.close();
        delete globalThis.__todaySqlite;
      }
    }
  });

  test(backend + ' invalid paths and corrupt data stay degraded', async t => {
    const root = sandbox(t, backend);
    const file = path.join(root, filename);
    fs.writeFileSync(file, 'broken database');
    await check(503, 'degraded');
    assert.equal(fs.readFileSync(file, 'utf8'), 'broken database');
    process.env.STORE_DATA_DIR = path.join(file, 'child');
    await check(503, 'degraded');

    process.env.STORE_DATA_DIR = root;
    fs.unlinkSync(file);
    fs.mkdirSync(file);
    await check(503, 'degraded');
  });
}

test('JSON probe rejects unusable store shapes and accepts the original seeded format', async t => {
  const root = sandbox(t, 'json');
  const file = path.join(root, 'app.db.json');
  const { jsonStore } = await import('../store/json.js?p1-health-shape');
  const original = {
    batches: [], widgets: [], briefs: [], brief_preferences: [], feedbacks: [],
    feature_flags: [], ws_tickets: [], events: [], seeded: true, seq: 0,
  };
  for (const value of [null, [], 'broken', {}, { ...original, briefs: {} }]) {
    const raw = JSON.stringify(value);
    fs.writeFileSync(file, raw);
    assert.throws(() => jsonStore.briefs.list());
    await check(503, 'degraded');
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  }
  fs.writeFileSync(file, JSON.stringify(original));
  assert.deepEqual(jsonStore.briefs.list(), []);
  await check(200, 'ok');
});

test('a missing main SQLite file with a remaining journal is degraded', async t => {
  const root = sandbox(t, 'sqlite');
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const filename = 'app.sqlite' + suffix;
    fs.writeFileSync(path.join(root, filename), '');
    await check(503, 'degraded');
    assert.deepEqual(fs.readdirSync(root), [filename]);
    fs.unlinkSync(path.join(root, filename));
  }
});

test('a writer creating the main database during the probe does not look like an orphaned WAL', async t => {
  const root = sandbox(t, 'sqlite');
  const filename = path.join(root, 'app.sqlite');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const lstat = fs.lstatSync;
  let writer;
  t.mock.method(fs, 'lstatSync', (file, options) => {
    if (!writer && file === filename + '-wal') {
      writer = new DatabaseSync(filename);
      writer.exec('PRAGMA journal_mode=WAL; CREATE TABLE batches(id TEXT)');
    }
    return lstat(file, options);
  });
  try {
    await check(200, 'initializing');
    assert.deepEqual((await check(200, 'ok')).probe, { select1: true, tables: 1 });
  } finally {
    writer?.close();
  }
});

test('a readable SQLite database with no tables is still awaiting schema initialization', async t => {
  const root = sandbox(t, 'sqlite');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  new DatabaseSync(path.join(root, 'app.sqlite')).close();
  assert.deepEqual((await check(200, 'initializing')).probe, { select1: true, tables: 0 });
});

test('access failure on the directory for a new store returns 503', async t => {
  const root = sandbox(t, 'sqlite');
  t.mock.method(fs, 'accessSync', (dir, mode) => {
    assert.equal(dir, root);
    assert.ok(mode & fs.constants.W_OK);
    throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
  });
  const body = await check(503, 'degraded');
  assert.equal(body.dbError, 'permission denied');
  assert.deepEqual(fs.readdirSync(root), []);
});

test('model readiness fails closed without breaking liveness, alerts bounded and redacted', async t=>{
  const root = sandbox(t,'sqlite');
  const monitor = createRequire(import.meta.url)('./providerHealth.cjs');
  const env={STORE_DATA_DIR:root};
  const probe=()=>GET(new Request('http://localhost/api/health?ready=model'));
  assert.equal((await probe()).status,503);
  for(const reason of ['auth','forbidden','timeout','balance','balance','balance','balance']) {
    monitor.observe(reason,env);
    assert.equal((await probe()).status,503);
    assert.equal((await GET()).status,200);
  }
  assert.equal(loopWatch.loopAlertSnapshot({env}).count,4);
  monitor.observe('ok',env);
  assert.equal((await probe()).status,200);
});
