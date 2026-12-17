// calendarKernel-process-crash.test.mjs —— P0 证据：060 原子 effect 的真实子进程强制终止恢复测试（task-94）。
//
// 目标：不注入 fake 假崩溃，而是真正 spawn 子进程、真实 temp SQLite、真实迁移 058/059/060/061 及 060 触发器、
// 真实 eventStore / calendarKernel / operationLedger；在关键时点用 SIGKILL 强制终止子进程，再由父进程用
// 全新 SQLite 连接 / 全新验证子进程检查恢复结果。
//
// 真实进程退出（本文件证明的事实）：
//   · 每个场景独立 mkdtemp 临时目录；STORE_DATA_DIR 指向该目录，绝不触仓库 data/、生产数据或网络。
//   · 子进程脚本写入测试 temp（不进入仓库，也不进入运行时/layer 模块图），用绝对 file URL 引用真实生产模块。
//   · 子进程在完成关键步骤后原子落 READY 标记（含自身 pid），随后在 Atomics.wait 上永久阻塞——不注册任何
//     优雅退出钩子，也没有“模拟崩溃”的抛错分支；父进程核对 pid 后调用 child.kill('SIGKILL') 并等待 exit 事件。
//   · 场景 1 子进程在 BEGIN IMMEDIATE 未提交事务内用裸 INSERT（不经 eventStore 的 effect 兜底）触发真实的
//     AFTER INSERT 060 触发器；同连接内立即查到 effect=1，READY 后被强杀。父进程新连接看到业务行与 effect 均为 0。
//   · 场景 2/3/4/5 在真实 kernel 写入口上包装真实 store 方法，分别在「真实写入已提交并返回后」/「调用真实写入前」
//     READY 并阻塞，父进程强杀。kill 后 SQLite 使用与生产一致的 WAL + synchronous=NORMAL，新连接自动恢复/忽略
//     未提交 WAL 帧。
//   · kill 后的 getCalendarOperation / reconcileCalendarOperation / 同 key 重试均在「全新子进程 + 全新连接」里执行，
//     时钟为受控可信 deps.clock；父进程在每次子进程之后用新的 DatabaseSync 连接逐字段核对 DB。
//
// 依赖的既有语义（与 calendarKernel.test.mjs 同口径，不在本文件重新设计）：
//   · pending TTL=30s，仅由可信 deps.clock 计龄（input.now 不参与）；TTL 内 get→pending、同 key 重试→OPERATION_PENDING
//     retryable:true 且不重复执行；超过 TTL get 收敛 pending→unknown（OPERATION_EXPIRED），无假回执。
//   · reconcile 仅对 unknown 写独立核实：有 effect→confirmed_committed（evidence.type='operation_effect'），
//     无 effect→confirmed_not_committed（evidence.type='no_effect'）；不改写 ledger，不写业务 store。
//   · 同 key 在 unknown 后重试→OPERATION_UNKNOWN 409 retryable:false，不重复写；同 opId 新 key→OPERATION_CONFLICT 409。
//   · 单条失败返回固定 5 键 {ok:false, code, message, status, retryable}。
//
// 平台：Windows / Linux 通用（spawn(process.execPath)；SIGKILL 在 POSIX 为信号，Windows 由 Node 模拟强制终止并
// 同样报告 signal='SIGKILL'；断言同时接受非 0 退出码，不依赖具体退出码文本）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-kernel-crash-'));

// 与 calendarKernel.test.mjs 顶部同一套隔离：本进程即使意外走默认导入也不会碰仓库 data/ 或生产库。
// p5 净化环境（strips TOMORROW_*/STORE_* 等）下同样成立：下面显式重建所需 STORE_*/authn 开关；子进程用 childEnv() 再隔离。
Object.assign(process.env, {
  STORE_BACKEND: 'sqlite',
  STORE_DATA_DIR: path.join(TMP, 'parent-store'),
  LEGACY_STORE_DIR: path.join(TMP, 'parent-legacy'),
  TOMORROW_AUTHN_ENABLED: '1',
  TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
  SCHEDULER_ENABLED: '0',
});
// sqlite.js 用 process.cwd() 定位 migrations/fixtures；从任意目录执行测试都固定到仓库根。
if (process.cwd() !== ROOT) process.chdir(ROOT);

const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
const KERNEL_URL = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'execution', 'calendarKernel.js')).href;
const STORE_URL = pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'calendar', 'eventStore.js')).href;
const SQLITE_URL = pathToFileURL(path.join(ROOT, 'server', 'store', 'sqlite.js')).href;

// 固定 now：2026-12-17 12:00:00 Asia/Shanghai = 2026-12-17T04:00:00Z（与 calendarKernel.test.mjs 相同基准）。
const NOW = '2026-12-17T04:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const at = (seconds) => new Date(NOW_MS + seconds * 1000).toISOString();
const atMs = (seconds) => NOW_MS + seconds * 1000;
const START = '2026-12-20T09:00:00+08:00';
const START_ISO = '2026-12-20T01:00:00.000Z';
const PENDING_TTL_MS = 30000;
// 可信时钟推进：age=10s（TTL 内，仍 pending）→ age=31s（超过 30s，get 收敛 unknown）→ at(45) reconcile → at(60) 同 key 重试。
const FRESH_MS = atMs(10);
const EXPIRED_MS = atMs(31);
const VERIFIED_MS = atMs(45);
const AFTER_MS = atMs(60);
const EXPIRED_AT = at(31);
const VERIFIED_AT = at(45);
const FAILURE_KEYS = ['code', 'message', 'ok', 'retryable', 'status'];
const OPERATION_EFFECT_EVIDENCE_KEYS = [
  'action', 'createdAt', 'currentChanged', 'currentState', 'currentVersion', 'effect', 'entityId',
  'entityMissing', 'note', 'operationId', 'resultingVersion', 'source', 'type',
];
const NO_EFFECT_EVIDENCE_KEYS = ['checkedAt', 'note', 'operationId', 'source', 'type'];

// ===========================================================================
// 子进程脚本（只写入测试 temp；绝对 file URL 引用真实生产模块，不给运行时/layer 图新增模块）
// ===========================================================================

const CRASH_SCRIPT = path.join(TMP, 'crash-child.mjs');
const VERIFY_SCRIPT = path.join(TMP, 'verify-child.mjs');

