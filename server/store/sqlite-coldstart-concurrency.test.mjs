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
//
// task-100 补强（仍只改本测试文件，不改产品）——针对“重复 seed/REPLACE 假绿”：
//   · 防假绿：并发后额外断言全部 TEXT PK seed 表（batches/widgets/briefs/brief_preferences/feature_flags/tasks/
//     diaries/events）的隐式 rowid 必须连续 1..N。重复 INSERT OR REPLACE 会「删旧行+插新行」，即使行数/主键/值
//     完全不变，rowid 也会后移到 N+1..2N（复审曾观察到 batches rowid 11–20）——旧断言只看 COUNT/主键/值会漏掉。
//   · AUTOINCREMENT 的 memories：断言 id/rowid 连续 1..N、sqlite_sequence.seq===N（重复 seed 追加新行会 >N），
//     且所有行 updated_at 严格相等并等于本轮冻结 seed 时刻（测试 child 仅把无参 new Date() 冻结为 SEED_CLOCK_ISO；
//     Date.now() 仍为真实时钟，busy 重试/GO 轮询/性能计时不受影响；仅用于消除同一次 seed 跨毫秒边界的合法抖动）。
//   · 后续不变：并发后新进程（不冻结、真实时钟）复跑 ensure，或 pending/final 重试后，全部 seed 行、隐式 rowid、
//     memories.updated_at、sqlite_sequence、迁移 applied_at 与快照逐字段 deepEqual（重复 seed/覆盖时间会改变 updated_at）。
//   · 新增「schema 已就绪、seed 表全空」的并发 seed 竞争窗口（3 轮 × 6 个全新进程、统一 GO）：把竞争直接压到
//     seedIfEmpty/seedContent 的快路径检查与写事务之间；去掉事务内 recheck 的临时负向版本在此稳定失败
//     （batches rowid 变为 11–20 / 51–60 等），旧行数断言仍为绿；恢复产品修复后 3/3 全绿。
//
// task-103/105/108 补强（只改本测试文件）：第 4 个 test「启动总预算」覆盖：
//   A) 单阶段静默等锁 + 仅必要写（task-108 warm 零写后）：构造 1 个 widget source 缺失 + 1 个缺失 event；注入预算 500ms ≪ busy_timeout 3000ms，
//      父持锁 1200ms（>预算、<busy_timeout，留 1800ms 裕量）→ backfill 仅 1 次必要 UPDATE 静默等锁成功（无 busy 异常/lastBusyError=null），
//      但总预算已过 → 后续 ingest 入口 fail-closed 抛预算错，仍带 busy 语义（errcode/errno=5 + message database is locked）；已提交的
//      1 行修正不误报；缺失 event 仍缺；同进程重试只补 1 行 event（totalChanges 1→2，严格增量 1）证明 initializedDb 未提前置位，
//      恢复后内容快照=基线（仅补回 event 的 rowid 位置变化）。
//   B) 多阶段预算消耗（P2-2）：预算放宽到 6000ms、阶段1 慢 INSERT 缩到 ~0.5s（负载下仍远 <预算，不会提前撞预算）；阶段1 静默等锁到
//      1500ms 后提交；父进程重取写锁并持有到 6500ms（>共享 budget、<阶段2 每阶段重置整预算 ≈stage2start+6000 ≥ ~8000）→
//      阶段2 COMMIT 前 ROLLBACK+预算错；每阶段重置版会成功（可区分）。
//   C) 冷 seed 事务跨 deadline：BEGIN 静默等锁成功但预算已过 → COMMIT 前 ROLLBACK，seed 全表不落盘；同进程重试完整 seed。
//   D) 迁移 040 应用跨 deadline（慢 UPDATE 触发器 + attempt1 标准 busy cause）→ COMMIT 前 ROLLBACK，迁移不登记/对象不残留，
//      错误不被 migration failed 包装且保留 code/errcode/cause；重试后 040 恰好应用一次。
//   E) 非 busy 错误（DROP TABLE widgets → no such table: widgets）立即原样抛出：不重试、不吞、不改写成 busy/budget。
//   如实口径（P2-4）：生产默认 15000ms 不降低；单次 attempt 的 busy_timeout=3000 可越过 deadline，因此默认持续持锁最坏仍约
//   budget+一次 busy_timeout ≈ 16.8s（不是硬性 ≤15s）；共享预算解决多阶段不再各自重置 15s 累加、后续阶段到期 fail-closed、
//   已提交成功不再事后误报失败。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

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
// 额外并发 seed 竞争窗口（schema 已就绪、seed 表全空）：让 6 个全新进程在 seedIfEmpty/seedContent 的
// 快路径检查与写事务之间直接相撞，用于可靠暴露「去掉事务内 recheck 后重复 INSERT OR REPLACE」的回归。
const SEED_RACE_ROUNDS = 3;

// task-103/105：ensure 全阶段共享总预算测试（生产默认 STARTUP_BUDGET_MS=15000 不降低；仅测试用 ensureSqlite({startupBudgetMs}) 注入短预算）。
// 如实口径（P2-4）：默认 15000ms 下，外部持续持锁且只走到一个阻塞写阶段时，最坏仍约 budget + 一次 busy_timeout
// ≈ 16.8s（单次 attempt 可越过 deadline），并非硬性 ≤15s；共享预算解决的是多阶段不再各自重置 15s 累加、越界后不再开启新阶段、
// 已提交成功不再事后误报。测试用注入短预算 + 多阶段窗口把该差异确定性放大。
const PROD_BUSY_TIMEOUT_MS = 3000; // 生产 busy_timeout 保持 3000；单次 attempt 允许越过 deadline 的宽限依据
const NONBUSY_BUDGET_MS = 5000;

// A) 单阶段静默等锁 + 仅必要写：注入预算 500ms ≪ busy_timeout 3000ms；父持锁 1200ms（>预算、<busy_timeout，留 1800ms 抗负载裕量）→
//    预置 1 个 widget source 缺失 + 1 个缺失 event：backfill 的唯一 UPDATE 静默等锁成功（不抛 busy，cause=null），随后 ingest 入口 fail-closed
//    抛带 busy 语义的预算错；已提交 1 行修正不误报；缺失 event 仍缺；同进程重试只补 1 行（totalChanges 1→2）。
const LOCK_BUDGET_MS = 500;
const LOCK_HOLD_MS = 1200;
const LOCK_FIRST_MIN_MS = LOCK_BUDGET_MS; // 必须确实越过注入预算才失败
const LOCK_FIRST_MAX_MS = LOCK_BUDGET_MS + PROD_BUSY_TIMEOUT_MS + 3000; // 6500ms 宽限

// B) 多阶段预算消耗（区分“每阶段重置预算”）：预算放宽到 6000ms，阶段1 慢 INSERT 事务缩短到 ~0.5s（负载下也远 <6000ms，
//    不会像旧版 3000ms 那样在负载下提前撞预算）；阶段1 静默等锁到 1500ms(<busy_timeout) 后提交并落在共享预算内；
//    父进程在阶段1事务期间紧密自旋重取写锁并持有到 6500ms(>共享 budget 6000ms，但 < 阶段2 每阶段重置后的整预算 ≈ stage2start+6000 ≥ ~8000ms)；
//    阶段2(seedContent BEGIN/COMMIT) 等到 6500ms 才静默成功（期间可能经历 1 次 busy_timeout 后重试，最终成功）：共享预算必须 COMMIT 前 ROLLBACK+预算错；
//    每阶段重置版在 6500ms 仍小于自身整预算 → 成功（被断言抓住）。
const MULTI_BUDGET_MS = 6000;
const MULTI_FIRST_RELEASE_MS = 1500; // < busy_timeout：首次等待静默成功
const MULTI_REACQUIRE_GAP_MS = 250; // 释放后先让 child 的 busy handler 醒来并进入阶段1慢事务，再自旋重取锁（避免立刻抢回只阻塞阶段1）
const MULTI_SECOND_RELEASE_MS = 6500; // > budget 6000；阶段2 每阶段重置预算 deadline≈stage2start+6000≈8000+ > 6500（~1500ms+裕量）
const MULTI_SLOW_INSERT_CTE = 50000; // 阶段1慢 INSERT 约 0.5s 正常（负载下 ~1–1.5s 仍远 < 6000ms 预算）；给父进程自旋重取锁足够窗口
const MULTI_FIRST_MIN_MS = 5600; // 首次失败必须发生在越过共享预算 6000ms 附近（旧实现/阶段重置版会 ok:true 被更早断言抓住）
const MULTI_FIRST_MAX_MS = 11500; // 6500ms 第二段释放 + 慢阶段收尾 + 负载宽限

// C) 冷 seed 事务跨 deadline：空 seed 库 + 注入预算 500ms；父持锁 1000ms(>预算、<busy_timeout，留 2000ms 裕量) → seedIfEmpty 的
//    BEGIN IMMEDIATE 静默等锁成功，但 COMMIT 前检查已过期 → ROLLBACK+预算错；seed 表必须保持全空（不得落盘）。
const SEED_CROSS_BUDGET_MS = 500;
const SEED_CROSS_RELEASE_MS = 1000;
const SEED_CROSS_MIN_MS = 800;
const SEED_CROSS_MAX_MS = 5000;

// D) 迁移应用跨 deadline（回退 040 制造待应用迁移 + 慢 UPDATE 触发器 ~1.5s）：
//    注入预算 5800ms；父持锁 5000ms（比 busy_timeout=3000 多 2000ms 裕量）：attempt1 busy_timeout(~3.0–3.3s) 抛标准 busy；
//    attempt2 在释放后静默成功并执行 040 慢迁移（~1.5s），使 COMMIT 前越过预算 5800ms → ROLLBACK+预算错（带 attempt1 的 busy cause）；
//    migrate 不得包成 migration failed，必须保留 code/cause。
const MIG_BUDGET_MS = 5800;
const MIG_FIRST_RELEASE_MS = 5000;
const MIG_SLOW_ROWS = 40;
const MIG_SLOW_UPDATE_CTE = 200000; // ~40ms/行 × 40 行 ≈ 1.5s 正常（负载下更长，只会更稳越过预算）
const MIG_FIRST_MIN_MS = 5600;
const MIG_FIRST_MAX_MS = 11000;

// 冷启动并发波冻结的 seed 时刻（仅测试 child 的无参 new Date()；Date.now() 仍为真实时钟，busy 重试/GO 轮询不受影响）。
// seedContent 的 memories.updated_at 与 migrate 的 applied_at 用 new Date().toISOString()；冻结后同一轮所有行严格相等，
// 后续新进程（不冻结、真实时钟）ensure 若发生重复 seed/覆盖，updated_at 会变成真实当前时间，被“等于冻结值/快照不变”抓住。
const SEED_CLOCK_ISO = '2026-12-17T04:00:00.000Z';

