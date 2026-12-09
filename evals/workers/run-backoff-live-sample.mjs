// run-backoff-live-sample.mjs —— ① TASK_RETRY_BACKOFF「真实失败样本」线上同路径探针（手动运行，不进 p5/不联网/不花钱）。
//
// 目的（cc 方法论②③：测评先于开关、有负例）：
//   基线事实——线上库 C:\todaycap\view-data\app.sqlite 里 task_attempts 29 行全 succeeded、tasks.attempt 全 ≤1、
//   result_json 0 行含 retryAt：TASK_RETRY_BACKOFF=1 已开，但线上从未产生过一次真实失败，退避链路没有线上样本。
//   本探针把线上库**只读**盘点 + 复制一份到临时目录（不碰线上文件），在副本上走生产同一条 store+runOne 路径
//   造出真实失败，验证：①指数退避与 retryAt 落库；②到点才可再认领；③写类/结果未知必须不重试（负例）；
//   ④台账（task_attempts）出现线上从未有过的 queued/needs_reconciliation 行。输出 before/after 对照 JSON。
//
// 用法（仓库根目录）：
//   node evals/workers/run-backoff-live-sample.mjs --db "C:\todaycap\view-data\app.sqlite" --out "C:\todaycap\ccmeth-retry-loop\evidence\backoff-live-sample.json"
// 说明：--db 默认线上 view-data;副本写入系统临时目录，结束即清理；不写线上库、不写仓内 data/、不联网。
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function arg(name, fallback = null) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const LIVE_DB = arg('db', 'C:\\todaycap\\view-data\\app.sqlite');
const OUT = arg('out', null);

const stats = (dbPath) => {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  const out = { dbPath, tables: tables.length };
  for (const t of ['tasks', 'task_attempts', 'task_events']) out[t] = tables.includes(t) ? db.prepare('SELECT count(*) c FROM ' + t).get().c : null;
  if (tables.includes('tasks')) {
    out.taskAttemptDistribution = db.prepare('SELECT attempt, status, count(*) c FROM tasks GROUP BY attempt, status ORDER BY attempt, status').all();
    out.maxAttempt = db.prepare('SELECT COALESCE(MAX(attempt),0) m FROM tasks').get().m;
    out.retryAtRows = db.prepare("SELECT count(*) c FROM tasks WHERE result_json LIKE '%retryAt%'").get().c;
  }
  if (tables.includes('task_attempts')) {
    out.attemptStatusDistribution = db.prepare('SELECT status, count(*) c FROM task_attempts GROUP BY status ORDER BY status').all();
    out.multiAttemptTasks = db.prepare('SELECT count(*) c FROM (SELECT task_id FROM task_attempts GROUP BY task_id HAVING count(*) > 1)').get().c;
  }
  db.close();
  return out;
};

if (!fs.existsSync(LIVE_DB)) {
  console.error('[backoff-live] live db not found: ' + LIVE_DB);
  process.exit(2);
}
const before = stats(LIVE_DB);
console.log('[backoff-live] BEFORE（线上库只读）: attempts=' + before.task_attempts +
  ' attemptStatus=' + JSON.stringify(before.attemptStatusDistribution) +
  ' maxAttempt=' + before.maxAttempt + ' retryAtRows=' + before.retryAtRows + ' multiAttemptTasks=' + before.multiAttemptTasks);

// —— 复制线上库到临时目录（VACUUM INTO 取得一致性快照；失败则退化为 copy 主库+wal）——
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'backoff-live-'));
const storeDir = path.join(tmp, 'store');
fs.mkdirSync(storeDir, { recursive: true });
const clonePath = path.join(storeDir, 'app.sqlite');
try {
  const live = new DatabaseSync(LIVE_DB, { readOnly: true });
  live.exec("VACUUM INTO '" + clonePath.replaceAll("'", "''") + "'");
  live.close();
  console.log('[backoff-live] cloned via VACUUM INTO → ' + clonePath + ' (' + fs.statSync(clonePath).size + ' bytes)');
} catch (e) {
  for (const suffix of ['', '-wal', '-shm']) {
    const src = LIVE_DB + suffix;
    if (fs.existsSync(src)) fs.copyFileSync(src, clonePath + suffix);
  }
  console.log('[backoff-live] VACUUM INTO 不可用，退化为文件复制：' + String(e && e.message));
}

