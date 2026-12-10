// F4 存储性能观测探针（2026-12-11，独立分支 f4/storage-perf-20261211）
// 目的：在**隔离临时目录**里复现「整文件读写 JSON」的真实耗时，给出 文件/体积/单次读写/瓶颈 的可复核数字。
// 只读/只写临时目录：不碰仓库 data/，不碰线上数据。用 STORE_DATA_DIR / 各 *_PATH 指向 tmp。
//
// 用法：
//   node scripts/dev/storage-perf-probe.mjs --out C:/todaycap/f4-storage-probe.json
//   node scripts/dev/storage-perf-probe.mjs --real C:/todaycap/view-data --out ...   # 额外测真实数据文件
//   node scripts/dev/storage-perf-probe.mjs --iter 9 --tmp D:/tmp                # 指定迭代数与临时盘
//
// 口径：
//   · write = 一次业务写入（capUsage.record / runLedger.append / addEvalCandidate / setNoMemory / messageStore.append / persistStateAtomic）
//   · read  = 一次业务读（count / list / rows / isNoMemory / messageStore.list）
//   · 每次迭代用唯一 key，避免去重命中导致「空写」把耗时测低
//   · 每个写包含：文件锁 + 全量 readFileSync+JSON.parse + 修改 + JSON.stringify(pretty) + 临时文件 + fsync + rename
//   · 报告 min/中位/最大值；首轮 warmup 不计
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { persistStateAtomic } from '../../lib/atomicJson.js';
import { withFileLock } from '../../server/tomorrow/fileLock.js';
import { createCapUsage } from '../../server/tomorrow/runtime/capUsage.js';
import { createRunLedger, runLedgerShardDir, runLedgerShardPath } from '../../server/tomorrow/runtime/runLedger.js';
import { addEvalCandidate, listEvalCandidates } from '../../server/tomorrow/evalInbox.js';
import { setNoMemory, isNoMemory } from '../../server/tomorrow/noMemoryStore.js';
import { createMessageStore } from '../../server/tomorrow/messageStore.js';

