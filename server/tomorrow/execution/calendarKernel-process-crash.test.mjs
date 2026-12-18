// calendarKernel-process-crash.test.mjs —— P0 证据：060 原子 effect 的真实子进程恢复测试（task-94 强杀 + task-95 TTL 慢执行竞态 + task-96 同 key 多进程并发 + task-102 跨进程 Batch 部分失败/乱序重试）。
//
// 目标：不注入 fake 假崩溃，而是真正 spawn 子进程、真实 temp SQLite、真实迁移 058/059/060/061 及 060 触发器、
// 真实 eventStore / calendarKernel / operationLedger；场景 1–5 在关键时点用 SIGKILL 强制终止子进程，场景 6 为
// 「慢执行者在 TTL 超时核实后才迟到提交」竞态（不 kill）；场景 7 为 N 个真实子进程对同一 actor/opId/key/input
// 同时调用 createCalendarItem 的同 key 并发（不 kill，等统一 GO 放行）；场景 8 为真实跨进程 executeCalendarActions
// 批量部分失败/乱序重试/单项修正（不 kill，每轮全新子进程）；均由父进程用全新 SQLite 连接检查恢复/最终结果。
//
// 真实进程退出（场景 1–5 证明的事实）：
//   · 每个场景独立 mkdtemp 临时目录；STORE_DATA_DIR 指向该目录，绝不触仓库 data/、生产数据或网络。
//   · 子进程脚本写入测试 temp（不进入仓库，也不进入运行时/layer 模块图），用绝对 file URL 引用真实生产模块。
//   · 子进程在完成关键步骤后原子落 READY 标记（含自身 pid），随后在 Atomics.wait 上永久阻塞——不注册任何
//     优雅退出钩子，也没有“模拟崩溃”的抛错分支；父进程核对 pid 后调用 child.kill('SIGKILL') 并等待 exit 事件。
//   · 场景 1 子进程在 BEGIN IMMEDIATE 未提交事务内用裸 INSERT（不经 eventStore 的 effect 兜底）触发真实的
//     AFTER INSERT 060 触发器；同连接内立即查到 effect=1，READY 后被强杀。父进程新连接看到业务行与 effect 均为 0。
//   · 场景 2/3/4/5 在真实 kernel 写入口上包装真实 store 方法，分别在「真实写入已提交并返回后」/「调用真实写入前」
//     READY 并阻塞，父进程强杀。kill 后 SQLite 使用与生产一致的 WAL + synchronous=NORMAL，新连接自动恢复/忽略
//     未提交 WAL 帧。
//   · 场景 6（非强杀；真实慢执行者竞态）：子进程在 ledger pending 后、真实 insert 前 READY 并同步轮询 GO（Atomics.wait
//     小间隔，带超时）；父进程在子仍暂停时用 NOW+31s get→unknown、reconcile→confirmed_not_committed/no_effect，再写 GO
//     放行；子进程用固定 deps.clock NOW（exec2 合法）继续真实 insert→业务+effect 提交，因 ledger 已是 unknown 终态，
//     kernel 返回 OPERATION_UNKNOWN 409（terminal_conflict，绝不假成功）；父进程再用 NOW+45s reconcile→confirmed_committed
//     覆盖旧核实（仍 1 行），ledger 保持 unknown/OPERATION_EXPIRED 不变。
//   · 场景 7（非强杀；真实多进程同 key 并发）：先用独立初始化子进程在 temp SQLite 上完成真实迁移/seed；再逐个 spawn
//     N 个真实子进程并等待各自 READY。每个 child 在 READY 前先在自己的真实连接上 ensureSqlite 预热（migrate/seed/
//     backfill/ingest）——实测若由 GO 后首个 beginOperation 懒初始化或同时冷启动，会先因每进程首次 ensure 写 /
//     sqlite.js connect() 的 `PRAGMA journal_mode=WAL`（在 busy_timeout 之前）争锁而出现 STORAGE_BUSY 503 / database is
//     locked（与同 key 并发本身无关，属冷启动观察；本测试选择在 READY 前预热以聚焦 create 并发窗口，未放宽断言）。
//     全部 child 同时存活并轮询同一 GO 文件；父确认 READY 且存活后原子写 GO 同时放行（Atomics.wait 小轮询+超时），
//     固定 deps.clock NOW 同时调用真实 createCalendarItem。每个 child 把完整 create 结果写结果文件后正常退出。
//     断言只发生一次真实写入：event=1、effect=1、ledger=1 succeeded；所有 ok:true 回执同一 entityId/version=1 且
//     恰有 1 个 replay:false；任何非 OPERATION_PENDING 的失败（UNKNOWN/STORAGE_ERROR/STORAGE_BUSY 等）都如实让测试
//     失败并在诊断中给出分布，绝不放宽；OPERATION_PENDING 409 retryable:true 的 child 之后逐个（全新子进程）同 key
//     重试应收敛为 success replay:true 且不新写；最终再同 key 重试同样 replay 同一 entityId/version，同 opId 新 key
//     →OPERATION_CONFLICT 不写。
//   · 场景 8（非强杀；真实跨进程 Batch）：每轮用全新子进程 + 全新 SQLite 连接调用真实 executeCalendarActions，固定
//     deps.clock NOW（合法未来 start）。轮 1 显式项级 opId/key：[A 成功, B 缺 start 失败(TIME_MISSING), C 成功] →
//     status partial、succeeded 2 / failed 1；A/C 各 1 event+effect+succeeded ledger，B 无 event/effect、ledger failed。
//     轮 2 新进程乱序 [C, A, B-fixed（新 opId/key + 完整 start）] → succeeded；C/A replay:true 同 entity/version=1，
//     B-fixed replay:false 新 entity；3 event/3 effect/4 ledger。轮 3a 新进程重放轮 2 整批 → 全部 replay:true 不新写；
//     轮 3b 新进程重发轮 1 原批 [A,B,C] → A/C replay:true 同 entity，B 旧 failed replay（TIME_MISSING）不改 DB；
//     最终 snapshot 与轮 2 后逐字段一致（event/effect/ledger/verification 全部不变，attempts/updated_at 不变）。
//   · 各阶段之后的 getCalendarOperation / reconcileCalendarOperation / 同 key 重试均在「全新子进程 + 全新连接」里执行，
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
  'function publish(payload) {',
  '  // 原子发布 READY（先写临时文件再 rename，父进程不会读到半截 JSON）。',
  '  const target = spec.readyFile;',
  '  fs.writeFileSync(target + ".tmp", JSON.stringify({ ...payload, mode: spec.mode, pid: process.pid }));',
  '  fs.renameSync(target + ".tmp", target);',
  '}',
  'function mark(payload) {',
  '  publish(payload);',
  '  blockForever();',
  '}',
  'function waitForGo() {',
  '  // 慢执行者模式（非强杀）：同步轮询 GO 文件（Atomics.wait 小间隔），不退出、不永久阻塞；自带超时防 forever wait。',
  '  if (typeof spec.goFile !== "string" || !spec.goFile) throw new Error("slow mode requires goFile");',
  '  const waitMs = Number.isFinite(spec.waitTimeoutMs) && spec.waitTimeoutMs > 0 ? spec.waitTimeoutMs : 60000;',
  '  const deadline = Date.now() + waitMs;',
  '  const sleeper = new Int32Array(new SharedArrayBuffer(4));',
  '  while (!fs.existsSync(spec.goFile)) {',
  '    if (Date.now() > deadline) throw new Error("SLOW_CHILD_GO_TIMEOUT after " + waitMs + "ms");',
  '    Atomics.wait(sleeper, 0, 0, 15);',
  '  }',
  '}',
  'async function main() {',
  "  if (spec.mode === 'init-db') {",
  '    // 场景 7 预初始化：由独立子进程在 temp SQLite 上完成真实迁移/seed（不把首次迁移竞争混入同 key 并发口径）。',
  '    const { ensureSqlite } = await import(SQLITE_URL);',
  '    const db = ensureSqlite();',
  "    const migrations = Number(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c);",
  '    fs.writeFileSync(spec.resultFile, JSON.stringify({ phase: "init-db-done", pid: process.pid, migrations }));',
  '    process.exit(0);',
  '  }',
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
  "  if (spec.mode === 'slow-before-write') {",
  '    // 慢执行者竞态（task-95；非强杀）：固定 deps.clock NOW 在 exec2 新鲜校验处合法通过（kernel 在调用 store 前采样 exec2），',
  '    // 包装的真实 insertScheduleEvent 在真正写入前 READY 并同步等 GO；GO 放行后才调用真实 store 做迟到提交。',
  '    let realInserted = null;',
  '    const deps = {',
  '      ...baseDeps,',
  '      store: {',
  '        insertScheduleEvent: (actor, value, opts) => {',
  "          publish({ phase: 'slow-before-insert-paused', operationId: spec.operationId });",
  '          waitForGo();',
  '          realInserted = store.insertScheduleEvent(actor, value, opts);',
  '          return realInserted;',
  '        },',
  '      },',
  '    };',
  '    const result = kernel.createCalendarItem({ actor: spec.actor, operationId: spec.operationId, idempotencyKey: spec.idempotencyKey, input: spec.input, now: spec.nowIso }, deps);',
  '    // 迟到提交完成：把 kernel 最终返回与真实插入结果回传父进程（退出码 0 正常退出，非 kill）。',
  '    fs.writeFileSync(spec.resultFile, JSON.stringify({ phase: "slow-child-finished", pid: process.pid, result, inserted: realInserted ? { id: realInserted.id, version: realInserted.version, title: realInserted.title } : null }));',
  '    process.exit(0);',
  '  }',
  "  if (spec.mode === 'concurrent-create') {",
  '    // 同 key 多进程并发（task-96；非强杀）：先在各自的真实 SQLite 连接上完成 ensureSqlite 预热（migrate/seed/backfill/ingest），',
  '    // 避免把「每进程首次懒初始化写」混入 create 并发口径（否则 beginOperation 内的首次 ensure 写入会先互相争锁）；',
  '    // 预热只发生在 READY 之前，GO 之后才同时进入真实 createCalendarItem（ledger/eventStore/060 触发器）。',
  '    const { ensureSqlite } = await import(SQLITE_URL);',
  '    const db = ensureSqlite();',
  '    const warm = { journalMode: db.prepare("PRAGMA journal_mode").get().journal_mode, migrations: Number(db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c) };',
  '    publish({ phase: "concurrent-ready", operationId: spec.operationId, index: spec.index, warm });',
  '    waitForGo();',
  '    const startedAt = Date.now();',
  '    const result = kernel.createCalendarItem({ actor: spec.actor, operationId: spec.operationId, idempotencyKey: spec.idempotencyKey, input: spec.input, now: spec.nowIso }, baseDeps);',
  '    // 完整 create 结果落文件后正常退出（不 kill）；父进程按实际结果分类断言。',
  '    fs.writeFileSync(spec.resultFile, JSON.stringify({ phase: "concurrent-finished", pid: process.pid, index: spec.index, warm, startedAt, finishedAt: Date.now(), result }));',
  '    process.exit(0);',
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
  "  } else if (spec.phase === 'reconcile-only') {",
  '    // 慢执行者暂停期间：仅 reconcile + getCalendarOperation（不重试），先落当时口径的 not_committed 独立核实。',
  '    const reconcile = kernel.reconcileCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.verifiedMs) });',
  '    const getAfter = kernel.getCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.afterMs) });',
  "    payload = { phase: 'reconcile-only', pid: process.pid, reconcile, getAfter };",
  "  } else if (spec.phase === 'reconcile') {",
  '    // 1) reconcile 可信时钟 at(45)；2) getCalendarOperation 读取独立核实；3) 同 key 重试；4) 同 opId 新 key 重试。',
  '    const reconcile = kernel.reconcileCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.verifiedMs) });',
  '    const getAfter = kernel.getCalendarOperation({ actor: spec.actor, operationId: spec.operationId, now: spec.nowIso }, { clock: clockAt(spec.afterMs) });',
  '    const retryAfter = buildRetry(spec.idempotencyKey, spec.afterMs);',
  "    const retryOtherKey = buildRetry(spec.idempotencyKey + '-other', spec.afterMs);",
  "    payload = { phase: 'reconcile', pid: process.pid, reconcile, getAfter, retryAfter, retryOtherKey };",
  "  } else if (spec.phase === 'retry-create') {",
  '    // 场景 7：并发结束后（或某个 pending 结果之后）用全新进程顺序重试：同 key 应命中账本重放，同 opId 新 key 应冲突。',
  '    const retrySameKey = buildRetry(spec.idempotencyKey, spec.afterMs);',
  "    const retryOtherKey = buildRetry(spec.idempotencyKey + '-other', spec.afterMs);",
  "    payload = { phase: 'retry-create', pid: process.pid, retrySameKey, retryOtherKey };",
  "  } else if (spec.phase === 'execute-batch') {",
  '    // 场景 8：真实跨进程批处理；固定可信 deps.clock（spec.nowMs）驱动全部 item 的 TTL/时间戳/回执。',
  '    const input = { actor: spec.actor, actions: spec.actions, now: spec.nowIso };',
  '    if (spec.batchOperationId) input.operationId = spec.batchOperationId;',
  '    if (spec.batchIdempotencyKey) input.idempotencyKey = spec.batchIdempotencyKey;',
  '    const result = kernel.executeCalendarActions(input, { clock: clockAt(spec.nowMs) });',
  "    payload = { phase: 'execute-batch', pid: process.pid, result };",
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

