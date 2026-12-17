// sqlite-coldstart-concurrency.test.mjs —— task-98：多进程 SQLite 冷启动争锁回归（真实子进程 + 真实 temp SQLite）。
//
// 复现的真实缺陷（修复前旧 server/store/sqlite.js 在本文件同一断言下可稳定重现）：
//   · 6 个真实子进程在全新 STORE_DATA_DIR 上同时首次 createCalendarItem（无预热、统一 GO）：
//     connect() 先 `PRAGMA journal_mode = WAL` 后 `PRAGMA busy_timeout = 3000`，WAL 切换争锁直接抛
//     `database is locked`（errcode=5），被 kernel/ledger 归类为 STORAGE_BUSY 503；
//     并发 migrate() 在事务外读取 applied 后各自重复执行同一迁移 → `duplicate column name` /
//     `UNIQUE constraint failed: schema_migrations.version` → STORAGE_ERROR 503；
//     直接调用 ensureSqlite() 时可见裸 `database is locked`（SQLITE_BUSY, errcode=5）。
//   · 修复（server/store/sqlite.js）：busy_timeout 提到 WAL 之前 + WAL/事务入口有界 busy 重试；
//     migrate() 改为 BEGIN IMMEDIATE 并在事务内 re-check applied；ensure 的列补齐/seed 检查与写入
//     放进同一个 BEGIN IMMEDIATE 事务（事务内 re-check）；backfill/ingest 幂等步骤加有界 busy 重试。
//
// 本文件只做真实多进程验证，不 mock SQLite、不注入 fake 锁：
//   · 每个场景/轮次独立 mkdtemp temp 目录，STORE_DATA_DIR 指向该目录；不触仓库 data/、生产库、网络；
//   · child 脚本写入测试 temp（不进仓库、不进运行时 layer 图）；用绝对 file URL 引用真实生产模块；
//   · 6 个真实 child 先各自 READY 并存活，父进程原子写统一 GO（含共同起始时间戳）同时放行；
//     每个 child 首次进入真实 createCalendarItem / ensureSqlite，即冷启动（migrate 001–061 + seed +
//     backfill + ingest 都在并发窗口内首次发生）；
//   · 断言不放宽：同 key 只允许成功/replay 或固定 5 键的 OPERATION_PENDING(409,retryable:true)；
//     任何 STORAGE_BUSY/STORAGE_ERROR/OPERATION_UNKNOWN/原始锁错一律让测试失败并输出分布；
//     pending 逐个用全新子进程同 key 重试必须收敛为 replay 同一 entityId/version=1 且不新写；
//     最终 DB 用父进程全新 SQLite 连接核对 event=1、effect=1、ledger=1 succeeded、version=1；
//     不同 key 并发各写一条；直接 ensure 并发全部成功且 WAL/迁移/seed 幂等。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'sqlite-coldstart-'));
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

const KERNEL_URL = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'execution', 'calendarKernel.js')).href;
const SQLITE_URL = pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href;
const MIGRATIONS_DIR = path.join(ROOT, 'server', 'data', 'migrations');
const MIGRATION_FILES = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();

// 与 calendarKernel-process-crash.test.mjs / calendarKernel.test.mjs 同一基准：
// 固定可信执行时钟 now = 2026-12-17 12:00:00 Asia/Shanghai；日程 start 在 now 之后且为 2026-12-20 09:00 +08:00。
const NOW = '2026-12-17T04:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const START = '2026-12-20T09:00:00+08:00';
const START_ISO = '2026-12-20T01:00:00.000Z';
const FAILURE_KEYS = ['code', 'message', 'ok', 'retryable', 'status'];

const ACTOR = 'coldstart-actor';
const OP_ID = 'op-coldstart-same-key';
const KEY = 'key-coldstart-same-key';
const TITLE = '冷启动同 key 并发';

const SAME_KEY_N = 6;
const SAME_KEY_ROUNDS = 5;
const DIFF_KEY_N = 6;
const DIFF_KEY_ROUNDS = 3;
const ENSURE_N = 6;
const ENSURE_ROUNDS = 4;

// fixture 期望值：seed 只发生一次（并发首次 ensure 也不得重复 seed / 覆盖 memories.updated_at）。
const readFixture = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'fixtures', name), 'utf8'));
const SEED = (() => {
  const tasks = readFixture('tasks.json').data || [];
  const diaries = readFixture('diaries.json').data || [];
  const memories = readFixture('memories-overview.json').data?.items || [];
  const batches = readFixture('batches.json').batches || [];
  const briefsDoc = readFixture('briefs.json');
  return {
    tasks: tasks.length,
    diaries: diaries.length,
    memories: memories.length,
    batches: batches.length,
    widgets: batches.reduce((n, b) => n + (b.widgets || []).length, 0),
    briefs: (briefsDoc.data?.items || briefsDoc.data?.briefs || []).length,
    events: tasks.length + diaries.length + memories.length,
  };
})();