const crashChildSource = [
  '// 自动生成的临时子进程脚本（仅存在于测试 temp）：真实 SQLite + 真实 060 触发器 + 真实 kernel/eventStore。',
  "import fs from 'node:fs';",
  `const KERNEL_URL = ${JSON.stringify(KERNEL_URL)};`,
  `const STORE_URL = ${JSON.stringify(STORE_URL)};`,
  `const SQLITE_URL = ${JSON.stringify(SQLITE_URL)};`,
  "const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
  'function blockForever() {',
  '  // 主线程永久阻塞：无优雅退出钩子、无超时自退；父进程只能通过强杀终止本进程。',
  '  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);',
  '}',
  'function mark(payload) {',
  '  // 原子发布 READY（先写临时文件再 rename，父进程不会读到半截 JSON），随后永久阻塞。',
  '  const target = spec.readyFile;',
  '  fs.writeFileSync(target + ".tmp", JSON.stringify({ ...payload, mode: spec.mode, pid: process.pid }));',
  '  fs.renameSync(target + ".tmp", target);',
  '  blockForever();',
  '}',
  'async function main() {',
  "  if (spec.mode === 'uncommitted-tx') {",
  '    // 真实 SQLite + 真实 060 AFTER INSERT 触发器：BEGIN IMMEDIATE 内裸 INSERT（不经 eventStore 的 effect 兜底）。',
  '    const { ensureSqlite } = await import(SQLITE_URL);',
  '    const db = ensureSqlite();',
  "    db.exec('BEGIN IMMEDIATE');",
  '    try {',
  '      db.prepare(`INSERT INTO tomorrow_schedule_events (id, owner_id, title, start_at, end_at, all_day, location, repeat_rule, reminders_json, created_at, updated_at, deleted_at, version, time_zone, operation_id, operation_action) VALUES (?, ?, ?, ?, NULL, 0, NULL, NULL, \'[]\', ?, ?, NULL, 1, \'Asia/Shanghai\', ?, \'create\')`).run(spec.entityId, spec.actor, spec.title, spec.startIso, spec.nowIso, spec.nowIso, spec.operationId);',
  "      const eventCount = Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events WHERE id = ?').get(spec.entityId).c);",
  "      const effectCount = Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE operation_id = ?').get(spec.operationId).c);",
  "      const effect = db.prepare('SELECT * FROM tomorrow_calendar_operation_effects WHERE operation_id = ?').get(spec.operationId);",
  '      if (eventCount !== 1 || effectCount !== 1 || !effect || effect.entity_id !== spec.entityId || effect.action !== \'create\' || Number(effect.resulting_version) !== 1 || effect.created_at !== spec.nowIso) {',
  "        throw new Error('060 AFTER INSERT trigger did not produce expected effect inside uncommitted tx: ' + JSON.stringify({ eventCount, effectCount, effect: effect && { ...effect } }));",
  '      }',
  "      const journalMode = db.prepare('PRAGMA journal_mode').get().journal_mode;",
  "      if (journalMode !== 'wal') throw new Error('expected WAL journal mode, got ' + journalMode);",
  "      mark({ phase: 'in-uncommitted-tx-after-trigger', entityId: spec.entityId, eventCount, effectCount, effect: { ...effect }, journalMode });",
  "    } catch (error) { try { db.exec('ROLLBACK'); } catch {} throw error; }",
  '  }',
  '  const kernel = await import(KERNEL_URL);',
  '  const store = await import(STORE_URL);',
  '  const baseDeps = { clock: () => spec.nowMs };',
  "  if (spec.mode === 'create-after-write') {",
  '    // 真实 createCalendarItem + 真实 eventStore.insertScheduleEvent：真实写入提交返回后才 READY；此时 kernel 尚未 completeOperation。',
  '    const deps = {',
  '      ...baseDeps,',
  '      store: {',
  '        insertScheduleEvent: (actor, value, opts) => {',
  '          const inserted = store.insertScheduleEvent(actor, value, opts);',
  "          mark({ phase: 'after-insert-committed', operationId: spec.operationId, entityId: inserted.id, version: inserted.version, title: inserted.title });",
  '        },',
  '      },',
  '    };',
  '    const result = kernel.createCalendarItem({ actor: spec.actor, operationId: spec.operationId, idempotencyKey: spec.idempotencyKey, input: spec.input, now: spec.nowIso }, deps);',
  "    throw new Error('create-after-write returned without blocking: ' + JSON.stringify(result));",
  '  }',
  "  if (spec.mode === 'create-before-write') {",
  '    // 真实 createCalendarItem 已先写入 pending 账本；包装的 store.insertScheduleEvent 在调用真实业务写之前 READY 并阻塞。',
  '    const deps = {',
  '      ...baseDeps,',
  '      store: {',
  "        insertScheduleEvent: () => { mark({ phase: 'before-insert-call', operationId: spec.operationId }); },",
  '      },',
  '    };',
  '    const result = kernel.createCalendarItem({ actor: spec.actor, operationId: spec.operationId, idempotencyKey: spec.idempotencyKey, input: spec.input, now: spec.nowIso }, deps);',
  "    throw new Error('create-before-write returned without blocking: ' + JSON.stringify(result));",
  '  }',
  "  if (spec.mode === 'update-after-write' || spec.mode === 'cancel-after-write') {",
  '    // 先用真实 create 建基线（账本 succeeded），再执行真实 update/cancel；包装方法在真实写提交返回后 READY 并阻塞。',
  '    const base = kernel.createCalendarItem({ actor: spec.actor, operationId: spec.baseOperationId, idempotencyKey: spec.baseIdempotencyKey, input: spec.input, now: spec.nowIso }, baseDeps);',
  "    if (!base || base.ok !== true || base.status !== 'succeeded' || !base.receipt || !base.receipt.entityId) throw new Error('baseline create failed: ' + JSON.stringify(base));",
  '    const entityId = base.receipt.entityId;',
  "    if (spec.mode === 'update-after-write') {",
  '      const deps = {',
  '        ...baseDeps,',
  '        store: {',
  '          updateScheduleEvent: (actor, id, patch, opts) => {',
  '            const updated = store.updateScheduleEvent(actor, id, patch, opts);',
  "            mark({ phase: 'after-update-committed', operationId: spec.operationId, entityId: id, version: updated.version, title: updated.event && updated.event.title });",
  '          },',
  '        },',
  '      };',
  '      const result = kernel.updateCalendarItem({ actor: spec.actor, operationId: spec.operationId, idempotencyKey: spec.idempotencyKey, id: entityId, patch: spec.patch, expectedVersion: spec.expectedVersion, now: spec.nowIso }, deps);',
  "      throw new Error('update-after-write returned without blocking: ' + JSON.stringify(result));",
  '    }',
  '    const deps = {',
  '      ...baseDeps,',
  '      store: {',
  '        softDeleteScheduleEvent: (actor, id, opts) => {',
  '          const removed = store.softDeleteScheduleEvent(actor, id, opts);',
  "          mark({ phase: 'after-cancel-committed', operationId: spec.operationId, entityId: id, version: removed.version, deletedAt: removed.deletedAt });",
  '        },',
  '      },',
  '    };',
  '    const result = kernel.cancelCalendarItem({ actor: spec.actor, operationId: spec.operationId, idempotencyKey: spec.idempotencyKey, id: entityId, expectedVersion: spec.expectedVersion, now: spec.nowIso }, deps);',
  "    throw new Error('cancel-after-write returned without blocking: ' + JSON.stringify(result));",
  '  }',
  "  throw new Error('unknown crash mode: ' + spec.mode);",
  '}',
  'main().catch((error) => {',
  "  process.stderr.write('CRASH_CHILD_ERROR ' + (error && error.stack ? error.stack : String(error)) + '\\n');",
  '  process.exit(2);',
  '});',
].join('\n');

const verifyChildSource = [
  '// 自动生成的临时子进程脚本（仅存在于测试 temp）：每次 get / reconcile / 重试都是全新进程 + 全新 SQLite 连接。',
  "import fs from 'node:fs';",
  `const KERNEL_URL = ${JSON.stringify(KERNEL_URL)};`,
  "const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));",
  'const kernel = await import(KERNEL_URL);',
  'const clockAt = (ms) => () => ms;',
  'function buildRetry(idempotencyKey, clockMs) {',
  '  const common = { actor: spec.actor, operationId: spec.operationId, idempotencyKey, now: spec.nowIso };',
  "  if (spec.kind === 'create') return kernel.createCalendarItem({ ...common, input: spec.input }, { clock: clockAt(clockMs) });",
  "  if (spec.kind === 'update') return kernel.updateCalendarItem({ ...common, id: spec.entityId, patch: spec.patch, expectedVersion: spec.expectedVersion }, { clock: clockAt(clockMs) });",
  "  if (spec.kind === 'cancel') return kernel.cancelCalendarItem({ ...common, id: spec.entityId, expectedVersion: spec.expectedVersion }, { clock: clockAt(clockMs) });",
  "  throw new Error('unknown retry kind: ' + spec.kind);",
  '}',
  'try {',
  '  let payload;',
  "  if (spec.phase === 'get') {",
  '    // 1) 同 key 重试（TTL 内）→ OPERATION_PENDING 且不重复执行；2) get 未过期 → pending；3) get 超过 TTL → 收敛 unknown。',
  '    const retryFresh = buildRetry(spec.idempotencyKey, spec.freshMs);',
  '    const getFresh = kernel.getCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.freshMs) });',
  '    const getExpired = kernel.getCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.expiredMs) });',
  "    payload = { phase: 'get', pid: process.pid, retryFresh, getFresh, getExpired };",
  "  } else if (spec.phase === 'reconcile') {",
  '    // 1) reconcile 可信时钟 at(45)；2) getCalendarOperation 读取独立核实；3) 同 key 重试；4) 同 opId 新 key 重试。',
  '    const reconcile = kernel.reconcileCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.verifiedMs) });',
  '    const getAfter = kernel.getCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.afterMs) });',
  '    const retryAfter = buildRetry(spec.idempotencyKey, spec.afterMs);',
  "    const retryOtherKey = buildRetry(spec.idempotencyKey + '-other', spec.afterMs);",
  "    payload = { phase: 'reconcile', pid: process.pid, reconcile, getAfter, retryAfter, retryOtherKey };",
  '  } else {',
  "    throw new Error('unknown verify phase: ' + spec.phase);",
  '  }',
  '  fs.writeFileSync(spec.resultFile, JSON.stringify(payload));',
  '} catch (error) {',
  "  process.stderr.write('VERIFY_CHILD_ERROR ' + (error && error.stack ? error.stack : String(error)) + '\\n');",
  '  process.exit(2);',
  '}',
].join('\n');

fs.writeFileSync(CRASH_SCRIPT, crashChildSource);
fs.writeFileSync(VERIFY_SCRIPT, verifyChildSource);

// ===========================================================================
// 子进程环境：不继承宿主业务开关/密钥，显式设置隔离 temp STORE_* 与 authn（owner 分区）
// ===========================================================================

const BUSINESS_ENV_RE = /^(TOMORROW_|STORE_|LEGACY_STORE_|P5_|MANAGE_|GENERATE_|CARD_SCHEMA_|FEED_BATCHES|COLLECT_|CLASSIFY_|DASHSCOPE_|VOLC_|DEEPSEEK_|TAVILY_|GUARDIAN_|PUSH_|SCHEDULER_|EXTERNAL_ACTION|REAL_OBSERVATION)/;

function childEnv(storeDir) {
  const out = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue;
    if (BUSINESS_ENV_RE.test(key)) continue; // 剥离宿主/p5 的业务 env（含密钥与可能触发网络/推送的开关）
    out[key] = value;
  }
  Object.assign(out, {
    STORE_BACKEND: 'sqlite',
    STORE_DATA_DIR: storeDir,
    LEGACY_STORE_DIR: path.join(storeDir, 'legacy'),
    TOMORROW_AUTHN_ENABLED: '1', // 账号模式 owner 分区：eventStore.scheduleOwnerKey(actor) = actor
    TOMORROW_CANDIDATE_PIPELINE_ENABLED: '0',
    SCHEDULER_ENABLED: '0',
    TOMORROW_CHAT_RATE_MAX: '1000',
    TOMORROW_CHAT_DAILY_TOKEN_BUDGET: '0',
  });
  return out;
}

// ===========================================================================
// 父进程侧：子进程生命周期 / 强制终止 / 清理
// ===========================================================================

const activeChildren = new Set();