// fixture 期望值：seed 只发生一次（并发首次 ensure 也不得重复 seed / 覆盖 memories.updated_at）。
const readFixture = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'server', 'fixtures', name), 'utf8'));
const SEED = (() => {
  const tasks = readFixture('tasks.json').data || [];
  const diaries = readFixture('diaries.json').data || [];
  const memories = readFixture('memories-overview.json').data?.items || [];
  const batches = readFixture('batches.json').batches || [];
  const briefsDoc = readFixture('briefs.json');
  const preferences = readFixture('preferences.json')?.data || {};
  const featureFlags = readFixture('feature-flags.json')?.data?.items || [];
  return {
    tasks: tasks.length,
    diaries: diaries.length,
    memories: memories.length,
    batches: batches.length,
    widgets: batches.reduce((n, b) => n + (b.widgets || []).length, 0),
    briefs: (briefsDoc.data?.items || briefsDoc.data?.briefs || []).length,
    // 与 seedIfEmpty 相同的过滤口径：只 seed 含 text/version 的对象项。
    briefPreferences: Object.entries(preferences).filter(([, p]) => p && typeof p === 'object' && ('text' in p || 'version' in p)).length,
    featureFlags: featureFlags.length,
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
  '// 仅测试 child：把无参 new Date() 冻结为同一 seed 时刻（用于 memories.updated_at / schema_migrations.applied_at）；',
  '// Date.now() 仍走真实时钟，busy 重试 deadline、GO 轮询与性能计时不受影响。后续 reensure/retry 子进程不传 freezeSeedIso，用真实时钟。',
  'const REAL_DATE = Date;',
  'if (spec.freezeSeedIso) {',
  '  class FixedNoArgDate extends REAL_DATE {',
  '    constructor(...args) { if (args.length === 0) super(spec.freezeSeedIso); else super(...args); }',
  '    static now() { return REAL_DATE.now(); }',
  '  }',
  '  globalThis.Date = FixedNoArgDate;',
  '}',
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
  '  mod = await import(spec.mode === "ensure" || spec.mode === "lock-retry" || spec.mode === "warm-zero" ? spec.sqliteUrl : spec.kernelUrl);',
  '} catch (error) {',
  '  if (!spec.noBarrier) publish(spec.readyFile, { pid: process.pid, index: spec.index, importError: String((error && error.stack) || error) });',
  '  else publish(spec.resultFile, { pid: process.pid, index: spec.index, importError: String((error && error.stack) || error) });',
  '  process.exit(0);',
  '}',
  'if (!spec.noBarrier) {',
  '  publish(spec.readyFile, { pid: process.pid, index: spec.index, readyAt: Date.now() });',
  '  waitForGo();',
  '}',
  'if (spec.mode === "lock-retry") {',
  '  // task-103：外部连接持写锁期间首次 ensure 应在注入的短总预算附近有界失败；',
  '  // 父进程释放锁后，同一进程再次 ensure 必须真正重跑幂等初始化并成功（证明失败未把 initializedDb 置位）。',
  '  publish(spec.startedFile, { pid: process.pid, at: Date.now() });',
  '  let first;',
  '  {',
  '    const t = performance.now();',
  '    try {',
  '      mod.ensureSqlite({ startupBudgetMs: spec.firstBudgetMs });',
  '      first = { ok: true, ms: Math.round(performance.now() - t) };',
  '    } catch (error) {',
  '      first = { ok: false, ms: Math.round(performance.now() - t), error: { name: error && error.name, message: String((error && error.message) || error), code: error && error.code, errcode: error && error.errcode, errno: error && error.errno, cause: error && error.cause ? { name: error.cause.name, message: String(error.cause.message || error.cause), code: error.cause.code, errcode: error.cause.errcode, errno: error.cause.errno } : null } };',
  '    }',
  '  }',
  '  // P2-3：记录首次失败后同一连接累计 total_changes；重试后的 totalChanges 必须严格大于它（增量证明真正重跑初始化）。',
  '  try {',
  '    const dbf = globalThis.__todaySqlite;',
  '    first.totalChanges = dbf ? Number(dbf.prepare("SELECT total_changes() AS c").get().c) : 0;',
  '  } catch { first.totalChanges = 0; }',
  '  publish(spec.firstResultFile, first);',
  '  const releaseDeadline = Date.now() + 60000;',
  '  while (!fs.existsSync(spec.releaseFile)) {',
  '    if (Date.now() > releaseDeadline) throw new Error("RELEASE_TIMEOUT");',
  '    sleep(5);',
  '  }',
  '  let second;',
  '  {',
  '    const t = performance.now();',
  '    try {',
  '      const db = mod.ensureSqlite(spec.retryBudgetMs ? { startupBudgetMs: spec.retryBudgetMs } : undefined);',
  '      second = {',
  '        ok: true, ms: Math.round(performance.now() - t),',
  '        migrations: Number(db.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c),',
  '        journalMode: db.prepare("PRAGMA journal_mode").get().journal_mode,',
  '        integrity: Object.values(db.prepare("PRAGMA integrity_check").get())[0],',
  '        totalChanges: Number(db.prepare("SELECT total_changes() AS c").get().c),',
  '      };',
  '    } catch (error) {',
  '      second = { ok: false, ms: Math.round(performance.now() - t), error: { name: error && error.name, message: String((error && error.message) || error), code: error && error.code, errcode: error && error.errcode, errno: error && error.errno, cause: error && error.cause ? { name: error.cause.name, message: String(error.cause.message || error.cause), code: error.cause.code, errcode: error.cause.errcode, errno: error.cause.errno } : null } };',
  '    }',
  '  }',
  '  publish(spec.resultFile, { phase: "lock-retry-finished", pid: process.pid, index: spec.index, first, second });',
  '  process.exit(0);',
  '}',
  'if (spec.mode === "warm-zero") {',
  '  // task-108：真实新进程 warm ensure 零写探针。',
  '  // 先用独立观察连接核对“打开时 total_changes=0 / data_version / journal_mode / integrity”；',
  '  // 再调用真实 ensureSqlite（默认预算，无注入），最后从 app 连接读取 total_changes、从观察连接读取 data_version。',
  '  const { DatabaseSync: CheckDB } = await import("node:sqlite");',
  '  const obs = new CheckDB(spec.dbPath);',
  '  obs.exec("PRAGMA busy_timeout = 5000");',
  '  const observerBefore = {',
  '    totalChanges: Number(obs.prepare("SELECT total_changes() AS c").get().c),',
  '    dataVersion: Number(obs.prepare("PRAGMA data_version").get().data_version),',
  '    journalMode: String(obs.prepare("PRAGMA journal_mode").get().journal_mode || "").toLowerCase(),',
  '    integrity: Object.values(obs.prepare("PRAGMA integrity_check").get())[0],',
  '  };',
  '  const t = performance.now();',
  '  let payload;',
  '  try {',
  '    const db = mod.ensureSqlite(spec.ensureOptions || undefined);',
  '    const appDb = globalThis.__todaySqlite || db;',
  '    // 额外直接验证“全部预期 id 已存在时 ingestEvents 不 BEGIN/不 exec/不写”：传入只计数 exec 的 facade。',
  '    // 旧实现即使全部事件已存在也会 exec(BEGIN)+exec(COMMIT)（共 2 次）→ 被 ingestExecCalls===0 抓住。',
  '    const collect = await import(spec.collectUrl);',
  '    let ingestExecCalls = 0;',
  '    const facade = { prepare: (sql) => appDb.prepare(sql), exec: (sql) => { ingestExecCalls += 1; return appDb.exec(sql); } };',
  '    collect.ingestEvents(facade);',
  '    payload = {',
  '      pid: process.pid, index: spec.index, ok: true, ms: Math.round(performance.now() - t),',
  '      totalChanges: Number(appDb.prepare("SELECT total_changes() AS c").get().c),',
  '      ingestExecCalls,',
  '      migrations: Number(appDb.prepare("SELECT COUNT(*) AS c FROM schema_migrations").get().c),',
  '      journalMode: String(appDb.prepare("PRAGMA journal_mode").get().journal_mode || "").toLowerCase(),',
  '      integrity: Object.values(appDb.prepare("PRAGMA integrity_check").get())[0],',
  '      observerBefore,',
  '      observerAfter: {',
  '        totalChanges: Number(obs.prepare("SELECT total_changes() AS c").get().c),',
  '        dataVersion: Number(obs.prepare("PRAGMA data_version").get().data_version),',
  '        journalMode: String(obs.prepare("PRAGMA journal_mode").get().journal_mode || "").toLowerCase(),',
  '        integrity: Object.values(obs.prepare("PRAGMA integrity_check").get())[0],',
  '      },',
  '    };',
  '  } catch (error) {',
  '    payload = { pid: process.pid, index: spec.index, ok: false, ms: Math.round(performance.now() - t), error: { name: error && error.name, message: String((error && error.message) || error), code: error && error.code, errcode: error && error.errcode, errno: error && error.errno } };',
  '  } finally { try { obs.close(); } catch { /* ignore */ } }',
  '  publish(spec.resultFile, payload);',
  '  process.exit(0);',
  '}',
  'const startedAt = Date.now();',
  'let payload;',
  'try {',
  '  if (spec.mode === "ensure") {',
  '    // 真实冷启动：首次 ensureSqlite() → connect(WAL/busy_timeout) + migrate(001–061) + 列补齐 + seed + backfill + ingest',
  '    const db = mod.ensureSqlite(spec.ensureOptions || undefined);',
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
      // 并发波内所有 child 冻结无参 new Date() 到同一 SEED_CLOCK_ISO（仅影响 seed updated_at / 迁移 applied_at）；
      // pending/final 重试与 reensure 走 runOneShot（不冻结、真实时钟），用于抓“后续 ensure 重写 updated_at”。
      const spec = { index: i, goFile, readyFile, resultFile, freezeSeedIso: SEED_CLOCK_ISO, ...specOf(i) };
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
async function runOneShot({ dir, storeDir, label, spec, allowThrown = false }) {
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
    if (!allowThrown) assert.ok(!payload.thrown, `${label}: 子进程抛出未捕获异常：${JSON.stringify(payload.thrown)}`);
    assert.ok(!payload.importError, `${label}: 模块导入失败：${payload.importError}`);
    return payload;
  } finally {
    terminateStray(state);
  }
}

// 等待子进程写出 marker 文件（不要求子进程已退出；用于锁预算测试先读首次失败结果再释放外部锁）。
async function waitForFile(filePath, timeoutMs, label, state) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return;
    if (state && (state.child.exitCode !== null || state.child.signalCode !== null)) {
      if (fs.existsSync(filePath)) return;
      throw new Error(`${label}: 子进程在写出 marker 前退出（code=${state.child.exitCode}, signal=${state.child.signalCode}）；${childDiagnostics(state)}`);
    }
    await sleep(5);
  }
  throw new Error(`${label}: 等待文件超时 ${timeoutMs}ms：${filePath}；${state ? childDiagnostics(state) : ''}`);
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

// 所有由 seedIfEmpty/seedContent 写入的 TEXT PK 表（隐式 rowid）；值为 SEED 中的期望行数。
const TEXT_PK_SEED_TABLES = [
  ['batches', 'batches'],
  ['widgets', 'widgets'],
  ['briefs', 'briefs'],
  ['brief_preferences', 'briefPreferences'],
  ['feature_flags', 'featureFlags'],
  ['tasks', 'tasks'],
  ['diaries', 'diaries'],
  ['events', 'events'],
];

// 强断言 1（TEXT PK 表）：并发后 rowid 必须连续 1..N。重复 seed 的 INSERT OR REPLACE 会「删旧行+插新行」，
// 即使行数/主键/值完全不变，被 REPLACE 的行也会拿到 N+1..2N 的新 rowid（复审观察到 batches rowid 11–20）；
// 旧断言只看 COUNT/值会假绿，rowid 后移/空洞/不连续即失败。
function assertRowidDense(db, table, expectedCount, label) {
  const rowids = db.prepare(`SELECT rowid AS rid FROM ${table} ORDER BY rowid`).all().map((row) => Number(row.rid));
  const expected = Array.from({ length: expectedCount }, (_, i) => i + 1);
  assert.deepEqual(rowids, expected, `${label}: ${table} 的 rowid 必须连续为 1..${expectedCount}（无空洞/无后移）；重复 INSERT OR REPLACE 会删旧行再插新行，把 rowid 推进到 N+1..。实际 count=${rowids.length}, min=${rowids[0]}, max=${rowids[rowids.length - 1]}, 前12个=${JSON.stringify(rowids.slice(0, 12))}`);
}

// 强断言 2（AUTOINCREMENT 的 memories）：并发后 id/rowid 只能连续 1..N、sqlite_sequence.seq 恰为 N，
// 且所有行的 updated_at 必须严格相等并等于本轮冻结的 seed 时刻（不是真实当前时间）。
// 重复 seed 若追加行会得到 id/seq>N、COUNT 增加；若覆盖既有行/重写时间会改变 updated_at。
function assertMemoriesSeedOnce(db, label, expectedUpdatedAt) {
  const expectedIds = Array.from({ length: SEED.memories }, (_, i) => i + 1);
  const rows = list(db, 'SELECT id, rowid AS rid, kind, updated_at FROM memories ORDER BY id');
  assert.deepEqual(rows.map((row) => Number(row.id)), expectedIds, `${label}: memories.id 必须连续为 1..${SEED.memories}（AUTOINCREMENT 不复用；重复 seed 会追加 N+1.. 或留下空洞），实际=${JSON.stringify(rows.map((row) => row.id))}`);
  assert.deepEqual(rows.map((row) => Number(row.rid)), expectedIds, `${label}: memories.rowid 必须等于 id 连续 1..${SEED.memories}，实际=${JSON.stringify(rows.map((row) => row.rid))}`);
  const seqRow = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'memories'").get();
  assert.ok(seqRow, `${label}: sqlite_sequence 缺少 memories 行（AUTOINCREMENT 未生效？）`);
  assert.equal(Number(seqRow.seq), SEED.memories, `${label}: sqlite_sequence.memories.seq 必须为 ${SEED.memories}（每次 INSERT OR REPLACE 新行都会推进 seq；重复 seed 会大于 N），实际 ${seqRow.seq}`);
  const updatedAts = rows.map((row) => row.updated_at);
  assert.deepEqual(updatedAts, Array.from({ length: SEED.memories }, () => expectedUpdatedAt), `${label}: memories.updated_at 必须全部相等且等于本轮冻结 seed 时刻 ${expectedUpdatedAt}（实际=${JSON.stringify(updatedAts)}；并发第二轮 seed/真实时钟覆盖会不同）`);
  assert.equal(new Set(updatedAts).size, 1, `${label}: memories.updated_at 必须完全相等，实际=${JSON.stringify(updatedAts)}`);
}

function assertSeedOnceInvariants(db, label, expectedUpdatedAt = SEED_CLOCK_ISO) {
  const counts = {
    tasks: countRows(db, 'tasks'),
    diaries: countRows(db, 'diaries'),
    memories: countRows(db, 'memories'),
    batches: countRows(db, 'batches'),
    widgets: countRows(db, 'widgets'),
    briefs: countRows(db, 'briefs'),
    briefPreferences: countRows(db, 'brief_preferences'),
    featureFlags: countRows(db, 'feature_flags'),
    events: countRows(db, 'events'),
  };
  assert.deepEqual(counts, SEED, `${label}: 并发冷启动后 seed 行数必须等于单次 fixture seed（不得重复/缺失），实际 ${JSON.stringify(counts)}，期望 ${JSON.stringify(SEED)}`);
  // 无重复主键（INSERT OR REPLACE 若并发重复 seed 也不得留下重复行；这里同时验证唯一性）。
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM tasks').get().c), SEED.tasks, `${label}: tasks 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM widgets').get().c), SEED.widgets, `${label}: widgets 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM batches').get().c), SEED.batches, `${label}: batches 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM briefs').get().c), SEED.briefs, `${label}: briefs 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT brief_id) AS c FROM brief_preferences').get().c), SEED.briefPreferences, `${label}: brief_preferences 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT key) AS c FROM feature_flags').get().c), SEED.featureFlags, `${label}: feature_flags 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT id) AS c FROM events').get().c), SEED.events, `${label}: events 主键必须唯一`);
  assert.equal(Number(db.prepare('SELECT COUNT(DISTINCT date) AS c FROM diaries').get().c), SEED.diaries, `${label}: diaries 日期主键必须唯一`);
  // ★ 新增并发 seed-once 强断言：TEXT PK 表 rowid 连续 1..N；AUTOINCREMENT memories id/seq/updated_at。
  for (const [table, key] of TEXT_PK_SEED_TABLES) assertRowidDense(db, table, SEED[key], label);
  assertMemoriesSeedOnce(db, label, expectedUpdatedAt);
  // backfill/ingest 的确定性结果：widgets.source 按 fixture 批次集合回填；events fixture 按固定 id 各落一次。
  const batchIds = new Set((readFixture('batches.json').batches || []).map((b) => b.id));
  for (const w of list(db, 'SELECT id, batch_id, source FROM widgets')) {
    assert.equal(w.source, batchIds.has(w.batch_id) ? 'history' : 'generated', `${label}: widget ${w.id} source 回填值不符（期望按 fixture 批次集合决定）`);
  }
  const eventSources = Object.fromEntries(list(db, 'SELECT source, COUNT(*) AS c FROM events GROUP BY source').map((row) => [row.source, Number(row.c)]));
  assert.deepEqual(eventSources, { task: SEED.tasks, diary: SEED.diaries, memory: SEED.memories }, `${label}: events fixture 应按确定性 id 各 ingest 一次（不重复/不缺失），实际 ${JSON.stringify(eventSources)}`);
  // 迁移只应用一次（版本唯一、数量=真实迁移文件数；登记表 rowid 同样连续 1..M，重复删插会暴露）。
  const migrationVersions = list(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version);
  assert.equal(migrationVersions.length, MIGRATION_FILES.length, `${label}: schema_migrations 行数应等于迁移文件数 ${MIGRATION_FILES.length}，实际 ${migrationVersions.length}`);
  assert.deepEqual(migrationVersions, MIGRATION_FILES, `${label}: schema_migrations 必须恰好是全部真实迁移且各一次`);
  assertRowidDense(db, 'schema_migrations', MIGRATION_FILES.length, label);
}