// ===========================================================================
// 子进程脚本（只写入测试 temp；绝对 file URL 引用真实生产模块）
// ===========================================================================
const CHILD_SCRIPT = path.join(TMP, 'coldstart-child.mjs');
const childSource = [
  "import fs from 'node:fs';",
  "const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
  'function publish(target, value) {',
  '  fs.writeFileSync(target + ".tmp", JSON.stringify(value));',
  '  fs.renameSync(target + ".tmp", target);',
  '}',
  'function sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }',
  'function waitForGo() {',
  '  const deadline = Date.now() + 60000;',
  '  while (!fs.existsSync(spec.goFile)) {',
  '    if (Date.now() > deadline) throw new Error("GO_TIMEOUT");',
  '    sleep(5);',
  '  }',
  '  let at = 0;',
  '  try { at = Number(JSON.parse(fs.readFileSync(spec.goFile, "utf8")).at) || 0; } catch {}',
  '  while (Date.now() < at) sleep(1);',
  '}',
  'let mod;',
  'try {',
  '  mod = await import(spec.mode === "ensure" ? spec.sqliteUrl : spec.kernelUrl);',
  '} catch (error) {',
  '  if (!spec.noBarrier) publish(spec.readyFile, { pid: process.pid, index: spec.index, importError: String((error && error.stack) || error) });',
  '  else publish(spec.resultFile, { pid: process.pid, index: spec.index, importError: String((error && error.stack) || error) });',
  '  process.exit(0);',
  '}',
  'if (!spec.noBarrier) {',
  '  publish(spec.readyFile, { pid: process.pid, index: spec.index, readyAt: Date.now() });',
  '  waitForGo();',
  '}',
  'const startedAt = Date.now();',
  'let payload;',
  'try {',
  '  if (spec.mode === "ensure") {',
  '    // 真实冷启动：首次 ensureSqlite() → connect(WAL/busy_timeout) + migrate(001–061) + 列补齐 + seed + backfill + ingest',
  '    const db = mod.ensureSqlite();',
  '    payload = {',
  '      pid: process.pid, index: spec.index, startedAt, finishedAt: Date.now(), ok: true,',
  '      journalMode: db.prepare("PRAGMA journal_mode").get().journal_mode,',
  '      migrations: Number(db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c),',
  '      integrity: Object.values(db.prepare("PRAGMA integrity_check").get())[0],',
  '    };',
  '  } else {',
  '    // 真实首次 createCalendarItem：beginOperation→ensureSqlite→insert+effect→回读→completeOperation 全在冷启动窗口内',
  '    const result = mod.createCalendarItem({',
  '      actor: spec.actor, operationId: spec.operationId, idempotencyKey: spec.idempotencyKey,',
  '      input: spec.input, now: spec.nowIso,',
  '    }, { clock: () => spec.nowMs });',
  '    payload = { pid: process.pid, index: spec.index, startedAt, finishedAt: Date.now(), result };',
  '  }',
  '} catch (error) {',
  '  payload = {',
  '    pid: process.pid, index: spec.index, startedAt, finishedAt: Date.now(),',
  '    thrown: {',
  '      name: error && error.name, message: String((error && error.message) || error),',
  '      code: error && error.code, errcode: error && error.errcode, errno: error && error.errno,',
  '      stack: String((error && error.stack) || error),',
  '    },',
  '  };',
  '}',
  'publish(spec.resultFile, payload);',
  'process.exit(0);',
];
fs.writeFileSync(CHILD_SCRIPT, childSource.join('\n'), 'utf8');

// ===========================================================================
// 父进程侧：净化环境 spawn / barrier / 诊断
// ===========================================================================
const activeChildren = new Set();

function childEnv(storeDir, dir) {
  // 与 scripts/p5-integrity.cjs#environment 同口径：剥离宿主 TOMORROW_*/STORE_* 等业务开关，只保留系统必需变量，
  // 再显式指定本次 temp 的 STORE_DATA_DIR（每个 child 独立进程、共享同一 temp 库）。
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(PATH|SystemRoot|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMFILES.*|NUMBER_OF_PROCESSORS|PROCESSOR_.*|OS|PATHEXT|CI)$/i.test(key)) env[key] = value;
  }
  return {
    ...env,
    STORE_BACKEND: 'sqlite',
    STORE_DATA_DIR: storeDir,
    LEGACY_STORE_DIR: path.join(dir, 'legacy-store'),
    // 与 calendarKernel-process-crash.test.mjs 场景 7 同口径：账号模式（owner_id = actor，非 demo 的 NULL 分区）。
    TOMORROW_AUTHN_ENABLED: '1',
    TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
    SCHEDULER_ENABLED: '0',
    TOMORROW_STATE_PATH: path.join(dir, 'tomorrow-state.json'),
    TOMORROW_MEMORY_PATH: path.join(dir, 'memory.json'),
  };
}

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function spawnChild(specPath, storeDir, dir, label) {
  const state = { label, stdout: '', stderr: '', spawnError: null };
  state.child = spawn(process.execPath, ['--no-warnings', CHILD_SCRIPT, specPath], {
    cwd: ROOT,
    env: childEnv(storeDir, dir),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  state.child.stdout.setEncoding('utf8');
  state.child.stderr.setEncoding('utf8');
  state.child.stdout.on('data', (chunk) => { state.stdout += chunk; });
  state.child.stderr.on('data', (chunk) => { state.stderr += chunk; });
  state.child.on('error', (error) => { state.spawnError = error; });
  state.child.once('exit', () => { activeChildren.delete(state); });
  activeChildren.add(state);
  return state;
}

function terminateStray(state) {
  if (!state || !state.child) return;
  if (state.child.exitCode === null && state.child.signalCode === null) {
    try { state.child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

function childDiagnostics(state) {
  if (!state) return 'state=missing';
  return `pid=${state.child && state.child.pid} exitCode=${state.child && state.child.exitCode} signal=${state.child && state.child.signalCode} stdout=${JSON.stringify(state.stdout.slice(-1500))} stderr=${JSON.stringify(state.stderr.slice(-3000))}`;
}

function waitForReady(states, readyFiles, label, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let poll = null;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearInterval(poll);
      clearTimeout(timer);
      for (const state of states) {
        state.child.removeListener('exit', onExit);
        state.child.removeListener('error', onError);
      }
      fn(value);
    };
    const onExit = (code, signal) => {
      const dead = states.find((state) => state.child.exitCode !== null || state.child.signalCode !== null) || states[0];
      finish(reject, new Error(`${label}: 子进程在 READY 之前退出（code=${code}, signal=${signal}）；${childDiagnostics(dead)}`));
    };
    const onError = (error) => finish(reject, new Error(`${label}: 子进程启动失败：${error.message}`));
    poll = setInterval(() => {
      if (settled) return;
      if (!readyFiles.every((file) => fs.existsSync(file))) return;
      try {
        const payloads = readyFiles.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
        finish(resolve, payloads);
      } catch { /* 文件可能仍是半截，下一轮再读 */ }
    }, 5);
    timer = setTimeout(() => finish(reject, new Error(`${label}: 等待 READY 超时 ${timeoutMs}ms；${states.map(childDiagnostics).join(' || ')}`)), timeoutMs);
    for (const state of states) {
      state.child.once('exit', onExit);
      state.child.once('error', onError);
      if (state.spawnError) { onError(state.spawnError); return; }
      if (state.child.exitCode !== null || state.child.signalCode !== null) { onExit(state.child.exitCode, state.child.signalCode); return; }
    }
  });
}

function waitForExit(state, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    const { child } = state;
    if (state.spawnError) { reject(new Error(`${label}: 子进程启动失败：${state.spawnError.message}`)); return; }
    if (child.exitCode !== null || child.signalCode !== null) { resolve({ code: child.exitCode, signal: child.signalCode }); return; }
    let settled = false;
    const cleanup = () => { clearTimeout(timer); child.removeListener('exit', onExit); child.removeListener('error', onError); };
    const onExit = (code, signal) => { if (settled) return; settled = true; cleanup(); resolve({ code, signal }); };
    const onError = (error) => { if (settled) return; settled = true; cleanup(); reject(new Error(`${label}: 子进程错误：${error.message}；${childDiagnostics(state)}`)); };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      reject(new Error(`${label}: 等待子进程退出超时（${timeoutMs}ms），已尝试 SIGKILL；${childDiagnostics(state)}`));
    }, timeoutMs);
    child.once('exit', onExit);
    child.once('error', onError);
  });
}