function spawnChild(scriptPath, specPath, storeDir, label) {
  const state = { label, stdout: '', stderr: '', spawnError: null };
  state.child = spawn(process.execPath, ['--no-warnings', scriptPath, specPath], {
    cwd: ROOT,
    env: childEnv(storeDir),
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
  return `pid=${state.child.pid} exitCode=${state.child.exitCode} signalCode=${state.child.signalCode} stdout=${JSON.stringify(state.stdout.slice(-2000))} stderr=${JSON.stringify(state.stderr.slice(-4000))}`;
}

function waitForMarker(state, readyFile, label, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let poll = null;
    let deadline = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (poll) clearInterval(poll);
      if (deadline) clearTimeout(deadline);
      state.child.removeListener('exit', onExit);
      state.child.removeListener('error', onError);
      fn(value);
    };
    const onExit = (code, signal) => finish(reject, new Error(`${label}: 子进程在 READY 之前退出（code=${code}, signal=${signal}）；${childDiagnostics(state)}`));
    const onError = (error) => finish(reject, new Error(`${label}: 子进程启动失败：${error.message}；${childDiagnostics(state)}`));
    poll = setInterval(() => {
      if (settled) return;
      if (!fs.existsSync(readyFile)) return;
      try {
        const payload = JSON.parse(fs.readFileSync(readyFile, 'utf8'));
        finish(resolve, payload);
      } catch (error) {
        finish(reject, new Error(`${label}: READY 标记不可解析：${error.message}`));
      }
    }, 10);
    deadline = setTimeout(() => finish(reject, new Error(`${label}: 等待 READY 超时（${timeoutMs}ms）；${childDiagnostics(state)}`)), timeoutMs);
    state.child.once('exit', onExit);
    state.child.once('error', onError);
    if (state.spawnError) onError(state.spawnError);
    else if (state.child.exitCode !== null || state.child.signalCode !== null) onExit(state.child.exitCode, state.child.signalCode);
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

async function forceKillAndConfirmExit(state, label) {
  const { child } = state;
  if (state.spawnError) throw new Error(`${label}: 子进程启动失败：${state.spawnError.message}`);
  if (child.exitCode !== null || child.signalCode !== null) throw new Error(`${label}: READY 后子进程已自行退出，未能执行强制终止；${childDiagnostics(state)}`);
  // 先挂 exit 监听再派发 SIGKILL（避免错过退出事件）；子进程此刻永久阻塞在 Atomics.wait，无任何优雅收尾路径。
  const exitPromise = waitForExit(state, 8000, `${label}（SIGKILL 后等待 exit）`);
  const dispatched = child.kill('SIGKILL');
  assert.equal(dispatched, true, `${label}: child.kill('SIGKILL') 必须成功派发；${childDiagnostics(state)}`);
  const exitInfo = await exitPromise;
  // 非优雅退出：POSIX 为 signal=SIGKILL；Windows 由 Node 模拟并报告 signal='SIGKILL'（部分平台可能是非 0 退出码）。
  assert.notEqual(exitInfo.code, 0, `${label}: 子进程必须被强制终止而不是正常退出（实际 code=${exitInfo.code}, signal=${exitInfo.signal}）`);
  assert.ok(exitInfo.signal === 'SIGKILL' || (Number.isInteger(exitInfo.code) && exitInfo.code !== 0), `${label}: 期望强杀退出（SIGKILL 或非 0 code），实际 code=${exitInfo.code}, signal=${exitInfo.signal}`);
  assert.ok(child.exitCode !== null || child.signalCode !== null, `${label}: 父进程必须已确认子进程 exit`);
  return { code: exitInfo.code, signal: exitInfo.signal };
}

async function runCrashChild({ scenarioDir, storeDir, label, spec }) {
  const readyFile = path.join(scenarioDir, 'ready.json');
  const specPath = path.join(scenarioDir, 'crash-spec.json');
  fs.writeFileSync(specPath, JSON.stringify({ ...spec, readyFile }));
  const state = spawnChild(CRASH_SCRIPT, specPath, storeDir, label);
  try {
    const ready = await waitForMarker(state, readyFile, label);
    assert.equal(ready.pid, state.child.pid, `${label}: READY 必须由被测子进程写出（pid 不符）；${childDiagnostics(state)}`);
    const exitInfo = await forceKillAndConfirmExit(state, label);
    return { ready, exitInfo, pid: state.child.pid };
  } catch (error) {
    terminateStray(state);
    throw error;
  }
}

async function runVerifyChild({ scenarioDir, storeDir, label, phase, spec }) {
  const specPath = path.join(scenarioDir, `verify-${phase}-spec.json`);
  const resultFile = path.join(scenarioDir, `verify-${phase}-result.json`);
  fs.writeFileSync(specPath, JSON.stringify({ ...spec, phase, resultFile }));
  const state = spawnChild(VERIFY_SCRIPT, specPath, storeDir, label);
  try {
    const exitInfo = await waitForExit(state, 30000, label);
    if (exitInfo.code !== 0) throw new Error(`${label}: 验证子进程非 0 退出（code=${exitInfo.code}, signal=${exitInfo.signal}）；${childDiagnostics(state)}`);
    assert.ok(fs.existsSync(resultFile), `${label}: 验证子进程未写出结果文件；${childDiagnostics(state)}`);
    const payload = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.equal(payload.pid, state.child.pid, `${label}: 结果必须由新验证子进程写出`);
    return payload;
  } catch (error) {
    terminateStray(state);
    throw error;
  }
}

// ===========================================================================
// 父进程侧：新 SQLite 连接 + 逐字段断言工具
// ===========================================================================

function prepareScenario(name) {
  const dir = fs.mkdtempSync(path.join(TMP, name + '-'));
  const storeDir = path.join(dir, 'store');
  fs.mkdirSync(storeDir, { recursive: true });
  return { dir, storeDir, label: name };
}

function cleanupScenario(scenario) {
  try {
    fs.rmSync(scenario.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch { /* 兜底：test.after 再清 TMP 根 */ }
}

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

const plain = (row) => (row ? { ...row } : row);
const ledgerRow = (db, opId) => plain(db.prepare('SELECT * FROM tomorrow_operation_ledger WHERE id = ?').get(opId));
const eventRow = (db, id) => plain(db.prepare('SELECT * FROM tomorrow_schedule_events WHERE id = ?').get(id));
const effectRow = (db, opId) => plain(db.prepare('SELECT * FROM tomorrow_calendar_operation_effects WHERE operation_id = ?').get(opId));
const verificationRow = (db, opId) => plain(db.prepare('SELECT * FROM tomorrow_operation_verifications WHERE operation_id = ?').get(opId));
const listEvents = (db, actor) => db.prepare('SELECT * FROM tomorrow_schedule_events WHERE owner_id IS ? ORDER BY created_at ASC, id ASC').all(actor).map((r) => ({ ...r }));
const listEffects = (db) => db.prepare('SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id ASC').all().map((r) => ({ ...r }));
const listLedger = (db) => db.prepare('SELECT * FROM tomorrow_operation_ledger ORDER BY id ASC').all().map((r) => ({ ...r }));
const countRows = (db, table) => Number(db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c);

function assertIntegrityOk(db, label) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  const value = rows.length === 1 ? Object.values(rows[0])[0] : undefined;
  assert.equal(value, 'ok', `${label}: PRAGMA integrity_check 必须返回 ok，实际 ${JSON.stringify(rows)}`);
}

function assertReal060Schema(db, label) {
  const versions = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
  for (const required of ['058_operation_ledger.sql', '059_schedule_event_version.sql', '060_operation_effects.sql', '061_schedule_event_timezone.sql']) {
    assert.ok(versions.includes(required), `${label}: 缺少真实迁移 ${required}（实际 ${JSON.stringify(versions)}）`);
  }
  const triggers = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all().map((r) => r.name));
  assert.ok(triggers.has('trg_tomorrow_schedule_events_effect_insert'), `${label}: 缺 060 AFTER INSERT 触发器`);
  assert.ok(triggers.has('trg_tomorrow_schedule_events_effect_update'), `${label}: 缺 060 AFTER UPDATE OF operation_id 触发器`);
}

function assertFailureShape(res, { code, status, retryable }, label) {
  assert.ok(res && typeof res === 'object' && !Array.isArray(res), `${label}: 失败返回必须是对象：${JSON.stringify(res)}`);
  assert.equal(res.ok, false, `${label}: 应失败：${JSON.stringify(res)}`);
  assert.equal(res.code, code, `${label}: 错误码不符：${JSON.stringify(res)}`);
  assert.equal(res.status, status, `${label}: HTTP 状态不符：${JSON.stringify(res)}`);
  assert.equal(res.retryable, retryable, `${label}: retryable 不符：${JSON.stringify(res)}`);
  assert.equal(typeof res.message, 'string', `${label}: message 必须是字符串`);
  assert.ok(res.message.length > 0, `${label}: message 必须非空`);
  assert.deepEqual(Object.keys(res).sort(), FAILURE_KEYS, `${label}: 单条失败返回必须固定 5 键`);
}

function assertPendingRetry(res, label) {
  assertFailureShape(res, { code: 'OPERATION_PENDING', status: 409, retryable: true }, label);
  assert.match(res.message, /TTL|OPERATION_PENDING|未超过/, `${label}: 应说明 TTL 内 pending`);
}

function assertUnknownRetry(res, label) {
  assertFailureShape(res, { code: 'OPERATION_UNKNOWN', status: 409, retryable: false }, label);
  assert.match(res.message, /TTL|OPERATION_EXPIRED|未知/, `${label}: 应说明已收敛 unknown/过期`);
}

function assertConflictOtherKey(res, label) {
  assertFailureShape(res, { code: 'OPERATION_CONFLICT', status: 409, retryable: false }, label);
}

function assertPendingLedgerRow(db, opId, { actor, key, kind }, label) {
  const row = ledgerRow(db, opId);
  assert.ok(row, `${label}: 缺少 pending ledger 行（op=${opId}）`);
  assert.equal(row.id, opId, `${label}: ledger.id`);
  assert.equal(row.owner_id, actor, `${label}: ledger.owner_id`);
  assert.equal(row.idempotency_key, key, `${label}: ledger.idempotency_key`);
  assert.equal(row.kind, kind, `${label}: ledger.kind`);
  assert.match(String(row.request_hash), /^[0-9a-f]{64}$/, `${label}: ledger.request_hash 必须是 SHA-256 hex`);
  assert.equal(row.status, 'pending', `${label}: crash 后 ledger 必须仍是 pending（无假 succeeded/failed/unknown 回执）`);
  assert.equal(row.result_json, null, `${label}: pending 不得有成功结果/回执（result_json 必须 NULL）`);
  assert.equal(row.error_code, null, `${label}: pending 不得有 error_code`);
  assert.equal(row.error_message, null, `${label}: pending 不得有 error_message`);
  assert.equal(row.attempts, 1, `${label}: attempts 必须是 1`);
  assert.equal(row.created_at, NOW, `${label}: ledger.created_at 应为可信执行时钟 NOW`);
  assert.equal(row.updated_at, NOW, `${label}: ledger.updated_at 应为可信执行时钟 NOW`);
  return row;
}

function assertPendingGet(view, { actor, opId }, label) {
  assert.equal(view.ok, true, `${label}: ok`);
  assert.equal(view.status, 'pending', `${label}: TTL 内 status 必须 pending`);
  assert.equal(view.operationId, opId, `${label}: operationId`);
  assert.equal(view.receipt, null, `${label}: pending 不得有 receipt`);
  assert.equal(view.result, null, `${label}: pending 不得有 result`);
  assert.equal(view.verification, null, `${label}: 未核实前 verification=null`);
  assert.ok(view.record && typeof view.record === 'object', `${label}: 缺少 record`);
  assert.equal(view.record.status, 'pending', `${label}: record.status`);
  assert.equal(view.record.operationId, opId, `${label}: record.operationId`);
  assert.equal(view.record.actor, actor, `${label}: record.actor`);
  assert.equal(view.record.result, null, `${label}: record.result`);
  assert.equal(view.record.errorCode, null, `${label}: record.errorCode`);
  assert.equal(view.record.attempts, 1, `${label}: record.attempts`);
  assert.equal(view.record.createdAt, NOW, `${label}: record.createdAt`);
  assert.equal(view.record.updatedAt, NOW, `${label}: record.updatedAt`);
}

function assertExpiredGet(view, { actor, opId }, label) {
  assert.equal(view.ok, true, `${label}: ok`);
  assert.equal(view.status, 'unknown', `${label}: 超过 TTL get 必须收敛为 unknown`);
  assert.equal(view.operationId, opId, `${label}: operationId`);
  assert.equal(view.receipt, null, `${label}: 过期 unknown 不得有 receipt`);
  assert.deepEqual(view.result, { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' }, `${label}: result 形状`);
  assert.equal(view.verification, null, `${label}: 尚未 reconcile，verification 必须为 null`);
  const rec = view.record;
  assert.ok(rec && typeof rec === 'object', `${label}: 缺少 record`);
  assert.equal(rec.status, 'unknown', `${label}: record.status 必须 unknown`);
  assert.equal(rec.operationId, opId, `${label}: record.operationId`);
  assert.equal(rec.actor, actor, `${label}: record.actor`);
  assert.equal(rec.errorCode, 'OPERATION_EXPIRED', `${label}: record.errorCode`);
  assert.match(rec.errorMessage, /TTL|OPERATION_EXPIRED/, `${label}: record.errorMessage 应说明 TTL 过期`);
  assert.deepEqual(rec.result, view.result, `${label}: record.result 与 result 一致`);
  assert.deepEqual(rec.error, { code: 'OPERATION_EXPIRED', message: rec.errorMessage }, `${label}: record.error 形状`);
  assert.equal(rec.attempts, 1, `${label}: 收敛不得改 attempts`);
  assert.equal(rec.createdAt, NOW, `${label}: 收敛不得改 createdAt`);
  assert.equal(rec.updatedAt, EXPIRED_AT, `${label}: 收敛 updatedAt 必须用可信时钟 at(31)`);
  return rec;
}

function captureExpiredLedger(db, opId, label) {
  const row = ledgerRow(db, opId);
  assert.ok(row, `${label}: get 收敛后缺少 ledger 行`);
  assert.equal(row.status, 'unknown', `${label}: ledger.status 必须已收敛 unknown`);
  assert.equal(row.error_code, 'OPERATION_EXPIRED', `${label}: ledger.error_code`);
  assert.match(row.error_message, /TTL|OPERATION_EXPIRED/, `${label}: ledger.error_message`);
  assert.deepEqual(JSON.parse(row.result_json), { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' }, `${label}: ledger.result_json`);
  assert.equal(row.attempts, 1, `${label}: 收敛不得改 attempts`);
  assert.equal(row.created_at, NOW, `${label}: createdAt 不变`);
  assert.equal(row.updated_at, EXPIRED_AT, `${label}: 收敛 updatedAt=at(31)`);
  return row;
}

function assertCommittedReconcile(payload, { actor, opId, entityId, action, resultingVersion, currentState, currentVersion }, label) {
  const { reconcile, getAfter, retryAfter, retryOtherKey } = payload;
  assert.equal(reconcile.ok, true, `${label}: reconcile.ok：${JSON.stringify(reconcile)}`);
  assert.equal(reconcile.status, 'unknown', `${label}: reconcile.status 必须保持 unknown`);
  assert.equal(reconcile.operationId, opId, `${label}: reconcile.operationId`);
  assert.equal(reconcile.verdict, 'confirmed_committed', `${label}: reconcile.verdict`);
  assert.equal(reconcile.receipt, null, `${label}: 不得凭 reconcile 伪造成功回执`);
  assert.deepEqual(reconcile.result, { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' }, `${label}: reconcile.result`);
  assert.equal(reconcile.record.status, 'unknown', `${label}: ledger 原记录仍 unknown`);
  assert.equal(reconcile.record.errorCode, 'OPERATION_EXPIRED', `${label}: ledger 原记录 errorCode`);
  assert.equal(reconcile.record.updatedAt, EXPIRED_AT, `${label}: reconcile 不得改写 ledger.updatedAt`);
  const v = reconcile.verification;
  assert.ok(v && typeof v === 'object', `${label}: 缺少 verification`);
  assert.equal(v.id, opId, `${label}: verification.id`);
  assert.equal(v.operationId, opId, `${label}: verification.operationId`);
  assert.equal(v.actor, actor, `${label}: verification.actor`);
  assert.equal(v.ownerId, actor, `${label}: verification.ownerId`);
  assert.equal(v.verdict, 'confirmed_committed', `${label}: verification.verdict`);
  assert.equal(v.entityId, entityId, `${label}: verification.entityId`);
  assert.equal(v.resultingVersion, resultingVersion, `${label}: verification.resultingVersion`);
  assert.equal(v.currentState, currentState, `${label}: verification.currentState`);
  assert.equal(v.currentVersion, currentVersion, `${label}: verification.currentVersion`);
  assert.equal(v.verifiedAt, VERIFIED_AT, `${label}: verification.verifiedAt 必须用可信时钟 at(45)`);
  assert.equal(v.evidence.type, 'operation_effect', `${label}: evidence.type 必须 operation_effect`);
  assert.equal(v.evidence.source, 'tomorrow_calendar_operation_effects', `${label}: evidence.source`);
  assert.equal(v.evidence.operationId, opId, `${label}: evidence.operationId`);
  assert.equal(v.evidence.entityId, entityId, `${label}: evidence.entityId`);
  assert.equal(v.evidence.action, action, `${label}: evidence.action`);
  assert.equal(v.evidence.resultingVersion, resultingVersion, `${label}: evidence.resultingVersion`);
  assert.equal(v.evidence.createdAt, NOW, `${label}: evidence.createdAt`);
  assert.deepEqual(v.evidence.effect, { entityId, action, resultingVersion, createdAt: NOW }, `${label}: evidence.effect 快照`);
  assert.equal(v.evidence.currentState, currentState, `${label}: evidence.currentState`);
  assert.equal(v.evidence.currentVersion, currentVersion, `${label}: evidence.currentVersion`);
  assert.equal(v.evidence.currentChanged, false, `${label}: 本次强杀未再改业务实体`);
  assert.equal(v.evidence.entityMissing, false, `${label}: 实体必须仍可读`);
  assert.equal(typeof v.evidence.note, 'string', `${label}: evidence.note 必须是字符串`);
  assert.ok(v.evidence.note.length > 0, `${label}: evidence.note 必须非空`);
  assert.deepEqual(Object.keys(v.evidence).sort(), OPERATION_EFFECT_EVIDENCE_KEYS, `${label}: operation_effect evidence 键集`);
  // getCalendarOperation 返回 ledger 仍 unknown + 最新独立核实。
  assert.equal(getAfter.ok, true, `${label}: getAfter.ok`);
  assert.equal(getAfter.status, 'unknown', `${label}: getAfter.status 仍 unknown（不伪装 succeeded）`);
  assert.equal(getAfter.operationId, opId, `${label}: getAfter.operationId`);
  assert.equal(getAfter.receipt, null, `${label}: getAfter.receipt`);
  assert.deepEqual(getAfter.result, reconcile.result, `${label}: getAfter.result`);
  assert.equal(getAfter.record.status, 'unknown', `${label}: getAfter.record.status`);
  assert.equal(getAfter.record.errorCode, 'OPERATION_EXPIRED', `${label}: getAfter.record.errorCode`);
  assert.equal(getAfter.record.updatedAt, EXPIRED_AT, `${label}: getAfter 不得改 ledger.updatedAt`);
  assert.deepEqual(getAfter.verification, v, `${label}: getCalendarOperation 必须返回最新核实`);
  // 同 key 重试：unknown 重放，不再写；同 opId 新 key：冲突，不写。
  assertUnknownRetry(retryAfter, `${label}: reconcile 后同 key 重试`);
  assertConflictOtherKey(retryOtherKey, `${label}: reconcile 后同 opId 新 key`);
}

function assertNotCommittedReconcile(payload, { actor, opId }, label) {
  const { reconcile, getAfter, retryAfter, retryOtherKey } = payload;
  assert.equal(reconcile.ok, true, `${label}: reconcile.ok：${JSON.stringify(reconcile)}`);
  assert.equal(reconcile.status, 'unknown', `${label}: reconcile.status 必须保持 unknown`);
  assert.equal(reconcile.operationId, opId, `${label}: reconcile.operationId`);
  assert.equal(reconcile.verdict, 'confirmed_not_committed', `${label}: reconcile.verdict`);
  assert.equal(reconcile.receipt, null, `${label}: 不得有成功回执`);
  assert.deepEqual(reconcile.result, { ok: false, code: 'OPERATION_UNKNOWN', cause: 'OPERATION_EXPIRED' }, `${label}: reconcile.result`);
  assert.equal(reconcile.record.status, 'unknown', `${label}: ledger 原记录仍 unknown`);
  assert.equal(reconcile.record.errorCode, 'OPERATION_EXPIRED', `${label}: ledger 原记录 errorCode`);
  assert.equal(reconcile.record.updatedAt, EXPIRED_AT, `${label}: reconcile 不得改写 ledger.updatedAt`);
  const v = reconcile.verification;
  assert.ok(v && typeof v === 'object', `${label}: 缺少 verification`);
  assert.equal(v.id, opId, `${label}: verification.id`);
  assert.equal(v.operationId, opId, `${label}: verification.operationId`);
  assert.equal(v.actor, actor, `${label}: verification.actor`);
  assert.equal(v.ownerId, actor, `${label}: verification.ownerId`);
  assert.equal(v.verdict, 'confirmed_not_committed', `${label}: verification.verdict`);
  assert.equal(v.entityId, null, `${label}: 无 effect 时 verification.entityId 必须 null`);
  assert.equal(v.resultingVersion, null, `${label}: 无 effect 时 verification.resultingVersion 必须 null`);
  assert.equal(v.currentState, null, `${label}: 无 effect 时 verification.currentState 必须 null`);
  assert.equal(v.currentVersion, null, `${label}: 无 effect 时 verification.currentVersion 必须 null`);
  assert.equal(v.verifiedAt, VERIFIED_AT, `${label}: verification.verifiedAt 必须用可信时钟 at(45)`);
  assert.equal(v.evidence.type, 'no_effect', `${label}: evidence.type 必须 no_effect`);
  assert.equal(v.evidence.source, 'tomorrow_calendar_operation_effects', `${label}: evidence.source`);
  assert.equal(v.evidence.operationId, opId, `${label}: evidence.operationId`);
  assert.equal(v.evidence.checkedAt, VERIFIED_AT, `${label}: evidence.checkedAt 必须用可信时钟 at(45)`);
  assert.equal(typeof v.evidence.note, 'string', `${label}: evidence.note 必须是字符串`);
  assert.ok(v.evidence.note.length > 0, `${label}: evidence.note 必须非空`);
  assert.deepEqual(Object.keys(v.evidence).sort(), NO_EFFECT_EVIDENCE_KEYS, `${label}: no_effect evidence 键集`);
  assert.equal(getAfter.ok, true, `${label}: getAfter.ok`);
  assert.equal(getAfter.status, 'unknown', `${label}: getAfter.status 仍 unknown`);
  assert.equal(getAfter.operationId, opId, `${label}: getAfter.operationId`);
  assert.equal(getAfter.receipt, null, `${label}: getAfter.receipt`);
  assert.deepEqual(getAfter.result, reconcile.result, `${label}: getAfter.result`);
  assert.equal(getAfter.record.status, 'unknown', `${label}: getAfter.record.status`);
  assert.equal(getAfter.record.errorCode, 'OPERATION_EXPIRED', `${label}: getAfter.record.errorCode`);
  assert.equal(getAfter.record.updatedAt, EXPIRED_AT, `${label}: getAfter 不得改 ledger.updatedAt`);
  assert.deepEqual(getAfter.verification, v, `${label}: getCalendarOperation 必须返回最新核实`);
  assertUnknownRetry(retryAfter, `${label}: reconcile 后同 key 重试`);
  assertConflictOtherKey(retryOtherKey, `${label}: reconcile 后同 opId 新 key`);
}

function assertVerificationRowMatches(db, opId, expectedEvidence, expected, label) {
  const row = verificationRow(db, opId);
  assert.ok(row, `${label}: 缺少 tomorrow_operation_verifications 行`);
  assert.equal(row.operation_id, opId, `${label}: verification.operation_id`);
  assert.equal(row.owner_id, expected.actor, `${label}: verification.owner_id`);
  assert.equal(row.verdict, expected.verdict, `${label}: verification.verdict`);
  assert.equal(row.entity_id, expected.entityId, `${label}: verification.entity_id`);
  assert.equal(row.resulting_version, expected.resultingVersion, `${label}: verification.resulting_version`);
  assert.equal(row.current_state, expected.currentState, `${label}: verification.current_state`);
  assert.equal(row.current_version, expected.currentVersion, `${label}: verification.current_version`);
  assert.equal(row.verified_at, VERIFIED_AT, `${label}: verification.verified_at`);
  const evidence = JSON.parse(row.evidence_json);
  assert.deepEqual(evidence, expectedEvidence, `${label}: DB evidence_json 必须与 reconcile 返回 evidence 一致`);
  assert.equal(countRows(db, 'tomorrow_operation_verifications'), expected.total ?? 1, `${label}: verification 行数`);
}

// ===========================================================================
// 场景 1：未提交事务被强杀 → 业务行与 effect 一起回滚（无残留）
// ===========================================================================
test('场景1 未提交事务被 SIGKILL：同事务内 060 触发器已生成 effect，强杀后业务行与 effect 均不存在、integrity_check ok', { timeout: 90000 }, async () => {
  const scenario = prepareScenario('s1-uncommitted');
  try {
    const actor = 'crash-s1-actor';
    const opId = 'op-crash-s1';
    const entityId = 'cal-crash-s1-entity';
    const title = '未提交事务（强杀回滚）';
    const { ready, exitInfo } = await runCrashChild({
      scenarioDir: scenario.dir,
      storeDir: scenario.storeDir,
      label: '场景1',
      spec: { mode: 'uncommitted-tx', actor, operationId: opId, entityId, title, startIso: START_ISO, nowIso: NOW },
    });
    // 强杀前：同连接内已看到真实 060 触发器写入的 effect（未提交）。
    assert.equal(ready.phase, 'in-uncommitted-tx-after-trigger', 'READY 时机必须是事务内触发器已生 effect 之后');
    assert.equal(ready.entityId, entityId);
    assert.equal(ready.eventCount, 1, '强杀前同事务内业务行必须可见');
    assert.equal(ready.effectCount, 1, '强杀前同事务内 060 触发器必须已生成 1 条 effect');
    assert.equal(ready.effect.operation_id, opId);
    assert.equal(ready.effect.entity_id, entityId);
    assert.equal(ready.effect.action, 'create');
    assert.equal(ready.effect.resulting_version, 1);
    assert.equal(ready.effect.created_at, NOW);
    assert.equal(ready.journalMode, 'wal', '真实 temp SQLite 使用与生产一致的 WAL');
    // 非优雅退出证据：READY 后 Atomics.wait 永久阻塞，父进程 SIGKILL 并确认 exit。
    assert.equal(exitInfo.signal === 'SIGKILL' || (Number.isInteger(exitInfo.code) && exitInfo.code !== 0), true, `场景1: 子进程必须被强杀退出，实际 ${JSON.stringify(exitInfo)}`);

    // 全新父进程连接：未提交事务已随进程强制终止而回滚，无任何残留。
    withDb(scenario.storeDir, '场景1·强杀后', (db) => {
      assertReal060Schema(db, '场景1·强杀后');
      assertIntegrityOk(db, '场景1·强杀后');
      assert.equal(eventRow(db, entityId), undefined, '未提交业务行不得存在（强杀回滚）');
      assert.equal(effectRow(db, opId), undefined, '未提交事务内写入的 effect 必须随业务事务一起回滚');
      assert.deepEqual(listEvents(db, actor), [], '该 owner 不得有任何 schedule event 残留');
      assert.deepEqual(listEffects(db), [], 'effect 表不得有任何残留');
      assert.deepEqual(listLedger(db), [], '未提交事务场景未写 ledger，不得有残留账本');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 0, 'schedule_events 必须为空');
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 0, 'effects 必须为空');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 0, 'ledger 必须为空');
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, 'verifications 必须为空');
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_schedule_events WHERE operation_id = ?').get(opId).c, 0, '不得按 operation_id 查到业务行');
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_calendar_operation_effects WHERE operation_id = ?').get(opId).c, 0, '不得按 operation_id 查到 effect');
    });
  } finally {
    cleanupScenario(scenario);
  }
});

// ===========================================================================
// 场景 2：真实 create 已提交、ledger 完成前强杀 → event+effect 在；ledger pending → get unknown → reconcile committed
// ===========================================================================
test('场景2 create 提交后 ledger 完成前被 SIGKILL：恰好 1 event+1 effect 存在、ledger pending 无假回执；超 TTL get→unknown；reconcile→confirmed_committed（operation_effect），不重复写', { timeout: 90000 }, async () => {
  const scenario = prepareScenario('s2-create-committed');
  try {
    const actor = 'crash-s2-actor';
    const opId = 'op-crash-s2';
    const key = 'key-crash-s2';
    const title = '提交后账本未完成即强杀';
    const input = { title, start: START };
    const { ready } = await runCrashChild({
      scenarioDir: scenario.dir,
      storeDir: scenario.storeDir,
      label: '场景2',
      spec: { mode: 'create-after-write', actor, operationId: opId, idempotencyKey: key, input, nowIso: NOW, nowMs: NOW_MS },
    });
    assert.equal(ready.phase, 'after-insert-committed', 'READY 必须在真实 insertScheduleEvent 返回（事务已提交）之后、kernel 写账本之前');
    assert.equal(ready.operationId, opId);
    assert.equal(ready.version, 1);
    assert.equal(ready.title, title);
    assert.ok(typeof ready.entityId === 'string' && ready.entityId.length > 0, 'READY 必须带真实实体 id');
    const entityId = ready.entityId;

    let eventsSnap;
    let effectsSnap;
    // ── 强杀后（全新连接）：业务行 + effect 已持久化，ledger 停在 pending ──
    withDb(scenario.storeDir, '场景2·强杀后', (db) => {
      assertReal060Schema(db, '场景2·强杀后');
      assertIntegrityOk(db, '场景2·强杀后');
      const events = listEvents(db, actor);
      assert.equal(events.length, 1, '强杀后必须恰好 1 条 schedule event');
      const ev = events[0];
      assert.equal(ev.id, entityId);
      assert.equal(ev.title, title);
      assert.equal(ev.start_at, START_ISO);
      assert.equal(ev.end_at, null);
      assert.equal(ev.all_day, 0);
      assert.equal(ev.location, null);
      assert.equal(ev.repeat_rule, null);
      assert.equal(ev.reminders_json, '[]');
      assert.equal(ev.owner_id, actor);
      assert.equal(ev.time_zone, 'Asia/Shanghai');
      assert.equal(ev.version, 1);
      assert.equal(ev.created_at, NOW);
      assert.equal(ev.updated_at, NOW);
      assert.equal(ev.deleted_at, null);
      assert.equal(ev.operation_id, opId, '业务行 provenance 必须记录本次 operation_id');
      assert.equal(ev.operation_action, 'create', '业务行 provenance 必须记录 action=create');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1, '全局只应有 1 条 schedule event');
      const effects = listEffects(db);
      assert.deepEqual(effects, [{ operation_id: opId, entity_id: entityId, action: 'create', resulting_version: 1, created_at: NOW }], '强杀后必须恰好 1 条对应 effect（create/version=1）');
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1);
      // 账本：真实 pending，无 succeeded 结果/回执（不是假回执）。
      assertPendingLedgerRow(db, opId, { actor, key, kind: 'calendar.create' }, '场景2·强杀后');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1, '恰好 1 条 ledger 记录');
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, '崩溃后尚无核实记录');
      eventsSnap = events;
      effectsSnap = effects;
    });

    const verifySpec = {
      actor, operationId: opId, idempotencyKey: key, kind: 'create', input,
      nowIso: NOW, entityId,
      freshMs: FRESH_MS, expiredMs: EXPIRED_MS, verifiedMs: VERIFIED_MS, afterMs: AFTER_MS,
    };

    // ── 全新验证子进程（新连接）：TTL 内 pending 重试不重复写；超 TTL get 收敛 unknown ──
    const getPayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景2·get 验证子进程', phase: 'get', spec: verifySpec });
    assert.equal(getPayload.phase, 'get');
    assertPendingRetry(getPayload.retryFresh, '场景2: TTL 内同 key 重试');
    assertPendingGet(getPayload.getFresh, { actor, opId }, '场景2: TTL 内 get');
    assertExpiredGet(getPayload.getExpired, { actor, opId }, '场景2: 超 TTL get');

    let expiredLedger;
    let expiredLedgerFull;
    withDb(scenario.storeDir, '场景2·get 后', (db) => {
      assertIntegrityOk(db, '场景2·get 后');
      expiredLedger = captureExpiredLedger(db, opId, '场景2·get 后');
      assert.equal(expiredLedger.kind, 'calendar.create');
      assert.equal(expiredLedger.owner_id, actor);
      assert.equal(expiredLedger.idempotency_key, key);
      expiredLedgerFull = { ...expiredLedger };
      // get 只做 pending→unknown 收敛：业务行/effect 不变，不写核实，不新增账本。
      assert.deepEqual(listEvents(db, actor), eventsSnap, 'get 不得改变业务行');
      assert.deepEqual(listEffects(db), effectsSnap, 'get 不得改变 effect');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, '仅 get 收敛不得写核实');
      assert.equal(eventRow(db, entityId).version, 1);
      assert.equal(eventRow(db, entityId).operation_id, opId);
    });
    assert.equal(expiredLedgerFull.status, 'unknown');

    // ── 再开全新验证子进程：reconcile 核实 → get 读核实 → 同 key 重试 → 同 opId 新 key ──
    const reconcilePayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景2·reconcile 验证子进程', phase: 'reconcile', spec: verifySpec });
    assert.equal(reconcilePayload.phase, 'reconcile');
    assertCommittedReconcile(reconcilePayload, {
      actor, opId, entityId, action: 'create', resultingVersion: 1, currentState: 'active', currentVersion: 1,
    }, '场景2');
    assert.match(reconcilePayload.reconcile.verification.evidence.note, /active 且版本/, '场景2: active 且版本一致时 evidence.note 语义');

    withDb(scenario.storeDir, '场景2·reconcile 后', (db) => {
      assertIntegrityOk(db, '场景2·reconcile 后');
      // reconcile 绝不改写 ledger：与 get 收敛后的记录逐字段一致。
      assert.deepEqual(ledgerRow(db, opId), expiredLedgerFull, 'reconcile 不得改写 ledger（status/result/error/updatedAt/attempts 全不变）');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1, '不得新增账本记录');
      // 不写业务、不增删 effect：数量与版本不因 reconcile / 重试改变。
      assert.deepEqual(listEvents(db, actor), eventsSnap, 'reconcile 与重试不得改变业务行（仍恰好 1 行，version=1）');
      assert.deepEqual(listEffects(db), effectsSnap, 'reconcile 与重试不得产生第二 effect');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1);
      assert.equal(eventRow(db, entityId).version, 1, '同 key 重试不得重建/改版本');
      assert.equal(eventRow(db, entityId).operation_id, opId);
      assertVerificationRowMatches(db, opId, reconcilePayload.reconcile.verification.evidence, {
        actor, verdict: 'confirmed_committed', entityId, resultingVersion: 1, currentState: 'active', currentVersion: 1, total: 1,
      }, '场景2');
    });
  } finally {
    cleanupScenario(scenario);
  }
});