// seed 全量快照（含隐式 rowid / sqlite_sequence / updated_at / 迁移 applied_at）：用于“后续新进程 ensure/重试后完全不变”断言。
function captureSeedSnapshot(db) {
  const snapshot = {};
  for (const [table] of TEXT_PK_SEED_TABLES) snapshot[table] = list(db, `SELECT rowid AS rid, * FROM ${table} ORDER BY rowid`);
  snapshot.memories = list(db, 'SELECT rowid AS rid, * FROM memories ORDER BY rowid');
  snapshot.sqlite_sequence = list(db, 'SELECT name, seq FROM sqlite_sequence ORDER BY name');
  snapshot.migrations = list(db, 'SELECT rowid AS rid, version, applied_at FROM schema_migrations ORDER BY rowid');
  return snapshot;
}

// 诊断（不参与判定）：并发 seed 后各表 rowid 范围、memories seq、updated_at，写入 t.diagnostic 供报告引用。
function seedDiagnostics(db) {
  const rowidRanges = {};
  for (const table of ['batches', 'widgets', 'briefs', 'brief_preferences', 'feature_flags', 'tasks', 'diaries', 'events', 'memories', 'schema_migrations']) {
    const row = db.prepare(`SELECT COUNT(*) AS c, MIN(rowid) AS mn, MAX(rowid) AS mx FROM ${table}`).get();
    rowidRanges[table] = [Number(row.mn), Number(row.mx)];
  }
  const seq = db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'memories'").get();
  return {
    rowidRanges,
    memoriesSeq: seq ? Number(seq.seq) : null,
    memoriesUpdatedAt: list(db, 'SELECT updated_at FROM memories ORDER BY id').map((row) => row.updated_at),
  };
}

// 清空全部 seed 表与自增序列，保留 schema/迁移/补齐列（用于“空 seed 竞争窗口”与冷 seed 回滚测试）。
function clearSeedData(db, label) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of ['brief_preferences', 'widgets', 'batches', 'briefs', 'feature_flags', 'tasks', 'diaries', 'memories', 'events']) db.exec(`DELETE FROM ${table}`);
    db.exec('DELETE FROM sqlite_sequence');
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    throw error;
  }
  assertSeedTablesEmpty(db, label);
}

// “空 seed 竞争窗口”前置检查：只清了 seed 数据，schema/迁移/补齐列仍在；seed 表全空、sqlite_sequence 归零。
function assertSeedTablesEmpty(db, label) {
  for (const [table] of TEXT_PK_SEED_TABLES) {
    assert.equal(countRows(db, table), 0, `${label}: ${table} 必须为空（seed 行不得落盘/残留）`);
  }
  assert.equal(countRows(db, 'memories'), 0, `${label}: memories 必须为空`);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM sqlite_sequence').get().c), 0, `${label}: sqlite_sequence 必须为空（memories 下次应从 id=1 开始）`);
  assert.equal(countRows(db, 'schema_migrations'), MIGRATION_FILES.length, `${label}: 迁移登记必须保留（只清 seed 数据，不重建 schema）`);
  assertTaskColumns(db, label);
}

// P1 预算错误统一断言：code 保留、始终 busy 语义、不得包装成 migration failed、cause 按场景断言。
function assertBudgetBusyError(error, label, { expectCause = false, expectNoCause = false } = {}) {
  assert.ok(error && typeof error === 'object', `${label}: 缺少预算错误对象：${JSON.stringify(error)}`);
  assert.equal(error.code, 'SQLITE_STARTUP_BUDGET_EXCEEDED', `${label}: 预算错误 code 应保留 SQLITE_STARTUP_BUDGET_EXCEEDED：${JSON.stringify(error)}`);
  const message = String(error.message || '');
  const busySemantics = error.errcode === 5 || error.errno === 5 || /database is locked|SQLITE_BUSY|SQLITE_LOCKED|database table is locked/i.test(message);
  assert.ok(busySemantics, `${label}: 预算错误必须始终带 busy 语义（errcode/errno=5 或 message 含 database is locked），否则 operationLedger.isBusyError 会误归 storage_error：${JSON.stringify(error)}`);
  assert.match(message, /startup budget exceeded/i, `${label}: 预算错误 message 应明确 budget：${JSON.stringify(message)}`);
  assert.ok(!/^migration failed/i.test(message), `${label}: 预算错误不得被包装成 migration failed：${JSON.stringify(message)}`);
  if (expectCause) {
    assert.ok(error.cause && typeof error.cause === 'object', `${label}: 应保留最后一次 busy cause：${JSON.stringify(error)}`);
    const causeMessage = String(error.cause.message || '');
    assert.ok(error.cause.errcode === 5 || error.cause.errno === 5 || /database is locked|SQLITE_BUSY|SQLITE_LOCKED|database table is locked/i.test(causeMessage), `${label}: cause 应是标准 busy 错误：${JSON.stringify(error.cause)}`);
  }
  if (expectNoCause) assert.ok(!error.cause, `${label}: 静默等锁成功场景不应有 busy cause（lastBusyError=null），仍须靠 errcode/errno=5 + message busy 语义归类：${JSON.stringify(error)}`);
  return error;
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
    assertSeedOnceInvariants(db, label, SEED_CLOCK_ISO);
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
    return { events, effects, ledger, seed: captureSeedSnapshot(db), seedDiagnostics: seedDiagnostics(db) };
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
        // 强断言：pending/final 重试子进程（不冻结、真实时钟）不得重跑 seed 或改写 memories.updated_at/rowid/seq。
        assertSeedOnceInvariants(db, `${label}·重试后`, SEED_CLOCK_ISO);
        assert.deepEqual(captureSeedSnapshot(db), beforeRetries.seed, `${label}: 同 key 重试不得重跑 seed/改动任何 seed 行、rowid、memories.updated_at、sqlite_sequence 或迁移 applied_at`);
        assert.deepEqual(list(db, 'SELECT * FROM tomorrow_schedule_events ORDER BY id'), beforeRetries.events, `${label}: 重试不得新写/改动 event`);
        assert.deepEqual(list(db, 'SELECT * FROM tomorrow_calendar_operation_effects ORDER BY operation_id'), beforeRetries.effects, `${label}: 重试不得产生第二 effect`);
        assert.deepEqual(list(db, 'SELECT * FROM tomorrow_operation_ledger ORDER BY id'), beforeRetries.ledger, `${label}: 重试不得改写/新增 ledger（attempts/updated_at 不变）`);
        assert.equal(countRows(db, 'tomorrow_schedule_events'), 1, `${label}: 最终 event 仍恰好 1 条`);
        assert.equal(countRows(db, 'tomorrow_calendar_operation_effects'), 1, `${label}: 最终 effect 仍恰好 1 条`);
        assert.equal(countRows(db, 'tomorrow_operation_ledger'), 1, `${label}: 最终 ledger 仍恰好 1 条`);
        assert.equal(countRows(db, 'tomorrow_operation_verifications'), 0, `${label}: 最终仍无 verification`);
      });

      const summary = { round, n: SAME_KEY_N, success: successes.length, replayTrue: replaySuccesses.length, pending: pendings.length, pendingRetries, finalRetry: { replay: finalRetry.replay, entityId: finalRetry.receipt.entityId, version: finalRetry.receipt.version }, finalCounts: { events: 1, effects: 1, ledger: 1 }, seed: beforeRetries.seedDiagnostics, retriesKeptSeedUnchanged: true };
      t.diagnostic(`${label} ${JSON.stringify(summary)}`);
    } finally {
      cleanupRound(dir);
    }
  }
});

// ===========================================================================
// 测试 2：冷启动不同 key 并发（各自只写一条）
// ===========================================================================
test('冷启动并发·不同 key：6 个真实子进程无预热同时首次 createCalendarItem 各用独立 key（统一 GO，重复 3 轮）→ 全部成功且各写 1 event/1 effect/1 ledger，version=1', { timeout: 180000 }, async (t) => {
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

      let diffDiagnostics = null;
      withDb(storeDir, `${label}·结束后`, (db) => {
        assertIntegrityOk(db, `${label}·结束后`);
        assertSeedOnceInvariants(db, `${label}·结束后`, SEED_CLOCK_ISO);
        assertTaskColumns(db, `${label}·结束后`);
        diffDiagnostics = seedDiagnostics(db);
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
      t.diagnostic(`${label} ${JSON.stringify({ round, n: DIFF_KEY_N, allOk: true, seed: diffDiagnostics })}`);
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

      let firstWaveDiagnostics = null;
      withDb(storeDir, `${label}·首次并发结束后`, (db) => {
        assertIntegrityOk(db, `${label}·首次并发结束后`);
        // 强断言：rowid 连续 1..N（batches/widgets/briefs/brief_preferences/feature_flags/tasks/diaries/events）、
        // memories id/rowid 连续 1..N + sqlite_sequence.seq=N + updated_at 全等且等于冻结 seed 时刻。
        assertSeedOnceInvariants(db, `${label}·首次并发结束后`, SEED_CLOCK_ISO);
        assertTaskColumns(db, `${label}·首次并发结束后`);
        firstWaveDiagnostics = seedDiagnostics(db);
      });

      // 并发首次 ensure 之后，再用全新进程复跑一次 ensure（已初始化库，使用真实时钟、不冻结）：
      // 所有 seed 行/隐式 rowid/memories.updated_at/sqlite_sequence/迁移 applied_at 必须逐字段完全不变（不重复 seed、不覆盖时间）。
      const before = withDb(storeDir, `${label}·复跑前快照`, captureSeedSnapshot);
      const payload = await runOneShot({ dir, storeDir, label: `ensure-r${round}-reensure`, spec: { mode: 'ensure', sqliteUrl: SQLITE_URL } });
      assert.equal(payload.ok, true, `${label}: 已初始化库复跑 ensure 必须成功：${describePayload(payload)}`);
      assert.equal(payload.journalMode, 'wal', `${label}: 复跑 ensure 连接必须仍为 WAL`);
      assert.equal(payload.migrations, MIGRATION_FILES.length, `${label}: 复跑 ensure 不应重复应用迁移`);
      const after = withDb(storeDir, `${label}·复跑后快照`, (db) => {
        assertIntegrityOk(db, `${label}·复跑后`);
        // 复跑子进程用真实时钟（约数秒后）：若发生重复 seed/REPLACE，updated_at 会变成真实当前时间而非冻结值，或 rowid/seq 变化。
        assertSeedOnceInvariants(db, `${label}·复跑后`, SEED_CLOCK_ISO);
        return captureSeedSnapshot(db);
      });
      assert.deepEqual(after, before, `${label}: 已初始化库复跑 ensure 不得重复 seed / 改动任何 seed 行、隐式 rowid、memories.updated_at、sqlite_sequence 或迁移 applied_at`);
      t.diagnostic(`${label} ${JSON.stringify({ n: ENSURE_N, allOk: true, journalMode: 'wal', migrations: MIGRATION_FILES.length, seedCounts: SEED, seed: firstWaveDiagnostics, reensureNoChanges: true, reensureUsedRealClock: true })}`);
    } finally {
      cleanupRound(dir);
    }
  }

  // ── 3b) 并发 seed 竞争窗口：schema 已就绪、seed 表全空（模拟老库/种子数据缺失后的首次 seed）──
  // 每个 child 仍是「全新进程 + 首次 ensureSqlite」，统一 GO 同时进入 seedIfEmpty/seedContent 的快路径；
  // 若事务内 recheck 被去掉，多进程会在拿到写锁后重复 INSERT OR REPLACE：TEXT PK 表 rowid 后移、memories 追加 id/seq。
  // 正常从空目录冷启动时，首个进程往往已跑完迁移并 seed，其余进程到快路径时已非空；本窗口把竞争直接压到 seed 写事务上。
  for (let sr = 1; sr <= SEED_RACE_ROUNDS; sr += 1) {
    const { dir, storeDir } = prepareRound(`seed-race-r${sr}`);
    const label = `seed竞争#${sr}`;
    const tag = `seed-race-r${sr}`;
    try {
      // 1) 真实 ensure 建好 schema（迁移 61 条 + 列补齐），随后清空全部 seed 表与 sqlite_sequence，只保留 schema。
      const setup = await runOneShot({ dir, storeDir, label: `seed-race-r${sr}-setup`, spec: { mode: 'ensure', sqliteUrl: SQLITE_URL } });
      assert.equal(setup.ok, true, `${label}: 准备 schema 的 setup ensure 必须成功：${describePayload(setup)}`);
      assert.equal(setup.migrations, MIGRATION_FILES.length, `${label}: setup 应完成全部 ${MIGRATION_FILES.length} 条迁移，实际 ${setup.migrations}`);
      withDb(storeDir, `${label}·清空 seed 数据`, (db) => {
        assertIntegrityOk(db, `${label}·清空 seed 数据`);
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const table of ['brief_preferences', 'widgets', 'batches', 'briefs', 'feature_flags', 'tasks', 'diaries', 'memories', 'events']) db.exec(`DELETE FROM ${table}`);
          db.exec('DELETE FROM sqlite_sequence');
          db.exec('COMMIT');
        } catch (error) {
          try { db.exec('ROLLBACK'); } catch { /* ignore */ }
          throw error;
        }
        assertSeedTablesEmpty(db, `${label}·清空后`);
      });

      // 2) 6 个全新进程同时首次 ensureSqlite：直接撞 seedIfEmpty/seedContent（快路径后即写事务）。
      const { payloads } = await runBarrierRound({ dir, storeDir, label: tag, count: ENSURE_N, specOf: () => ({ mode: 'ensure', sqliteUrl: SQLITE_URL }) });
      const distribution = summarize(payloads);
      for (let i = 0; i < ENSURE_N; i += 1) {
        const payload = payloads[i];
        assert.equal(payload.ok, true, `${label}: 并发 seed child#${i + 1} 必须无锁错成功，分布=[${distribution}]`);
        assert.equal(payload.journalMode, 'wal', `${label}: child#${i + 1} 必须处于 WAL，实际 ${payload.journalMode}`);
        assert.equal(payload.migrations, MIGRATION_FILES.length, `${label}: child#${i + 1} 应看到全部迁移，实际 ${payload.migrations}`);
        assert.equal(payload.integrity, 'ok', `${label}: child#${i + 1} integrity_check，实际 ${payload.integrity}`);
      }

      let raceDiagnostics = null;
      withDb(storeDir, `${label}·并发 seed 结束后`, (db) => {
        assertIntegrityOk(db, `${label}·并发 seed 结束后`);
        // 最强 seed-once 断言：rowid 连续 1..N、memories id/rowid 连续 1..N、sqlite_sequence.seq=N、updated_at 全等=T1。
        assertSeedOnceInvariants(db, `${label}·并发 seed 结束后`, SEED_CLOCK_ISO);
        assertTaskColumns(db, `${label}·并发 seed 结束后`);
        raceDiagnostics = seedDiagnostics(db);
      });

      // 3) 后续新进程（真实时钟、不冻结）复跑 ensure：快照（含 rowid/seq/updated_at）必须完全不变。
      const before = withDb(storeDir, `${label}·复跑前快照`, captureSeedSnapshot);
      const reensure = await runOneShot({ dir, storeDir, label: `seed-race-r${sr}-reensure`, spec: { mode: 'ensure', sqliteUrl: SQLITE_URL } });
      assert.equal(reensure.ok, true, `${label}: 已初始化库复跑 ensure 必须成功：${describePayload(reensure)}`);
      const after = withDb(storeDir, `${label}·复跑后快照`, (db) => {
        assertIntegrityOk(db, `${label}·复跑后`);
        assertSeedOnceInvariants(db, `${label}·复跑后`, SEED_CLOCK_ISO);
        return captureSeedSnapshot(db);
      });
      assert.deepEqual(after, before, `${label}: 并发 seed 后新进程复跑 ensure 不得重复 seed / 改动任何 seed 行、隐式 rowid、memories.updated_at、sqlite_sequence`);
      t.diagnostic(`${label} ${JSON.stringify({ sr, n: ENSURE_N, allOk: true, mode: 'schema-ready-empty-seed-coldstart', seed: raceDiagnostics, reensureNoChanges: true })}`);
    } finally {
      cleanupRound(dir);
    }
  }
});