// 原子写 GO（先 tmp 再 rename）：带共同起始时间戳，全部 child 看到 GO 后同一时刻放行，尽量放大首次写竞争窗口。
function releaseGo(goFile) {
  fs.writeFileSync(goFile + '.tmp', JSON.stringify({ at: Date.now() + 80 }));
  fs.renameSync(goFile + '.tmp', goFile);
}

function describePayload(payload) {
  if (!payload || typeof payload !== 'object') return String(payload);
  if (payload.importError) return `IMPORT_ERROR:${String(payload.importError).slice(0, 300)}`;
  if (payload.thrown) return `THROWN:${payload.thrown.message}`;
  if (payload.result) {
    const r = payload.result;
    if (r.ok === true) return `ok(replay=${r.replay},entity=${r.receipt && r.receipt.entityId},version=${r.receipt && r.receipt.version})`;
    return `${String(r.code)}/${String(r.status)}/retryable=${String(r.retryable)}:${String(r.message || '').slice(0, 200)}`;
  }
  if (payload.ok === true) return `ok(journal=${payload.journalMode},migrations=${payload.migrations})`;
  if (payload.err) return `ERR name=${payload.err.name}/code=${payload.err.code}/errcode=${payload.err.errcode}/errno=${payload.err.errno}:${String(payload.err.message || '').slice(0, 300)}`;
  return JSON.stringify(payload).slice(0, 300);
}

function summarize(payloads) {
  return payloads.map((payload, i) => `#${i + 1}:${describePayload(payload)}`).join(', ');
}

// 一组 N 个真实 child：同时 spawn → 等全部 READY 且存活 → 原子写 GO 同时放行 → 等全部退出并读完整结果。
async function runBarrierRound({ dir, storeDir, label, count, specOf }) {
  const goFile = path.join(dir, 'go.flag');
  const items = [];
  const states = [];
  try {
    for (let i = 0; i < count; i += 1) {
      const specPath = path.join(dir, `${label}-spec-${i}.json`);
      const readyFile = path.join(dir, `${label}-ready-${i}.json`);
      const resultFile = path.join(dir, `${label}-result-${i}.json`);
      const spec = { index: i, goFile, readyFile, resultFile, ...specOf(i) };
      fs.writeFileSync(specPath, JSON.stringify(spec));
      items.push({ index: i, spec, specPath, readyFile, resultFile });
    }
    // 同时启动全部 child（不逐个等 READY）；每个 child 导入真实模块后立刻 READY 并等统一 GO。
    for (const item of items) {
      item.state = spawnChild(item.specPath, storeDir, dir, `${label}#${item.index + 1}`);
      states.push(item.state);
    }
    const readyPayloads = await waitForReady(states, items.map((item) => item.readyFile), label);
    for (let i = 0; i < count; i += 1) {
      assert.ok(!readyPayloads[i].importError, `${label}: child#${i + 1} 模块导入失败：${readyPayloads[i].importError}`);
      assert.equal(readyPayloads[i].pid, states[i].child.pid, `${label}: child#${i + 1} READY 必须由对应子进程写出`);
      assert.equal(states[i].child.exitCode, null, `${label}: child#${i + 1} READY 后必须仍存活等待统一 GO`);
      assert.equal(states[i].child.signalCode, null, `${label}: child#${i + 1} READY 后不得被信号终止`);
    }
    assert.equal(fs.existsSync(goFile), false, `${label}: 放行前 GO 文件不得存在`);
    releaseGo(goFile);
    const exits = await Promise.all(states.map((state, i) => waitForExit(state, 60000, `${label}#${i + 1} exit`)));
    const payloads = [];
    for (let i = 0; i < count; i += 1) {
      assert.equal(exits[i].signal, null, `${label}: child#${i + 1} 应正常退出而非被 kill，实际 signal=${exits[i].signal}；${childDiagnostics(states[i])}`);
      assert.equal(exits[i].code, 0, `${label}: child#${i + 1} 退出码应为 0，实际 code=${exits[i].code}；${childDiagnostics(states[i])}`);
      assert.ok(fs.existsSync(items[i].resultFile), `${label}: child#${i + 1} 未写结果文件；${childDiagnostics(states[i])}`);
      const payload = JSON.parse(fs.readFileSync(items[i].resultFile, 'utf8'));
      assert.equal(payload.pid, states[i].child.pid, `${label}: 结果文件必须由对应 child#${i + 1} 写出`);
      assert.ok(!payload.thrown, `${label}: child#${i + 1} 抛出未捕获异常：${JSON.stringify(payload.thrown)}`);
      assert.ok(!payload.importError, `${label}: child#${i + 1} 模块导入失败：${payload.importError}`);
      payloads.push(payload);
    }
    return { payloads, states, items };
  } catch (error) {
    for (const state of states) terminateStray(state);
    throw error;
  }
}

// 单次独立子进程（用于 pending 重试 / 再次 ensure / 最终 replay 核对）；noBarrier 跳过 READY/GO。
async function runOneShot({ dir, storeDir, label, spec }) {
  const specPath = path.join(dir, `${label}-spec.json`);
  const resultFile = path.join(dir, `${label}-result.json`);
  fs.writeFileSync(specPath, JSON.stringify({ index: 0, noBarrier: true, resultFile, ...spec }));
  const state = spawnChild(specPath, storeDir, dir, label);
  try {
    const exit = await waitForExit(state, 45000, label);
    assert.equal(exit.signal, null, `${label}: 应正常退出，实际 signal=${exit.signal}；${childDiagnostics(state)}`);
    assert.equal(exit.code, 0, `${label}: 退出码应为 0，实际 code=${exit.code}；${childDiagnostics(state)}`);
    assert.ok(fs.existsSync(resultFile), `${label}: 未写结果文件；${childDiagnostics(state)}`);
    const payload = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.equal(payload.pid, state.child.pid, `${label}: 结果文件必须由对应子进程写出`);
    assert.ok(!payload.thrown, `${label}: 子进程抛出未捕获异常：${JSON.stringify(payload.thrown)}`);
    assert.ok(!payload.importError, `${label}: 模块导入失败：${payload.importError}`);
    return payload;
  } finally {
    terminateStray(state);
  }
}