// ===========================================================================
// 场景 3：ledger pending 后、业务写前强杀 → 无 event/effect；reconcile → confirmed_not_committed（no_effect）
// ===========================================================================
test('场景3 ledger pending 后业务写前被 SIGKILL：无 event/effect、ledger pending；超 TTL get→unknown；reconcile→confirmed_not_committed（no_effect），同 key 重试不写业务', { timeout: 90000 }, async () => {
  const scenario = prepareScenario('s3-before-write');
  try {
    const actor = 'crash-s3-actor';
    const opId = 'op-crash-s3';
    const key = 'key-crash-s3';
    const title = '账本 pending 后写前强杀';
    const input = { title, start: START };
    const { ready } = await runCrashChild({
      scenarioDir: scenario.dir,
      storeDir: scenario.storeDir,
      label: '场景3',
      spec: { mode: 'create-before-write', actor, operationId: opId, idempotencyKey: key, input, nowIso: NOW, nowMs: NOW_MS },
    });
    assert.equal(ready.phase, 'before-insert-call', 'READY 必须在调用真实 insertScheduleEvent 之前（ledger 已 pending）');

    // ── 强杀后（全新连接）：ledger pending，但业务行与 effect 均不存在 ──
    withDb(scenario.storeDir, '场景3·强杀后', (db) => {
      assertReal060Schema(db, '场景3·强杀后');
      assertIntegrityOk(db, '场景3·强杀后');
      assertPendingLedgerRow(db, opId, { actor, key, kind: 'calendar.create' }, '场景3·强杀后');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1, '恰好 1 条 pending ledger');
      assert.deepEqual(listEvents(db, actor), [], '业务写尚未发生：不得有 schedule event');
      assert.deepEqual(listEffects(db), [], '业务写尚未发生：不得有 effect');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 0);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 0);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0);
    });

    const verifySpec = {
      actor, operationId: opId, idempotencyKey: key, kind: 'create', input,
      nowIso: NOW, entityId: null,
      freshMs: FRESH_MS, expiredMs: EXPIRED_MS, verifiedMs: VERIFIED_MS, afterMs: AFTER_MS,
    };

    // ── 全新验证子进程：TTL 内重试仍 pending 且不写；超 TTL get 收敛 unknown ──
    const getPayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景3·get 验证子进程', phase: 'get', spec: verifySpec });
    assert.equal(getPayload.phase, 'get');
    assertPendingRetry(getPayload.retryFresh, '场景3: TTL 内同 key 重试');
    assertPendingGet(getPayload.getFresh, { actor, opId }, '场景3: TTL 内 get');
    assertExpiredGet(getPayload.getExpired, { actor, opId }, '场景3: 超 TTL get');

    let expiredLedgerFull;
    withDb(scenario.storeDir, '场景3·get 后', (db) => {
      assertIntegrityOk(db, '场景3·get 后');
      const expiredLedger = captureExpiredLedger(db, opId, '场景3·get 后');
      assert.equal(expiredLedger.kind, 'calendar.create');
      assert.equal(expiredLedger.owner_id, actor);
      assert.equal(expiredLedger.idempotency_key, key);
      expiredLedgerFull = { ...expiredLedger };
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, '仅 get 收敛不得写核实');
      assert.deepEqual(listEvents(db, actor), [], 'get 不得写业务行');
      assert.deepEqual(listEffects(db), [], 'get 不得产生 effect');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 0);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 0);
    });

    // ── 全新验证子进程：reconcile 依「无 effect」判 confirmed_not_committed，绝不凭无行推断/补写 ──
    const reconcilePayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景3·reconcile 验证子进程', phase: 'reconcile', spec: verifySpec });
    assert.equal(reconcilePayload.phase, 'reconcile');
    assertNotCommittedReconcile(reconcilePayload, { actor, opId }, '场景3');

    withDb(scenario.storeDir, '场景3·reconcile 后', (db) => {
      assertIntegrityOk(db, '场景3·reconcile 后');
      assert.deepEqual(ledgerRow(db, opId), expiredLedgerFull, 'reconcile 不得改写 ledger（与 get 收敛后的记录逐字段一致）');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1, '不得新增账本记录');
      // 核实与同 key / 同 opId 新 key 重试都不得写业务或 effect。
      assert.deepEqual(listEvents(db, actor), [], 'reconcile 与重试不得写任何业务行');
      assert.deepEqual(listEffects(db), [], 'reconcile 与重试不得产生任何 effect');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 0);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 0);
      assertVerificationRowMatches(db, opId, reconcilePayload.reconcile.verification.evidence, {
        actor, verdict: 'confirmed_not_committed', entityId: null, resultingVersion: null, currentState: null, currentVersion: null, total: 1,
      }, '场景3');
    });
  } finally {
    cleanupScenario(scenario);
  }
});