process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = storeDir;
process.env.TASK_RETRY_BACKOFF = '1'; // 生产受管清单当前值
const { store } = await import('../../server/store/index.js');
const { runOne, computeBackoffMs } = await import('../../server/tomorrow/taskWorker.js');

// —— 生产「可重试失败」生产者审计：谁在真实代码里设 safeRetry=true？（测试文件除外）——
// 结论若是 0 个，说明 TASK_RETRY_BACKOFF 虽开，但线上没有可重试失败的来源 → 退避链路空转（与本探针 BEFORE 的
// attempts 全 succeeded 互相印证）。本审计只读源码文本，不改任何文件。
function auditSafeRetryProducers(root) {
  const hits = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(js|mjs|cjs)$/.test(entry.name) || /\.test\./.test(entry.name)) continue;
      let text;
      try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      text.split('\n').forEach((line, i) => {
        if (/\.safeRetry\s*=\s*(true|false)/.test(line) || /safeRetry\s*:\s*(true|false)/.test(line)) {
          hits.push({ file: path.relative(root, full).replaceAll('\\', '/'), line: i + 1, code: line.trim().slice(0, 160) });
        }
      });
    }
  };
  for (const sub of ['server', 'app', 'lib', 'scripts']) {
    const d = path.join(root, sub);
    if (fs.existsSync(d)) walk(d);
  }
  return hits;
}
const producers = auditSafeRetryProducers(path.resolve(process.cwd()));
console.log('[backoff-live] 生产代码 safeRetry 生产者审计：' + producers.length + ' 处' + (producers.length ? ' → ' + JSON.stringify(producers) : '（0 处 = 线上没有任何可重试失败来源，退避链路只能被外部注入样本触发）'));

const cloneBefore = stats(clonePath);
const rows = {};
const mk = (id) => {
  const r = store.tasks.create({ id, name: '退避样本-' + id, description: 'TASK_RETRY_BACKOFF 真实失败样本', status: 'queued', taskType: 'plan' });
  if (!r.ok) throw new Error('create failed: ' + JSON.stringify(r));
  return id;
};
const transient = () => { const e = new Error('fetch failed: ECONNRESET'); e.safeRetry = true; throw e; };
const attemptLines = (id) => store.tasks.listAttempts(id).map((a) => ({ attempt: a.attempt, status: a.status, error: a.error, finishedAt: a.finishedAt }));

// ① 正例：真实瞬时失败 → 退避（1s）→ 到点再认领（2s）
const failId = mk('live-fail-sample-' + Date.now());
const T0 = Date.now();
const r1 = await runOne(store, transient, { workerId: 'plan-worker', taskId: failId, now: T0, random: () => 1 });
const t1 = store.tasks.get(failId);
const early = await runOne(store, transient, { workerId: 'plan-worker', taskId: failId, now: T0 + 500, random: () => 1 });
const r2 = await runOne(store, transient, { workerId: 'plan-worker', taskId: failId, now: t1.result.retryAt, random: () => 1 });
rows.failSample = {
  taskId: failId,
  attempt1: { status: r1.status, retryAfterMs: r1.retryAfterMs, retryAt: t1.result.retryAt, wallDelayMs: t1.result.retryAt - T0 },
  earlyClaim: { claimed: early.claimed, backoff: early.backoff, retryAt: early.retryAt },
  attempt2: { attempt: r2.attempt, status: r2.status, retryAfterMs: r2.retryAfterMs },
  expectedDelay2: computeBackoffMs(2, { random: () => 1 }),
  attempts: attemptLines(failId),
};