// ===========================================================================
// 父进程侧：全新 SQLite 连接核对 DB（真实落库事实）
// ===========================================================================
function withDb(storeDir, label, fn) {
  const dbPath = path.join(storeDir, 'app.sqlite');
  assert.ok(fs.existsSync(dbPath), `${label}: temp SQLite 不存在：${dbPath}`);
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return fn(db);
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

const list = (db, sql) => db.prepare(sql).all().map((row) => ({ ...row }));
const countRows = (db, table) => Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);
const columnNames = (db, table) => db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all().map((row) => row.name);

function assertIntegrityOk(db, label) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  const value = rows.length === 1 ? Object.values(rows[0])[0] : undefined;
  assert.equal(value, 'ok', `${label}: PRAGMA integrity_check 必须返回 ok，实际 ${JSON.stringify(rows)}`);
}

function assertSeedOnceInvariants(db, label) {
  const counts = {
    tasks: countRows(db, 'tasks'),
    diaries: countRows(db, 'diaries'),
    memories: countRows(db, 'memories'),
    batches: countRows(db, 'batches'),
    widgets: countRows(db, 'widgets'),
    briefs: countRows(db, 'briefs'),
    events: countRows(db, 'events'),
  };
  assert.deepEqual(counts, SEED, `${label}: 并发冷启动后 seed 行数必须等于单次 fixture seed（不得重复/缺失），实际 ${JSON.stringify(counts)}，期望 ${JSON.stringify(SEED)}`);
  // 无重复主键（INSERT OR REPLACE 若并发重复 seed 也不得留下重复行；这里同时验证唯一性）。
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM tasks').get().c), SEED.tasks, `${label}: tasks 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM widgets').get().c), SEED.widgets, `${label}: widgets 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM batches').get().c), SEED.batches, `${label}: batches 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM briefs').get().c), SEED.briefs, `${label}: briefs 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM events').get().c), SEED.events, `${label}: events 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT date) AS c FROM diaries').get().c), SEED.diaries, `${label}: diaries 日期主键必须唯一`);
  // backfill/ingest 的确定性结果：widgets.source 按 fixture 批次集合回填；events fixture 按固定 id 各落一次。
  const batchIds = new Set((readFixture('batches.json').batches || []).map((b) => b.id));
  for (const w of list(db, 'SELECT id, batch_id, source FROM widgets')) {
    assert.equal(w.source, batchIds.has(w.batch_id) ? 'history' : 'generated', `${label}: widget ${w.id} source 回填值不符（期望按 fixture 批次集合决定）`);
  }
  const eventSources = Object.fromEntries(list(db, 'SELECT source, COUNT(*) AS c FROM events GROUP BY source').map((row) => [row.source, Number(row.c)]));
  assert.deepEqual(eventSources, { task: SEED.tasks, diary: SEED.diaries, memory: SEED.memories }, `${label}: events fixture 应按确定性 id 各 ingest 一次（不重复/不缺失），实际 ${JSON.stringify(eventSources)}`);
  // 迁移只应用一次（版本唯一、数量=真实迁移文件数）。
  const migrationVersions = list(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version);
  assert.equal(migrationVersions.length, MIGRATION_FILES.length, `${label}: schema_migrations 行数应等于迁移文件数 ${MIGRATION_FILES.length}，实际 ${migrationVersions.length}`);
  assert.deepEqual(migrationVersions, MIGRATION_FILES, `${label}: schema_migrations 必须恰好是全部真实迁移且各一次`);
}

function assertTaskColumns(db, label) {
  const taskCols = new Set(columnNames(db, 'tasks'));
  for (const col of ['version', 'updated_at', 'source_kind', 'due_precision']) {
    assert.ok(taskCols.has(col), `${label}: tasks 缺少 ensure 补齐列 ${col}（实际 ${JSON.stringify([...taskCols])}）`);
  }
  assert.ok(columnNames(db, 'receipts').includes('source_kind'), `${label}: receipts 缺少 ensure 补齐列 source_kind`);
  // seed 行 version 走列默认值 1；并发首次 ensure 不得让 version 缺失/被写成其他值。
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE version IS NULL OR version <> 1').get().c), 0, `${label}: seed tasks.version 应全为 1`);
}

// 同 key 最终事实（event=1、effect=1、ledger=1 succeeded、version=1）；返回快照供重试前后逐字段对比。
function assertSameKeyFinalDb(storeDir, label, entityId) {
  return withDb(storeDir, label, (db) => {
    assertIntegrityOk(db, label);
    assertSeedOnceInvariants(db, label);
    assertTaskColumns(db, label);
    const versions = list(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version);
    for (const required of ['058_operation_ledger.sql', '059_schedule_event_version.sql', '060_operation_effects.sql', '061_schedule_event_timezone.sql']) {
      assert.ok(versions.includes(required), `${label}: 缺少真实迁移 ${required}`);
    }

    const events = list(db, 'SELECT * FROM tomorrow_schedule_events ORDER BY id');
    assert.equal(events.length, 1, `${label}: 并发冷启动同 key 最终必须恰好 1 条 event，实际 ${events.length}`);
    assert.equal(countRows(db, 'tomorrow_schedule_events'), 1, `${label}: 全局不得有第二 event`);
    const ev = events[0];
    assert.equal(ev.id, entityId, `${label}: DB event.id 必须等于所有成功回执的 entityId`);
    assert.equal(ev.version, 1, `${label}: event.version 必须为 1`);
    assert.equal(ev.title, TITLE, `${label}: event.title`);
    assert.equal(ev.start_at, START_ISO, `${label}: event.start_at`);
    assert.equal(ev.end_at, null, `${label}: event.end_at`);
    assert.equal(ev.all_day, 0, `${label}: event.all_day`);
    assert.equal(ev.owner_id, ACTOR, `${label}: event.owner_id`);
    assert.equal(ev.time_zone, 'Asia/Shanghai', `${label}: event.time_zone`);
    assert.equal(ev.operation_id, OP_ID, `${label}: event provenance.operation_id`);
    assert.equal(ev.operation_action, 'create', `${label}: event provenance.operation_action`);
    assert.equal(ev.created_at, NOW, `${label}: event.created_at`);
    assert.equal(ev.updated_at, NOW, `${label}: event.updated_at`);
    assert.equal(ev.deleted_at, null, `${label}: event.deleted_at`);

    const effects = list(db, 'SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id');
    assert.deepEqual(effects, [{ operation_id: OP_ID, entity_id: entityId, action: 'create', resulting_version: 1, created_at: NOW }], `${label}: 必须恰好 1 条 effect（opId/create/v1）`);
    assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1, `${label}: 全局不得有第二 effect`);

    const ledger = list(db, 'SELECT * FROM tomorrow_operation_ledger ORDER BY id');
    assert.equal(ledger.length, 1, `${label}: ledger 必须恰好 1 行，实际 ${ledger.length}`);
    const l = ledger[0];
    assert.equal(l.id, OP_ID, `${label}: ledger.id`);
    assert.equal(l.owner_id, ACTOR, `${label}: ledger.owner_id`);
    assert.equal(l.idempotency_key, KEY, `${label}: ledger.idempotency_key`);
    assert.equal(l.kind, 'calendar.create', `${label}: ledger.kind`);
    assert.equal(l.status, 'succeeded', `${label}: 并发若干进程收尾后 ledger 必须 succeeded`);
    assert.equal(l.error_code, null, `${label}: ledger.error_code`);
    assert.equal(l.error_message, null, `${label}: ledger.error_message`);
    assert.equal(l.attempts, 1, `${label}: 同 key 并发/重放不得增加 attempts`);
    assert.equal(l.created_at, NOW, `${label}: ledger.created_at`);
    assert.equal(l.updated_at, NOW, `${label}: 固定 NOW 下 succeeded 的 updated_at 应为 NOW`);
    const stored = JSON.parse(l.result_json);
    assert.equal(stored.ok, true, `${label}: ledger.result.ok`);
    assert.equal(stored.status, 'succeeded', `${label}: ledger.result.status`);
    assert.equal(stored.receipt.operationId, OP_ID, `${label}: stored receipt.operationId`);
    assert.equal(stored.receipt.entityId, entityId, `${label}: stored receipt.entityId`);
    assert.equal(stored.receipt.version, 1, `${label}: stored receipt.version`);
    assert.equal(stored.event.id, entityId, `${label}: stored event.id`);
    assert.equal(stored.event.version, 1, `${label}: stored event.version`);

    assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 不应产生 verification`);
    return { events, effects, ledger };
  });
}