// ===========================================================================
// 测试 4（task-103/105）：ensure 全阶段共享单调时钟总预算（外部长事务持写锁）
//   A) 单阶段静默等锁：注入预算 500ms ≪ busy_timeout 3000ms，父持锁 1200ms(>预算、<busy_timeout，1800ms 裕量) → attempt 静默成功（无 busy 异常），
//      但总预算已过 → 后续阶段入口 fail-closed，抛带 busy 语义的预算错（errcode/errno=5 + message database is locked，cause=null）；
//      已成功/已提交的同值写不误报；失败不改数据；同进程重试成功；totalChanges 严格增量（P2-3）。
//   B) 多阶段预算消耗（P2-2）：预算 6000ms、阶段1 seedIfEmpty 慢 INSERT 事务（~0.5s 正常；负载下仍远 < 预算）静默等锁到 1500ms 后提交；
//      父进程在阶段1事务期间自旋重取写锁并持有到 6500ms(>共享 budget 6000，但 < 阶段2 每阶段重置后的整预算 ≈stage2start+6000 ≥ ~8000)；
//      阶段2 seedContent 的 BEGIN/COMMIT 等到 6500ms 才成功（可能经历一次 busy_timeout 重试）→ 共享预算必须在 COMMIT 前 ROLLBACK+预算错；每阶段重置版会成功。
//   C) 冷 seed 事务跨 deadline：空 seed 库 + 预算 500ms；父持锁 1000ms(>预算、<busy_timeout，2000ms 裕量) → BEGIN 静默成功但预算已过 →
//      COMMIT 前 ROLLBACK+预算错（静默等锁、无 cause，仍 busy 语义）；seed 全表不得落盘；同进程重试后完整 seed。
//   D) 迁移 040 应用跨 deadline（回退 040 + 慢 UPDATE 触发器 ~1.5s）：预算 5800ms；父持锁 5000ms（比 busy_timeout 多 2000ms 裕量）→ attempt1 标准 busy 失败，
//      attempt2 释放后静默成功并执行慢迁移，但 COMMIT 前已过期 → ROLLBACK+预算错（保留 attempt1 的 busy cause）；migrate 必须原样
//      抛出预算错（不包成 migration failed，保留 code/errcode/cause），040 不得登记/残留对象；重试后 040 恰好应用且数据正确。
//   E) 非 busy 错误立即原样抛出：不重试、不吞、不改写成 busy/budget。
//
// 如实口径（P2-4）：生产默认 STARTUP_BUDGET_MS=15000；单次 attempt 的 busy_timeout=3000 可越过 deadline（允许），
// 因此默认 15000ms 下持续持锁最坏仍约 budget+一次 busy_timeout ≈ 16.8s，本文件不声称硬性 ≤15s；共享预算解决多阶段累加、
// 到期 fail-closed、已提交不误报。
// 为让测试快速且确定性区分语义，仅通过 ensureSqlite({startupBudgetMs}) 在测试中注入更短预算（生产默认值不降低）。
// ===========================================================================
function lockRetryPaths(dir, tag) {
  return {
    startedFile: path.join(dir, `${tag}-started.json`),
    firstResultFile: path.join(dir, `${tag}-first-result.json`),
    releaseFile: path.join(dir, `${tag}-release.flag`),
    resultFile: path.join(dir, `${tag}-final-result.json`),
  };
}

function writeAtomic(filePath, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  fs.writeFileSync(filePath + '.tmp', text);
  fs.renameSync(filePath + '.tmp', filePath);
}