// ② 负例：写类动作 → needs_reconciliation，不写 retryAt、不再被认领
const writeId = mk('live-write-sample-' + Date.now());
const w1 = await runOne(store, transient, { workerId: 'w', taskId: writeId, now: Date.now(), actionClass: 'write', random: () => 1 });
const w2 = await runOne(store, transient, { workerId: 'w', taskId: writeId, now: Date.now() + 86400000 });
const wt = store.tasks.get(writeId);
rows.writeSample = { taskId: writeId, status: w1.status, receiptStatus: w1.receiptStatus, retryAt: wt.result && wt.result.retryAt, attempt: wt.attempt, laterClaimed: w2.claimed, attempts: attemptLines(writeId) };

// ③ 负例：结果未知（无 safeRetry，F4）→ needs_reconciliation，不重试
const unknownId = mk('live-unknown-sample-' + Date.now());
let effects = 0;
const u1 = await runOne(store, () => { effects += 1; throw new Error('handler crashed after side effect'); }, { workerId: 'w', taskId: unknownId, now: Date.now() });
const u2 = await runOne(store, () => { effects += 1; throw new Error('x'); }, { workerId: 'w', taskId: unknownId, now: Date.now() + 86400000 });
const ut = store.tasks.get(unknownId);
rows.unknownSample = { taskId: unknownId, status: u1.status, retryAt: ut.result && ut.result.retryAt, attempt: ut.attempt, laterClaimed: u2.claimed, effects, attempts: attemptLines(unknownId) };

const after = stats(clonePath);
const expected = {
  failAttempt1: r1.status === 'queued' && typeof r1.retryAfterMs === 'number' && t1.result.retryAt === T0 + 1000,
  earlyBlocked: early.claimed === false && early.backoff === true,
  failAttempt2: r2.attempt === 2 && r2.retryAfterMs === 2000,
  writeNoRetry: w1.status === 'needs_reconciliation' && wt.result.retryAt === undefined && wt.attempt === 1 && w2.claimed === false,
  unknownNoRetry: u1.status === 'needs_reconciliation' && ut.result.retryAt === undefined && ut.attempt === 1 && u2.claimed === false && effects === 1,
  ledgerHasFailureRows: rows.failSample.attempts.length === 2 && rows.failSample.attempts.every((a) => a.status === 'queued'),
  ledgerHasReconciliationRows: rows.writeSample.attempts.length === 1 && rows.writeSample.attempts[0].status === 'needs_reconciliation',
};
const pass = Object.values(expected).every(Boolean);

const report = {
  generatedAt: new Date().toISOString(),
  liveDb: LIVE_DB,
  switch: { TASK_RETRY_BACKOFF: process.env.TASK_RETRY_BACKOFF },
  safeRetryProducers: producers,
  before,
  cloneBefore,
  samples: rows,
  after,
  expected,
  pass,
  note: '线上库只读；失败样本在副本上注入，after 为副本注入后统计，不改变线上数据。',
};
if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n'); }
console.log('[backoff-live] AFTER（副本注入失败样本后）: attempts=' + after.task_attempts +
  ' attemptStatus=' + JSON.stringify(after.attemptStatusDistribution) +
  ' retryAtRows=' + after.retryAtRows + ' multiAttemptTasks=' + after.multiAttemptTasks);
console.log('[backoff-live] 正例 retryAfterMs=' + r1.retryAfterMs + '→' + r2.retryAfterMs + '，retryAt=' + t1.result.retryAt + '，earlyClaimed=' + early.claimed);
console.log('[backoff-live] 负例 write: status=' + w1.status + ' retryAt=' + (wt.result && wt.result.retryAt) + ' laterClaimed=' + w2.claimed + '；unknown: status=' + u1.status + ' laterClaimed=' + u2.claimed + ' effects=' + effects);
console.log('[backoff-live] attempts 台账: fail=[' + rows.failSample.attempts.map((a) => a.attempt + ':' + a.status).join(',') + '] write=[' + rows.writeSample.attempts.map((a) => a.status).join(',') + ']');
console.log('[backoff-live] ' + (pass ? 'PASS' : 'FAIL') + ' ' + JSON.stringify(expected));
try { globalThis.__todaySqlite?.close?.(); } catch {}
try { delete globalThis.__todaySqlite; } catch {}
fs.rmSync(tmp, { recursive: true, force: true });
if (!pass) process.exitCode = 1;