// 同 key 成功回执 / 失败回执的固定形状断言（不放宽）。
function assertSuccessResult(result, label) {
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), `${label}: 成功回执必须是对象`);
  assert.equal(result.ok, true, `${label}: 成功回执 ok 必须为 true：${JSON.stringify(result)}`);
  assert.equal(result.status, 'succeeded', `${label}: 成功回执 status 必须为 succeeded：${JSON.stringify(result)}`);
  assert.equal(typeof result.replay, 'boolean', `${label}: replay 必须为布尔`);
  assert.ok(result.receipt && typeof result.receipt === 'object', `${label}: 缺少 receipt`);
  assert.ok(result.event && typeof result.event === 'object', `${label}: 缺少 event`);
  assert.equal(result.receipt.operationId, OP_ID, `${label}: receipt.operationId`);
  assert.equal(result.receipt.action, 'create', `${label}: receipt.action`);
  assert.equal(result.receipt.version, 1, `${label}: receipt.version 必须为 1`);
  assert.equal(result.receipt.state, 'succeeded', `${label}: receipt.state`);
  assert.equal(result.receipt.at, NOW, `${label}: receipt.at 必须为固定 NOW`);
  assert.equal(result.receipt.title, TITLE, `${label}: receipt.title`);
  assert.equal(result.event.version, 1, `${label}: event.version 必须为 1`);
  assert.equal(result.event.title, TITLE, `${label}: event.title`);
  assert.equal(result.event.start, START_ISO, `${label}: event.start`);
  assert.equal(result.event.id, result.receipt.entityId, `${label}: event.id 必须等于 receipt.entityId`);
  assert.equal(typeof result.receipt.entityId, 'string', `${label}: receipt.entityId 必须为字符串`);
  assert.ok(result.receipt.entityId.length > 0, `${label}: receipt.entityId 必须非空`);
}

function assertPendingResult(result, label) {
  assert.ok(result && typeof result === 'object' && !Array.isArray(result), `${label}: 失败回执必须是对象`);
  assert.equal(result.ok, false, `${label}: 失败回执 ok 必须为 false：${JSON.stringify(result)}`);
  assert.equal(result.code, 'OPERATION_PENDING', `${label}: 同 key 并发只允许可重试的 OPERATION_PENDING，实际 ${JSON.stringify(result)}`);
  assert.equal(result.status, 409, `${label}: pending status 必须为 409`);
  assert.equal(result.retryable, true, `${label}: pending retryable 必须为 true`);
  assert.equal(typeof result.message, 'string', `${label}: pending message 必须为字符串`);
  assert.ok(result.message.length > 0, `${label}: pending message 必须非空`);
  assert.deepEqual(Object.keys(result).sort(), FAILURE_KEYS, `${label}: pending 失败返回必须固定 5 键`);
}

function prepareRound(name) {
  const dir = fs.mkdtempSync(path.join(TMP, name + '-'));
  const storeDir = path.join(dir, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  return { dir, storeDir };
}

function cleanupRound(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* 兜底：test.after 再清 TMP 根 */ }
}