function readJsonFile(filePath, label) {
  assert.ok(fs.existsSync(filePath), `${label}: 缺少结果文件 ${filePath}`);
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function spawnLockRetryChild({ dir, storeDir, label, firstBudgetMs, paths, retryBudgetMs }) {
  const specPath = path.join(dir, `${label}-spec.json`);
  fs.writeFileSync(specPath, JSON.stringify({
    mode: 'lock-retry', noBarrier: true, index: 0, sqliteUrl: SQLITE_URL, freezeSeedIso: SEED_CLOCK_ISO,
    firstBudgetMs, ...(retryBudgetMs ? { retryBudgetMs } : {}), ...paths,
  }));
  return spawnChild(specPath, storeDir, dir, label);
}

async function setupFrozenEnsureStore(dir, storeDir, label) {
  const setup = await runOneShot({ dir, storeDir, label, spec: { mode: 'ensure', sqliteUrl: SQLITE_URL, freezeSeedIso: SEED_CLOCK_ISO } });
  assert.equal(setup.ok, true, `${label}: setup ensure 必须成功：${describePayload(setup)}`);
  assert.equal(setup.migrations, MIGRATION_FILES.length, `${label}: setup 应完成全部迁移`);
  return setup;
}

function slowWidgetTriggerSql(name, event, cteIterations) {
  return `CREATE TRIGGER ${name} BEFORE ${event} ON widgets BEGIN WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < ${cteIterations}) SELECT count(*) FROM cnt; END;`;
}

test('启动总预算：外部持写锁 > 注入预算时 ensure 总预算有界失败；已提交不误报、静默等锁预算错仍带 busy 语义、冷 seed/迁移跨 deadline 不落盘、多阶段可区分每阶段重置预算；同进程重试成功数据完整', { timeout: 240000 }, async (t) => {
  // ── A) 单阶段静默等锁 + 仅必要写：构造 1 个待修 widget source + 1 个缺失 event；外部持锁下 backfill 只 UPDATE 1 行（静默等锁成功），
  //      随后 ingest 阶段入口 fail-closed → 预算错（busy 语义、cause=null）；已提交的 1 行修正不误报；缺失 event 仍缺；
  //      同进程重试只补 1 行 event（totalChanges 1→2，零冗余写），快照内容恢复基线（events rowid 因删后补插排到末尾）。 ──
  {
    const { dir, storeDir } = prepareRound('budget-single');
    const label = '总预算·A单阶段';
    let lockDb = null;
    let state = null;
    try {
      await setupFrozenEnsureStore(dir, storeDir, 'budget-single-setup');
      const before = withDb(storeDir, `${label}·持锁前快照`, (db) => {
        assertIntegrityOk(db, `${label}·持锁前`);
        assertSeedOnceInvariants(db, `${label}·持锁前`, SEED_CLOCK_ISO);
        return captureSeedSnapshot(db);
      });
      const eventContent = (rows) => rows.map(({ rid, ...rest }) => rest).sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const expectedBatchIds = new Set((readFixture('batches.json').batches || []).map((b) => b.id));
      // task-108：warm 零写后，已初始化库需要真实待修写入才会触碰外部写锁；构造 1 行 source 错 + 1 行缺失 event。
      const corruption = withDb(storeDir, `${label}·构造待修缺陷`, (db) => {
        const victim = list(db, 'SELECT id, batch_id, source FROM widgets ORDER BY rowid LIMIT 1')[0];
        const expectedSource = expectedBatchIds.has(victim.batch_id) ? 'history' : 'generated';
        db.prepare('UPDATE widgets SET source = ? WHERE id = ?').run('', victim.id);
        const victimEvent = list(db, 'SELECT rowid AS rid, id, source, ts, entities_json, payload_json, content_hash FROM events ORDER BY rowid LIMIT 1')[0];
        db.prepare('DELETE FROM events WHERE id = ?').run(victimEvent.id);
        return { widgetId: victim.id, expectedSource, eventId: victimEvent.id, victimEvent };
      });
      lockDb = new DatabaseSync(path.join(storeDir, 'app.sqlite'));
      lockDb.exec('PRAGMA busy_timeout = 0');
      lockDb.exec('BEGIN IMMEDIATE');
      const paths = lockRetryPaths(dir, 'budget-single');
      state = spawnLockRetryChild({ dir, storeDir, label: 'budget-single-child', firstBudgetMs: LOCK_BUDGET_MS, paths });
      await waitForFile(paths.startedFile, 30000, `${label}·child 进入 ensure`, state);
      const holdStart = performance.now();
      await sleep(LOCK_HOLD_MS); // 1200ms：> 预算 500ms、< busy_timeout 3000ms（留 1800ms 抗负载裕量）→ backfill 的唯一 UPDATE 静默等锁成功（不抛 busy）
      lockDb.exec('ROLLBACK');
      lockDb.close();
      lockDb = null;
      const holdMs = Math.round(performance.now() - holdStart);
      assert.ok(holdMs >= LOCK_BUDGET_MS, `${label}: 外部写锁必须持有超过注入预算（实际 ${holdMs}ms，预算 ${LOCK_BUDGET_MS}ms）`);
      await waitForFile(paths.firstResultFile, 30000, `${label}·首次 ensure 结果`, state);
      const first = readJsonFile(paths.firstResultFile, `${label}·首次结果`);
      assert.equal(first.ok, false, `${label}: 外部持锁超过总预算时首次 ensure 必须失败（不得成功）：${JSON.stringify(first)}`);
      const firstError = assertBudgetBusyError(first.error, label, { expectNoCause: true });
      // 静默等锁成功（没抛过 busy，cause=null）也必须带 busy 语义：errcode/errno=5 + message 含 database is locked。
      assert.equal(firstError.errcode, 5, `${label}: 预算错误 errcode 必须为 5（SQLITE_BUSY 语义）`);
      assert.equal(firstError.errno, 5, `${label}: 预算错误 errno 必须为 5`);
      assert.match(String(firstError.message), /database is locked/i, `${label}: 静默等锁场景的预算错误 message 必须含 database is locked`);
      assert.ok(first.ms >= LOCK_FIRST_MIN_MS, `${label}: 首次 ensure 必须等到越过注入预算才失败（实际 ${first.ms}ms < ${LOCK_FIRST_MIN_MS}ms）`);
      assert.ok(first.ms <= LOCK_FIRST_MAX_MS, `${label}: 首次 ensure 耗时上限 ${LOCK_FIRST_MAX_MS}ms，实际 ${first.ms}ms`);
      // 首次 ensure 只做了 1 次必要 UPDATE（source 不匹配的 1 行；不含 43 个已匹配行/20 个已存在 event 的同值写）并已提交；
      // 缺失 event 尚未补（在后续 ingest 阶段入口被 fail-closed，预算错不是“已写却报错”）。
      const firstTotal = Number(first.totalChanges);
      assert.equal(firstTotal, 1, `${label}: 首次 ensure 应只完成 1 次必要 widget source 修正（first.totalChanges=1；旧无条件 backfill 会是 44/45），实际 ${firstTotal}`);
      withDb(storeDir, `${label}·首次失败后`, (db) => {
        assertIntegrityOk(db, `${label}·首次失败后`);
        const victimRow = db.prepare('SELECT source FROM widgets WHERE id = ?').get(corruption.widgetId);
        assert.equal(victimRow && victimRow.source, corruption.expectedSource, `${label}: 首次失败前已提交的 widget source 修正必须保留（不得被误报回滚），实际 ${JSON.stringify(victimRow)}`);
        for (const w of list(db, 'SELECT id, batch_id, source FROM widgets')) {
          const expected = expectedBatchIds.has(w.batch_id) ? 'history' : 'generated';
          assert.equal(w.source, expected, `${label}: widget ${w.id} source 应为 ${expected}，实际 ${w.source}`);
        }
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM events').get().c), SEED.events - 1, `${label}: 首次 ensure 在 ingest 入口 fail-closed，缺失 event 应仍未补（count=${SEED.events - 1}）`);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM events WHERE id = ?').get(corruption.eventId).c), 0, `${label}: 缺失 event 不应在失败时被写入`);
        const firstSnap = captureSeedSnapshot(db);
        for (const key of Object.keys(before)) {
          if (key !== 'events') assert.deepEqual(firstSnap[key], before[key], `${label}: 首次失败后除缺失 event 外，${key} 快照必须与基线一致（已提交的 1 行 source 修正恢复为期望值，其余行/rowid/seq/updated_at/migrations 不变）`);
        }
        assert.deepEqual(eventContent(firstSnap.events), eventContent(before.events.filter((e) => e.id !== corruption.eventId)), `${label}: 首次失败后其余 ${SEED.events - 1} 个 event 内容/哈希/rowid 值必须与基线一致（仅缺被删行）`);
      });
      writeAtomic(paths.releaseFile, { releasedAt: Date.now() });
      const exit = await waitForExit(state, 30000, `${label}·重试子进程`);
      assert.equal(exit.signal, null, `${label}: 重试子进程应正常退出，实际 signal=${exit.signal}；${childDiagnostics(state)}`);
      assert.equal(exit.code, 0, `${label}: 重试子进程退出码应为 0，实际 code=${exit.code}；${childDiagnostics(state)}`);
      const finalPayload = readJsonFile(paths.resultFile, `${label}·最终结果`);
      assert.equal(finalPayload.phase, 'lock-retry-finished', `${label}: 最终结果 phase`);
      assert.equal(finalPayload.pid, state.child.pid, `${label}: 最终结果必须由同一 child 写出`);
      assert.equal(finalPayload.first && finalPayload.first.ok, false, `${label}: 最终结果中首次 ensure 应记录为失败`);
      const second = finalPayload.second || {};
      assert.equal(second.ok, true, `${label}: 释放锁后同进程重试 ensure 必须成功：${JSON.stringify(second)}`);
      assert.equal(second.migrations, MIGRATION_FILES.length, `${label}: 重试成功后迁移数应为 ${MIGRATION_FILES.length}，实际 ${second.migrations}`);
      assert.equal(second.journalMode, 'wal', `${label}: 重试成功后 journal_mode 应为 wal，实际 ${second.journalMode}`);
      assert.equal(second.integrity, 'ok', `${label}: 重试成功后 integrity_check 应为 ok，实际 ${second.integrity}`);
      // P2-3：第二次必须真正重跑初始化并补 1 行缺失 event（totalChanges 1→2，严格增量 1）；已匹配 43 widget / 20 event 不得再写。
      // 若 initializedDb 提前置位：第二次直接返回，缺失 event 仍缺且 totalChanges 增量 0 → 被以下断言/DB 断言抓住。
      const secondTotal = Number(second.totalChanges);
      assert.ok(secondTotal > firstTotal, `${label}: 第二次 ensure 后 totalChanges 必须严格大于首次失败时（first=${firstTotal}, second=${secondTotal}）；若 initializedDb 提前置位，第二次跳过初始化 → 增量 0`);
      assert.equal(secondTotal - firstTotal, 1, `${label}: 第二次 ensure 只应补 1 行缺失 event（backfill 已零写；20 个已存在 event 的 OR IGNORE 不得计入/不重写），实际增量 ${secondTotal - firstTotal}（first=${firstTotal}, second=${secondTotal}）`);
      assert.ok(second.ms <= 8000, `${label}: 释放锁后重试应快速成功，实际 ${second.ms}ms`);
      withDb(storeDir, `${label}·重试成功后`, (db) => {
        assertIntegrityOk(db, `${label}·重试成功后`);
        assertTaskColumns(db, `${label}·重试成功后`);
        assertMemoriesSeedOnce(db, `${label}·重试成功后`, SEED_CLOCK_ISO);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM events').get().c), SEED.events, `${label}: 重试成功后 events 应恢复 ${SEED.events} 行`);
        const restoredEventRows = db.prepare('SELECT id, source, ts, entities_json, payload_json, content_hash FROM events WHERE id = ?').all(corruption.eventId);
        assert.equal(restoredEventRows.length, 1, `${label}: 被删 event 应恰好补回 1 行`);
        const expectedEvent = { ...corruption.victimEvent };
        delete expectedEvent.rid;
        assert.deepEqual({ ...restoredEventRows[0] }, expectedEvent, `${label}: 补回的 event 内容/id/hash/ts 必须与原行完全一致`);
        // 恢复后内容与基线一致；由于删除后补插，events 被补回的 1 行 rowid 排在末尾（内容/其余表 rowid 完全一致）。
        const restoredSnap = captureSeedSnapshot(db);
        const strip = (snap) => ({ ...snap, events: eventContent(snap.events) });
        assert.deepEqual(strip(restoredSnap), strip(before), `${label}: 重试成功后除补回 event 的 rowid 位置外，全部快照（widgets/events 内容、rowid、sqlite_sequence、updated_at、migrations）必须与持锁前基线一致`);
      });
      t.diagnostic(`${label} ${JSON.stringify({ firstBudgetMs: LOCK_BUDGET_MS, holdMs, first: { ok: first.ok, ms: first.ms, code: firstError.code, errcode: firstError.errcode, errno: firstError.errno, message: firstError.message, totalChanges: firstTotal }, second: { ok: second.ok, ms: second.ms, totalChanges: secondTotal }, totalChangesDelta: secondTotal - firstTotal, widgetRepairs: 1, eventRepairs: 1, silentWaitNoBusyCause: true, restoredBaselineContent: true })}`);
    } finally {
      if (lockDb) { try { lockDb.exec('ROLLBACK'); } catch { /* ignore */ } try { lockDb.close(); } catch { /* ignore */ } }
      if (state) terminateStray(state);
      cleanupRound(dir);
    }
  }

  // ── B) 多阶段预算消耗：阶段1 静默等锁后提交；父重取锁让阶段2 超共享剩余预算（仍 < 每阶段重置整预算）──
  {
    const { dir, storeDir } = prepareRound('budget-multistage');
    const label = '总预算·B多阶段';
    let lockDb = null;
    let state = null;
    try {
      await setupFrozenEnsureStore(dir, storeDir, 'budget-multistage-setup');
      const expectedSnapshot = withDb(storeDir, `${label}·预期完整快照`, (db) => {
        assertIntegrityOk(db, `${label}·预期完整快照`);
        assertSeedOnceInvariants(db, `${label}·预期完整快照`, SEED_CLOCK_ISO);
        return captureSeedSnapshot(db);
      });
      // 清空 seed 数据 + 给 widgets 加慢 INSERT 触发器（阶段1 seedIfEmpty 慢事务，给父进程稳定重取锁窗口）；schema/列保留。
      // task-108 后 backfillSources 条件零写（seedIfEmpty 已写入正确 source=history），本场景不再依赖慢 UPDATE/backfill 写。
      withDb(storeDir, `${label}·准备空 seed+慢触发`, (db) => {
        assertIntegrityOk(db, `${label}·准备空 seed+慢触发`);
        clearSeedData(db, `${label}·清空后`);
        db.exec(slowWidgetTriggerSql('test_slow_widget_insert', 'INSERT', MULTI_SLOW_INSERT_CTE));
      });
      // 初始外部写锁：让阶段1（seedIfEmpty）的 BEGIN IMMEDIATE 静默等待到 1500ms(<预算6000、<busy_timeout3000) 后成功。
      lockDb = new DatabaseSync(path.join(storeDir, 'app.sqlite'));
      lockDb.exec('PRAGMA busy_timeout = 0');
      lockDb.exec('BEGIN IMMEDIATE');
      const holdStart = performance.now();
      const paths = lockRetryPaths(dir, 'budget-multistage');
      state = spawnLockRetryChild({ dir, storeDir, label: 'budget-multistage-child', firstBudgetMs: MULTI_BUDGET_MS, paths });
      await waitForFile(paths.startedFile, 30000, `${label}·child 进入 ensure`, state);
      const tStart = performance.now();
      await sleep(MULTI_FIRST_RELEASE_MS);
      lockDb.exec('ROLLBACK');
      const firstReleaseAt = performance.now();
      const firstHoldMs = Math.round(firstReleaseAt - holdStart);
      // 先给 child 的 busy handler 醒来的窗口，让它进入阶段1慢 INSERT 事务（~0.5s 正常；负载下仍远 <6000ms 预算）；随后父进程紧密自旋尝试重取写锁（busy_timeout=0，
      // 不使用 1ms 定时等待——Windows 上 Atomics.wait(1) 实际可睡 ~15ms，会错过阶段1提交后到阶段2 BEGIN 前的短窗口）。
      // 阶段1一提交即抢到并持有到 6500ms（只阻塞阶段2及之后，不阻塞阶段1，从而构成“阶段1在预算内完成、阶段2超共享剩余预算”的多阶段窗口）。
      await sleep(MULTI_REACQUIRE_GAP_MS);
      const spinDeadline = tStart + MULTI_BUDGET_MS + 2500; // 阶段1必须在共享预算内提交；自旋最多等到预算后 2.5s 宽限
      let reacquired = false;
      let reacquireStamp = 0;
      while (performance.now() < spinDeadline) {
        try {
          lockDb.exec('BEGIN IMMEDIATE');
          reacquired = true;
          reacquireStamp = performance.now();
          break;
        } catch (error) {
          if (!/database is locked|SQLITE_BUSY/i.test(String(error && error.message))) throw error;
          // tight spin：立即重试，抢在阶段2 BEGIN IMMEDIATE 之前拿到写锁。
        }
      }
      assert.ok(reacquired, `${label}: 父进程应在阶段1事务提交后重新取得写锁（否则无法构成阶段2阻塞窗口）`);
      const reacquiredAtMs = Math.round(reacquireStamp - tStart);
      assert.ok(reacquiredAtMs > MULTI_FIRST_RELEASE_MS, `${label}: 重取写锁应发生在首次释放之后（reacquiredAtMs=${reacquiredAtMs}）`);
      const remain = MULTI_SECOND_RELEASE_MS - (performance.now() - tStart);
      if (remain > 0) await sleep(remain);
      lockDb.exec('ROLLBACK');
      lockDb.close();
      lockDb = null;
      const secondHoldMs = Math.round(performance.now() - reacquireStamp);
      const totalLockMs = firstHoldMs + secondHoldMs;
      // 注意：第二段持锁必须 < 阶段2“每阶段重置后的整预算”（否则重置版也会因 COMMIT 过期而失败），因此累计持锁时长不保证恒 > budget；
      // 本场景证明共享预算的关键是“阶段1在共享预算内提交、阶段2在共享预算之后才成功 → 共享 COMMIT 前判过期，而重置版允许”。
      assert.ok(firstHoldMs >= MULTI_FIRST_RELEASE_MS, `${label}: 第一段外部写锁至少持有到首次释放（firstHold=${firstHoldMs}ms）`);
      assert.ok(secondHoldMs > 0, `${label}: 第二段外部写锁应持有到 ${MULTI_SECOND_RELEASE_MS}ms 释放（secondHold=${secondHoldMs}ms）`);
      await waitForFile(paths.firstResultFile, 30000, `${label}·首次 ensure 结果`, state);
      const first = readJsonFile(paths.firstResultFile, `${label}·首次结果`);
      // 共享预算：阶段2 从 stage2start(≈1800–3000ms) 等到 6500ms 才成功（越过共享 deadline 6000ms），COMMIT 前已过期 → ROLLBACK+预算错；
      // 期间若 busy_timeout(3000ms) 先到期会重试一次（从而 budget 错可能带 attempt1 的 busy cause）；无 busy 异常时 cause=null，两者都允许。
      // 每阶段重置预算：阶段2 有整 6000ms（deadline≈stage2start+6000≥~7800ms），6500ms 提交成功 → ensure ok:true（被此断言抓住）。
      assert.equal(first.ok, false, `${label}: 阶段2 越过共享总预算后必须失败（每阶段重置预算会成功）：${JSON.stringify(first)}`);
      const firstError = assertBudgetBusyError(first.error, label);
      if (firstError.cause) {
        const causeMessage = String(firstError.cause.message || '');
        assert.ok(firstError.cause.errcode === 5 || firstError.cause.errno === 5 || /database is locked|SQLITE_BUSY|SQLITE_LOCKED|database table is locked/i.test(causeMessage), `${label}: 若带 cause 必须是标准 busy 错误：${JSON.stringify(firstError.cause)}`);
      }
      assert.equal(firstError.errcode, 5, `${label}: 预算错误 errcode 必须为 5`);
      assert.equal(firstError.errno, 5, `${label}: 预算错误 errno 必须为 5`);
      assert.match(String(firstError.message), /database is locked/i, `${label}: 静默等锁预算错误 message 必须含 database is locked`);
      assert.ok(first.ms >= MULTI_FIRST_MIN_MS, `${label}: 首次 ensure 必须越过共享预算 ${MULTI_BUDGET_MS}ms 后才失败（第二段锁释放≈${MULTI_SECOND_RELEASE_MS}ms），实际 ${first.ms}ms < ${MULTI_FIRST_MIN_MS}ms`);
      assert.ok(first.ms <= MULTI_FIRST_MAX_MS, `${label}: 首次 ensure 耗时上限 ${MULTI_FIRST_MAX_MS}ms，实际 ${first.ms}ms（共享预算+慢阶段收尾）`);
      // 阶段1（seedIfEmpty）在预算内已提交完整；跨 deadline 的阶段（seedContent）要么全回滚（全空）要么在更晚阶段失败前已整体提交（全量），不得半写。
      let firstContentEmpty = null;
      withDb(storeDir, `${label}·首次失败后`, (db) => {
        assertIntegrityOk(db, `${label}·首次失败后`);
        assertRowidDense(db, 'batches', SEED.batches, `${label}·首次失败后`);
        assertRowidDense(db, 'widgets', SEED.widgets, `${label}·首次失败后`);
        assertRowidDense(db, 'briefs', SEED.briefs, `${label}·首次失败后`);
        assertRowidDense(db, 'brief_preferences', SEED.briefPreferences, `${label}·首次失败后`);
        assertRowidDense(db, 'feature_flags', SEED.featureFlags, `${label}·首次失败后`);
        const content = {
          tasks: countRows(db, 'tasks'),
          diaries: countRows(db, 'diaries'),
          memories: countRows(db, 'memories'),
        };
        const contentEmpty = content.tasks === 0 && content.diaries === 0 && content.memories === 0;
        const contentFull = content.tasks === SEED.tasks && content.diaries === SEED.diaries && content.memories === SEED.memories;
        assert.ok(contentEmpty || contentFull, `${label}: seedContent 事务必须要么整体回滚（全空）要么整体提交（全量），不得半写：${JSON.stringify(content)}`);
        firstContentEmpty = contentEmpty;
        if (contentEmpty) {
          assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM sqlite_sequence').get().c), 0, `${label}: seedContent 回滚后 sqlite_sequence 应为空`);
        } else {
          assertRowidDense(db, 'tasks', SEED.tasks, `${label}·首次失败后`);
          assertRowidDense(db, 'diaries', SEED.diaries, `${label}·首次失败后`);
          assert.equal(Number(db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'memories'").get().seq), SEED.memories, `${label}: seedContent 提交后 memories.seq 应为 ${SEED.memories}`);
        }
        assert.equal(countRows(db, 'events'), 0, `${label}: 首次失败时 ingest 尚未提交（events 应全空）`);
      });
      writeAtomic(paths.releaseFile, { releasedAt: Date.now() });
      const exit = await waitForExit(state, 30000, `${label}·重试子进程`);
      assert.equal(exit.signal, null, `${label}: 重试子进程应正常退出，实际 signal=${exit.signal}；${childDiagnostics(state)}`);
      assert.equal(exit.code, 0, `${label}: 重试子进程退出码应为 0，实际 code=${exit.code}；${childDiagnostics(state)}`);
      const finalPayload = readJsonFile(paths.resultFile, `${label}·最终结果`);
      assert.equal(finalPayload.phase, 'lock-retry-finished', `${label}: 最终结果 phase`);
      assert.equal(finalPayload.pid, state.child.pid, `${label}: 最终结果必须由同一 child 写出`);
      assert.equal(finalPayload.first && finalPayload.first.ok, false, `${label}: 最终结果中首次 ensure 应记录为失败`);
      const second = finalPayload.second || {};
      assert.equal(second.ok, true, `${label}: 释放锁后同进程重试 ensure 必须成功：${JSON.stringify(second)}`);
      assert.equal(second.migrations, MIGRATION_FILES.length, `${label}: 重试成功后迁移数`);
      assert.equal(second.journalMode, 'wal', `${label}: 重试成功后 journal_mode`);
      assert.equal(second.integrity, 'ok', `${label}: 重试成功后 integrity_check`);
      const firstTotal = Number(finalPayload.first && finalPayload.first.totalChanges);
      const secondTotal = Number(second.totalChanges);
      const seedIfEmptyWrites = SEED.batches + SEED.widgets + SEED.briefs + SEED.briefPreferences + SEED.featureFlags;
      assert.ok(Number.isFinite(firstTotal) && firstTotal >= seedIfEmptyWrites, `${label}: 首次失败时阶段1已提交 ${seedIfEmptyWrites} 行 seed（first.totalChanges=${firstTotal}）`);
      assert.ok(secondTotal > firstTotal, `${label}: 第二次 ensure 后 totalChanges 必须严格大于首次失败时（first=${firstTotal}, second=${secondTotal}）；若 initializedDb 提前置位则增量 0`);
      // task-108 零写口径：已匹配 widgets 的 backfill 不再 UPDATE（0 写），已存在 events 的 OR IGNORE 不计写；
      // 第二次只需写首次失败的 seedContent（若被回滚：tasks+diaries+memories=21 行）+ 全部缺失 events（21 行）。
      const expectedSecondWrites = SEED.events + (firstContentEmpty ? SEED.tasks + SEED.diaries + SEED.memories : 0);
      assert.equal(secondTotal - firstTotal, expectedSecondWrites, `${label}: 第二次 ensure 只应写必要行（seedContent=${firstContentEmpty ? SEED.tasks + SEED.diaries + SEED.memories : 0} + events=${SEED.events}；backfill/已存在 events 零写），预期增量 ${expectedSecondWrites}，实际 ${secondTotal - firstTotal}（first=${firstTotal}, second=${secondTotal}）`);
      withDb(storeDir, `${label}·重试成功后`, (db) => {
        assertIntegrityOk(db, `${label}·重试成功后`);
        assertSeedOnceInvariants(db, `${label}·重试成功后`, SEED_CLOCK_ISO);
        assertTaskColumns(db, `${label}·重试成功后`);
        assert.deepEqual(captureSeedSnapshot(db), expectedSnapshot, `${label}: 重试成功后的完整 seed 快照（含 rowid/seq/updated_at/迁移 applied_at）必须等于初始化基线`);
      });
      t.diagnostic(`${label} ${JSON.stringify({ firstBudgetMs: MULTI_BUDGET_MS, firstReleaseMs: MULTI_FIRST_RELEASE_MS, secondReleaseMs: MULTI_SECOND_RELEASE_MS, reacquiredAtMs, firstHoldMs, secondHoldMs, totalLockMs, first: { ok: first.ok, ms: first.ms, code: firstError.code, errcode: firstError.errcode, errno: firstError.errno, message: firstError.message, cause: firstError.cause ? { errcode: firstError.cause.errcode, message: firstError.cause.message } : null, totalChanges: firstTotal }, second: { ok: second.ok, ms: second.ms, totalChanges: secondTotal }, totalChangesDelta: secondTotal - firstTotal, sharedBudgetFails: true, perStageResetWouldSucceed: true, silentWaitNoBusyCause: !firstError.cause, causeBusy: Boolean(firstError.cause), finalSnapshotMatchesBaseline: true })}`);
    } finally {
      if (lockDb) { try { lockDb.exec('ROLLBACK'); } catch { /* ignore */ } try { lockDb.close(); } catch { /* ignore */ } }
      if (state) terminateStray(state);
      cleanupRound(dir);
    }
  }

  // ── C) 冷 seed 事务跨 deadline：BEGIN 静默等锁成功但预算已过 → COMMIT 前 ROLLBACK（seed 不落盘），同进程重试成功 ──
  {
    const { dir, storeDir } = prepareRound('seed-cross-deadline');
    const label = '总预算·C冷seed跨deadline';
    let lockDb = null;
    let state = null;
    try {
      await setupFrozenEnsureStore(dir, storeDir, 'seed-cross-setup');
      const expectedSnapshot = withDb(storeDir, `${label}·预期完整快照`, (db) => {
        assertIntegrityOk(db, `${label}·预期完整快照`);
        assertSeedOnceInvariants(db, `${label}·预期完整快照`, SEED_CLOCK_ISO);
        return captureSeedSnapshot(db);
      });
      withDb(storeDir, `${label}·清空 seed 数据`, (db) => {
        assertIntegrityOk(db, `${label}·清空 seed 数据`);
        clearSeedData(db, `${label}·清空后`);
      });
      lockDb = new DatabaseSync(path.join(storeDir, 'app.sqlite'));
      lockDb.exec('PRAGMA busy_timeout = 0');
      lockDb.exec('BEGIN IMMEDIATE');
      const paths = lockRetryPaths(dir, 'seed-cross');
      state = spawnLockRetryChild({ dir, storeDir, label: 'seed-cross-child', firstBudgetMs: SEED_CROSS_BUDGET_MS, paths });
      await waitForFile(paths.startedFile, 30000, `${label}·child 进入 ensure`, state);
      const holdStart = performance.now();
      await sleep(SEED_CROSS_RELEASE_MS); // 1000ms：> 预算 500ms、< busy_timeout 3000ms（留 2000ms 裕量）→ seedIfEmpty 的 BEGIN 静默成功（没抛 busy）
      lockDb.exec('ROLLBACK');
      lockDb.close();
      lockDb = null;
      const holdMs = Math.round(performance.now() - holdStart);
      assert.ok(holdMs >= SEED_CROSS_BUDGET_MS, `${label}: 外部写锁应持有超过注入预算（实际 ${holdMs}ms，预算 ${SEED_CROSS_BUDGET_MS}ms）`);
      await waitForFile(paths.firstResultFile, 30000, `${label}·首次 ensure 结果`, state);
      const first = readJsonFile(paths.firstResultFile, `${label}·首次结果`);
      assert.equal(first.ok, false, `${label}: 冷 seed 事务跨 deadline 必须失败（不得报成功）：${JSON.stringify(first)}`);
      // P1(a)：先验“不得报失败但已写”——跨 deadline 的 seedIfEmpty 事务必须在 COMMIT 前 ROLLBACK：所有 seed 表全空、sqlite_sequence 空、
      // 迁移/列保留（旧实现 COMMIT 成功后才抛预算错 → 此处会看到 seed 行已落盘而失败）。
      withDb(storeDir, `${label}·首次失败后`, (db) => {
        assertIntegrityOk(db, `${label}·首次失败后`);
        assertSeedTablesEmpty(db, `${label}·首次失败后（seed 不得落盘）`);
        assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name IN ('batches','widgets','briefs','brief_preferences','feature_flags','tasks','diaries','memories','events') AND sql IS NOT NULL").get().c), 9, `${label}: schema 表结构必须保留（只回滚数据）`);
      });
      const firstError = assertBudgetBusyError(first.error, label, { expectNoCause: true });
      assert.equal(firstError.errcode, 5, `${label}: 预算错误 errcode 必须为 5`);
      assert.equal(firstError.errno, 5, `${label}: 预算错误 errno 必须为 5`);
      assert.match(String(firstError.message), /database is locked/i, `${label}: 静默等锁预算错误 message 必须含 database is locked`);
      assert.ok(first.ms >= SEED_CROSS_MIN_MS, `${label}: 首次 ensure 应等到越过预算后才失败，实际 ${first.ms}ms < ${SEED_CROSS_MIN_MS}ms`);
      assert.ok(first.ms <= SEED_CROSS_MAX_MS, `${label}: 首次 ensure 耗时上限 ${SEED_CROSS_MAX_MS}ms，实际 ${first.ms}ms`);
      writeAtomic(paths.releaseFile, { releasedAt: Date.now() });
      const exit = await waitForExit(state, 30000, `${label}·重试子进程`);
      assert.equal(exit.signal, null, `${label}: 重试子进程应正常退出，实际 signal=${exit.signal}；${childDiagnostics(state)}`);
      assert.equal(exit.code, 0, `${label}: 重试子进程退出码应为 0，实际 code=${exit.code}；${childDiagnostics(state)}`);
      const finalPayload = readJsonFile(paths.resultFile, `${label}·最终结果`);
      assert.equal(finalPayload.phase, 'lock-retry-finished', `${label}: 最终结果 phase`);
      assert.equal(finalPayload.pid, state.child.pid, `${label}: 最终结果必须由同一 child 写出`);
      const second = finalPayload.second || {};
      assert.equal(second.ok, true, `${label}: 释放锁后同进程重试 ensure 必须成功（证明回滚后 initializedDb 未置位、可收敛）：${JSON.stringify(second)}`);
      assert.equal(second.migrations, MIGRATION_FILES.length, `${label}: 重试成功后迁移数`);
      assert.equal(second.journalMode, 'wal', `${label}: 重试成功后 journal_mode`);
      assert.equal(second.integrity, 'ok', `${label}: 重试成功后 integrity_check`);
      const firstTotal = Number(finalPayload.first && finalPayload.first.totalChanges);
      const secondTotal = Number(second.totalChanges);
      assert.ok(secondTotal > firstTotal, `${label}: 重试 totalChanges 必须严格大于首次失败时（first=${firstTotal}, second=${secondTotal}）；若 initializedDb 提前置位则不会重新 seed`);
      assert.ok(secondTotal - firstTotal >= SEED.widgets, `${label}: 重试必须真正重新 seed/回填，增量应 ≥ ${SEED.widgets}（first=${firstTotal}, second=${secondTotal}, delta=${secondTotal - firstTotal}）`);
      withDb(storeDir, `${label}·重试成功后`, (db) => {
        assertIntegrityOk(db, `${label}·重试成功后`);
        assertSeedOnceInvariants(db, `${label}·重试成功后`, SEED_CLOCK_ISO);
        assertTaskColumns(db, `${label}·重试成功后`);
        assert.deepEqual(captureSeedSnapshot(db), expectedSnapshot, `${label}: 重试成功后 seed 全量（含 rowid/seq/updated_at/migrations）必须等于初始化基线`);
      });
      t.diagnostic(`${label} ${JSON.stringify({ firstBudgetMs: SEED_CROSS_BUDGET_MS, holdMs, first: { ok: first.ok, ms: first.ms, code: firstError.code, errcode: firstError.errcode, errno: firstError.errno, message: firstError.message, totalChanges: firstTotal }, seedTablesEmptyAfterRollback: true, second: { ok: second.ok, ms: second.ms, totalChanges: secondTotal }, totalChangesDelta: secondTotal - firstTotal, silentWaitNoBusyCause: true, seedRestored: true })}`);
    } finally {
      if (lockDb) { try { lockDb.exec('ROLLBACK'); } catch { /* ignore */ } try { lockDb.close(); } catch { /* ignore */ } }
      if (state) terminateStray(state);
      cleanupRound(dir);
    }
  }

  // ── D) 迁移 040 应用跨 deadline：带前一次 busy cause 的预算错，COMMIT 前 ROLLBACK（不登记/不残留），不被 migration failed 包装 ──
  {
    const { dir, storeDir } = prepareRound('migration-cross-deadline');
    const label = '总预算·D迁移跨deadline';
    let lockDb = null;
    let state = null;
    try {
      await setupFrozenEnsureStore(dir, storeDir, 'migration-cross-setup');
      // 回退到 040 未应用：删除 040 登记与对象，插入 MIG_SLOW_ROWS 行 tomorrow_events + 哨兵计数 7，并加慢 UPDATE 触发器（~1.5s 正常；负载下更长）。
      withDb(storeDir, `${label}·回退040并加慢触发`, (db) => {
        assertIntegrityOk(db, `${label}·回退040`);
        db.exec('DROP TRIGGER IF EXISTS tev_evidence_initial_counts');
        db.exec('DROP TRIGGER IF EXISTS tev_evidence_append');
        db.exec('DROP TRIGGER IF EXISTS tev_evidence_tombstone');
        db.exec('DROP INDEX IF EXISTS idx_tev_evidence_source');
        db.exec('DROP TABLE IF EXISTS tomorrow_event_evidence');
        db.exec('ALTER TABLE tomorrow_events DROP COLUMN fresh_until');
        db.exec("DELETE FROM schema_migrations WHERE version = '040_event_evidence.sql'");
        const insertEvent = db.prepare('INSERT INTO tomorrow_events(event_id, actor, identity_key, channel, occurred_at, recorded_at, depth) VALUES (?,?,?,?,?,?,?)');
        for (let i = 0; i < MIG_SLOW_ROWS; i += 1) insertEvent.run(`budget-mig-evt-${i}`, 'budget-mig-actor', `budget-mig-id-${i}`, 'system', NOW, NOW, 'mid');
        db.exec('UPDATE tomorrow_events SET evidence_count = 7, unique_count = 7');
        db.exec(`CREATE TRIGGER test_slow_tev_update BEFORE UPDATE ON tomorrow_events BEGIN WITH RECURSIVE cnt(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM cnt WHERE x < ${MIG_SLOW_UPDATE_CTE}) SELECT count(*) FROM cnt; END;`);
        // 校验回退状态：040 未应用。
        const versions = list(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version);
        assert.ok(!versions.includes('040_event_evidence.sql'), `${label}: 前置回退后 040 不应在 schema_migrations`);
        assert.ok(!columnNames(db, 'tomorrow_events').includes('fresh_until'), `${label}: 前置回退后 tomorrow_events 不应有 fresh_until`);
        assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='tomorrow_event_evidence'").get().c), 0, `${label}: 前置回退后不应有 tomorrow_event_evidence`);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_events').get().c), MIG_SLOW_ROWS, `${label}: 前置插入 ${MIG_SLOW_ROWS} 行事件`);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_events WHERE evidence_count=7 AND unique_count=7').get().c), MIG_SLOW_ROWS, `${label}: 前置哨兵计数 7`);
      });
      lockDb = new DatabaseSync(path.join(storeDir, 'app.sqlite'));
      lockDb.exec('PRAGMA busy_timeout = 0');
      lockDb.exec('BEGIN IMMEDIATE');
      const paths = lockRetryPaths(dir, 'migration-cross');
      state = spawnLockRetryChild({ dir, storeDir, label: 'migration-cross-child', firstBudgetMs: MIG_BUDGET_MS, paths });
      await waitForFile(paths.startedFile, 30000, `${label}·child 进入 ensure`, state);
      await sleep(MIG_FIRST_RELEASE_MS); // 5000ms：比 busy_timeout 多 2000ms 裕量：attempt1 busy_timeout(~3.0–3.3s) 已抛标准 busy；attempt2 仍在等锁；此时释放
      lockDb.exec('ROLLBACK');
      lockDb.close();
      lockDb = null;
      await waitForFile(paths.firstResultFile, 30000, `${label}·首次 ensure 结果`, state);
      const first = readJsonFile(paths.firstResultFile, `${label}·首次结果`);
      assert.equal(first.ok, false, `${label}: 迁移应用跨 total budget 必须失败（不得报成功）：${JSON.stringify(first)}`);
      // P1(b)：先验“不得报失败但已写”——迁移事务在 COMMIT 前已过期 → 整体回滚：登记行/列/表/触发器都不存在，哨兵计数 7 保留
      // （旧实现 COMMIT 成功后抛错并把 040 包成 migration failed → 此处会看到迁移已登记/列已存在而失败）。
      withDb(storeDir, `${label}·首次失败后`, (db) => {
        assertIntegrityOk(db, `${label}·首次失败后`);
        const versions = list(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version);
        assert.ok(!versions.includes('040_event_evidence.sql'), `${label}: 未提交的迁移 040 不应登记（不得“已应用却 migration failed”）`);
        assert.ok(!columnNames(db, 'tomorrow_events').includes('fresh_until'), `${label}: 迁移 040 的 ADD COLUMN 必须回滚`);
        assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='tomorrow_event_evidence'").get().c), 0, `${label}: 迁移 040 的表必须回滚`);
        assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger' AND name='tev_evidence_initial_counts'").get().c), 0, `${label}: 迁移 040 的触发器必须回滚`);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_events').get().c), MIG_SLOW_ROWS, `${label}: 迁移失败不得丢事件行`);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_events WHERE evidence_count=7 AND unique_count=7').get().c), MIG_SLOW_ROWS, `${label}: 迁移 040 的 UPDATE 必须回滚（哨兵值 7 保留）`);
      });
      const firstError = assertBudgetBusyError(first.error, label, { expectCause: true });
      assert.equal(firstError.errcode, 5, `${label}: 预算错误 errcode 必须为 5`);
      assert.equal(firstError.errno, 5, `${label}: 预算错误 errno 必须为 5`);
      assert.match(String(firstError.message), /startup budget exceeded/i, `${label}: 应明确为预算错误`);
      assert.ok(!/^migration failed/i.test(String(firstError.message)), `${label}: migrate 不得把预算错误改包成 migration failed：${firstError.message}`);
      assert.match(String(firstError.cause.message || ''), /database is locked/i, `${label}: 应保留 attempt1 的标准 busy cause：${JSON.stringify(firstError.cause)}`);
      assert.ok(first.ms >= MIG_FIRST_MIN_MS, `${label}: 首次 ensure 应跨过预算+慢迁移后才失败，实际 ${first.ms}ms < ${MIG_FIRST_MIN_MS}ms`);
      assert.ok(first.ms <= MIG_FIRST_MAX_MS, `${label}: 首次 ensure 耗时上限 ${MIG_FIRST_MAX_MS}ms，实际 ${first.ms}ms`);
      writeAtomic(paths.releaseFile, { releasedAt: Date.now() });
      const exit = await waitForExit(state, 30000, `${label}·重试子进程`);
      assert.equal(exit.signal, null, `${label}: 重试子进程应正常退出，实际 signal=${exit.signal}；${childDiagnostics(state)}`);
      assert.equal(exit.code, 0, `${label}: 重试子进程退出码应为 0，实际 code=${exit.code}；${childDiagnostics(state)}`);
      const finalPayload = readJsonFile(paths.resultFile, `${label}·最终结果`);
      assert.equal(finalPayload.phase, 'lock-retry-finished', `${label}: 最终结果 phase`);
      assert.equal(finalPayload.pid, state.child.pid, `${label}: 最终结果必须由同一 child 写出`);
      assert.equal(finalPayload.first && finalPayload.first.ok, false, `${label}: 最终结果中首次 ensure 应记录为失败`);
      const second = finalPayload.second || {};
      assert.equal(second.ok, true, `${label}: 释放锁后同进程重试 ensure 必须成功（迁移 040 已回滚好可重跑）：${JSON.stringify(second)}`);
      assert.equal(second.migrations, MIGRATION_FILES.length, `${label}: 重试成功后迁移数应为 ${MIGRATION_FILES.length}，实际 ${second.migrations}`);
      assert.equal(second.journalMode, 'wal', `${label}: 重试成功后 journal_mode 应为 wal`);
      assert.equal(second.integrity, 'ok', `${label}: 重试成功后 integrity_check 应为 ok`);
      assert.ok(second.ms <= 8000, `${label}: 重试（含慢迁移）应快速成功，实际 ${second.ms}ms`);
      withDb(storeDir, `${label}·重试成功后`, (db) => {
        assertIntegrityOk(db, `${label}·重试成功后`);
        const versions = list(db, 'SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version);
        assert.deepEqual(versions, MIGRATION_FILES, `${label}: 重试成功后 schema_migrations 应恰好为全部迁移（040 恰好登记一次）`);
        assert.ok(columnNames(db, 'tomorrow_events').includes('fresh_until'), `${label}: 重试成功后 040 的 fresh_until 列应存在`);
        assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='tomorrow_event_evidence'").get().c), 1, `${label}: 重试成功后 040 的 tomorrow_event_evidence 表应存在`);
        assert.equal(Number(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='trigger' AND name='tev_evidence_initial_counts'").get().c), 1, `${label}: 重试成功后 040 的触发器应存在`);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_events').get().c), MIG_SLOW_ROWS, `${label}: 重试迁移不得丢事件行`);
        assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM tomorrow_events WHERE evidence_count=0 AND unique_count=0').get().c), MIG_SLOW_ROWS, `${label}: 重试成功后 040 的 UPDATE 应生效（evidence/unique=0）`);
      });
      t.diagnostic(`${label} ${JSON.stringify({ firstBudgetMs: MIG_BUDGET_MS, firstReleaseMs: MIG_FIRST_RELEASE_MS, slowRows: MIG_SLOW_ROWS, first: { ok: first.ok, ms: first.ms, code: firstError.code, errcode: firstError.errcode, errno: firstError.errno, message: firstError.message, cause: firstError.cause && { errcode: firstError.cause.errcode, errno: firstError.cause.errno, message: firstError.cause.message } }, migrationNotAppliedAfterFailure: true, notWrappedAsMigrationFailed: true, causeBusyPreserved: true, second: { ok: second.ok, ms: second.ms, migrations: second.migrations }, migrationAppliedAfterRetry: true })}`);
    } finally {
      if (lockDb) { try { lockDb.exec('ROLLBACK'); } catch { /* ignore */ } try { lockDb.close(); } catch { /* ignore */ } }
      if (state) terminateStray(state);
      cleanupRound(dir);
    }
  }

  // ── E) 非 busy 错误语义不变：不重试、不吞、不等到预算耗尽、不包装成 busy/budget ──
  {
    const { dir, storeDir } = prepareRound('nonbusy-error');
    const label = '总预算·E非busy';
    try {
      await setupFrozenEnsureStore(dir, storeDir, 'nonbusy-setup');
      withDb(storeDir, `${label}·破坏 schema`, (db) => { db.exec('DROP TABLE widgets'); });
      const payload = await runOneShot({
        dir, storeDir, label: 'nonbusy-ensure', allowThrown: true,
        spec: { mode: 'ensure', sqliteUrl: SQLITE_URL, ensureOptions: { startupBudgetMs: NONBUSY_BUDGET_MS } },
      });
      assert.ok(payload.thrown, `${label}: 非 busy 错误（no such table: widgets）必须原样抛出，不得被吞/转为 busy 或 budget：${describePayload(payload)}`);
      const message = String(payload.thrown.message || '');
      assert.match(message, /no such table: widgets/i, `${label}: 非 busy 错误信息应保留原始 SQLite 语义，实际=${JSON.stringify(message)}`);
      assert.ok(!/startup budget|database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(message), `${label}: 非 busy 错误不得被改写成 busy/budget 错误，实际=${JSON.stringify(message)}`);
      const elapsedMs = Number(payload.finishedAt) - Number(payload.startedAt);
      assert.ok(Number.isFinite(elapsedMs) && elapsedMs < 2500, `${label}: 非 busy 错误必须立即抛出（不得按 busy 重试到注入预算 ${NONBUSY_BUDGET_MS}ms 或 busy_timeout ${PROD_BUSY_TIMEOUT_MS}ms），实际 ${elapsedMs}ms`);
      t.diagnostic(`${label} ${JSON.stringify({ ok: false, error: message, elapsedMs, budgetMs: NONBUSY_BUDGET_MS, retried: false })}`);
    } finally {
      cleanupRound(dir);
    }
  }
});