const args = process.argv.slice(2);
const arg = (name, fallback = null) => {
  const i = args.indexOf('--' + name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = arg('out', path.join(os.tmpdir(), 'f4-storage-probe.json'));
const REAL_DIR = arg('real', null);
const TMP = arg('tmp', null);
const ITER = Number(arg('iter', '9'));

const nowMs = () => performance.now();
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
const min = (a) => Math.min(...a);
const max = (a) => Math.max(...a);
const round = (n, d = 2) => Number(Number(n).toFixed(d));

function timed(fn) {
  const t0 = nowMs();
  const value = fn();
  return { ms: nowMs() - t0, value };
}
const bytes = (v) => Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const tmpRoot = TMP ? (fs.mkdirSync(TMP, { recursive: true }), TMP) : os.tmpdir();
const tmp = fs.mkdtempSync(path.join(tmpRoot, 'f4-store-probe-'));
const envWith = (dir, extra = {}) => ({ STORE_DATA_DIR: dir, TOMORROW_EVAL_INBOX: '1', ...extra });
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 8);
const at = (ms) => new Date(ms).toISOString();
const T0 = Date.parse('2026-12-10T08:00:00.000Z');

// ── 数据形状工厂（按生产代码的落盘格式）──
function buildCapUsage(dir, users, names = 8, days = 14) {
  const rows = [];
  for (let u = 0; u < users; u++) for (let n = 0; n < names; n++) for (let d = 0; d < days; d++) {
    rows.push({ actor: 'u' + u, name: 'cap_' + n, day: new Date(Date.UTC(2026, 11, 10 - d)).toISOString().slice(0, 10), n: 3, fail: 0, units: 1, costYuan: 0.002 });
  }
  const file = path.join(dir, 'capability-usage.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, rows }, null, 2), 'utf8');
  return file;
}
function buildRuns(users, runsPerUser = 200, steps = 5) {
  const runs = [];
  for (let u = 0; u < users; u++) for (let r = 0; r < runsPerUser; r++) {
    const startedAt = at(T0 - r * 60_000);
    const run = { actor: 'u' + u, runId: 'run-' + r.toString(16).padStart(16, '0'), surface: 'chat', startedAt, updatedAt: startedAt, steps: [], ok: 0, fail: 0, costYuan: 0, ms: 0 };
    for (let s = 0; s < steps; s++) run.steps.push({ n: s + 1, name: 'cap_' + s, ok: true, code: null, ms: 12, units: 1, costYuan: 0, at: startedAt });
    run.ok = steps; run.ms = steps * 12;
    runs.push(run);
  }
  return runs;
}
function buildRunLedger(dir, users) {
  const file = path.join(dir, 'run-ledger.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, runs: buildRuns(users) }, null, 2), 'utf8');
  return file;
}
function buildShards(dir, users) {
  const file = path.join(dir, 'run-ledger.json');
  fs.mkdirSync(runLedgerShardDir(file), { recursive: true });
  const runs = buildRuns(users);
  for (let u = 0; u < users; u++) {
    const mine = runs.filter((r) => r.actor === 'u' + u);
    fs.writeFileSync(runLedgerShardPath(file, 'u' + u), JSON.stringify({ version: 1, runs: mine }, null, 2), 'utf8');
  }
  return file;
}
function buildEvalInbox(dir, users, perUser = 200) {
  const items = [];
  for (let u = 0; u < users; u++) for (let i = 0; i < perUser; i++) {
    items.push({ actor: 'u' + u, kind: 'claim:fake_link', request: '帮我查一下这个链接' + i, turnId: 't' + i, msgId: null, reasons: ['fake_link'], detail: null, at: at(T0 - i * 60_000) });
  }
  const file = path.join(dir, 'eval-inbox.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, items }, null, 2), 'utf8');
  return file;
}
function buildNoMemory(dir, users, convs = 5) {
  const items = [];
  for (let u = 0; u < users; u++) for (let c = 0; c < convs; c++) items.push({ actor: 'u' + u, conversationId: 'conv-' + c, at: at(T0) });
  const file = path.join(dir, 'nomemory.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, items }, null, 2), 'utf8');
  return file;
}
function buildMessages(dir, users, msgsPerUser = 79) {
  const conversations = [];
  for (let u = 0; u < users; u++) {
    const conv = { actor: 'u' + u, conversationId: 'main', items: [] };
    for (let i = 0; i < msgsPerUser; i++) {
      conv.items.push({ id: 'm' + i.toString(36) + sha(u + ':' + i), role: i % 2 ? 'assistant' : 'user',
        text: '这是第 ' + i + ' 条消息，用来模拟真实长度的一段中文内容，大约一百二十个字左右，包含任务、记忆、天气、日程等日常话题。'.repeat(2),
        ts: new Date(Date.UTC(2026, 11, 1) + i * 60_000).toISOString() });
    }
    conversations.push(conv);
  }
  const file = path.join(dir, 'messages.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, conversations }, null, 2), 'utf8');
  return file;
}

// ── 单文件写入/读取的瓶颈分解（写=open+write+close / fsync / rename 三段分开）──
function breakdown(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const state = JSON.parse(raw);
  const parse = [], stringify = [], write = [], fsync = [], rename = [], lock = [];
  for (let i = 0; i < ITER; i++) {
    parse.push(timed(() => JSON.parse(raw)).ms);
    stringify.push(timed(() => JSON.stringify(state, null, 2)).ms);
    const buf = Buffer.from(JSON.stringify(state, null, 2), 'utf8');
    const target = file + '.iobench-' + i;
    let fd = null;
    write.push(timed(() => { fd = fs.openSync(target, 'wx'); fs.writeFileSync(fd, buf); fs.closeSync(fd); fd = null; }).ms);
    fsync.push(timed(() => { const f = fs.openSync(target, 'r+'); fs.fsyncSync(f); fs.closeSync(f); }).ms);
    rename.push(timed(() => { fs.renameSync(target, target + '.done'); fs.unlinkSync(target + '.done'); }).ms);
    lock.push(timed(() => withFileLock(file, () => {})).ms);
  }
  return { bytes: bytes(raw), parseMs: round(median(parse)), stringifyMs: round(median(stringify)), writeMs: round(median(write)),
    fsyncMs: round(median(fsync)), renameMs: round(median(rename)), lockMs: round(median(lock)) };
}

function bench(fn, { warmup = true } = {}) {
  if (warmup) fn(0);
  const ms = [];
  for (let i = 1; i <= ITER; i++) ms.push(timed(() => fn(i)).ms);
  return { minMs: round(min(ms)), medianMs: round(median(ms)), maxMs: round(max(ms)) };
}
function benchRead(fn) {
  fn();
  const ms = [];
  for (let i = 0; i < ITER; i++) ms.push(timed(fn).ms);
  return { minMs: round(min(ms)), medianMs: round(median(ms)), maxMs: round(max(ms)) };
}

// ── 场景 ──
const scenarios = [];
function capUsageScenario(users) {
  const dir = fs.mkdtempSync(path.join(tmp, 'cap-' + users + '-'));
  const file = buildCapUsage(dir, users);
  const store = createCapUsage({ env: envWith(dir) });
  const write = bench((i) => store.record({ actor: 'u0', name: 'cap_probe_' + i, day: '2026-12-10', units: 1, costYuan: 0.002, ok: true }));
  const read = benchRead(() => store.count('u0', 'cap_probe_1', '2026-12-10'));
  const rowsRead = benchRead(() => store.rows({ actor: 'u0' }));
  return { store: 'capability-usage.json', users, fileBytes: fs.statSync(file).size, write, read, rowsRead, breakdown: breakdown(file) };
}
function runLedgerScenario(users, shard = false) {
  const dir = fs.mkdtempSync(path.join(tmp, (shard ? 'ledgershard-' : 'ledger-') + users + '-'));
  const file = shard ? buildShards(dir, users) : buildRunLedger(dir, users);
  const env = envWith(dir, shard ? { TOMORROW_LEDGER_SHARD: '1' } : {});
  const ledger = createRunLedger({ env });
  const write = bench((i) => ledger.append({ actor: 'u0', runId: 'run-' + sha('probe' + i).padEnd(16, '0').slice(0, 16), surface: 'chat',
    step: { name: 'cap_x', ok: true, ms: 10, units: 1, costYuan: 0 } }));
  const read = benchRead(() => ledger.list({ actor: 'u0', limit: 50 }));
  const fileBytes = shard ? fs.statSync(runLedgerShardPath(file, 'u0')).size : fs.statSync(file).size;
  const totalBytes = shard ? fs.readdirSync(runLedgerShardDir(file)).reduce((n, f) => n + fs.statSync(path.join(runLedgerShardDir(file), f)).size, 0) : fileBytes;
  return { store: shard ? 'run-ledger.json (分片/人)' : 'run-ledger.json', users, fileBytes, totalBytes, write, read, breakdown: breakdown(shard ? runLedgerShardPath(file, 'u0') : file) };
}
function evalInboxScenario(users) {
  const dir = fs.mkdtempSync(path.join(tmp, 'inbox-' + users + '-'));
  const file = buildEvalInbox(dir, users);
  const env = envWith(dir);
  const write = bench((i) => addEvalCandidate({ actor: 'u0', kind: 'claim:probe', request: '探针 ' + i, turnId: 'probe-' + i, env }));
  const read = benchRead(() => listEvalCandidates({ actor: 'u0', env }));
  return { store: 'eval-inbox.json', users, fileBytes: fs.statSync(file).size, write, read, breakdown: breakdown(file) };
}
function noMemoryScenario(users) {
  const dir = fs.mkdtempSync(path.join(tmp, 'nomem-' + users + '-'));
  const file = buildNoMemory(dir, users);
  const env = envWith(dir);
  const write = bench((i) => setNoMemory('u0', 'conv-probe-' + i, true, { env }));
  const read = benchRead(() => isNoMemory('u0', 'conv-1', { env }));
  return { store: 'nomemory.json', users, fileBytes: fs.statSync(file).size, write, read, breakdown: breakdown(file) };
}
function messagesScenario(users) {
  const dir = fs.mkdtempSync(path.join(tmp, 'msg-' + users + '-'));
  const file = buildMessages(dir, users);
  const store = createMessageStore({ filePath: file });
  const write = bench((i) => store.append({ actor: 'u0', conversationId: 'main', id: 'probe' + i.toString(36) + sha('p' + i), role: 'user',
    text: '探针消息 ' + i + '：这是一条用来测消息追加耗时的普通长度中文内容。', ts: at(T0 + i) }));
  const read = benchRead(() => store.list({ actor: 'u0', conversationId: 'main', limit: 20 }));
  return { store: 'messages.json', users, messages: users * 79, fileBytes: fs.statSync(file).size, write, read, breakdown: breakdown(file) };
}

// ── 单文件大小曲线（1/5/10/30MB，通用整文件写路径）──
function fileSizeCurve(sizesMb) {
  const out = [];
  for (const mb of sizesMb) {
    const dir = fs.mkdtempSync(path.join(tmp, 'size-' + mb + '-'));
    const file = path.join(dir, 'ledger.json');
    const rows = [];
    const target = mb * 1048576;
    while (true) {
      rows.push({ actor: 'u' + (rows.length % 100), name: 'cap_' + (rows.length % 8), day: '2026-12-10', n: 3, fail: 0, units: 1, costYuan: 0.002 });
      if (rows.length % 500 === 0 && bytes({ version: 1, rows }) >= target) break;
    }
    fs.writeFileSync(file, JSON.stringify({ version: 1, rows }, null, 2), 'utf8');
    const b = breakdown(file);
    const write = bench((i) => {
      const s = JSON.parse(fs.readFileSync(file, 'utf8'));
      s.rows[0].n += 1;
      return persistStateAtomic(file, s);
    });
    out.push({ sizeMb: mb, actualBytes: fs.statSync(file).size, write, ...b });
  }
  return out;
}

// ── 迁移方案对照小样：追加写（NDJSON） vs SQLite(WAL)，先灌 rows 行再测「单次写 + 读」──
function prototypeComparison(items) {
  const dir = fs.mkdtempSync(path.join(tmp, 'proto-'));
  const rows = Array.from({ length: items }, (_, i) => JSON.stringify({ actor: 'u' + (i % 100), name: 'cap_' + (i % 8), day: '2026-12-10', ok: true, units: 1, at: at(T0 + i) }));
  const nd = path.join(dir, 'capability-usage.ndjson');
  fs.writeFileSync(nd, rows.join('\n') + '\n', 'utf8');
  const ndWrite = [];
  for (let i = 0; i < ITER; i++) {
    ndWrite.push(timed(() => {
      const fd = fs.openSync(nd, 'a');
      fs.writeFileSync(fd, rows[i % rows.length] + '\n');
      fs.fsyncSync(fd);
      fs.closeSync(fd);
    }).ms);
  }
  const ndScan = benchRead(() => {
    let n = 0;
    for (const line of fs.readFileSync(nd, 'utf8').split('\n')) if (line) { JSON.parse(line); n++; }
    return n;
  });
  const dbFile = path.join(dir, 'capability-usage.sqlite');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const db = new DatabaseSync(dbFile);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; CREATE TABLE cap_usage(actor TEXT NOT NULL, name TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, fail INTEGER NOT NULL DEFAULT 0, units INTEGER NOT NULL DEFAULT 0, cost REAL NOT NULL DEFAULT 0, PRIMARY KEY(actor,name,day)) WITHOUT ROWID;');
  const up = db.prepare('INSERT INTO cap_usage(actor,name,day,n,units,cost) VALUES(?,?,?,1,1,0.002) ON CONFLICT(actor,name,day) DO UPDATE SET n=n+1, units=units+1, cost=cost+0.002');
  db.exec('BEGIN');
  for (let i = 0; i < items; i++) up.run('u' + (i % 100), 'cap_' + (i % 8), '2026-12-10');
  db.exec('COMMIT');
  const sqWrite = [];
  for (let i = 0; i < ITER; i++) sqWrite.push(timed(() => up.run('u' + (i % 100), 'cap_' + (i % 8), '2026-12-10')).ms);
  const getStmt = db.prepare('SELECT n FROM cap_usage WHERE actor=? AND name=? AND day=?');
  const sqRead = benchRead(() => getStmt.get('u0', 'cap_0', '2026-12-10'));
  const sqRows = benchRead(() => db.prepare('SELECT name, SUM(n) n FROM cap_usage WHERE actor=? GROUP BY name').all('u0'));
  db.close();
  return {
    rows: items,
    ndjson: { fileBytes: fs.statSync(nd).size, writeMs: round(median(ndWrite)), scanMs: round(ndScan.medianMs) },
    sqlite: { fileBytes: fs.statSync(dbFile).size, writeMs: round(median(sqWrite)), getMs: round(sqRead.medianMs), rowsMs: round(sqRows.medianMs) },
  };
}

// ── 跑 ──
const started = Date.now();
const result = { generatedAt: new Date().toISOString(), node: process.version, platform: process.platform, iter: ITER, tmp: tmpRoot, scenarios: [], sizeCurve: [], real: null, prototype: null };
for (const users of [1, 10, 100]) {
  result.scenarios.push(capUsageScenario(users));
  result.scenarios.push(runLedgerScenario(users));
  result.scenarios.push(runLedgerScenario(users, true));
  result.scenarios.push(evalInboxScenario(users));
  result.scenarios.push(noMemoryScenario(users));
  result.scenarios.push(messagesScenario(users));
}
result.sizeCurve = fileSizeCurve([1, 5, 10, 30]);

if (REAL_DIR) {
  const real = { dir: REAL_DIR, files: {}, messages: null, memory: null, memoryFacts: 0 };
  for (const name of ['messages.json', 'memory.json', 'usage.json', 'x9feed.json', 'agent-tasks.json']) {
    const p = path.join(REAL_DIR, name);
    if (fs.existsSync(p)) real.files[name] = { bytes: fs.statSync(p).size, ...breakdown(p) };
  }
  const msgFile = path.join(REAL_DIR, 'messages.json');
  if (fs.existsSync(msgFile)) {
    const copy = path.join(tmp, 'real-messages.json');
    fs.copyFileSync(msgFile, copy);
    const store = createMessageStore({ filePath: copy });
    const st = JSON.parse(fs.readFileSync(copy, 'utf8'));
    const row = st.conversations[0] || { actor: 'u0', conversationId: 'main' };
    const write = bench((i) => store.append({ actor: row.actor, conversationId: row.conversationId, id: 'realprobe' + i + sha('r' + i), role: 'user', text: '真实数据追加探针 ' + i, ts: at(T0 + i) }));
    const read = benchRead(() => store.list({ actor: row.actor, conversationId: row.conversationId, limit: 20 }));
    real.messages = { actors: new Set(st.conversations.map((c) => c.actor)).size, conversations: st.conversations.length, items: st.conversations.reduce((n, c) => n + c.items.length, 0), write, read };
  }
  const memFile = path.join(REAL_DIR, 'memory.json');
  if (fs.existsSync(memFile)) {
    const copy = path.join(tmp, 'real-memory.json');
    fs.copyFileSync(memFile, copy);
    const write = bench((i) => {
      const s = JSON.parse(fs.readFileSync(copy, 'utf8'));
      s.facts[0].text = s.facts[0].text + '（真实探针 ' + i + '）';
      persistStateAtomic(copy, s);
    });
    real.memory = { write };
    real.memoryFacts = JSON.parse(fs.readFileSync(memFile, 'utf8')).facts?.length || 0;
  }
  result.real = real;
}

result.prototype = prototypeComparison(4000);
result.durationMs = Date.now() - started;
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result, null, 2), 'utf8');

// ── 人读表 ──
console.log('== F4 存储性能探针 ==  iter=' + ITER + '  node=' + process.version + '  tmp=' + tmpRoot);
console.log('store'.padEnd(28) + 'users'.padStart(6) + 'fileKB'.padStart(9) + 'write中位'.padStart(10) + 'read中位'.padStart(9) + 'parse'.padStart(7) + 'strfy'.padStart(7) + 'write'.padStart(7) + 'fsync'.padStart(7) + 'lock'.padStart(6));
for (const s of result.scenarios) {
  console.log(s.store.padEnd(28) + String(s.users).padStart(6) + (s.fileBytes / 1024).toFixed(0).padStart(9)
    + String(s.write.medianMs).padStart(10) + String(s.read.medianMs).padStart(9) + String(s.breakdown.parseMs).padStart(7)
    + String(s.breakdown.stringifyMs).padStart(7) + String(s.breakdown.writeMs).padStart(7) + String(s.breakdown.fsyncMs).padStart(7) + String(s.breakdown.lockMs).padStart(6));
}
console.log('\n-- 单文件大小曲线（通用整文件写：parse+stringify+write+fsync+rename）--');
for (const c of result.sizeCurve) console.log((c.actualBytes / 1048576).toFixed(1).padStart(6) + 'MB  write ' + String(c.write.medianMs).padStart(8) + 'ms  parse ' + String(c.parseMs).padStart(7) + '  stringify ' + String(c.stringifyMs).padStart(7) + '  writeIO ' + String(c.writeMs).padStart(7) + '  fsync ' + String(c.fsyncMs).padStart(6));
if (result.real) {
  console.log('\n-- 真实数据（只读复制）--');
  for (const [name, v] of Object.entries(result.real.files)) console.log(name.padEnd(18) + (v.bytes / 1024).toFixed(1).padStart(9) + ' KB  parse ' + v.parseMs + '  stringify ' + v.stringifyMs + '  writeIO ' + v.writeMs + '  fsync ' + v.fsyncMs + '  lock ' + v.lockMs);
  if (result.real.messages) console.log('messages 真实追加 write ' + result.real.messages.write.medianMs + 'ms  read(list20) ' + result.real.messages.read.medianMs + 'ms');
  if (result.real.memory) console.log('memory 真实整写 write ' + result.real.memory.write.medianMs + 'ms  facts=' + result.real.memoryFacts);
}
console.log('\n-- 迁移方案对照（' + result.prototype.rows + ' 行已灌好：单次写 / 全量扫描）--');
console.log('NDJSON 追加 ' + result.prototype.ndjson.writeMs + 'ms/条  全量扫描 ' + result.prototype.ndjson.scanMs + 'ms  file ' + (result.prototype.ndjson.fileBytes / 1024).toFixed(0) + 'KB');
console.log('SQLite 写入 ' + result.prototype.sqlite.writeMs + 'ms/条  点查 ' + result.prototype.sqlite.getMs + 'ms  按用户聚合 ' + result.prototype.sqlite.rowsMs + 'ms  file ' + (result.prototype.sqlite.fileBytes / 1024).toFixed(0) + 'KB');
console.log('\n结果 JSON: ' + OUT + '  (' + result.durationMs + 'ms)');
fs.rmSync(tmp, { recursive: true, force: true });