// ===========================================================================
// 测试 1：冷启动同 key 并发（主回归）
// ===========================================================================
test('冷启动并发·同 key：6 个真实子进程无预热同时首次 createCalendarItem（统一 GO，重复 5 轮）→ 无 database is locked/STORAGE_BUSY/UNKNOWN，最终 event=1 effect=1 ledger=1 version=1', { timeout: 180000 }, async (t) => {
  for (let round = 1; round <= SAME_KEY_ROUNDS; round += 1) {
    const { dir, storeDir } = prepareRound(`same-r${round}`);
    const label = `同key冷启动#${round}`;
    try {
      const { payloads } = await runBarrierRound({
        dir, storeDir, label: `same-r${round}`, count: SAME_KEY_N,
        specOf: () => ({ mode: 'create', kernelUrl: KERNEL_URL, actor: ACTOR, operationId: OP_ID, idempotencyKey: KEY, input: { title: TITLE, start: START }, nowIso: NOW, nowMs: NOW_MS }),
      });

      // ── 按真实返回分类：只允许 成功 / 可重试 OPERATION_PENDING；其余一律失败并输出完整分布 ──
      const successes = [];
      const pendings = [];
      const unexpected = [];
      for (let i = 0; i < payloads.length; i += 1) {
        const result = payloads[i].result;
        if (result && result.ok === true) successes.push({ index: i, result });
        else if (result && result.ok === false && result.code === 'OPERATION_PENDING' && result.status === 409 && result.retryable === true) pendings.push({ index: i, result });
        else unexpected.push({ index: i, result });
      }
      const distribution = summarize(payloads);
      if (unexpected.length > 0) {
        assert.fail(`${label}: 冷启动并发出现非预期/不可安全重试的结果（修复前此处出现 database is locked / STORAGE_BUSY 503 / STORAGE_ERROR duplicate column / UNIQUE constraint）。分布=[${distribution}]；异常=${JSON.stringify(unexpected.map((o) => ({ index: o.index + 1, result: o.result }))).slice(0, 4000)}`);
      }
      assert.ok(successes.length >= 1, `${label}: 冷启动同 key 并发后必须至少 1 个真实成功者，分布=[${distribution}]`);
      assert.equal(successes.length + pendings.length, SAME_KEY_N, `${label}: 每个 child 必须归入 success 或 OPERATION_PENDING，分布=[${distribution}]`);

      // 所有成功回执同一 entityId/version=1；恰有 1 个 replay:false 的真实执行者，其余成功为账本重放。
      const receiptEntityIds = new Set();
      for (const o of successes) {
        assertSuccessResult(o.result, `${label} child#${o.index + 1}`);
        receiptEntityIds.add(o.result.receipt.entityId);
      }
      assert.equal(receiptEntityIds.size, 1, `${label}: 所有 ok:true 回执必须指向同一 entityId，实际=${JSON.stringify([...receiptEntityIds])}；分布=[${distribution}]`);
      const entityId = [...receiptEntityIds][0];
      const nonReplay = successes.filter((o) => o.result.replay === false);
      const replaySuccesses = successes.filter((o) => o.result.replay === true);
      assert.equal(nonReplay.length, 1, `${label}: 同 key 并发只允许 1 个 replay:false 的真实执行者，分布=[${distribution}]`);
      assert.equal(replaySuccesses.length, successes.length - 1, `${label}: 其余成功必须 replay:true`);
      for (const o of pendings) assertPendingResult(o.result, `${label} child#${o.index + 1}`);

      // ── 并发结束后 DB：只发生一次真实写入；再逐字段核对 event/effect/ledger/version ──
      const beforeRetries = assertSameKeyFinalDb(storeDir, `${label}·并发结束后`, entityId);

      // ── pending 同 key 重试：每个 pending 用全新子进程重试，必须收敛为 replay 同一 entityId/version=1 ──
      const pendingRetries = [];
      for (const o of pendings) {
        const payload = await runOneShot({
          dir, storeDir, label: `same-r${round}-pending-retry-${o.index + 1}`,
          spec: { mode: 'create', kernelUrl: KERNEL_URL, actor: ACTOR, operationId: OP_ID, idempotencyKey: KEY, input: { title: TITLE, start: START }, nowIso: NOW, nowMs: NOW_MS },
        });
        const retry = payload.result;
        assertSuccessResult(retry, `${label} pending#${o.index + 1} 重试`);
        assert.equal(retry.replay, true, `${label}: pending#${o.index + 1} 同 key 重试必须命中账本重放 replay=true（不重新执行写入）：${describePayload(payload)}`);
        assert.equal(retry.receipt.entityId, entityId, `${label}: pending#${o.index + 1} 重试必须返回同一 entityId`);
        assert.equal(retry.receipt.version, 1, `${label}: pending#${o.index + 1} 重试必须返回同一 version=1`);
        pendingRetries.push({ child: o.index + 1, replay: retry.replay, entityId: retry.receipt.entityId, version: retry.receipt.version });
      }
      // 无论本轮是否有 pending，再做一次全新进程同 key 重试：必须 replay 同一 entityId/version，且零新增写入。
      const finalPayload = await runOneShot({
        dir, storeDir, label: `same-r${round}-final-retry`,
        spec: { mode: 'create', kernelUrl: KERNEL_URL, actor: ACTOR, operationId: OP_ID, idempotencyKey: KEY, input: { title: TITLE, start: START }, nowIso: NOW, nowMs: NOW_MS },
      });
      const finalRetry = finalPayload.result;
      assertSuccessResult(finalRetry, `${label} 最终同 key 重试`);
      assert.equal(finalRetry.replay, true, `${label}: 最终同 key 重试必须 replay=true：${describePayload(finalPayload)}`);
      assert.equal(finalRetry.receipt.entityId, entityId, `${label}: 最终同 key 重试必须返回同一 entityId`);
      assert.equal(finalRetry.receipt.version, 1, `${label}: 最终同 key 重试必须返回同一 version=1`);

      // ── 重试后 DB 与并发结束快照逐字段一致：同 key 重试零新增/零改动 ──
      withDb(storeDir, `${label}·重试后`, (db) => {
        assertIntegrityOk(db, `${label}·重试后`);
        assert.deepEqual(list(db, 'SELECT * FROM tomorrow_schedule_events ORDER BY id'), beforeRetries.events, `${label}: 重试不得新写/改动 event`);
        assert.deepEqual(list(db, 'SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id'), beforeRetries.effects, `${label}: 重试不得产生第二 effect`);
        assert.deepEqual(list(db, 'SELECT * FROM tomorrow_operation_ledger ORDER BY id'), beforeRetries.ledger, `${label}: 重试不得改写/新增 ledger（attempts/updated_at 不变）`);
        assert.equal(countRows(db, 'tomorrow_schedule_events'), 1, `${label}: 最终 event 仍恰好 1 条`);
        assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1, `${label}: 最终 effect 仍恰好 1 条`);
        assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1, `${label}: 最终 ledger 仍恰好 1 条`);
        assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 最终仍无 verification`);
      });

      const summary = { round, n: SAME_KEY_N, success: successes.length, replayTrue: replaySuccesses.length, pending: pendings.length, pendingRetries, finalRetry: { replay: finalRetry.replay, entityId: finalRetry.receipt.entityId, version: finalRetry.receipt.version }, finalCounts: { events: 1, effects: 1, ledger: 1 } };
      t.diagnostic(`${label} ${JSON.stringify(summary)}`);
    } finally {
      cleanupRound(dir);
    }
  }
});

// ===========================================================================
// 测试 2：冷启动不同 key 并发（各自只写一条）
// ===========================================================================
test('冷启动并发·不同 key：6 个真实子进程无预热同时首次 createCalendarItem 各用独立 key（统一 GO，重复 3 轮）→ 全部成功且各写 1 event/1 effect/1 ledger，version=1', { timeout: 180000 }, async () => {
  for (let round = 1; round <= DIFF_KEY_ROUNDS; round += 1) {
    const { dir, storeDir } = prepareRound(`diff-r${round}`);
    const label = `不同key冷启动#${round}`;
    const tag = `diff-r${round}`;
    const opIds = Array.from({ length: DIFF_KEY_N }, (_, i) => `op-cold-diff-${round}-${i}`);
    const keys = Array.from({ length: DIFF_KEY_N }, (_, i) => `key-cold-diff-${round}-${i}`);
    const titles = Array.from({ length: DIFF_KEY_N }, (_, i) => `冷启动不同 key ${round}-${i}`);
    try {
      const { payloads } = await runBarrierRound({
        dir, storeDir, label: tag, count: DIFF_KEY_N,
        specOf: (i) => ({ mode: 'create', kernelUrl: KERNEL_URL, actor: ACTOR, operationId: opIds[i], idempotencyKey: keys[i], input: { title: titles[i], start: START }, nowIso: NOW, nowMs: NOW_MS }),
      });
      const distribution = summarize(payloads);
      const receiptByIndex = new Map();
      for (let i = 0; i < DIFF_KEY_N; i += 1) {
        const result = payloads[i].result;
        if (!result || result.ok !== true) {
          assert.fail(`${label}: 不同 key 并发 child#${i + 1} 必须成功（不得 STORAGE_BUSY/UNKNOWN/锁错或 pending），实际分布=[${distribution}]；result=${JSON.stringify(result)}`);
        }
        assert.equal(result.status, 'succeeded', `${label}: child#${i + 1} status`);
        assert.equal(result.replay, false, `${label}: 不同 key 各自是首次真实执行，replay 必须为 false`);
        assert.equal(result.receipt.operationId, opIds[i], `${label}: child#${i + 1} receipt.operationId`);
        assert.equal(result.receipt.action, 'create', `${label}: child#${i + 1} receipt.action`);
        assert.equal(result.receipt.version, 1, `${label}: child#${i + 1} receipt.version 必须为 1`);
        assert.equal(result.receipt.state, 'succeeded', `${label}: child#${i + 1} receipt.state`);
        assert.equal(result.receipt.at, NOW, `${label}: child#${i + 1} receipt.at`);
        assert.equal(result.receipt.title, titles[i], `${label}: child#${i + 1} receipt.title`);
        assert.equal(result.event.version, 1, `${label}: child#${i + 1} event.version`);
        assert.equal(result.event.title, titles[i], `${label}: child#${i + 1} event.title`);
        assert.equal(result.event.start, START_ISO, `${label}: child#${i + 1} event.start`);
        assert.equal(result.event.id, result.receipt.entityId, `${label}: child#${i + 1} event.id 必须等于 receipt.entityId`);
        receiptByIndex.set(i, result.receipt.entityId);
      }
      assert.equal(new Set(receiptByIndex.values()).size, DIFF_KEY_N, `${label}: 不同 key 并发的 entityId 必须两两不同`);

      withDb(storeDir, `${label}·结束后`, (db) => {
        assertIntegrityOk(db, `${label}·结束后`);
        assertSeedOnceInvariants(db, `${label}·结束后`);
        assertTaskColumns(db, `${label}·结束后`);
        const events = list(db, 'SELECT * FROM tomorrow_schedule_events ORDER BY id');
        assert.equal(events.length, DIFF_KEY_N, `${label}: 不同 key 并发应恰好 ${DIFF_KEY_N} 条 event，实际 ${events.length}`);
        assert.equal(countRows(db, 'tomorrow_schedule_events'), DIFF_KEY_N, `${label}: 不得有 seed/额外 event`);
        const byOp = new Map(events.map((ev) => [ev.operation_id, ev]));
        const effects = list(db, 'SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id');
        assert.equal(effects.length, DIFF_KEY_N, `${label}: 应恰好 ${DIFF_KEY_N} 条 effect，实际 ${effects.length}`);
        const ledger = list(db, 'SELECT * FROM tomorrow_operation_ledger ORDER BY id');
        assert.equal(ledger.length, DIFF_KEY_N, `${label}: 应恰好 ${DIFF_KEY_N} 条 ledger，实际 ${ledger.length}`);
        for (let i = 0; i < DIFF_KEY_N; i += 1) {
          const entityId = receiptByIndex.get(i);
          const ev = byOp.get(opIds[i]);
          assert.ok(ev, `${label}: 缺少 opId=${opIds[i]} 的 event`);
          assert.equal(ev.id, entityId, `${label}: child#${i + 1} DB event.id 必须等于回执 entityId`);
          assert.equal(ev.title, titles[i], `${label}: child#${i + 1} event.title`);
          assert.equal(ev.version, 1, `${label}: child#${i + 1} event.version 必须为 1`);
          assert.equal(ev.start_at, START_ISO, `${label}: child#${i + 1} event.start_at`);
          assert.equal(ev.end_at, null, `${label}: child#${i + 1} event.end_at`);
          assert.equal(ev.all_day, 0, `${label}: child#${i + 1} event.all_day`);
          assert.equal(ev.owner_id, ACTOR, `${label}: child#${i + 1} event.owner_id`);
          assert.equal(ev.time_zone, 'Asia/Shanghai', `${label}: child#${i + 1} event.time_zone`);
          assert.equal(ev.operation_action, 'create', `${label}: child#${i + 1} event.operation_action`);
          assert.equal(ev.created_at, NOW, `${label}: child#${i + 1} event.created_at`);
          assert.equal(ev.updated_at, NOW, `${label}: child#${i + 1} event.updated_at`);
          assert.equal(ev.deleted_at, null, `${label}: child#${i + 1} event.deleted_at`);
          const l = ledger.find((row) => row.id === opIds[i]);
          assert.ok(l, `${label}: 缺少 opId=${opIds[i]} 的 ledger`);
          assert.equal(l.owner_id, ACTOR, `${label}: child#${i + 1} ledger.owner_id`);
          assert.equal(l.idempotency_key, keys[i], `${label}: child#${i + 1} ledger.idempotency_key`);
          assert.equal(l.kind, 'calendar.create', `${label}: child#${i + 1} ledger.kind`);
          assert.equal(l.status, 'succeeded', `${label}: child#${i + 1} ledger.status`);
          assert.equal(l.error_code, null, `${label}: child#${i + 1} ledger.error_code`);
          assert.equal(l.error_message, null, `${label}: child#${i + 1} ledger.error_message`);
          assert.equal(l.attempts, 1, `${label}: child#${i + 1} ledger.attempts 应为 1`);
          assert.equal(l.created_at, NOW, `${label}: child#${i + 1} ledger.created_at`);
          assert.equal(l.updated_at, NOW, `${label}: child#${i + 1} ledger.updated_at`);
          const stored = JSON.parse(l.result_json);
          assert.equal(stored.ok, true, `${label}: child#${i + 1} stored ok`);
          assert.equal(stored.status, 'succeeded', `${label}: child#${i + 1} stored status`);
          assert.equal(stored.receipt.operationId, opIds[i], `${label}: child#${i + 1} stored operationId`);
          assert.equal(stored.receipt.entityId, entityId, `${label}: child#${i + 1} stored entityId`);
          assert.equal(stored.receipt.version, 1, `${label}: child#${i + 1} stored version`);
        }
        // effect 与 event 一一对应（opId/entityId/action/version/createdAt）。
        const expectedEffects = opIds.map((opId, i) => ({ operation_id: opId, entity_id: receiptByIndex.get(i), action: 'create', resulting_version: 1, created_at: NOW }));
        assert.deepEqual(effects, expectedEffects.sort((a, b) => a.operation_id.localeCompare(b.operation_id)), `${label}: effect 必须与各 key 成功写入一一对应`);
        assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 不应产生 verification`);
      });
    } finally {
      cleanupRound(dir);
    }
  }
});

// ===========================================================================
// 测试 3：冷启动直接 ensureSqlite 并发（首次连接 + 迁移 + 列补齐 + seed + backfill + ingest 全部并发安全幂等）
// ===========================================================================
test('冷启动并发·直接 ensureSqlite：6 个真实子进程无预热同时首次初始化同一空库（统一 GO，重复 4 轮）→ 全部成功且 WAL、迁移 61 条与 seed 各只落一次，复跑 ensure 不改数据', { timeout: 180000 }, async (t) => {
  for (let round = 1; round <= ENSURE_ROUNDS; round += 1) {
    const { dir, storeDir } = prepareRound(`ensure-r${round}`);
    const label = `ensure冷启动#${round}`;
    const tag = `ensure-r${round}`;
    try {
      const { payloads } = await runBarrierRound({
        dir, storeDir, label: tag, count: ENSURE_N,
        specOf: () => ({ mode: 'ensure', sqliteUrl: SQLITE_URL }),
      });
      const distribution = summarize(payloads);
      for (let i = 0; i < ENSURE_N; i += 1) {
        const payload = payloads[i];
        assert.equal(payload.ok, true, `${label}: 直接并发 ensure child#${i + 1} 必须无锁错成功（不得 database is locked / SQLITE_BUSY / duplicate column / UNIQUE），分布=[${distribution}]`);
        assert.equal(payload.journalMode, 'wal', `${label}: child#${i + 1} 连接必须处于 WAL，实际 ${payload.journalMode}`);
        assert.equal(payload.migrations, MIGRATION_FILES.length, `${label}: child#${i + 1} 应看到全部 ${MIGRATION_FILES.length} 条迁移，实际 ${payload.migrations}`);
        assert.equal(payload.integrity, 'ok', `${label}: child#${i + 1} 连接 PRAGMA integrity_check 应为 ok，实际 ${payload.integrity}`);
        assert.ok(payload.finishedAt >= payload.startedAt, `${label}: child#${i + 1} 时间戳应单调`);
      }

      withDb(storeDir, `${label}·首次并发结束后`, (db) => {
        assertIntegrityOk(db, `${label}·首次并发结束后`);
        assertSeedOnceInvariants(db, `${label}·首次并发结束后`);
        assertTaskColumns(db, `${label}·首次并发结束后`);
      });

      // 并发首次 ensure 之后，再用全新进程复跑一次 ensure（已初始化库）：所有 seed 行/时间戳必须逐字段不变（不重复 seed）。
      const seedSnapshot = (db) => ({
        tasks: list(db, 'SELECT * FROM tasks ORDER BY id'),
        diaries: list(db, 'SELECT * FROM diaries ORDER BY date'),
        memories: list(db, 'SELECT * FROM memories ORDER BY kind, rowid'),
        batches: list(db, 'SELECT * FROM batches ORDER BY id'),
        widgets: list(db, 'SELECT * FROM widgets ORDER BY id'),
        briefs: list(db, 'SELECT * FROM briefs ORDER BY id'),
        events: list(db, 'SELECT * FROM events ORDER BY id'),
        migrations: list(db, 'SELECT version, applied_at FROM schema_migrations ORDER BY version'),
      });
      const before = withDb(storeDir, `${label}·复跑前快照`, seedSnapshot);
      const payload = await runOneShot({ dir, storeDir, label: `ensure-r${round}-reensure`, spec: { mode: 'ensure', sqliteUrl: SQLITE_URL } });
      assert.equal(payload.ok, true, `${label}: 已初始化库复跑 ensure 必须成功：${describePayload(payload)}`);
      assert.equal(payload.journalMode, 'wal', `${label}: 复跑 ensure 连接必须仍为 WAL`);
      assert.equal(payload.migrations, MIGRATION_FILES.length, `${label}: 复跑 ensure 不应重复应用迁移`);
      const after = withDb(storeDir, `${label}·复跑后快照`, seedSnapshot);
      assert.deepEqual(after, before, `${label}: 已初始化库复跑 ensure 不得重复 seed / 改动任何 seed 行或 memories.updated_at / 迁移 applied_at`);
      t.diagnostic(`${label} ${JSON.stringify({ n: ENSURE_N, allOk: true, journalMode: 'wal', migrations: MIGRATION_FILES.length, seedCounts: SEED, reensureNoChanges: true })}`);
    } finally {
      cleanupRound(dir);
    }
  }
});

test.after(() => {
  for (const state of activeChildren) terminateStray(state);
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* 清理兜底 */ }
});