// ===========================================================================
// 测试 5（task-108）：warm ensure 零写（真实新进程/新连接）
//   - 已初始化库：新进程打开观察连接时 total_changes=0；真实 ensureSqlite（默认预算、无注入）后 app 连接 total_changes===0，
//     观察连接 PRAGMA data_version 不变、journal_mode=wal、integrity_check=ok；seed 全量快照（rowid/seq/updated_at/migrations）不变。
//   - 补齐能力仍在：构造 1 个 widget source 缺失（''；预期 history）+ 1 个 fixture 外 widget（预期 generated）+ 删 1 个 events 行；
//     新进程 ensure 只写必要行（2 次 source UPDATE + 1 次缺失 event INSERT；其余 43 widget/20 event 不写），值全部修正/恢复；
//     清理临时 fixture 外 widget 后再用新进程 ensure：仍 total_changes===0、data_version 不变、快照完全不变。
// ===========================================================================
test('warm ensure 零写：已初始化库全新进程默认 ensure total_changes=0、data_version/快照不变、WAL+integrity ok；缺 source/缺 events 仅补必要行且补齐后再 ensure 0 写', { timeout: 120000 }, async (t) => {
  const { dir, storeDir } = prepareRound('warm-zero-write');
  const label = 'warm零写';
  const dbPath = path.join(storeDir, 'app.sqlite');
  try {
    // 1) 真实首次初始化（冻结 T1）→ 建立完整基线快照。
    await setupFrozenEnsureStore(dir, storeDir, 'warm-zero-setup');
    const baseline = withDb(storeDir, `${label}·基线`, (db) => {
      assertIntegrityOk(db, `${label}·基线`);
      assertSeedOnceInvariants(db, `${label}·基线`, SEED_CLOCK_ISO);
      return captureSeedSnapshot(db);
    });
    const stripEventRowids = (snapshot) => ({
      ...snapshot,
      // events 被删后由 INSERT OR IGNORE 补回会拿新 rowid（内容/哈希/id 必须完全一致；rowid 顺序不作为该场景内容相等要求）。
      events: snapshot.events.map(({ rid, ...rest }) => rest).sort((a, b) => String(a.id).localeCompare(String(b.id))),
    });

    // 真实全新子进程：内部用独立观察连接先核对打开时 total_changes=0/data_version/journal/integrity，
    // 再调用真实 ensureSqlite（不传 ensureOptions → 生产默认预算/默认行为）。
    const runWarmZero = async (tag) => {
      const specPath = path.join(dir, `warm-zero-${tag}-spec.json`);
      const resultFile = path.join(dir, `warm-zero-${tag}-result.json`);
      const collectUrl = pathToFileURL(path.join(ROOT, 'server', 'pipeline', 'collect.js')).href;
      fs.writeFileSync(specPath, JSON.stringify({ mode: 'warm-zero', noBarrier: true, index: 0, sqliteUrl: SQLITE_URL, collectUrl, dbPath, resultFile }));
      const state = spawnChild(specPath, storeDir, dir, `warm-zero-${tag}`);
      const exit = await waitForExit(state, 30000, `${label}·${tag}`);
      assert.equal(exit.signal, null, `${label}·${tag}: 子进程应正常退出，实际 signal=${exit.signal}；${childDiagnostics(state)}`);
      assert.equal(exit.code, 0, `${label}·${tag}: 子进程退出码应为 0，实际 code=${exit.code}；${childDiagnostics(state)}`);
      const payload = readJsonFile(resultFile, `${label}·${tag}`);
      assert.equal(payload.ok, true, `${label}·${tag}: ensure 应成功：${JSON.stringify(payload)}`);
      return payload;
    };

    const assertZeroWritePayload = (payload, labelTag) => {
      assert.equal(payload.observerBefore.totalChanges, 0, `${labelTag}: 新观察连接打开时 total_changes 必须为 0，实际 ${payload.observerBefore.totalChanges}`);
      assert.equal(payload.observerBefore.journalMode, 'wal', `${labelTag}: 打开时 journal_mode 应为 wal，实际 ${payload.observerBefore.journalMode}`);
      assert.equal(payload.observerBefore.integrity, 'ok', `${labelTag}: 打开时 integrity_check 应为 ok，实际 ${payload.observerBefore.integrity}`);
      assert.equal(payload.totalChanges, 0, `${labelTag}: warm ensure 必须零写：ensure 连接 total_changes 应=0，实际 ${payload.totalChanges}`);
      assert.equal(payload.ingestExecCalls, 0, `${labelTag}: 全部事件已存在时 ingestEvents 必须直接 return：不得 BEGIN/COMMIT/任何 exec（实际 exec 次数 ${payload.ingestExecCalls}）`);
      assert.equal(payload.observerAfter.totalChanges, 0, `${labelTag}: 观察连接只读 total_changes 应=0，实际 ${payload.observerAfter.totalChanges}`);
      assert.equal(payload.observerAfter.dataVersion, payload.observerBefore.dataVersion, `${labelTag}: warm ensure 不得提交任何写：观察连接 PRAGMA data_version 必须不变（before=${payload.observerBefore.dataVersion}, after=${payload.observerAfter.dataVersion}）`);
      assert.equal(payload.journalMode, 'wal', `${labelTag}: ensure 连接 journal_mode 应为 wal，实际 ${payload.journalMode}`);
      assert.equal(payload.integrity, 'ok', `${labelTag}: ensure 连接 integrity_check 应为 ok，实际 ${payload.integrity}`);
      assert.equal(payload.observerAfter.journalMode, 'wal', `${labelTag}: 观察连接 after journal_mode 应为 wal，实际 ${payload.observerAfter.journalMode}`);
      assert.equal(payload.observerAfter.integrity, 'ok', `${labelTag}: 观察连接 after integrity_check 应为 ok，实际 ${payload.observerAfter.integrity}`);
      assert.equal(payload.migrations, MIGRATION_FILES.length, `${labelTag}: 迁移数应为 ${MIGRATION_FILES.length}，实际 ${payload.migrations}`);
    };

    // 2) 已初始化库 + 全新进程默认 ensure：零写；快照/rowid/sqlite_sequence/memories.updated_at/migrations.applied_at 完全不变。
    const warm1 = await runWarmZero('warm-1');
    assertZeroWritePayload(warm1, `${label}·首次warm`);
    withDb(storeDir, `${label}·首次warm后`, (db) => {
      assertIntegrityOk(db, `${label}·首次warm后`);
      assertSeedOnceInvariants(db, `${label}·首次warm后`, SEED_CLOCK_ISO);
      assert.deepEqual(captureSeedSnapshot(db), baseline, `${label}·首次warm: seed 全量快照（含 rowid/sqlite_sequence/memories.updated_at/schema_migrations.applied_at）必须完全不变`);
    });
    t.diagnostic(`${label}·首次warm ${JSON.stringify({ totalChanges: warm1.totalChanges, ingestExecCalls: warm1.ingestExecCalls, observerBefore: warm1.observerBefore, observerAfter: warm1.observerAfter, ms: warm1.ms })}`);

    // 3) 构造缺陷：1 个 fixture 内 widget source 置空（预期 history）；1 个 fixture 外 widget source 错为 history（预期 generated）；
    //    删除 1 个 events 行（预期由 ingest 补回）。不触碰其他 43 widget / 20 events / 其他表。
    const expectedBatchIds = new Set((readFixture('batches.json').batches || []).map((b) => b.id));
    const syntheticWidgetId = 'warm-zero-extra-widget';
    const syntheticBatchId = '__warm_zero_batch_not_in_fixture__';
    const corruption = withDb(storeDir, `${label}·构造缺陷`, (db) => {
      assertIntegrityOk(db, `${label}·构造缺陷`);
      const victim = list(db, 'SELECT id, batch_id, source FROM widgets ORDER BY rowid LIMIT 1')[0];
      const expectedSource = expectedBatchIds.has(victim.batch_id) ? 'history' : 'generated';
      assert.equal(victim.source, expectedSource, `${label}: 前置 victim widget 初始 source 应已匹配预期（实际 ${victim.source}）`);
      db.prepare('UPDATE widgets SET source = ? WHERE id = ?').run('', victim.id);
      // fixture 批次集合外的 widget：正确期望为 generated；先写错为 history，验证 backfill 的 generated 分支仍生效。
      db.prepare('INSERT INTO widgets(id,batch_id,ord,source,manifest_json,bundle_hash,bundle_bytes) VALUES (?,?,?,?,?,?,?)')
        .run(syntheticWidgetId, syntheticBatchId, 999, 'history', '{}', null, 0);
      const victimEvent = list(db, 'SELECT rowid AS rid, id, source, ts, entities_json, payload_json, content_hash FROM events ORDER BY rowid LIMIT 1')[0];
      db.prepare('DELETE FROM events WHERE id = ?').run(victimEvent.id);
      return { victimId: victim.id, expectedSource, victimEvent };
    });
    withDb(storeDir, `${label}·缺陷确认`, (db) => {
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM widgets').get().c), SEED.widgets + 1, `${label}: 构造后应有 ${SEED.widgets + 1} 个 widget`);
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM widgets WHERE id <> ? AND source = ?').get(syntheticWidgetId, corruption.expectedSource).c), SEED.widgets - 1, `${label}: 构造后匹配预期 source 的 fixture widget 应少 1 个`);
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM events').get().c), SEED.events - 1, `${label}: 构造后 events 应少 1 行`);
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM events WHERE id = ?').get(corruption.victimEvent.id).c), 0, `${label}: 被删 event 应不存在`);
    });

    // 4) 真实新进程 ensure 补齐：只写必要行（2 次 widget source UPDATE + 1 次缺失 event INSERT = 3）。
    const repair = await runWarmZero('repair');
    assert.equal(repair.observerBefore.totalChanges, 0, `${label}·补齐: 新观察连接打开时 total_changes=0，实际 ${repair.observerBefore.totalChanges}`);
    assert.equal(repair.observerBefore.journalMode, 'wal', `${label}·补齐: 打开时 journal_mode 应为 wal`);
    assert.equal(repair.observerBefore.integrity, 'ok', `${label}·补齐: 打开时 integrity_check 应为 ok`);
    assert.equal(repair.totalChanges, 3, `${label}·补齐: 只应写必要行（victim source 修正 1 + fixture 外 widget source 修正 1 + 缺失 event 插入 1 = 3；其余 43 widget/20 event 不得写），实际 total_changes=${repair.totalChanges}`);
    assert.equal(repair.ingestExecCalls, 0, `${label}·补齐: ensure 补齐后事件已全部存在，再调 ingestEvents 应直接 return（exec 次数=0），实际 ${repair.ingestExecCalls}`);
    assert.ok(repair.observerAfter.dataVersion > repair.observerBefore.dataVersion, `${label}·补齐: 有提交的 ensure 应使观察连接 data_version 变化（before=${repair.observerBefore.dataVersion}, after=${repair.observerAfter.dataVersion}）`);
    assert.equal(repair.journalMode, 'wal', `${label}·补齐: ensure 连接 journal_mode 应为 wal`);
    assert.equal(repair.integrity, 'ok', `${label}·补齐: ensure 连接 integrity_check 应为 ok`);
    assert.equal(repair.migrations, MIGRATION_FILES.length, `${label}·补齐: 迁移数应为 ${MIGRATION_FILES.length}`);
    const repairedSnapshot = withDb(storeDir, `${label}·补齐后`, (db) => {
      assertIntegrityOk(db, `${label}·补齐后`);
      const victimRow = db.prepare('SELECT source FROM widgets WHERE id = ?').get(corruption.victimId);
      assert.equal(victimRow && victimRow.source, corruption.expectedSource, `${label}·补齐: 缺 source 的 widget 必须被修正为 ${corruption.expectedSource}，实际 ${JSON.stringify(victimRow)}`);
      const syntheticRow = db.prepare('SELECT source FROM widgets WHERE id = ?').get(syntheticWidgetId);
      assert.equal(syntheticRow && syntheticRow.source, 'generated', `${label}·补齐: fixture 外 widget 必须被修正为 generated，实际 ${JSON.stringify(syntheticRow)}`);
      for (const w of list(db, 'SELECT id, batch_id, source FROM widgets')) {
        const expected = w.id === syntheticWidgetId ? 'generated' : (expectedBatchIds.has(w.batch_id) ? 'history' : 'generated');
        assert.equal(w.source, expected, `${label}·补齐: widget ${w.id} source 应为 ${expected}，实际 ${w.source}`);
      }
      const restoredEventRows = db.prepare('SELECT id, source, ts, entities_json, payload_json, content_hash FROM events WHERE id = ?').all(corruption.victimEvent.id);
      assert.equal(restoredEventRows.length, 1, `${label}·补齐: 被删 event 应恰好补回 1 行`);
      const expectedEvent = { ...corruption.victimEvent };
      delete expectedEvent.rid;
      assert.deepEqual({ ...restoredEventRows[0] }, expectedEvent, `${label}·补齐: 补回的 event 内容/id/hash/ts 必须与原行完全一致`);
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM events').get().c), SEED.events, `${label}·补齐: events 行数应恢复为 ${SEED.events}`);
      // 清理临时 fixture 外 widget（进入下一阶段前恢复原 seed 行集），然后保存“修复后快照”。
      db.prepare('DELETE FROM widgets WHERE id = ?').run(syntheticWidgetId);
      assertRowidDense(db, 'widgets', SEED.widgets, `${label}·补齐清理后`);
      assertIntegrityOk(db, `${label}·补齐清理后`);
      const snap = captureSeedSnapshot(db);
      assert.deepEqual(stripEventRowids(snap), stripEventRowids(baseline), `${label}·补齐后: 除被删 events 行补回后的 rowid 位置外，全部快照（widgets source/rowid、events 内容、seq、updated_at、migrations）必须恢复为基线`);
      return snap;
    });
    t.diagnostic(`${label}·补齐 ${JSON.stringify({ totalChanges: repair.totalChanges, ingestExecCalls: repair.ingestExecCalls, observerBefore: repair.observerBefore, observerAfter: repair.observerAfter, ms: repair.ms, widgetRepairs: 2, eventRepairs: 1 })}`);

    // 5) 补齐后再用全新进程默认 ensure：仍零写；data_version/快照（含修复后的 events rowid 布局）完全不变。
    const warm2 = await runWarmZero('warm-2');
    assertZeroWritePayload(warm2, `${label}·补齐后warm`);
    withDb(storeDir, `${label}·补齐后warm后`, (db) => {
      assertIntegrityOk(db, `${label}·补齐后warm后`);
      const snap = captureSeedSnapshot(db);
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM widgets').get().c), SEED.widgets, `${label}·补齐后warm: widgets 行数应为 ${SEED.widgets}`);
      assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM events').get().c), SEED.events, `${label}·补齐后warm: events 行数应为 ${SEED.events}`);
      assert.deepEqual(snap, repairedSnapshot, `${label}·补齐后warm: 修复后再次 warm ensure 必须零写且快照（含 events rowid 布局）完全不变`);
      assert.deepEqual(stripEventRowids(snap), stripEventRowids(baseline), `${label}·补齐后warm: 内容/其他 rowid/seq/updated_at/migrations 仍与基线一致`);
    });
    t.diagnostic(`${label}·补齐后warm ${JSON.stringify({ totalChanges: warm2.totalChanges, ingestExecCalls: warm2.ingestExecCalls, observerBefore: warm2.observerBefore, observerAfter: warm2.observerAfter, ms: warm2.ms })}`);
  } finally {
    cleanupRound(dir);
  }
});
test.after(() => {
  for (const state of activeChildren) terminateStray(state);
  try { fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* 清理兜底 */ }
});