// ===========================================================================
// 场景 4（可选推荐）：真实 update 提交后强杀 → AFTER UPDATE OF operation_id 触发器 effect(action=update/version=2)
// ===========================================================================
test('场景4 update 提交后账本完成前被 SIGKILL：AFTER UPDATE OF operation_id 触发器生成 update/resultingVersion=2 effect；ledger pending→unknown→reconcile confirmed_committed，业务版本不重复 +1', { timeout: 120000 }, async () => {
  const scenario = prepareScenario('s4-update-committed');
  try {
    const actor = 'crash-s4-actor';
    const baseOpId = 'op-crash-s4-base';
    const baseKey = 'key-crash-s4-base';
    const opId = 'op-crash-s4-update';
    const key = 'key-crash-s4-update';
    const titleBefore = '强杀更新前';
    const titleAfter = '强杀更新后（已提交）';
    const input = { title: titleBefore, start: START };
    const patch = { title: titleAfter };
    const { ready } = await runCrashChild({
      scenarioDir: scenario.dir,
      storeDir: scenario.storeDir,
      label: '场景4',
      spec: {
        mode: 'update-after-write', actor,
        baseOperationId: baseOpId, baseIdempotencyKey: baseKey, input,
        operationId: opId, idempotencyKey: key, patch, expectedVersion: 1,
        nowIso: NOW, nowMs: NOW_MS,
      },
    });
    assert.equal(ready.phase, 'after-update-committed', 'READY 必须在真实 updateScheduleEvent 提交返回后、kernel 写账本前');
    assert.equal(ready.operationId, opId);
    assert.equal(ready.version, 2, '真实 update 成功后 version 必须 +1 为 2');
    assert.equal(ready.title, titleAfter);
    assert.ok(typeof ready.entityId === 'string' && ready.entityId.length > 0);
    const entityId = ready.entityId;

    let eventsSnap;
    let effectsSnap;
    let baseLedgerSnap;
    withDb(scenario.storeDir, '场景4·强杀后', (db) => {
      assertReal060Schema(db, '场景4·强杀后');
      assertIntegrityOk(db, '场景4·强杀后');
      const events = listEvents(db, actor);
      assert.equal(events.length, 1, 'update 强杀后必须恰好 1 条 schedule event');
      const ev = events[0];
      assert.equal(ev.id, entityId);
      assert.equal(ev.title, titleAfter, '已提交的 update 必须生效');
      assert.equal(ev.start_at, START_ISO);
      assert.equal(ev.version, 2, '业务行 version 必须为 2');
      assert.equal(ev.operation_id, opId, '业务行 provenance 必须改为本次 update operation_id');
      assert.equal(ev.operation_action, 'update', '业务行 provenance 必须为 update');
      assert.equal(ev.created_at, NOW);
      assert.equal(ev.updated_at, NOW);
      assert.equal(ev.deleted_at, null);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1);
      assert.deepEqual(effectRow(db, baseOpId), { operation_id: baseOpId, entity_id: entityId, action: 'create', resulting_version: 1, created_at: NOW }, '基线 create effect 必须保留');
      assert.deepEqual(effectRow(db, opId), { operation_id: opId, entity_id: entityId, action: 'update', resulting_version: 2, created_at: NOW }, 'AFTER UPDATE OF operation_id 触发器必须生成 action=update / resultingVersion=2 的 effect');
      const effects = listEffects(db);
      assert.equal(effects.length, 2, '恰好 2 条 effect（基线 create + 本次 update）');
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 2);
      // 基线账本 succeeded 保留；本次 update 账本 pending。
      const baseRow = ledgerRow(db, baseOpId);
      assert.ok(baseRow, '基线 ledger 必须存在');
      assert.equal(baseRow.status, 'succeeded');
      assert.equal(baseRow.owner_id, actor);
      assert.equal(baseRow.idempotency_key, baseKey);
      assert.equal(baseRow.kind, 'calendar.create');
      const baseResult = JSON.parse(baseRow.result_json);
      assert.equal(baseResult.ok, true);
      assert.equal(baseResult.receipt.operationId, baseOpId);
      assert.equal(baseResult.receipt.entityId, entityId);
      assert.equal(baseResult.receipt.version, 1);
      assert.equal(baseRow.error_code, null);
      assert.equal(baseRow.attempts, 1);
      assert.equal(baseRow.created_at, NOW);
      assert.equal(baseRow.updated_at, NOW);
      baseLedgerSnap = { ...baseRow };
      assertPendingLedgerRow(db, opId, { actor, key, kind: 'calendar.update' }, '场景4·强杀后');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 2, '恰好 2 条 ledger（基线 succeeded + update pending）');
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0);
      eventsSnap = events;
      effectsSnap = effects;
    });

    const verifySpec = {
      actor, operationId: opId, idempotencyKey: key, kind: 'update',
      entityId, patch, expectedVersion: 1, nowIso: NOW,
      freshMs: FRESH_MS, expiredMs: EXPIRED_MS, verifiedMs: VERIFIED_MS, afterMs: AFTER_MS,
    };

    const getPayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景4·get 验证子进程', phase: 'get', spec: verifySpec });
    assert.equal(getPayload.phase, 'get');
    assertPendingRetry(getPayload.retryFresh, '场景4: TTL 内同 key update 重试');
    assertPendingGet(getPayload.getFresh, { actor, opId }, '场景4: TTL 内 get');
    assertExpiredGet(getPayload.getExpired, { actor, opId }, '场景4: 超 TTL get');

    let expiredLedgerFull;
    withDb(scenario.storeDir, '场景4·get 后', (db) => {
      assertIntegrityOk(db, '场景4·get 后');
      const expiredLedger = captureExpiredLedger(db, opId, '场景4·get 后');
      assert.equal(expiredLedger.kind, 'calendar.update');
      assert.equal(expiredLedger.owner_id, actor);
      assert.equal(expiredLedger.idempotency_key, key);
      expiredLedgerFull = { ...expiredLedger };
      assert.deepEqual(ledgerRow(db, baseOpId), baseLedgerSnap, '基线 succeeded 账本不得被本次 get/收敛改写');
      assert.deepEqual(listEvents(db, actor), eventsSnap, 'get 不得改变业务行（version 仍 2）');
      assert.deepEqual(listEffects(db), effectsSnap, 'get 不得改变 effect');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 2);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0);
      assert.equal(eventRow(db, entityId).version, 2);
      assert.equal(eventRow(db, entityId).title, titleAfter);
    });

    const reconcilePayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景4·reconcile 验证子进程', phase: 'reconcile', spec: verifySpec });
    assert.equal(reconcilePayload.phase, 'reconcile');
    assertCommittedReconcile(reconcilePayload, {
      actor, opId, entityId, action: 'update', resultingVersion: 2, currentState: 'active', currentVersion: 2,
    }, '场景4');
    assert.match(reconcilePayload.reconcile.verification.evidence.note, /active 且版本/, '场景4: active 且版本一致时 evidence.note 语义');

    withDb(scenario.storeDir, '场景4·reconcile 后', (db) => {
      assertIntegrityOk(db, '场景4·reconcile 后');
      assert.deepEqual(ledgerRow(db, opId), expiredLedgerFull, 'reconcile 不得改写 update ledger（逐字段一致）');
      assert.deepEqual(ledgerRow(db, baseOpId), baseLedgerSnap, '基线 succeeded 账本必须保持不变');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 2, '不得新增账本记录');
      assert.deepEqual(listEvents(db, actor), eventsSnap, 'reconcile 与重试不得改变业务行');
      assert.deepEqual(listEffects(db), effectsSnap, 'reconcile 与重试不得增删 effect');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 2, '不得产生第二 update effect');
      const ev = eventRow(db, entityId);
      assert.equal(ev.version, 2, '同 key 重试 / 同 opId 新 key 均不得让 version 再次 +1');
      assert.equal(ev.title, titleAfter);
      assert.equal(ev.operation_id, opId, 'provenance 仍指向本次 update');
      assert.equal(ev.operation_action, 'update');
      assertVerificationRowMatches(db, opId, reconcilePayload.reconcile.verification.evidence, {
        actor, verdict: 'confirmed_committed', entityId, resultingVersion: 2, currentState: 'active', currentVersion: 2, total: 1,
      }, '场景4');
    });
  } finally {
    cleanupScenario(scenario);
  }
});