function releaseSlowChild(goFile) {
  // 场景 6 放行信号：原子写 GO 文件（临时文件 + rename），child 同步轮询看到后继续真实 insert；绝不 kill。
  fs.writeFileSync(goFile + '.tmp', JSON.stringify({ go: true, at: new Date().toISOString() }));
  fs.renameSync(goFile + '.tmp', goFile);
}

async function initializeTempStore(scenarioDir, storeDir, label) {
  // 场景 7 预初始化：独立子进程执行真实 ensureSqlite()（migrate + seed），避免 N 个并发子进程把首次迁移竞争带入同 key 并发。
  const specPath = path.join(scenarioDir, 'init-spec.json');
  const resultFile = path.join(scenarioDir, 'init-result.json');
  fs.writeFileSync(specPath, JSON.stringify({ mode: 'init-db', resultFile }));
  const state = spawnChild(CRASH_SCRIPT, specPath, storeDir, `${label}·初始化子进程`);
  try {
    const exitInfo = await waitForExit(state, 30000, `${label}·初始化子进程`);
    assert.equal(exitInfo.code, 0, `${label}: 初始化 temp SQLite 子进程失败（code=${exitInfo.code}, signal=${exitInfo.signal}）；${childDiagnostics(state)}`);
    assert.ok(fs.existsSync(resultFile), `${label}: 初始化子进程未写结果文件；${childDiagnostics(state)}`);
    const payload = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.equal(payload.phase, 'init-db-done');
    assert.equal(payload.pid, state.child.pid);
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

function assertExactKeys(obj, keys, label) {
  assert.ok(obj && typeof obj === 'object' && !Array.isArray(obj), `${label}: 必须是对象：${JSON.stringify(obj)}`);
  assert.deepEqual(Object.keys(obj).sort(), [...keys].sort(), `${label}: 键集不符（实际 ${JSON.stringify(Object.keys(obj).sort())}）`);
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

function assertNotCommittedView(reconcile, getAfter, { actor, opId, verifiedAt }, label) {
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
  assert.equal(v.verifiedAt, verifiedAt, `${label}: verification.verifiedAt 必须用可信时钟 ${verifiedAt}`);
  assert.equal(v.evidence.type, 'no_effect', `${label}: evidence.type 必须 no_effect`);
  assert.equal(v.evidence.source, 'tomorrow_calendar_operation_effects', `${label}: evidence.source`);
  assert.equal(v.evidence.operationId, opId, `${label}: evidence.operationId`);
  assert.equal(v.evidence.checkedAt, verifiedAt, `${label}: evidence.checkedAt 必须用可信时钟 ${verifiedAt}`);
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
}

function assertNotCommittedReconcile(payload, { actor, opId }, label) {
  const { reconcile, getAfter, retryAfter, retryOtherKey } = payload;
  assertNotCommittedView(reconcile, getAfter, { actor, opId, verifiedAt: VERIFIED_AT }, label);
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
  assert.equal(row.verified_at, expected.verifiedAt ?? VERIFIED_AT, `${label}: verification.verified_at`);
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

// ===========================================================================
// 场景 6（task-95）：真实慢执行者 TTL 竞态 —— 不是强杀：暂停 → TTL 过期 unknown → not_committed → 放行迟到提交 → committed 覆盖
// ===========================================================================
test('场景6 真实慢执行者 TTL 竞态（非强杀）：暂停中 get→unknown、reconcile→not_committed/no_effect；GO 放行后迟到提交返回 OPERATION_UNKNOWN（不假成功）、ledger 保持 unknown/OPERATION_EXPIRED、event+effect 各1；二次 reconcile→confirmed_committed 覆盖旧核实为 operation_effect，重试不新写', { timeout: 120000 }, async () => {
  const scenario = prepareScenario('s6-slow-race');
  const label = '场景6';
  const actor = 'crash-s6-actor';
  const opId = 'op-crash-s6-slow';
  const key = 'key-crash-s6-slow';
  const title = '慢执行者 TTL 后迟到提交';
  const input = { title, start: START };
  const readyFile = path.join(scenario.dir, 'ready.json');
  const goFile = path.join(scenario.dir, 'go.flag');
  const resultFile = path.join(scenario.dir, 'slow-result.json');
  const specPath = path.join(scenario.dir, 'slow-spec.json');
  let state = null;
  try {
    // 真实慢执行子进程：固定 deps.clock=NOW（exec1/exec2 都用同一固定 NOW，start 为合法未来时间）；
    // 包装的真实 insertScheduleEvent 在真正写入之前 READY 并同步轮询 GO（不 kill、不永久阻塞）。
    fs.writeFileSync(specPath, JSON.stringify({
      mode: 'slow-before-write', actor, operationId: opId, idempotencyKey: key, input,
      nowIso: NOW, nowMs: NOW_MS, readyFile, goFile, resultFile, waitTimeoutMs: 60000,
    }));
    state = spawnChild(CRASH_SCRIPT, specPath, scenario.storeDir, `${label}·慢执行子进程`);
    const ready = await waitForMarker(state, readyFile, `${label}·等待 READY`, 20000);
    assert.equal(ready.pid, state.child.pid, `${label}: READY 必须由慢执行子进程写出`);
    assert.equal(ready.phase, 'slow-before-insert-paused', `${label}: READY 必须在 ledger pending 后、真实 insert 前`);
    assert.equal(ready.operationId, opId);
    // 与场景 1–5 不同：这里绝不 kill；READY 后 child 仍存活并同步轮询 GO。
    assert.equal(state.child.exitCode, null, `${label}: READY 后慢执行子进程必须仍存活（不是强杀场景）`);
    assert.equal(state.child.signalCode, null, `${label}: READY 后慢执行子进程必须未被信号终止`);
    assert.equal(fs.existsSync(goFile), false, `${label}: 放行前 GO 文件不得存在`);

    // ── 暂停态（超时前）：真实 ledger pending；无业务行/effect/verification ──
    withDb(scenario.storeDir, `${label}·暂停中（TTL 前）`, (db) => {
      assertReal060Schema(db, `${label}·暂停中（TTL 前）`);
      assertIntegrityOk(db, `${label}·暂停中（TTL 前）`);
      assertPendingLedgerRow(db, opId, { actor, key, kind: 'calendar.create' }, `${label}·暂停中（TTL 前）`);
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 0, `${label}: 暂停在真实 insert 之前，不得有业务行`);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 0, `${label}: 暂停在真实 insert 之前，不得有 effect`);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0);
    });

    const verifySpec = {
      actor, operationId: opId, idempotencyKey: key, kind: 'create', input,
      nowIso: NOW, entityId: null,
      freshMs: FRESH_MS, expiredMs: EXPIRED_MS, verifiedMs: VERIFIED_MS, afterMs: AFTER_MS,
    };

    // ── 子仍暂停：全新验证子进程 get。TTL 内同 key 重试/get 仍 pending；NOW+31s get 收敛 unknown/OPERATION_EXPIRED ──
    const getPayload = await runVerifyChild({ scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: `${label}·暂停中 get 验证子进程`, phase: 'get', spec: verifySpec });
    assert.equal(getPayload.phase, 'get');
    assertPendingRetry(getPayload.retryFresh, `${label}: 暂停中 TTL 内同 key 重试`);
    assertPendingGet(getPayload.getFresh, { actor, opId }, `${label}: 暂停中 TTL 内 get`);
    assertExpiredGet(getPayload.getExpired, { actor, opId }, `${label}: 暂停中 NOW+31s get`);

    let expiredLedgerFull;
    withDb(scenario.storeDir, `${label}·暂停中 get 后`, (db) => {
      assertIntegrityOk(db, `${label}·暂停中 get 后`);
      expiredLedgerFull = captureExpiredLedger(db, opId, `${label}·暂停中 get 后`);
      assert.equal(expiredLedgerFull.kind, 'calendar.create');
      assert.equal(expiredLedgerFull.owner_id, actor);
      assert.equal(expiredLedgerFull.idempotency_key, key);
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 0, `${label}: get/收敛不得写业务行`);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 0, `${label}: get/收敛不得产生 effect`);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 仅 get 收敛不得写核实`);
    });
    assert.equal(state.child.exitCode, null, `${label}: get/收敛期间慢执行子进程必须仍暂停存活`);
    assert.equal(fs.existsSync(goFile), false, `${label}: get 后仍未放行`);

    // ── 子仍暂停：首次 reconcile（clock NOW+31s）→ confirmed_not_committed / no_effect（当时确实尚未提交，非永久结论）──
    const pausedReconcile = await runVerifyChild({
      scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: `${label}·暂停中 reconcile-only 验证子进程`, phase: 'reconcile-only',
      spec: { ...verifySpec, verifiedMs: EXPIRED_MS, afterMs: EXPIRED_MS },
    });
    assert.equal(pausedReconcile.phase, 'reconcile-only');
    assertNotCommittedView(pausedReconcile.reconcile, pausedReconcile.getAfter, { actor, opId, verifiedAt: EXPIRED_AT }, `${label}·暂停中首次 reconcile`);
    const oldVerification = pausedReconcile.reconcile.verification;

    let oldVerificationRowSnap;
    withDb(scenario.storeDir, `${label}·暂停中首次 reconcile 后`, (db) => {
      assertIntegrityOk(db, `${label}·暂停中首次 reconcile 后`);
      assert.deepEqual(ledgerRow(db, opId), expiredLedgerFull, `${label}: 首次 reconcile 不得改写 ledger`);
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 0, `${label}: 首次 reconcile 不得写业务行`);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 0, `${label}: 首次 reconcile 不得产生 effect`);
      assertVerificationRowMatches(db, opId, oldVerification.evidence, {
        actor, verdict: 'confirmed_not_committed', entityId: null, resultingVersion: null, currentState: null, currentVersion: null, total: 1, verifiedAt: EXPIRED_AT,
      }, `${label}·暂停中首次 reconcile`);
      oldVerificationRowSnap = verificationRow(db, opId);
      assert.equal(oldVerificationRowSnap.verdict, 'confirmed_not_committed');
      assert.equal(oldVerificationRowSnap.verified_at, EXPIRED_AT);
      assert.equal(oldVerificationRowSnap.entity_id, null);
    });
    assert.equal(state.child.exitCode, null, `${label}: 首次 reconcile 后慢执行子进程必须仍暂停存活`);
    assert.equal(fs.existsSync(goFile), false, `${label}: 首次 reconcile 后仍未放行`);

    // ── 写 GO 放行：慢执行者用同一固定 deps.clock NOW 通过 exec2 新鲜校验，继续真实 insert 迟到提交 ──
    releaseSlowChild(goFile);
    const exitInfo = await waitForExit(state, 45000, `${label}·等待迟到提交子进程完成`);
    assert.equal(exitInfo.signal, null, `${label}: 慢执行者应正常退出而非被信号终止，实际 signal=${exitInfo.signal}`);
    assert.equal(exitInfo.code, 0, `${label}: 慢执行者最终应正常退出并回传结果，实际 code=${exitInfo.code}；${childDiagnostics(state)}`);
    assert.ok(fs.existsSync(resultFile), `${label}: 慢执行者未写出结果文件；${childDiagnostics(state)}`);
    const childResult = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
    assert.equal(childResult.pid, state.child.pid, `${label}: 结果文件必须由慢执行子进程写出`);
    assert.equal(childResult.phase, 'slow-child-finished');
    assert.ok(childResult.inserted && typeof childResult.inserted.id === 'string' && childResult.inserted.id.length > 0, `${label}: 迟到真实 insert 必须返回实体 id（不能假成功也无写入）`);
    assert.equal(childResult.inserted.version, 1);
    assert.equal(childResult.inserted.title, title);
    const entityId = childResult.inserted.id;
    // 迟到执行者不能假成功：账本已是 unknown 终态（terminal_conflict），真实回读成功也不得返回成功或伪造 receipt。
    assertFailureShape(childResult.result, { code: 'OPERATION_UNKNOWN', status: 409, retryable: false }, `${label}: 迟到提交后的 child 返回`);
    assert.match(childResult.result.message, /账本未能记录成功终态|业务写入已回读/, `${label}: 迟到提交应因账本已是 unknown 终态返回 OPERATION_UNKNOWN`);
    assert.match(childResult.result.message, /不自动重试|对账/, `${label}: 未知结果应提示不自动重试/对账`);
    assert.equal(childResult.result.ok, false);
    assert.equal('receipt' in childResult.result, false, `${label}: 不得伪造成功回执`);

    let eventsSnap;
    let effectsSnap;
    withDb(scenario.storeDir, `${label}·迟到提交后（二次 reconcile 前）`, (db) => {
      assertReal060Schema(db, `${label}·迟到提交后`);
      assertIntegrityOk(db, `${label}·迟到提交后`);
      const events = listEvents(db, actor);
      assert.equal(events.length, 1, `${label}: 迟到提交后必须恰好 1 条 event`);
      const ev = events[0];
      assert.equal(ev.id, entityId);
      assert.equal(ev.title, title);
      assert.equal(ev.start_at, START_ISO);
      assert.equal(ev.version, 1, `${label}: 迟到 create 的 version 必须为 1`);
      assert.equal(ev.owner_id, actor);
      assert.equal(ev.time_zone, 'Asia/Shanghai');
      assert.equal(ev.operation_id, opId, `${label}: 业务 provenance 必须记录迟到执行者 operation_id`);
      assert.equal(ev.operation_action, 'create');
      assert.equal(ev.created_at, NOW);
      assert.equal(ev.updated_at, NOW);
      assert.equal(ev.deleted_at, null);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1);
      const effects = listEffects(db);
      assert.deepEqual(effects, [{ operation_id: opId, entity_id: entityId, action: 'create', resulting_version: 1, created_at: NOW }], `${label}: 迟到提交必须由 060 触发器生成恰好 1 条 create/v1 effect`);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1);
      // ledger 保持原 unknown/OPERATION_EXPIRED：child 的 succeeded 尝试与 unknown 回退都因 terminal_conflict 不得改写它。
      assert.deepEqual(ledgerRow(db, opId), expiredLedgerFull, `${label}: 迟到提交不得改写已收敛的 ledger（仍 unknown/OPERATION_EXPIRED，updatedAt=at(31)，attempts=1）`);
      const l = ledgerRow(db, opId);
      assert.equal(l.status, 'unknown');
      assert.equal(l.error_code, 'OPERATION_EXPIRED', `${label}: error_code 仍为 OPERATION_EXPIRED，不得变成 succeeded/LEDGER_COMPLETE_FAILED`);
      assert.notEqual(l.error_code, 'LEDGER_COMPLETE_FAILED');
      assert.match(l.error_message, /TTL|OPERATION_EXPIRED/, `${label}: error_message 仍是 TTL 过期说明，不得被账本完成失败覆盖`);
      assert.equal(l.updated_at, EXPIRED_AT);
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1);
      // 旧 verification 仍为 confirmed_not_committed（截至当时）：迟到提交不得直接改核实，等待重新对账覆盖。
      const vRow = verificationRow(db, opId);
      assert.ok(vRow, `${label}: 旧 verification 行不得消失`);
      assert.deepEqual(vRow, oldVerificationRowSnap, `${label}: 迟到提交不得改写旧 verification（仍 confirmed_not_committed/at(31)）`);
      assert.equal(vRow.verdict, 'confirmed_not_committed');
      assert.equal(vRow.entity_id, null);
      assert.equal(vRow.verified_at, EXPIRED_AT);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 1, `${label}: 旧核实仍只有 1 行`);
      eventsSnap = events;
      effectsSnap = effects;
    });

    // ── 二次对账（clock NOW+45s）：迟到 effect 已存在 → confirmed_committed，verification 覆盖为最新（仍 1 行）──
    const reconcilePayload = await runVerifyChild({
      scenarioDir: scenario.dir, storeDir: scenario.storeDir, label: `${label}·二次 reconcile 验证子进程`, phase: 'reconcile',
      spec: { ...verifySpec, verifiedMs: VERIFIED_MS, afterMs: AFTER_MS },
    });
    assert.equal(reconcilePayload.phase, 'reconcile');
    assertCommittedReconcile(reconcilePayload, {
      actor, opId, entityId, action: 'create', resultingVersion: 1, currentState: 'active', currentVersion: 1,
    }, `${label}·迟到提交后二次 reconcile`);
    assert.match(reconcilePayload.reconcile.verification.evidence.note, /active 且版本/, `${label}: 二次核实 note 应反映实体 active 且版本一致`);
    const freshVerification = reconcilePayload.reconcile.verification;
    assert.equal(freshVerification.verifiedAt, VERIFIED_AT);
    assert.notEqual(freshVerification.verdict, oldVerification.verdict, `${label}: 二次核实必须把旧 not_committed 覆盖为 committed`);

    withDb(scenario.storeDir, `${label}·二次 reconcile 与重试后`, (db) => {
      assertReal060Schema(db, `${label}·二次 reconcile 后`);
      assertIntegrityOk(db, `${label}·二次 reconcile 后`);
      // ledger 自 get 收敛后始终不变（首次 reconcile、迟到提交、二次 reconcile、同 key/新 key 重试均不改写）。
      assert.deepEqual(ledgerRow(db, opId), expiredLedgerFull, `${label}: ledger 必须保持 unknown/OPERATION_EXPIRED 不变`);
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1);
      // 业务行/effect 数量与版本不因二次 reconcile 或重试改变。
      assert.deepEqual(listEvents(db, actor), eventsSnap, `${label}: 二次 reconcile 与重试不得新写/改动业务行`);
      assert.deepEqual(listEffects(db), effectsSnap, `${label}: 二次 reconcile 与重试不得产生第二 effect`);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1);
      const ev = eventRow(db, entityId);
      assert.equal(ev.version, 1, `${label}: 同 key 重试不得重建/改版本（仍 version=1）`);
      assert.equal(ev.operation_id, opId);
      assert.equal(ev.title, title);
      // verification 被覆盖为最新：仍只 1 行，verdict/verified_at/entity 全部更新为 committed。
      const vRow = verificationRow(db, opId);
      assert.ok(vRow);
      assert.equal(vRow.verdict, 'confirmed_committed', `${label}: verification 覆盖为 confirmed_committed`);
      assert.equal(vRow.verified_at, VERIFIED_AT, `${label}: verification 覆盖 verified_at=at(45)`);
      assert.equal(vRow.entity_id, entityId);
      assert.equal(vRow.resulting_version, 1);
      assert.equal(vRow.current_state, 'active');
      assert.equal(vRow.current_version, 1);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 1, `${label}: 同一 operation 覆盖为最新一条，仍仅 1 行`);
      const evidence = JSON.parse(vRow.evidence_json);
      assert.equal(evidence.type, 'operation_effect');
      assert.equal(evidence.action, 'create');
      assert.equal(evidence.resultingVersion, 1);
      assert.equal(evidence.createdAt, NOW);
      assert.deepEqual(evidence, freshVerification.evidence, `${label}: DB 最新 evidence 必须等于二次 reconcile 返回 evidence`);
      assertVerificationRowMatches(db, opId, freshVerification.evidence, {
        actor, verdict: 'confirmed_committed', entityId, resultingVersion: 1, currentState: 'active', currentVersion: 1, total: 1, verifiedAt: VERIFIED_AT,
      }, `${label}·二次 reconcile`);
    });
  } finally {
    terminateStray(state);
    cleanupScenario(scenario);
  }
});

// ===========================================================================
// 场景 7（task-96）：真实多进程同 key 并发 create —— N 个 child 各自 READY，等统一 GO 同时放行（非强杀）
// ===========================================================================
test('场景7 真实多进程同 key 并发 create（N=4，统一 GO 同时放行）：最终仅 1 event/1 effect/1 succeeded ledger，全部成功回执同一 entityId/version=1；OPERATION_PENDING 逐个同 key 重试收敛且不新写，非可重试失败如实失败', { timeout: 120000 }, async (t) => {
  const scenario = prepareScenario('s7-concurrent-same-key');
  const label = '场景7';
  const N = 4;
  const actor = 'crash-s7-actor';
  const opId = 'op-crash-s7-concurrent';
  const key = 'key-crash-s7-concurrent';
  const title = '同 key 多进程并发 create';
  const input = { title, start: START };
  const goFile = path.join(scenario.dir, 'go.flag');
  const states = [];
  try {
    // 先用独立子进程完成 temp SQLite 的真实迁移/seed（migrate 058/059/060/061 + 060 触发器），
    // 避免把「首次建库迁移」竞争混入同 key 并发口径；真正被测并发是 N 个进程同时调用真实 createCalendarItem。
    const initPayload = await initializeTempStore(scenario.dir, scenario.storeDir, label);
    assert.ok(initPayload.migrations >= 61, `${label}: 预初始化应完成真实迁移（含 060/061），实际 migrations=${initPayload.migrations}`);

    // 启动 N 个真实子进程：为避免把 sqlite.js connect() 的 `PRAGMA journal_mode=WAL`（在 busy_timeout 之前执行）
    // 并发启动争锁混入同 key 并发口径，父进程逐个 spawn 并等待其 READY（各自真实连接 + ensure 预热完成）。
    // 全部 READY 后它们同时存活并轮询同一 GO；随后 GO 原子放行，N 个进程同时进入真实 createCalendarItem（被测并发窗口）。
    const childSpecs = [];
    const readyPayloads = [];
    for (let i = 0; i < N; i += 1) {
      const readyFile = path.join(scenario.dir, `child-${i}-ready.json`);
      const resultFile = path.join(scenario.dir, `child-${i}-result.json`);
      const specPath = path.join(scenario.dir, `child-${i}-spec.json`);
      fs.writeFileSync(specPath, JSON.stringify({
        mode: 'concurrent-create', index: i, actor, operationId: opId, idempotencyKey: key, input,
        nowIso: NOW, nowMs: NOW_MS, readyFile, goFile, resultFile, waitTimeoutMs: 60000,
      }));
      childSpecs.push({ index: i, readyFile, resultFile });
      states.push(spawnChild(CRASH_SCRIPT, specPath, scenario.storeDir, `${label}·child#${i + 1}`));
      readyPayloads.push(await waitForMarker(states[i], readyFile, `${label}·child#${i + 1} READY`, 30000));
    }
    for (let i = 0; i < N; i += 1) {
      assert.equal(readyPayloads[i].pid, states[i].child.pid, `${label}: child#${i + 1} READY 必须由对应子进程写出`);
      assert.equal(readyPayloads[i].phase, 'concurrent-ready', `${label}: child#${i + 1} 必须在调用 createCalendarItem 之前 READY`);
      assert.equal(readyPayloads[i].index, i);
      assert.equal(readyPayloads[i].operationId, opId);
      assert.equal(readyPayloads[i].warm && readyPayloads[i].warm.journalMode, 'wal', `${label}: child#${i + 1} 真实连接应处于 WAL 模式`);
      assert.ok(readyPayloads[i].warm && readyPayloads[i].warm.migrations >= 61, `${label}: child#${i + 1} 真实连接应已完成迁移（含 060/061）`);
      assert.equal(states[i].child.exitCode, null, `${label}: child#${i + 1} READY 后必须仍存活等待统一 GO`);
      assert.equal(states[i].child.signalCode, null, `${label}: child#${i + 1} READY 后不得被信号终止`);
    }
    assert.equal(fs.existsSync(goFile), false, `${label}: 放行前 GO 文件不得存在`);

    // 父确认全部 READY 且存活后，原子写 GO 同时放行全部 child（不 kill）；各 child 正常退出并写完整结果文件。
    releaseSlowChild(goFile);
    const exitInfos = await Promise.all(states.map((state, i) => waitForExit(state, 30000, `${label}·child#${i + 1} exit`)));
    const outcomes = [];
    for (let i = 0; i < N; i += 1) {
      assert.equal(exitInfos[i].signal, null, `${label}: child#${i + 1} 应正常退出而非被 kill，实际 signal=${exitInfos[i].signal}；${childDiagnostics(states[i])}`);
      assert.equal(exitInfos[i].code, 0, `${label}: child#${i + 1} 正常退出码应为 0，实际 code=${exitInfos[i].code}；${childDiagnostics(states[i])}`);
      assert.ok(fs.existsSync(childSpecs[i].resultFile), `${label}: child#${i + 1} 未写结果文件；${childDiagnostics(states[i])}`);
      const payload = JSON.parse(fs.readFileSync(childSpecs[i].resultFile, 'utf8'));
      assert.equal(payload.pid, states[i].child.pid, `${label}: 结果文件必须由对应 child#${i + 1} 写出`);
      assert.equal(payload.index, i);
      assert.equal(payload.phase, 'concurrent-finished');
      assert.ok(payload.result && typeof payload.result === 'object', `${label}: child#${i + 1} 结果缺少完整 create result`);
      outcomes.push({ index: i, result: payload.result });
    }

    // ── 按真实返回分类断言：不假设分布；任何 UNKNOWN/STORAGE_ERROR/STORAGE_BUSY/SQLITE_BUSY 等一律如实失败，不掩盖 ──
    const describeOutcome = (o) => {
      const r = o.result || {};
      if (r.ok === true) return `#${o.index + 1}:succeeded(replay=${r.replay === true})`;
      return `#${o.index + 1}:${String(r.code)}/${String(r.status)}/retryable=${String(r.retryable)}`;
    };
    const distribution = () => outcomes.map(describeOutcome).join(', ');
    const successes = outcomes.filter((o) => o.result.ok === true);
    const pendings = outcomes.filter((o) => o.result.ok === false && o.result.code === 'OPERATION_PENDING');
    const unexpected = outcomes.filter((o) => !(o.result.ok === true) && !(o.result.ok === false && o.result.code === 'OPERATION_PENDING' && o.result.status === 409 && o.result.retryable === true && Object.keys(o.result).sort().join(',') === FAILURE_KEYS.join(',')));
    if (unexpected.length > 0) {
      assert.fail(`${label}: 并发出现非预期/非可重试结果（不放宽，如实失败）。分布=[${distribution()}]；异常结果=${JSON.stringify(unexpected.map((o) => ({ index: o.index + 1, result: o.result }))).slice(0, 4000)}`);
    }
    assert.ok(successes.length >= 1, `${label}: 并发后必须至少有 1 个真实成功者，实际分布=[${distribution()}]`);
    for (const o of pendings) {
      assertFailureShape(o.result, { code: 'OPERATION_PENDING', status: 409, retryable: true }, `${label}: child#${o.index + 1} pending 结果`);
    }
    assert.equal(successes.length + pendings.length, N, `${label}: 每个 child 结果必须归入 success 或 OPERATION_PENDING，实际分布=[${distribution()}]`);

    // 所有 ok:true 回执必须指向同一 entityId/version=1；恰好一个 replay:false（真实执行者），其余成功均为账本重放。
    const receiptEntityIds = new Set();
    for (const o of successes) {
      const r = o.result;
      assert.equal(r.ok, true);
      assert.equal(r.status, 'succeeded', `${label}: child#${o.index + 1} 成功状态`);
      assert.equal(typeof r.replay, 'boolean', `${label}: child#${o.index + 1} replay 必须为布尔`);
      assert.ok(r.receipt && typeof r.receipt === 'object', `${label}: child#${o.index + 1} 缺少 receipt`);
      assert.ok(r.event && typeof r.event === 'object', `${label}: child#${o.index + 1} 缺少 event`);
      assert.equal(r.receipt.operationId, opId);
      assert.equal(r.receipt.action, 'create');
      assert.equal(r.receipt.version, 1, `${label}: child#${o.index + 1} receipt.version 必须为 1`);
      assert.equal(r.receipt.state, 'succeeded');
      assert.equal(r.receipt.at, NOW, `${label}: child#${o.index + 1} receipt.at 必须为固定 NOW`);
      assert.equal(r.receipt.title, title);
      assert.equal(r.event.version, 1, `${label}: child#${o.index + 1} event.version 必须为 1`);
      assert.equal(r.event.title, title);
      assert.equal(r.event.start, START_ISO, `${label}: child#${o.index + 1} event.start`);
      assert.equal(r.event.id, r.receipt.entityId, `${label}: child#${o.index + 1} event.id 必须等于 receipt.entityId`);
      receiptEntityIds.add(r.receipt.entityId);
    }
    assert.equal(receiptEntityIds.size, 1, `${label}: 所有 ok:true 回执必须指向同一 entityId，实际=${JSON.stringify([...receiptEntityIds])}`);
    const entityId = [...receiptEntityIds][0];
    assert.equal(typeof entityId, 'string');
    assert.ok(entityId.length > 0);
    const nonReplay = successes.filter((o) => o.result.replay === false);
    const replaySuccesses = successes.filter((o) => o.result.replay === true);
    assert.equal(nonReplay.length, 1, `${label}: 同 key 并发只允许 1 个 replay:false 的真实执行者，实际分布=[${distribution()}]`);
    assert.equal(replaySuccesses.length, successes.length - 1, `${label}: 其余成功必须 replay:true`);
    for (const o of replaySuccesses) {
      assert.equal(o.result.receipt.entityId, entityId);
    }

    const distributionBeforeRetries = {
      n: N, success: successes.length, replayFalse: nonReplay.length, replayTrue: replaySuccesses.length,
      pending: pendings.length, pendingIndexes: pendings.map((o) => o.index + 1), unexpected: unexpected.length,
    };
    t.diagnostic(`${label} 并发分布（重试前） ${JSON.stringify(distributionBeforeRetries)}`);

    // ── 并发结束后 DB：只发生一次真实写入：event=1、effect=1、ledger=1 succeeded；无第二行、无 verification ──
    let postConcurrency;
    withDb(scenario.storeDir, `${label}·并发结束后`, (db) => {
      assertReal060Schema(db, `${label}·并发结束后`);
      assertIntegrityOk(db, `${label}·并发结束后`);
      const events = listEvents(db, actor);
      assert.equal(events.length, 1, `${label}: 并发同 key 最终必须恰好 1 条 event，实际 ${events.length}`);
      const ev = events[0];
      assert.equal(ev.id, entityId, `${label}: DB event.id 必须等于所有成功回执的 entityId`);
      assert.equal(ev.version, 1, `${label}: event.version 必须为 1`);
      assert.equal(ev.title, title);
      assert.equal(ev.start_at, START_ISO);
      assert.equal(ev.end_at, null);
      assert.equal(ev.all_day, 0);
      assert.equal(ev.owner_id, actor);
      assert.equal(ev.time_zone, 'Asia/Shanghai');
      assert.equal(ev.operation_id, opId, `${label}: event provenance.operation_id 必须是本 opId`);
      assert.equal(ev.operation_action, 'create', `${label}: event provenance.operation_action 必须是 create`);
      assert.equal(ev.created_at, NOW);
      assert.equal(ev.updated_at, NOW);
      assert.equal(ev.deleted_at, null);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1, `${label}: 全局不得有第二 event`);
      const effects = listEffects(db);
      assert.deepEqual(effects, [{ operation_id: opId, entity_id: entityId, action: 'create', resulting_version: 1, created_at: NOW }], `${label}: 必须恰好 1 条 effect（opId/create/v1）`);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1, `${label}: 全局不得有第二 effect`);
      const ledgerAll = listLedger(db);
      assert.equal(ledgerAll.length, 1, `${label}: ledger 必须恰好 1 行，实际 ${ledgerAll.length}`);
      const l = ledgerRow(db, opId);
      assert.ok(l, `${label}: 缺少 ledger 行`);
      assert.equal(l.id, opId);
      assert.equal(l.owner_id, actor);
      assert.equal(l.idempotency_key, key);
      assert.equal(l.kind, 'calendar.create');
      assert.equal(l.status, 'succeeded', `${label}: 并发胜者完成后 ledger 必须 succeeded`);
      assert.equal(l.error_code, null);
      assert.equal(l.error_message, null);
      assert.equal(l.attempts, 1, `${label}: 同 key 并发/重放不得增加 attempts`);
      assert.equal(l.created_at, NOW);
      assert.equal(l.updated_at, NOW, `${label}: 固定 NOW 下 succeeded 的 updated_at 应为 NOW`);
      const stored = JSON.parse(l.result_json);
      assert.equal(stored.ok, true);
      assert.equal(stored.status, 'succeeded');
      assert.equal(stored.receipt.operationId, opId);
      assert.equal(stored.receipt.entityId, entityId);
      assert.equal(stored.receipt.version, 1);
      assert.equal(stored.event.id, entityId);
      assert.equal(stored.event.version, 1);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 不应产生 verification`);
      postConcurrency = { events, effects, ledger: ledgerAll };
    });

    // ── 顺序重试（每个都是全新子进程）：pending 结果逐个同 key 重试应收敛成功 replay；同 opId 新 key 冲突且不写 ──
    const runRetry = async (tag) => {
      const retryPayload = await runVerifyChild({
        scenarioDir: scenario.dir, storeDir: scenario.storeDir,
        label: `${label}·${tag} retry-create 验证子进程`, phase: 'retry-create',
        spec: { actor, operationId: opId, idempotencyKey: key, kind: 'create', input, nowIso: NOW, afterMs: NOW_MS },
      });
      assert.equal(retryPayload.phase, 'retry-create');
      assertFailureShape(retryPayload.retryOtherKey, { code: 'OPERATION_CONFLICT', status: 409, retryable: false }, `${label}·${tag}: 同 opId 新 key`);
      const retry = retryPayload.retrySameKey;
      assert.equal(retry.ok, true, `${label}·${tag}: 同 key 重试必须成功，实际 ${JSON.stringify(retry)}`);
      assert.equal(retry.status, 'succeeded', `${label}·${tag}: 同 key 重试 status`);
      assert.equal(retry.replay, true, `${label}·${tag}: 同 key 重试必须命中账本重放 replay=true（不重新执行写入）`);
      assert.equal(retry.receipt.operationId, opId);
      assert.equal(retry.receipt.entityId, entityId, `${label}·${tag}: 重试必须返回同一 entityId`);
      assert.equal(retry.receipt.version, 1, `${label}·${tag}: 重试必须返回同一 version=1`);
      assert.equal(retry.receipt.action, 'create');
      assert.equal(retry.receipt.at, NOW);
      assert.equal(retry.event.id, entityId, `${label}·${tag}: 重试 event.id 必须一致`);
      assert.equal(retry.event.version, 1, `${label}·${tag}: 重试 event.version 必须为 1`);
      return retry;
    };
    const pendingRetryOutcomes = [];
    for (const o of pendings) {
      const retry = await runRetry(`pending#${o.index + 1}`);
      pendingRetryOutcomes.push({ child: o.index + 1, replay: retry.replay, entityId: retry.receipt.entityId, version: retry.receipt.version });
    }
    // 无论是否有 pending，并发结束后都再做一次同 key 顺序重试：必须 replay 同一 entityId/version 且不新写。
    const finalRetry = await runRetry('final');
    const retrySummary = {
      pendingRetries: pendingRetryOutcomes.length,
      pendingRetryOutcomes,
      finalRetry: { replay: finalRetry.replay, entityId: finalRetry.receipt.entityId, version: finalRetry.receipt.version },
    };
    t.diagnostic(`${label} 重试结果 ${JSON.stringify(retrySummary)}`);

    // ── 重试后 DB 与并发结束快照逐字段一致：同 key/新 key 重试均零新增写入 ──
    withDb(scenario.storeDir, `${label}·重试后`, (db) => {
      assertReal060Schema(db, `${label}·重试后`);
      assertIntegrityOk(db, `${label}·重试后`);
      assert.deepEqual(listEvents(db, actor), postConcurrency.events, `${label}: 同 key 重试与同 opId 新 key 不得新写/改动 event`);
      assert.deepEqual(listEffects(db), postConcurrency.effects, `${label}: 重试不得产生第二 effect`);
      assert.deepEqual(listLedger(db), postConcurrency.ledger, `${label}: 重试不得改写/新增 ledger（attempts/updated_at 不变）`);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 1, `${label}: 最终 event 仍恰好 1 条`);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1, `${label}: 最终 effect 仍恰好 1 条`);
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1, `${label}: 最终 ledger 仍恰好 1 条`);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 最终仍无 verification`);
      const ev = eventRow(db, entityId);
      assert.equal(ev.version, 1, `${label}: 最终 event.version 仍为 1`);
      assert.equal(ev.operation_id, opId);
      assert.equal(ev.operation_action, 'create');
      const l = ledgerRow(db, opId);
      assert.equal(l.status, 'succeeded');
      assert.equal(l.attempts, 1);
      assert.equal(l.updated_at, NOW);
    });
    t.diagnostic(`${label} 汇总 ${JSON.stringify({ n: N, preRetry: distributionBeforeRetries, retrySummary, finalCounts: { events: 1, effects: 1, ledger: 1 } })}`);
  } finally {
    for (const state of states) terminateStray(state);
    cleanupScenario(scenario);
  }
});

// ===========================================================================
// 场景 8（task-102）：真实跨进程 Batch —— 部分失败 → 新进程乱序重试/单项修正 → 重放全 replay 不新写
// ===========================================================================
test('场景8 真实跨进程 executeCalendarActions Batch：轮1[A成功,B缺start失败,C成功] partial2/1；轮2新进程乱序[C,A,B-fixed新op/key]全成功（A/C replay:true 同 entity，B-fixed replay:false 新建）；轮3全 replay 与旧批重放均零新增写入，最终 3 event/3 effect/4 ledger 且 snapshot 逐字段一致', { timeout: 120000 }, async (t) => {
  const scenario = prepareScenario('s8-cross-process-batch');
  const label = '场景8';
  try {
    const actor = 'crash-s8-batch-actor';
    const titleA = '跨进程批A（成功）';
    const titleB = '跨进程批B（缺 start）';
    const titleC = '跨进程批C（成功）';
    const titleBFixed = '跨进程批B（修正后）';
    const START_A = '2026-12-22T09:00:00+08:00';
    const START_C = '2026-12-22T11:00:00+08:00';
    const START_BFIX = '2026-12-22T10:30:00+08:00';
    const START_A_ISO = new Date(START_A).toISOString();
    const START_C_ISO = new Date(START_C).toISOString();
    const START_BFIX_ISO = new Date(START_BFIX).toISOString();
    const OP_A = 'op-b8-a';
    const OP_B = 'op-b8-b';
    const OP_C = 'op-b8-c';
    const OP_BFIX = 'op-b8-b-fixed';
    const KEY_A = 'key-b8-a';
    const KEY_B = 'key-b8-b';
    const KEY_C = 'key-b8-c';
    const KEY_BFIX = 'key-b8-b-fixed';
    const CREATE_RECEIPT_KEYS = ['action', 'allDay', 'at', 'end', 'entityId', 'operationId', 'reminders', 'start', 'state', 'timeZone', 'title', 'version'];
    const BATCH_RECEIPT_KEYS = ['action', 'at', 'entityId', 'failed', 'items', 'operationId', 'partial', 'state', 'succeeded', 'total', 'unknown', 'version'];
    const ACTIONS = {
      A: { action: 'create', operationId: OP_A, idempotencyKey: KEY_A, input: { title: titleA, start: START_A } },
      B: { action: 'create', operationId: OP_B, idempotencyKey: KEY_B, input: { title: titleB } }, // 缺 start → 确定性 TIME_MISSING（不依赖模拟抛错）
      C: { action: 'create', operationId: OP_C, idempotencyKey: KEY_C, input: { title: titleC, start: START_C } },
      BFIX: { action: 'create', operationId: OP_BFIX, idempotencyKey: KEY_BFIX, input: { title: titleBFixed, start: START_BFIX } },
    };
    // 每轮发送独立副本（避免引用共享/误改）；轮 2 使用乱序 [C, A, B-fixed]。
    const round1Actions = [ACTIONS.A, ACTIONS.B, ACTIONS.C].map((a) => ({ ...a, input: { ...a.input } }));
    const round2Actions = [ACTIONS.C, ACTIONS.A, ACTIONS.BFIX].map((a) => ({ ...a, input: { ...a.input } }));

    // 每轮都是全新真实子进程 + 全新 SQLite 连接，调用真实 executeCalendarActions；固定可信 deps.clock NOW。
    const runBatch = async (tag, actions) => {
      const payload = await runVerifyChild({
        scenarioDir: scenario.dir, storeDir: scenario.storeDir,
        label: `${label}·${tag} execute-batch 子进程`, phase: 'execute-batch',
        spec: { actor, actions, nowIso: NOW, nowMs: NOW_MS },
      });
      assert.equal(payload.phase, 'execute-batch');
      return payload.result;
    };

    // 父进程每次用全新 DatabaseSync 连接抓取全量 snapshot（含真实 schema/触发器/integrity 校验）。
    const captureDb = (stage) => withDb(scenario.storeDir, `${label}·${stage}`, (db) => {
      assertReal060Schema(db, `${label}·${stage}`);
      assertIntegrityOk(db, `${label}·${stage}`);
      return {
        events: listEvents(db, actor),
        effects: listEffects(db),
        ledger: listLedger(db),
        verifications: db.prepare('SELECT * FROM tomorrow_operation_verifications ORDER BY operation_id ASC').all().map((r) => ({ ...r })),
      };
    });
    const findEvent = (snap, id) => snap.events.find((e) => e.id === id);
    const findEffect = (snap, opId) => snap.effects.find((e) => e.operation_id === opId);
    const findLedger = (snap, opId) => snap.ledger.find((l) => l.id === opId);

    const assertBatchItemSuccess = (item, { opId, entityId, title, startIso, replay }, where) => {
      assertExactKeys(item, ['ok', 'status', 'receipt', 'event', 'replay'], `${where}: 单项成功结果键集`);
      assert.equal(item.ok, true, `${where}: item.ok`);
      assert.equal(item.status, 'succeeded', `${where}: item.status`);
      assert.equal(item.replay, replay, `${where}: item.replay`);
      const r = item.receipt;
      assertExactKeys(r, CREATE_RECEIPT_KEYS, `${where}: 单项 receipt 键集`);
      assert.equal(r.operationId, opId, `${where}: receipt.operationId`);
      assert.equal(r.action, 'create', `${where}: receipt.action`);
      assert.equal(r.entityId, entityId, `${where}: receipt.entityId`);
      assert.equal(r.version, 1, `${where}: receipt.version 必须为 1`);
      assert.equal(r.state, 'succeeded', `${where}: receipt.state`);
      assert.equal(r.at, NOW, `${where}: receipt.at 必须为固定 NOW`);
      assert.equal(r.title, title, `${where}: receipt.title`);
      assert.equal(r.start, startIso, `${where}: receipt.start`);
      assert.equal(r.end, null, `${where}: receipt.end`);
      assert.equal(r.allDay, false, `${where}: receipt.allDay`);
      assert.equal(r.timeZone, 'Asia/Shanghai', `${where}: receipt.timeZone`);
      assert.deepEqual(r.reminders, [], `${where}: receipt.reminders`);
      const ev = item.event;
      assert.ok(ev && typeof ev === 'object', `${where}: 缺少 event`);
      assert.equal(ev.id, entityId, `${where}: event.id`);
      assert.equal(ev.title, title, `${where}: event.title`);
      assert.equal(ev.start, startIso, `${where}: event.start`);
      assert.equal(ev.end, null, `${where}: event.end`);
      assert.equal(ev.allDay, false, `${where}: event.allDay`);
      assert.equal(ev.timeZone, 'Asia/Shanghai', `${where}: event.timeZone`);
      assert.deepEqual(ev.reminders, [], `${where}: event.reminders`);
      assert.equal(ev.version, 1, `${where}: event.version 必须为 1`);
      assert.equal(ev.createdAt, NOW, `${where}: event.createdAt`);
      assert.equal(ev.updatedAt, NOW, `${where}: event.updatedAt`);
    };
    const assertReceiptItemSuccess = (ri, { opId, entityId, replay }, where) => {
      assertExactKeys(ri, ['ok', 'operationId', 'action', 'entityId', 'version', 'state', 'replay'], `${where}: 聚合 receipt 成功项键集`);
      assert.equal(ri.ok, true);
      assert.equal(ri.operationId, opId);
      assert.equal(ri.action, 'create');
      assert.equal(ri.entityId, entityId);
      assert.equal(ri.version, 1);
      assert.equal(ri.state, 'succeeded');
      assert.equal(ri.replay, replay, `${where}: 聚合 receipt 项 replay`);
    };
    const assertReceiptItemFailed = (ri, { opId, code, status }, where) => {
      assertExactKeys(ri, ['ok', 'operationId', 'code', 'message', 'status', 'retryable'], `${where}: 聚合 receipt 失败项键集`);
      assert.equal(ri.ok, false);
      assert.equal(ri.operationId, opId);
      assert.equal(ri.code, code);
      assert.equal(ri.status, status);
      assert.equal(ri.retryable, false);
      assert.equal(typeof ri.message, 'string');
      assert.ok(ri.message.length > 0);
    };
    const assertLedgerSucceeded = (row, { opId, key, entityId }, where) => {
      assert.ok(row, `${where}: 缺少账本行（${opId}）`);
      assert.equal(row.id, opId);
      assert.equal(row.owner_id, actor);
      assert.equal(row.idempotency_key, key);
      assert.equal(row.kind, 'calendar.create');
      assert.equal(row.status, 'succeeded', `${where}: ledger 必须 succeeded`);
      assert.equal(row.error_code, null);
      assert.equal(row.error_message, null);
      assert.equal(row.attempts, 1, `${where}: attempts 必须保持 1（重放/跨进程重试不递增）`);
      assert.equal(row.created_at, NOW);
      assert.equal(row.updated_at, NOW, `${where}: updated_at 必须保持原值 NOW（未被重放改写）`);
      const stored = JSON.parse(row.result_json);
      assert.equal(stored.ok, true);
      assert.equal(stored.status, 'succeeded');
      assert.equal(stored.replay, false, `${where}: 账本落盘的原始成功结果应为 replay:false`);
      assert.equal(stored.receipt.operationId, opId);
      assert.equal(stored.receipt.entityId, entityId);
      assert.equal(stored.receipt.version, 1);
      assert.equal(stored.event.id, entityId);
      assert.equal(stored.event.version, 1);
    };
    const assertLedgerFailed = (row, { opId, key, code }, where) => {
      assert.ok(row, `${where}: 缺少账本行（${opId}）`);
      assert.equal(row.id, opId);
      assert.equal(row.owner_id, actor);
      assert.equal(row.idempotency_key, key);
      assert.equal(row.kind, 'calendar.create');
      assert.equal(row.status, 'failed', `${where}: ledger 必须 failed`);
      assert.equal(row.error_code, code, `${where}: failure error_code`);
      assert.equal(typeof row.error_message, 'string');
      assert.ok(row.error_message.length > 0);
      assert.equal(row.attempts, 1);
      assert.equal(row.created_at, NOW);
      assert.equal(row.updated_at, NOW);
      const stored = JSON.parse(row.result_json);
      assert.equal(stored.ok, false);
      assert.equal(stored.code, code);
      assert.equal(stored.status, 400);
      assert.equal(stored.retryable, false);
      assert.deepEqual(Object.keys(stored).sort(), FAILURE_KEYS, `${where}: 账本失败结果应为固定 5 键`);
    };
    const assertEventRow = (ev, { entityId, title, startIso, opId }, where) => {
      assert.ok(ev, `${where}: 缺少 event（${entityId}）`);
      assert.equal(ev.id, entityId);
      assert.equal(ev.owner_id, actor);
      assert.equal(ev.title, title);
      assert.equal(ev.start_at, startIso);
      assert.equal(ev.end_at, null);
      assert.equal(ev.all_day, 0);
      assert.equal(ev.location, null);
      assert.equal(ev.repeat_rule, null);
      assert.equal(ev.reminders_json, '[]');
      assert.equal(ev.time_zone, 'Asia/Shanghai');
      assert.equal(ev.version, 1, `${where}: event.version 必须为 1`);
      assert.equal(ev.created_at, NOW);
      assert.equal(ev.updated_at, NOW);
      assert.equal(ev.deleted_at, null);
      assert.equal(ev.operation_id, opId, `${where}: provenance operation_id`);
      assert.equal(ev.operation_action, 'create', `${where}: provenance operation_action`);
    };

    // ══════════════════ 轮 1：新进程 + 新连接，[A 成功, B 缺 start 失败, C 成功] → partial 2/1 ══════════════════
    const r1 = await runBatch('轮1', round1Actions);
    assertExactKeys(r1, ['ok', 'status', 'code', 'message', 'retryable', 'receipt', 'items', 'replay'], `${label}·轮1 聚合结果键集`);
    assert.equal(r1.ok, false);
    assert.equal(r1.status, 'partial', `${label}·轮1 status 必须 partial`);
    assert.equal(r1.code, 'PARTIAL_FAILURE');
    assert.equal(r1.retryable, false);
    assert.equal(r1.replay, false);
    assert.equal(typeof r1.message, 'string');
    assert.match(r1.message, /部分成功|失败/, `${label}·轮1 message 应说明部分成功/失败`);
    assertExactKeys(r1.receipt, BATCH_RECEIPT_KEYS, `${label}·轮1 聚合 receipt 键集`);
    assert.equal(r1.receipt.operationId, null);
    assert.equal(r1.receipt.action, 'execute');
    assert.equal(r1.receipt.entityId, null);
    assert.equal(r1.receipt.version, null);
    assert.equal(r1.receipt.state, 'partial');
    assert.equal(r1.receipt.at, NOW);
    assert.equal(r1.receipt.partial, true);
    assert.equal(r1.receipt.total, 3);
    assert.equal(r1.receipt.succeeded, 2, `${label}·轮1 succeeded 必须 2`);
    assert.equal(r1.receipt.failed, 1, `${label}·轮1 failed 必须 1`);
    assert.equal(r1.receipt.unknown, 0);
    assert.equal(r1.items.length, 3);
    assert.equal(r1.receipt.items.length, 3);
    const entityA = r1.items[0].receipt.entityId;
    const entityC = r1.items[2].receipt.entityId;
    assert.ok(typeof entityA === 'string' && entityA.length > 0);
    assert.ok(typeof entityC === 'string' && entityC.length > 0);
    assert.notEqual(entityA, entityC, `${label}·轮1 A/C 必须是不同实体`);
    assertBatchItemSuccess(r1.items[0], { opId: OP_A, entityId: entityA, title: titleA, startIso: START_A_ISO, replay: false }, `${label}·轮1 items[0] A`);
    assertReceiptItemSuccess(r1.receipt.items[0], { opId: OP_A, entityId: entityA, replay: false }, `${label}·轮1 receipt.items[0] A`);
    assertFailureShape(r1.items[1], { code: 'TIME_MISSING', status: 400, retryable: false }, `${label}·轮1 items[1] B`);
    assert.match(r1.items[1].message, /start|缺失|必填|TIME_MISSING/i, `${label}·轮1 B 失败消息应指向缺 start`);
    assertReceiptItemFailed(r1.receipt.items[1], { opId: OP_B, code: 'TIME_MISSING', status: 400 }, `${label}·轮1 receipt.items[1] B`);
    assertBatchItemSuccess(r1.items[2], { opId: OP_C, entityId: entityC, title: titleC, startIso: START_C_ISO, replay: false }, `${label}·轮1 items[2] C`);
    assertReceiptItemSuccess(r1.receipt.items[2], { opId: OP_C, entityId: entityC, replay: false }, `${label}·轮1 receipt.items[2] C`);

    const snap1 = captureDb('轮1后');
    assert.equal(snap1.events.length, 2, `${label}·轮1后 只应有 A/C 两个日程（B 失败不写业务）`);
    assert.equal(snap1.effects.length, 2, `${label}·轮1后 只应有 A/C 两条 effect`);
    assert.equal(snap1.ledger.length, 3, `${label}·轮1后 ledger 应 3 条（A/C succeeded + B failed）`);
    assert.equal(snap1.verifications.length, 0);
    assert.deepEqual(snap1.events.map((e) => e.title).sort(), [titleA, titleC].sort(), `${label}·轮1后 不得存在 B 的业务行`);
    assertEventRow(findEvent(snap1, entityA), { entityId: entityA, title: titleA, startIso: START_A_ISO, opId: OP_A }, `${label}·轮1后 A`);
    assertEventRow(findEvent(snap1, entityC), { entityId: entityC, title: titleC, startIso: START_C_ISO, opId: OP_C }, `${label}·轮1后 C`);
    assert.deepEqual(snap1.effects, [
      { operation_id: OP_A, entity_id: entityA, action: 'create', resulting_version: 1, created_at: NOW },
      { operation_id: OP_C, entity_id: entityC, action: 'create', resulting_version: 1, created_at: NOW },
    ], `${label}·轮1后 effects 必须仅 A/C create v1`);
    assert.deepEqual(snap1.ledger.map((l) => l.id), [OP_A, OP_B, OP_C], `${label}·轮1后 ledger 行集合`);
    assertLedgerSucceeded(findLedger(snap1, OP_A), { opId: OP_A, key: KEY_A, entityId: entityA }, `${label}·轮1后 ledger A`);
    assertLedgerFailed(findLedger(snap1, OP_B), { opId: OP_B, key: KEY_B, code: 'TIME_MISSING' }, `${label}·轮1后 ledger B`);
    assertLedgerSucceeded(findLedger(snap1, OP_C), { opId: OP_C, key: KEY_C, entityId: entityC }, `${label}·轮1后 ledger C`);
    const ledgerBOriginal = findLedger(snap1, OP_B);

    // ══════════════════ 轮 2：新进程 + 新连接，乱序 [C, A, B-fixed 新 op/key] → 全成功；A/C replay 同 entity，B-fixed 新建 ══════════════════
    const r2 = await runBatch('轮2', round2Actions);
    assertExactKeys(r2, ['ok', 'status', 'receipt', 'items', 'replay'], `${label}·轮2 聚合结果键集`);
    assert.equal(r2.ok, true, `${label}·轮2 必须全成功：${JSON.stringify(r2).slice(0, 600)}`);
    assert.equal(r2.status, 'succeeded');
    assert.equal(r2.replay, false, `${label}·轮2 含 B-fixed 新执行，聚合 replay 必须 false`);
    assertExactKeys(r2.receipt, BATCH_RECEIPT_KEYS, `${label}·轮2 聚合 receipt 键集`);
    assert.equal(r2.receipt.operationId, null);
    assert.equal(r2.receipt.action, 'execute');
    assert.equal(r2.receipt.entityId, null);
    assert.equal(r2.receipt.version, null);
    assert.equal(r2.receipt.state, 'succeeded');
    assert.equal(r2.receipt.at, NOW);
    assert.equal(r2.receipt.partial, false);
    assert.equal(r2.receipt.total, 3);
    assert.equal(r2.receipt.succeeded, 3);
    assert.equal(r2.receipt.failed, 0);
    assert.equal(r2.receipt.unknown, 0);
    assert.equal(r2.items.length, 3);
    assert.equal(r2.receipt.items.length, 3);
    // 乱序 [C, A, B-fixed]：C/A 必须命中轮1账本重放（replay:true，同 entity/version=1，保留原 receipt.at=NOW）。
    assertBatchItemSuccess(r2.items[0], { opId: OP_C, entityId: entityC, title: titleC, startIso: START_C_ISO, replay: true }, `${label}·轮2 items[0] C`);
    assertReceiptItemSuccess(r2.receipt.items[0], { opId: OP_C, entityId: entityC, replay: true }, `${label}·轮2 receipt.items[0] C`);
    assertBatchItemSuccess(r2.items[1], { opId: OP_A, entityId: entityA, title: titleA, startIso: START_A_ISO, replay: true }, `${label}·轮2 items[1] A`);
    assertReceiptItemSuccess(r2.receipt.items[1], { opId: OP_A, entityId: entityA, replay: true }, `${label}·轮2 receipt.items[1] A`);
    const entityBFixed = r2.items[2].receipt.entityId;
    assert.ok(typeof entityBFixed === 'string' && entityBFixed.length > 0);
    assert.notEqual(entityBFixed, entityA, `${label}·轮2 B-fixed 必须是新实体（不得复用 A）`);
    assert.notEqual(entityBFixed, entityC, `${label}·轮2 B-fixed 必须是新实体（不得复用 C）`);
    assertBatchItemSuccess(r2.items[2], { opId: OP_BFIX, entityId: entityBFixed, title: titleBFixed, startIso: START_BFIX_ISO, replay: false }, `${label}·轮2 items[2] B-fixed`);
    assertReceiptItemSuccess(r2.receipt.items[2], { opId: OP_BFIX, entityId: entityBFixed, replay: false }, `${label}·轮2 receipt.items[2] B-fixed`);

    const snap2 = captureDb('轮2后');
    assert.equal(snap2.events.length, 3, `${label}·轮2后 必须恰好 3 条 event（A/C/B-fixed）`);
    assert.equal(snap2.effects.length, 3, `${label}·轮2后 必须恰好 3 条 effect`);
    assert.equal(snap2.ledger.length, 4, `${label}·轮2后 必须恰好 4 条 ledger（A/C succeeded + B 旧 failed + B-fixed succeeded）`);
    assert.equal(snap2.verifications.length, 0);
    assert.deepEqual(snap2.events.map((e) => e.title).sort(), [titleA, titleBFixed, titleC].sort(), `${label}·轮2后 业务行必须为 A/B-fixed/C，旧 B 仍无行`);
    // A/C 业务行、effect、ledger 与轮1 snapshot 逐字段一致（乱序 replay 不重写）。
    assert.deepEqual(findEvent(snap2, entityA), findEvent(snap1, entityA), `${label}·轮2后 A event 必须与轮1逐字段一致`);
    assert.deepEqual(findEvent(snap2, entityC), findEvent(snap1, entityC), `${label}·轮2后 C event 必须与轮1逐字段一致`);
    assert.deepEqual(findEffect(snap2, OP_A), findEffect(snap1, OP_A), `${label}·轮2后 A effect 必须与轮1逐字段一致`);
    assert.deepEqual(findEffect(snap2, OP_C), findEffect(snap1, OP_C), `${label}·轮2后 C effect 必须与轮1逐字段一致`);
    assert.deepEqual(findLedger(snap2, OP_A), findLedger(snap1, OP_A), `${label}·轮2后 A ledger 必须逐字段不变（attempts=1/updated_at 不变）`);
    assert.deepEqual(findLedger(snap2, OP_C), findLedger(snap1, OP_C), `${label}·轮2后 C ledger 必须逐字段不变（attempts=1/updated_at 不变）`);
    assert.deepEqual(findLedger(snap2, OP_B), ledgerBOriginal, `${label}·轮2后 B 旧 failed ledger 不得被覆盖/改写`);
    assertEventRow(findEvent(snap2, entityBFixed), { entityId: entityBFixed, title: titleBFixed, startIso: START_BFIX_ISO, opId: OP_BFIX }, `${label}·轮2后 B-fixed`);
    assert.deepEqual(snap2.effects, [
      { operation_id: OP_A, entity_id: entityA, action: 'create', resulting_version: 1, created_at: NOW },
      { operation_id: OP_BFIX, entity_id: entityBFixed, action: 'create', resulting_version: 1, created_at: NOW },
      { operation_id: OP_C, entity_id: entityC, action: 'create', resulting_version: 1, created_at: NOW },
    ], `${label}·轮2后 effects 必须为 A / B-fixed / C 各 create v1`);
    assert.deepEqual(snap2.ledger.map((l) => l.id), [OP_A, OP_B, OP_BFIX, OP_C], `${label}·轮2后 ledger 行集合`);
    assertLedgerSucceeded(findLedger(snap2, OP_A), { opId: OP_A, key: KEY_A, entityId: entityA }, `${label}·轮2后 ledger A`);
    assertLedgerFailed(findLedger(snap2, OP_B), { opId: OP_B, key: KEY_B, code: 'TIME_MISSING' }, `${label}·轮2后 ledger B`);
    assertLedgerSucceeded(findLedger(snap2, OP_BFIX), { opId: OP_BFIX, key: KEY_BFIX, entityId: entityBFixed }, `${label}·轮2后 ledger B-fixed`);
    assertLedgerSucceeded(findLedger(snap2, OP_C), { opId: OP_C, key: KEY_C, entityId: entityC }, `${label}·轮2后 ledger C`);

    // ══════════════════ 轮 3a：再开新进程重放轮 2 乱序整批 → 全部 replay:true，DB snapshot 逐字段不变 ══════════════════
    const r3a = await runBatch('轮3a', round2Actions);
    assertExactKeys(r3a, ['ok', 'status', 'receipt', 'items', 'replay'], `${label}·轮3a 聚合结果键集`);
    assert.equal(r3a.ok, true);
    assert.equal(r3a.status, 'succeeded');
    assert.equal(r3a.replay, true, `${label}·轮3a 整批全部命中账本重放，聚合 replay 必须 true`);
    assert.equal(r3a.receipt.state, 'succeeded');
    assert.equal(r3a.receipt.partial, false);
    assert.equal(r3a.receipt.total, 3);
    assert.equal(r3a.receipt.succeeded, 3);
    assert.equal(r3a.receipt.failed, 0);
    assert.equal(r3a.receipt.unknown, 0);
    assert.equal(r3a.receipt.at, NOW);
    assert.equal(r3a.items.length, 3);
    assert.equal(r3a.receipt.items.length, 3);
    assertBatchItemSuccess(r3a.items[0], { opId: OP_C, entityId: entityC, title: titleC, startIso: START_C_ISO, replay: true }, `${label}·轮3a items[0] C`);
    assertReceiptItemSuccess(r3a.receipt.items[0], { opId: OP_C, entityId: entityC, replay: true }, `${label}·轮3a receipt.items[0] C`);
    assertBatchItemSuccess(r3a.items[1], { opId: OP_A, entityId: entityA, title: titleA, startIso: START_A_ISO, replay: true }, `${label}·轮3a items[1] A`);
    assertReceiptItemSuccess(r3a.receipt.items[1], { opId: OP_A, entityId: entityA, replay: true }, `${label}·轮3a receipt.items[1] A`);
    assertBatchItemSuccess(r3a.items[2], { opId: OP_BFIX, entityId: entityBFixed, title: titleBFixed, startIso: START_BFIX_ISO, replay: true }, `${label}·轮3a items[2] B-fixed`);
    assertReceiptItemSuccess(r3a.receipt.items[2], { opId: OP_BFIX, entityId: entityBFixed, replay: true }, `${label}·轮3a receipt.items[2] B-fixed`);
    const snap3a = captureDb('轮3a后');
    assert.deepEqual(snap3a, snap2, `${label}·轮3a 全 replay 后 DB（events/effects/ledger/verifications）必须与轮2后逐字段一致`);

    // ══════════════════ 轮 3b：再开新进程重发旧轮 1 原批 [A, B, C] → A/C replay 同 entity；B 旧 failed 重放，不新写 ══════════════════
    const r3b = await runBatch('轮3b', round1Actions);
    assertExactKeys(r3b, ['ok', 'status', 'code', 'message', 'retryable', 'receipt', 'items', 'replay'], `${label}·轮3b 聚合结果键集`);
    assert.equal(r3b.ok, false);
    assert.equal(r3b.status, 'partial', `${label}·轮3b 旧批含旧 failed B，聚合仍为 partial`);
    assert.equal(r3b.code, 'PARTIAL_FAILURE');
    assert.equal(r3b.retryable, false);
    assert.equal(r3b.replay, false);
    assert.equal(typeof r3b.message, 'string');
    assert.ok(r3b.message.length > 0);
    assertExactKeys(r3b.receipt, BATCH_RECEIPT_KEYS, `${label}·轮3b 聚合 receipt 键集`);
    assert.equal(r3b.receipt.state, 'partial');
    assert.equal(r3b.receipt.partial, true);
    assert.equal(r3b.receipt.total, 3);
    assert.equal(r3b.receipt.succeeded, 2);
    assert.equal(r3b.receipt.failed, 1);
    assert.equal(r3b.receipt.unknown, 0);
    assert.equal(r3b.receipt.at, NOW);
    assert.equal(r3b.items.length, 3);
    assert.equal(r3b.receipt.items.length, 3);
    assertBatchItemSuccess(r3b.items[0], { opId: OP_A, entityId: entityA, title: titleA, startIso: START_A_ISO, replay: true }, `${label}·轮3b items[0] A`);
    assertReceiptItemSuccess(r3b.receipt.items[0], { opId: OP_A, entityId: entityA, replay: true }, `${label}·轮3b receipt.items[0] A`);
    assertFailureShape(r3b.items[1], { code: 'TIME_MISSING', status: 400, retryable: false }, `${label}·轮3b items[1] B 旧失败重放`);
    assert.match(r3b.items[1].message, /start|缺失|必填|TIME_MISSING/i, `${label}·轮3b B 旧失败消息应与原失败一致`);
    assertReceiptItemFailed(r3b.receipt.items[1], { opId: OP_B, code: 'TIME_MISSING', status: 400 }, `${label}·轮3b receipt.items[1] B`);
    assertBatchItemSuccess(r3b.items[2], { opId: OP_C, entityId: entityC, title: titleC, startIso: START_C_ISO, replay: true }, `${label}·轮3b items[2] C`);
    assertReceiptItemSuccess(r3b.receipt.items[2], { opId: OP_C, entityId: entityC, replay: true }, `${label}·轮3b receipt.items[2] C`);
    const snap3b = captureDb('轮3b后');
    assert.deepEqual(snap3b, snap2, `${label}·轮3b 旧批重放后 DB（events/effects/ledger/verifications）必须与轮2后逐字段一致`);
    assert.deepEqual(snap3b, snap3a, `${label}·轮3b 后 DB 必须与轮3a后逐字段一致`);

    // ══════════════════ 最终逐字段核对：3 event / 3 effect / 4 ledger / 0 verification，attempts/updated_at 全部不变 ══════════════════
    withDb(scenario.storeDir, `${label}·最终`, (db) => {
      assertReal060Schema(db, `${label}·最终`);
      assertIntegrityOk(db, `${label}·最终`);
      assert.equal(countRows(db, 'tomorrow_schedule_events'), 3, `${label}: 最终全局 event 必须 3 条`);
      assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 3, `${label}: 最终全局 effect 必须 3 条`);
      assert.equal(countRows(db, 'tomorrow_operation_ledger'), 4, `${label}: 最终全局 ledger 必须 4 条`);
      assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 最终不得产生 verification`);
      assert.deepEqual(listLedger(db).map((l) => l.id), [OP_A, OP_B, OP_BFIX, OP_C], `${label}: 最终 ledger 行集合不得新增/缺失`);
      for (const opId of [OP_A, OP_B, OP_BFIX, OP_C]) {
        const l = ledgerRow(db, opId);
        assert.ok(l, `${label}: 缺少最终 ledger ${opId}`);
        assert.equal(l.attempts, 1, `${label}: ${opId} attempts 必须保持 1（跨进程重放不改写账本）`);
        assert.equal(l.created_at, NOW, `${label}: ${opId} created_at 必须为 NOW`);
        assert.equal(l.updated_at, NOW, `${label}: ${opId} updated_at 必须保持 NOW 不变`);
        assert.equal(l.owner_id, actor);
        assert.equal(l.kind, 'calendar.create');
      }
      assert.equal(ledgerRow(db, OP_A).status, 'succeeded');
      assert.equal(ledgerRow(db, OP_B).status, 'failed', `${label}: 旧 B 最终仍为 failed`);
      assert.equal(ledgerRow(db, OP_B).error_code, 'TIME_MISSING', `${label}: 旧 B error_code 仍 TIME_MISSING`);
      assert.equal(ledgerRow(db, OP_BFIX).status, 'succeeded');
      assert.equal(ledgerRow(db, OP_C).status, 'succeeded');
      const evs = listEvents(db, actor);
      assert.equal(evs.length, 3);
      const byOp = new Map(evs.map((e) => [e.operation_id, e]));
      assert.deepEqual([...byOp.keys()].sort(), [OP_A, OP_BFIX, OP_C], `${label}: 业务 provenance 只有 A/B-fixed/C`);
      assert.equal(byOp.get(OP_A).id, entityA);
      assert.equal(byOp.get(OP_BFIX).id, entityBFixed);
      assert.equal(byOp.get(OP_C).id, entityC);
      for (const [opId, entityId] of [[OP_A, entityA], [OP_BFIX, entityBFixed], [OP_C, entityC]]) {
        assert.equal(byOp.get(opId).version, 1, `${label}: ${opId} 最终 version 必须仍 1`);
        assert.equal(effectRow(db, opId).entity_id, entityId, `${label}: ${opId} effect.entity_id 必须对应`);
        assert.equal(effectRow(db, opId).action, 'create', `${label}: ${opId} effect.action=create`);
        assert.equal(effectRow(db, opId).resulting_version, 1, `${label}: ${opId} effect.resulting_version=1`);
      }
      assert.equal(effectRow(db, OP_B), undefined, `${label}: 旧 B failed 不得有 effect`);
      assert.equal(evs.some((e) => e.operation_id === OP_B), false, `${label}: 旧 B failed 不得有业务行`);
      for (const ev of evs) {
        assert.equal(ev.version, 1, `${label}: ${ev.operation_id} 最终 event.version 必须仍 1`);
        assert.equal(ev.deleted_at, null);
      }
    });

    t.diagnostic(`${label} 汇总 ${JSON.stringify({
      round1: { status: r1.status, succeeded: r1.receipt.succeeded, failed: r1.receipt.failed, entities: 2 },
      round2: { status: r2.status, replay: r2.replay, itemReplays: r2.items.map((i) => i.replay === true), entities: 3 },
      round3a: { status: r3a.status, replay: r3a.replay, itemReplays: r3a.items.map((i) => i.replay === true) },
      round3b: { status: r3b.status, itemResults: r3b.items.map((i) => (i.ok ? `replay:${i.replay}` : i.code)) },
      finalCounts: { events: snap3b.events.length, effects: snap3b.effects.length, ledger: snap3b.ledger.length, verifications: snap3b.verifications.length },
    })}`);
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