// ===========================================================================
// 场景 5（补充）：真实 cancel（软删）提交后强杀 → AFTER UPDATE OF operation_id 触发器 effect(action=cancel/version=2)
// ===========================================================================
test('场景5 cancel（软删）提交后账本完成前被 SIGKILL：真实 deleted_at+version=2 生效、触发器 effect(action=cancel/resultingVersion=2)；ledger pending→unknown→reconcile confirmed_committed（currentState=deleted），不重复写', { timeout: 120000 }, async () => {
  const scenario = prepareScenario('s5-cancel-committed');
  try {
    const actor = 'crash-s5-actor';
    const baseOpId = 'op-crash-s5-base';
    const baseKey = 'key-crash-s5-base';
    const opId = 'op-crash-s5-cancel';
    const key = 'key-crash-s5-cancel';
    const title = '强杀取消前';
    const input = { title, start: START };
    const { ready } = await runCrashChild({
      scenarioDir: scenario.dir,
      storeDir: scenario.storeDir,
      label: '场景5',
      spec: {
        mode: 'cancel-after-write', actor,
        baseOperationId: baseOpId, baseIdempotencyKey: baseKey, input,
        operationId: opId, idempotencyKey: key, expectedVersion: 1,
        nowIso: NOW, nowMs: NOW_MS,
      },
    });
    assert.equal(ready.phase, 'after-cancel-committed', 'READY 必须在真实 softDeleteScheduleEvent 提交返回后、kernel 写账本前');
    assert.equal(ready.operationId, opId);
    assert.equal(ready.version, 2, '真实 cancel 成功后 version 必须 +1 为 2');
    assert.equal(ready.deletedAt, NOW);
    assert.ok(typeof ready.entityId === 'string' && ready.entityId.length > 0);
    const entityId = ready.entityId;

    let eventsSnap;
    let effectsSnap;
    let baseLedgerSnap;
    withDb(scenario.storeDir, '场景5·强杀后', (db) => {
      assertReal060Schema(db, '场景5·强杀后');
      assertIntegrityOk(db, '场景5·强杀后');
      const events = listEvents(db, actor);
      assert.equal(events.length, 1, 'cancel 强杀后仍应存在该行（软删，不物理删除）');
      const ev = events[0];
      assert.equal(ev.id, entityId);
      assert.equal(ev.title, title);
      assert.equal(ev.deleted_at, NOW, '软删 deleted_at 必须已提交');
      assert.equal(ev.updated_at, NOW);
      assert.equal(ev.created_at, NOW);
      assert.equal(ev.version, 2, '业务行 version 必须为 2');
      assert.equal(ev.operation_id, opId, '业务行 provenance 必须改为本次 cancel operation_id');
      assert.equal(ev.operation_action, 'cancel', '业务行 provenance 必须为 cancel');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1);
      assert.deepEqual(effectRow(db, baseOpId), { operation_id: baseOpId, entity_id: entityId, action: 'create', resulting_version: 1, created_at: NOW }, '基线 create effect 必须保留');
      assert.deepEqual(effectRow(db, opId), { operation_id: opId, entity_id: entityId, action: 'cancel', resulting_version: 2, created_at: NOW }, 'AFTER UPDATE OF operation_id 触发器必须生成 action=cancel / resultingVersion=2 的 effect');
      const effects = listEffects(db);
      assert.equal(effects.length, 2, '恰好 2 条 effect（基线 create + 本次 cancel）');
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 2);
      const baseRow = ledgerRow(db, baseOpId);
      assert.ok(baseRow, '基线 ledger 必须存在');
      assert.equal(baseRow.status, 'succeeded');
      assert.equal(baseRow.owner_id, actor);
      assert.equal(baseRow.idempotency_key, baseKey);
      assert.equal(baseRow.kind, 'calendar.create');
      const baseResult = JSON.parse(baseRow.result_json);
      assert.equal(baseResult.ok, true);
      assert.equal(baseResult.receipt.entityId, entityId);
      assert.equal(baseResult.receipt.version, 1);
      baseLedgerSnap = { ...baseRow };
      assertPendingLedgerRow(db, opId, { actor, key, kind: 'calendar.cancel' }, '场景5·强杀后');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 2, '恰好 2 条 ledger（基线 succeeded + cancel pending）');
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0);
      eventsSnap = events;
      effectsSnap = effects;
    });

    const verifySpec = {
      actor, operationId: opId, idempotencyKey: key, kind: 'cancel',
      entityId, expectedVersion: 1, nowIso: NOW,
      freshMs: FRESH_MS, expiredMs: EXPIRED_MS, verifiedMs: VERIFIED_MS, afterMs: AFTER_MS,
    };

    const getPayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景5·get 验证子进程', phase: 'get', spec: verifySpec });
    assert.equal(getPayload.phase, 'get');
    assertPendingRetry(getPayload.retryFresh, '场景5: TTL 内同 key cancel 重试');
    assertPendingGet(getPayload.getFresh, { actor, opId }, '场景5: TTL 内 get');
    assertExpiredGet(getPayload.getExpired, { actor, opId }, '场景5: 超 TTL get');

    let expiredLedgerFull;
    withDb(scenario.storeDir, '场景5·get 后', (db) => {
      assertIntegrityOk(db, '场景5·get 后');
      const expiredLedger = captureExpiredLedger(db, opId, '场景5·get 后');
      assert.equal(expiredLedger.kind, 'calendar.cancel');
      assert.equal(expiredLedger.owner_id, actor);
      assert.equal(expiredLedger.idempotency_key, key);
      expiredLedgerFull = { ...expiredLedger };
      assert.deepEqual(ledgerRow(db, baseOpId), baseLedgerSnap, '基线 succeeded 账本不得被本次 get/收敛改写');
      assert.deepEqual(listEvents(db, actor), eventsSnap, 'get 不得改变业务行（仍软删、version 2）');
      assert.deepEqual(listEffects(db), effectsSnap, 'get 不得改变 effect');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 2);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0);
      assert.equal(eventRow(db, entityId).deleted_at, NOW);
      assert.equal(eventRow(db, entityId).version, 2);
    });

    const reconcilePayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: '场景5·reconcile 验证子进程', phase: 'reconcile', spec: verifySpec });
    assert.equal(reconcilePayload.phase, 'reconcile');
    assertCommittedReconcile(reconcilePayload, {
      actor, opId, entityId, action: 'cancel', resultingVersion: 2, currentState: 'deleted', currentVersion: 2,
    }, '场景5');
    assert.match(reconcilePayload.reconcile.verification.evidence.note, /已软删/, '场景5: 实体已软删但版本一致时 evidence.note 语义');

    withDb(scenario.storeDir, '场景5·reconcile 后', (db) => {
      assertIntegrityOk(db, '场景5·reconcile 后');
      assert.deepEqual(ledgerRow(db, opId), expiredLedgerFull, 'reconcile 不得改写 cancel ledger（逐字段一致）');
      assert.deepEqual(ledgerRow(db, baseOpId), baseLedgerSnap, '基线 succeeded 账本必须保持不变');
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 2, '不得新增账本记录');
      assert.deepEqual(listEvents(db, actor), eventsSnap, 'reconcile 与重试不得改变业务行');
      assert.deepEqual(listEffects(db), effectsSnap, 'reconcile 与重试不得增删 effect');
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 2, '不得产生第二 cancel effect');
      const ev = eventRow(db, entityId);
      assert.equal(ev.deleted_at, NOW, '软删状态不得回退');
      assert.equal(ev.version, 2, '同 key 重试 / 同 opId 新 key 均不得让 version 再次 +1');
      assert.equal(ev.operation_id, opId, 'provenance 仍指向本次 cancel');
      assert.equal(ev.operation_action, 'cancel');
      assertVerificationRowMatches(db, opId, reconcilePayload.reconcile.verification.evidence, {
        actor, verdict: 'confirmed_committed', entityId, resultingVersion: 2, currentState: 'deleted', currentVersion: 2, total: 1,
      }, '场景5');
    });
  } finally {
    cleanupScenario(scenario);
  }
});

// 清理：任何残留子进程强制终止；测试 temp 根目录递归删除（含临时 child 脚本、SQLite/WAL/SHM、spec/result）。
test.after(() => {
  for (const state of activeChildren) terminateStray(state);
  try {
    fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch { /* 测试 temp 清理失败不应掩盖断言结果；OS 临时目录会回收 */ }
});
