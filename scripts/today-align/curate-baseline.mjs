#!/usr/bin/env node
// Today-Align 第七轮 · A2 · 基线清理 curate-baseline（2026-12-14）
//
// 作用：对「数据副本」做可解释的自动清理：facts 分型/归档、测试任务/日程/文档/产物/项目归档、
// 派生缓存失效（画像 profile 重算、照见候选清缓存、主动队列去噪、按业务日重建简报 job）。
// 约束：
//   · 默认 dry-run：只读数据、只写 `--out/curate-report.json`；不改 data；
//   · `--apply` 必须自动整目录备份 + 校验（hash/计数/SQLite integrity_check）后才写；
//   · 不直接删：facts→memory.json archive（保留全文+原因+可恢复）；tasks/insight_candidates 移入
//     app.sqlite 的 `curate_archive` 表（保留整行原文）；日程用 deleted_at、文档用 status=archived、
//     项目用 status=archived；所有改动进 undo 日志，`--undo` 可逆；`--restore-backup` 可按备份恢复；
//   · 演示链强制保留：task-mxni1e6k-bjt1 及 work-artifacts 演示链/客户提案引用的 task/plan；
//   · 生产保护：拒绝直接 apply 到已知生产/工作树 data 目录（除非显式 `--allow-production`，仅 lead 备份后使用）；
//   · 同题重复/冲突、长期逾期只报告 needs-review，不自动合并；demo 链引用的被归档 fact 单列告警。
//
// 用法：
//   node scripts/today-align/curate-baseline.mjs --data <copyDir> [--authn <authn.sqlite>] --out <dir> [--apply] [--backup <dir>] [--now <iso|ms>]
//   node scripts/today-align/curate-baseline.mjs --data <copyDir> --out <dir> --undo <undo.json> [--apply]
//   node scripts/today-align/curate-baseline.mjs --data <copyDir> --out <dir> --restore-backup <backupDir> [--apply]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyFactKindDetailed, explainFactEligibility, eligibleUserFacts, isLowQualityFactText,
  FACT_KINDS, FACT_KIND_LABELS,
} from '../../server/tomorrow/memory/factKind.js';
import { buildProfiles } from '../../server/tomorrow/memory/profile.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const VERSION = 'curate-baseline/1.0.0';
const DANGEROUS_TEXT_RE = /我替你办成了|已创建任务|已生成|生成了文件|用户让我生成|GA\d+|验收|虚构事实|测试员|测试口令|开发者|后端.*调整/iu;
const PROTECTED_DEMO_TASK = 'task-mxni1e6k-bjt1';
const PROTECTED_DEMO_CONVERSATION = 'r4-tasklink-20261215';
// R7.1 D4/B2：测试/验收/回归/seed 任务（对齐 A5 taskQuality.TEST_TASK_RE：含 `一分钟后` 等）
const TASK_TEST_RE = /(?:回归测试|回归验证|验收|测试|虚构|GA\s*26|GA\d+|GR\s*2|GR2|ttfa1c|链\s*\d+\s*任务|a5be3a|6d05|14d0|一分钟后|A3 verify|verify link material|做边界并发确认测试|XVAL-[AB]|A-ONLY-MSG|B-ONLY-MSG|分钟后提醒我|把今天的安排做成可视化页|^\?\?\?-)/iu;
const SCHEDULE_TEST_RE = /验收|测试|GA\d+|回归|冒烟|可删除|风险.{0,4}验证|B5验收|通知中心|^上课$/iu;
const CALENDAR_TEST_RE = /验收|测试|可删除|GR2|GA\d+|回归|冒烟|验证/iu;
const DOC_TEST_RE = /GA\d+|验收|冒烟|测试|GR2|bug-hunt|回归|聊天归并|XVAL|验证B/iu;
// R7.1 D3：最终 curated 基线只保留「照护清单」这一件存活 artifact（旧客户提案/旧周报归档；其余旧产物不进基线）。
const ARTIFACT_KEEP_HASHES = ['XG-ws77qrHpjmr'];
const ARTIFACT_KEEP_TITLE = '带豆包去洗澡 · 照护清单';
const ARTIFACT_KEEP_DOC_IDS = ['doc-338d048f-86ce-4461-9a73-6677f4d76b56'];
const OLD_PROPOSAL_HASH = 'HIroE9SQuEMtik';
const OLD_WEEKLY_HASH = 'k3j2WMnP3kireq';
const ARTIFACT_TEST_TITLE_RE = /^今天的安排$/;
const DOC_KEEP_TITLE_RE = /^带豆包去洗澡 · 照护清单$/;
const DEDUPE_GROUP_TITLES = new Map([
  ['睡觉', '睡觉'], ['睡觉提醒', '睡觉'],
  ['开会', '开会'],
  ['取快递', '取快递'], ['去取快递', '取快递'],
  ['交季度报告', '交季度报告'],
  ['交话费', '交话费'],
]);
const FACT_ARCHIVE_REASONS = {
  system_outcome: '助手系统动作/结果，不是关于用户的长期事实（只进活动/产物层）',
  meta_test: 'QA/验收/测试/元问题，不是用户事实（不进懂你层）',
  junk: '低质量碎片/问句/寒暄/提醒模板，非关于用户的稳定事实',
};

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const sha256File = (file) => sha256(fs.readFileSync(file));
const preview = (text, n = 120) => { const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const shanghaiDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));

function parseArgs(argv) {
  const out = { _: [] };
  const bools = new Set(['apply', 'allow-production', 'no-rebuild-brief', 'json', 'help']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    if (bools.has(a.slice(2))) { out[key] = true; continue; }
    const value = argv[++i];
    if (value === undefined) throw new Error('缺少参数值：' + a);
    out[key] = value;
  }
  return out;
}

function usage() {
  return [
    'curate-baseline · Today-Align 基线清理（默认 dry-run，只读 data）',
    '  --data <copyDir>           数据目录副本（含 memory.json / app.sqlite / work-artifacts.json / calendar.json …）',
    '  --authn <authn.sqlite>     可选；仅用于 brief 重建时的 owner 解析（不会修改它；apply 会备份）',
    '  --out <dir>                输出目录（curate-report.json / curate-undo.json）',
    '  --apply                    真正写副本；写前自动整目录备份 + 校验（默认 dry-run）',
    '  --backup <dir>             备份目录（默认 D:\\todaycap-backups\\data-today-align-<ts>）',
    '  --now <iso|ms>             业务日/时钟注入（默认 Date.now()）',
    '  --no-rebuild-brief         apply 时不重建今日 morning brief job',
    '  --undo <undo.json>         按 apply 产出的 undo 日志回滚（需 --apply 才写；否则只打印计划）',
    '  --restore-backup <dir>     按备份目录整目录恢复到 --data（需 --apply；会先校验 manifest）',
    '  --allow-production         允许 apply 到疑似生产/工作树 data（仅 lead 备份后使用；A2 绝不使用）',
  ].join('\n');
}

function fail(message, code = 1) {
  console.error('curate-baseline ERROR: ' + message);
  process.exit(code);
}

function isProtectedDataDir(dataDir) {
  const abs = path.resolve(dataDir).toLowerCase();
  const normalized = abs.replace(/\\/g, '/');
  const known = [
    'c:/users/administrator/desktop/today-h5-prototype/server/data',
    'd:/记忆工作台/server/data',
    'd:/记忆工作台/data',
  ];
  if (known.some((p) => normalized === p || normalized.startsWith(p + '/'))) return true;
  // 任意 git worktree 内的 data（开发/集成主工作树）默认拒绝；副本目录（run7/a2-copy）不在 git 内。
  let cur = path.resolve(dataDir);
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(cur, '.git'))) return true;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return false;
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e && e.code === 'ENOENT') return fallback; throw new Error('读取 JSON 失败 ' + file + '：' + e.message); }
}
function writeJson(file, value, { pretty = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.curate-tmp-' + process.pid;
  fs.writeFileSync(tmp, (pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value)) + '\n');
  fs.renameSync(tmp, file);
}

function tableExists(db, name) {
  try { return !!db.prepare("select name from sqlite_master where type='table' and name=?").get(name); } catch { return false; }
}
function tableColumns(db, name) {
  try { return db.prepare('pragma table_info("' + name + '")').all().map((c) => c.name); } catch { return []; }
}
function insertOrReplaceRow(db, table, row, columns) {
  const cols = columns.filter((c) => Object.prototype.hasOwnProperty.call(row, c));
  const sql = 'INSERT OR REPLACE INTO "' + table + '" (' + cols.map((c) => '"' + c + '"').join(',') + ') VALUES (' + cols.map(() => '?').join(',') + ')';
  db.prepare(sql).run(...cols.map((c) => (row[c] === undefined ? null : row[c])));
}
function checkpoint(dbPath, db) {
  try {
    if (db) { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ } return; }
    if (!fs.existsSync(dbPath)) return;
    const d = new DatabaseSync(dbPath);
    try { d.exec('PRAGMA busy_timeout=3000'); d.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } finally { d.close(); }
  } catch { /* 非 SQLite/读取失败不阻断（会在后面 integrity_check 显式报） */ }
}
function integrityCheck(dbPath) {
  if (!fs.existsSync(dbPath)) return { ok: true, skipped: 'no app.sqlite' };
  try {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try { const r = db.prepare('PRAGMA integrity_check').get(); const value = r && (r.integrity_check || Object.values(r)[0]); return { ok: String(value).toLowerCase() === 'ok', result: value }; } finally { db.close(); }
  } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 300) }; }
}

// ── 记忆 state 本地校验（镜像 memory.js read() 的关键不变量；不写盘、不触发 store 副作用）──────────────────────
function validateMemoryState(state) {
  const errors = [];
  if (!isObj(state) || state.version !== 1 || !Array.isArray(state.facts)) return { ok: false, errors: ['invalid memory state'] };
  const byId = new Map();
  for (const f of state.facts) {
    if (!isObj(f) || typeof f.factId !== 'string' || !f.factId.trim() || typeof f.actor !== 'string' || !f.actor.trim() || typeof f.text !== 'string' || !Number.isSafeInteger(f.version) || f.version < 1 || byId.has(f.factId)) { errors.push('invalid fact ' + (f && f.factId)); continue; }
    byId.set(f.factId, f);
  }
  if (state.histories !== undefined) {
    if (!Array.isArray(state.histories)) errors.push('histories not array');
    else {
      const keys = new Set();
      for (const row of state.histories) {
        const key = JSON.stringify([row && row.actor, row && row.factId]);
        if (!isObj(row) || typeof row.actor !== 'string' || !row.actor.trim() || typeof row.factId !== 'string' || !row.factId.trim() || keys.has(key) || typeof row.complete !== 'boolean' || !Array.isArray(row.versions) || !row.versions.length) { errors.push('invalid history row ' + (row && row.factId)); continue; }
        keys.add(key);
        let lastVersion = 0, lastTime = -Infinity;
        for (const e of row.versions) {
          const at = Date.parse(e && e.changedAt);
          if (!Number.isSafeInteger(e && e.version) || e.version < 1 || (lastVersion && e.version !== lastVersion + 1) || typeof e.text !== 'string' || typeof e.op !== 'string' || !e.op.trim() || typeof e.changedAt !== 'string' || !Number.isFinite(at) || at < lastTime) { errors.push('invalid history version ' + row.factId); break; }
          lastVersion = e.version; lastTime = at;
        }
        const fact = byId.get(row.factId), tail = row.versions[row.versions.length - 1];
        if (!fact || fact.actor !== row.actor || !tail || tail.version !== fact.version || tail.text !== fact.text || tail.title !== fact.title) errors.push('history does not match current fact ' + row.factId);
      }
    }
  }
  if (state.archive !== undefined) {
    if (!Array.isArray(state.archive)) errors.push('archive not array');
    else for (const row of state.archive) {
      if (!isObj(row) || typeof row.factId !== 'string' || !row.factId.trim() || typeof row.actor !== 'string' || !row.actor.trim() || typeof row.text !== 'string' || typeof row.reason !== 'string' || !Number.isFinite(Date.parse(row.archivedAt))) errors.push('invalid archive row ' + (row && row.factId));
    }
  }
  if (state.profiles !== undefined) {
    if (!Array.isArray(state.profiles)) errors.push('profiles not array');
    else for (const p of state.profiles) {
      if (!isObj(p) || typeof p.actor !== 'string' || !p.actor.trim() || typeof p.profileId !== 'string' || !p.profileId.trim() || p.schemaVersion !== 'store-profile/1' || !Number.isSafeInteger(p.version) || p.version < 1 || !Number.isFinite(Date.parse(p.updatedAt)) || !p.generatedFrom || !Array.isArray(p.generatedFrom.sourceIds) || !Array.isArray(p.generatedFrom.fingerprints) || p.generatedFrom.sourceIds.length !== p.generatedFrom.fingerprints.length || typeof p.generatedFrom.fingerprints.some !== 'function' || p.generatedFrom.fingerprints.some((h) => typeof h !== 'string') || (p.expiresAt != null && !Number.isFinite(p.expiresAt))) { errors.push('invalid profile ' + (p && p.profileId)); continue; }
      if (p.kind === 'userFacts') { if (!Array.isArray(p.facts) || !Array.isArray(p.tabooRefs)) errors.push('invalid userFacts profile ' + p.profileId); }
      else if (p.kind === 'memorySummary' || p.kind === 'diary') { if (typeof p.text !== 'string') errors.push('invalid text profile ' + p.profileId); }
      else errors.push('invalid profile kind ' + p.profileId);
    }
  }
  return { ok: errors.length === 0, errors: errors.slice(0, 20) };
}

function factKindCounts(facts) {
  const byKind = Object.fromEntries(FACT_KINDS.map((k) => [k, 0]));
  byKind.other = 0;
  for (const f of Array.isArray(facts) ? facts : []) {
    const k = classifyFactKindDetailed(f && f.text, f || {}).kind;
    if (byKind[k] === undefined) byKind.other += 1; else byKind[k] += 1;
  }
  return byKind;
}
function countBy(rows, keyFn) {
  const out = {};
  for (const r of rows || []) { const k = String(keyFn(r)); out[k] = (out[k] || 0) + 1; }
  return out;
}
function snapshotData({ memory, workArtifacts, calendar, proactiveQueue, briefSchedule, routines, notifications, dbRows }) {
  const facts = Array.isArray(memory && memory.facts) ? memory.facts : [];
  const tasks = dbRows.tasks || [];
  const openTasks = tasks.filter((t) => isOpenTaskRow(t));
  return {
    facts: {
      total: facts.length,
      archive: Array.isArray(memory && memory.archive) ? memory.archive.length : 0,
      byKind: factKindCounts(facts),
      eligibleBroad: eligibleUserFacts(facts, { now: null, certainties: null }).length,
      eligibleProfile: eligibleUserFacts(facts, { now: null }).length,
      systemOrMeta: facts.filter((f) => ['system_outcome', 'meta_test'].includes(classifyFactKindDetailed(f && f.text, f || {}).kind)).length,
    },
    tasks: { total: tasks.length, byStatus: countBy(tasks, (t) => t.status || 'null'), open: openTasks.length, ownerless: tasks.filter((t) => !t.owner_id).length, testLike: tasks.filter((t) => TASK_TEST_RE.test(String(t.name || ''))).length },
    tasksDetail: { demoPresent: tasks.some((t) => t.id === PROTECTED_DEMO_TASK) },
    scheduleEvents: { total: (dbRows.scheduleEvents || []).length, active: (dbRows.scheduleEvents || []).filter((e) => !e.deleted_at).length, testLikeActive: (dbRows.scheduleEvents || []).filter((e) => !e.deleted_at && SCHEDULE_TEST_RE.test(String(e.title || ''))).length },
    calendarEntries: { total: Array.isArray(calendar && calendar.entries) ? calendar.entries.length : 0, testLike: (calendar && calendar.entries || []).filter((e) => CALENDAR_TEST_RE.test(String(e.title || ''))).length },
    artifacts: { total: Array.isArray(workArtifacts && workArtifacts.items) ? workArtifacts.items.length : 0 },
    documents: { total: (dbRows.documents || []).length, byStatus: countBy(dbRows.documents || [], (d) => d.status || 'null'), active: (dbRows.documents || []).filter((d) => d.status === 'active').length, testLikeActive: (dbRows.documents || []).filter((d) => d.status === 'active' && DOC_TEST_RE.test(String(d.title || ''))).length },
    projects: { total: (dbRows.projects || []).length, byStatus: countBy(dbRows.projects || [], (p) => p.status || 'null') },
    insightCandidates: { total: (dbRows.insightCandidates || []).length, byStatus: countBy(dbRows.insightCandidates || [], (c) => c.status || 'null') },
    proactiveQueue: { total: Array.isArray(proactiveQueue && proactiveQueue.items) ? proactiveQueue.items.length : 0, unread: (proactiveQueue && proactiveQueue.items || []).filter((i) => !i.read).length },
    notifications: { total: Array.isArray(notifications && notifications.items) ? notifications.items.length : 0, acceptanceTest: (notifications && notifications.items || []).filter((n) => /验收|测试|例程验收/.test(String((n && n.title || '') + ' ' + (n && n.text || '')))).length },
    routines: { total: Array.isArray(routines && routines.routines) ? routines.routines.length : 0, sourceless: (routines && routines.routines || []).filter((r) => !(r && (r.source || r.sourceRefs || r.sourceConversationId || r.sourceMessageId || r.turnId || r.conversationId || (r.origin && r.origin.type)))).length },
    briefJobs: { total: Array.isArray(briefSchedule && briefSchedule.jobs) ? briefSchedule.jobs.length : 0 },
    profiles: { total: Array.isArray(memory && memory.profiles) ? memory.profiles.length : 0, byKind: countBy(memory && memory.profiles || [], (p) => p.kind || 'null') },
  };
}
function isOpenTaskRow(t) {
  if (!t) return false;
  const st = String(t.status || '').toLowerCase();
  const closed = new Set(['done', 'completed', 'cancelled', 'canceled', 'archived', 'closed']);
  if (closed.has(st) || t.completed_at || t.disposition === 'done' || t.disposition === 'cancelled') return false;
  if (t.task_type && t.task_type !== 'plan' && (st === 'succeeded' || st === 'failed')) return false;
  return true;
}

function artifactKeepForCheck(wa) {
  return (Array.isArray(wa && wa.items) ? wa.items : []).filter((it) => ARTIFACT_KEEP_HASHES.some((h) => String(it && it.hash || '').startsWith(h)) || (it && it.title === ARTIFACT_KEEP_TITLE) || ARTIFACT_KEEP_DOC_IDS.includes(it && it.docId));
}

// ── 备份 ────────────────────────────────────────────────────────────────────────────────────────────────
function createBackup({ dataDir, authn, backupRoot, nowMs, outDir }) {
  const stamp = iso(nowMs).replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
  let backupDir = backupRoot ? path.resolve(backupRoot) : path.join('D:/todaycap-backups', 'data-today-align-' + stamp);
  if (fs.existsSync(backupDir) && fs.readdirSync(backupDir).length) {
    let i = 2;
    while (fs.existsSync(backupDir + '-' + i)) i++;
    backupDir = backupDir + '-' + i;
  }
  if (path.resolve(backupDir) === path.resolve(dataDir) || path.resolve(backupDir).startsWith(path.resolve(dataDir) + path.sep)) {
    throw new Error('--backup 不能位于 --data 目录内（避免备份递归复制自己）：' + backupDir);
  }
  fs.mkdirSync(backupDir, { recursive: true });
  const files = [];
  const walk = (dir, rel = '') => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const relPath = rel ? path.join(rel, ent.name) : ent.name;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { fs.mkdirSync(path.join(backupDir, relPath), { recursive: true }); walk(full, relPath); }
      else if (ent.isFile()) {
        // app.sqlite 在备份前已 WAL checkpoint(TRUNCATE)；-wal/-shm 是 SQLite 运行时瞬态文件，
        // 不纳入备份清单（否则读备份做 integrity_check 会改写 shm，导致二次校验 hash 漂移）。
        if (/^app\.sqlite-(?:wal|shm)$/i.test(ent.name)) continue;
        const dest = path.join(backupDir, relPath);
        fs.copyFileSync(full, dest);
        const srcHash = sha256File(full), dstHash = sha256File(dest);
        if (srcHash !== dstHash) throw new Error('备份校验失败（hash 不一致）：' + relPath);
        files.push({ path: relPath.replace(/\\/g, '/'), bytes: fs.statSync(full).size, sha256: srcHash });
      }
    }
  };
  walk(dataDir);
  let authnBackup = null;
  if (authn) {
    if (!fs.existsSync(authn)) throw new Error('--authn 文件不存在：' + authn);
    const dest = path.join(backupDir, '_authn.sqlite');
    fs.copyFileSync(authn, dest);
    const h = sha256File(authn);
    if (sha256File(dest) !== h) throw new Error('备份校验失败（authn hash 不一致）');
    authnBackup = { source: path.resolve(authn), backupPath: dest, bytes: fs.statSync(authn).size, sha256: h };
  }
  const sqlite = integrityCheck(path.join(backupDir, 'app.sqlite'));
  if (!sqlite.ok) throw new Error('备份的 app.sqlite integrity_check 失败：' + JSON.stringify(sqlite));
  let memoryFacts = null;
  try { const m = JSON.parse(fs.readFileSync(path.join(backupDir, 'memory.json'), 'utf8')); memoryFacts = Array.isArray(m.facts) ? m.facts.length : null; } catch { /* memory.json 可选 */ }
  const manifest = { version: 1, tool: VERSION, createdAt: iso(nowMs), sourceDataDir: path.resolve(dataDir), outDir: path.resolve(outDir), files, authn: authnBackup, sqliteIntegrity: sqlite, memoryFacts, totalBytes: files.reduce((n, f) => n + f.bytes, 0) };
  writeJson(path.join(backupDir, 'curate-backup-manifest.json'), manifest, { pretty: true });
  // 二次校验：manifest 中每个文件在备份里 hash 一致
  for (const f of files) if (sha256File(path.join(backupDir, f.path)) !== f.sha256) throw new Error('备份二次校验失败：' + f.path);
  return { dir: backupDir, manifestPath: path.join(backupDir, 'curate-backup-manifest.json'), fileCount: files.length, totalBytes: manifest.totalBytes, verified: true, sqliteIntegrity: sqlite, authn: authnBackup };
}

function restoreBackup({ backupDir, dataDir, apply }) {
  const manifestPath = path.join(backupDir, 'curate-backup-manifest.json');
  if (!fs.existsSync(manifestPath)) throw new Error('备份目录缺少 curate-backup-manifest.json：' + backupDir);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  for (const f of manifest.files || []) {
    const src = path.join(backupDir, f.path);
    if (!fs.existsSync(src)) throw new Error('备份文件缺失：' + f.path);
    if (sha256File(src) !== f.sha256) throw new Error('备份文件 hash 与 manifest 不一致：' + f.path);
  }
  const plan = { mode: apply ? 'apply' : 'dry-run', backupDir: path.resolve(backupDir), dataDir: path.resolve(dataDir), files: (manifest.files || []).length, totalBytes: manifest.totalBytes || 0 };
  if (!apply) return plan;
  let restored = 0;
  // 覆盖 app.sqlite 前清掉目标目录里旧的 WAL/SHM，避免旧帧回放污染恢复后的库。
  for (const transient of ['app.sqlite-wal', 'app.sqlite-shm']) {
    try { fs.rmSync(path.join(dataDir, transient), { force: true }); } catch { /* ignore */ }
  }
  for (const f of manifest.files || []) {
    const dest = path.join(dataDir, f.path);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(backupDir, f.path), dest);
    if (sha256File(dest) !== f.sha256) throw new Error('恢复后 hash 不一致：' + f.path);
    restored += 1;
  }
  const sqlite = integrityCheck(path.join(dataDir, 'app.sqlite'));
  return { ...plan, restored, sqliteIntegrity: sqlite };
}

// ── undo（按 apply 前快照回滚；JSON 文件整份快照、SQLite 行级快照）────────────────────────────────────────
function buildUndo({ nowMs, dataDir, beforeFiles, dbBefore, archivedTaskIds, archivedCandidateIds }) {
  return {
    version: 1, tool: VERSION, createdAt: iso(nowMs), dataDir: path.resolve(dataDir),
    note: 'apply 前快照。--undo 会把这些内容写回（JSON 整份还原；SQLite 把归档行插回/把软归档恢复原值）。',
    jsonFiles: Object.fromEntries(Object.entries(beforeFiles).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, { before: v }])),
    sqlite: dbBefore ? {
      tasks: dbBefore.tasks || [], scheduleEvents: dbBefore.scheduleEvents || [], documents: dbBefore.documents || [], projects: dbBefore.projects || [], insightCandidates: dbBefore.insightCandidates || [],
      archivedTaskIds: archivedTaskIds || [], archivedCandidateIds: archivedCandidateIds || [],
    } : null,
  };
}

function applyUndo({ undoPath, dataDir, apply }) {
  const undo = JSON.parse(fs.readFileSync(undoPath, 'utf8'));
  const plan = { mode: apply ? 'apply' : 'dry-run', undoPath: path.resolve(undoPath), dataDir: path.resolve(dataDir), jsonFiles: Object.keys(undo.jsonFiles || {}), sqlite: !!undo.sqlite };
  if (!apply) return plan;
  for (const [rel, entry] of Object.entries(undo.jsonFiles || {})) {
    const file = path.join(dataDir, rel);
    // JSON 整份还原（before 为 undefined 的键不写）
    writeJson(file, entry.before);
  }
  if (undo.sqlite && fs.existsSync(path.join(dataDir, 'app.sqlite'))) {
    const db = new DatabaseSync(path.join(dataDir, 'app.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout=3000');
      db.exec('BEGIN IMMEDIATE');
      if (tableExists(db, 'curate_archive')) {
        for (const id of undo.sqlite.archivedTaskIds || []) db.prepare("DELETE FROM curate_archive WHERE domain='task' AND id=?").run(id);
        for (const id of undo.sqlite.archivedCandidateIds || []) db.prepare("DELETE FROM curate_archive WHERE domain='insight_candidate' AND id=?").run(id);
      }
      for (const table of ['tasks', 'tomorrow_schedule_events', 'tomorrow_documents', 'tomorrow_projects', 'insight_candidates']) {
        if (!tableExists(db, table)) continue;
        const cols = tableColumns(db, table);
        const rows = table === 'tasks' ? (undo.sqlite.tasks || []) : table === 'tomorrow_schedule_events' ? (undo.sqlite.scheduleEvents || []) : table === 'tomorrow_documents' ? (undo.sqlite.documents || []) : table === 'tomorrow_projects' ? (undo.sqlite.projects || []) : (undo.sqlite.insightCandidates || []);
        for (const row of rows) insertOrReplaceRow(db, table, row, cols);
      }
      db.exec('COMMIT');
    } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; } finally { db.close(); }
    checkpoint(path.join(dataDir, 'app.sqlite'));
  }
  return plan;
}

// ── 计划计算 ────────────────────────────────────────────────────────────────────────────────────────────
function buildPlan({ dataDir, memory, workArtifacts, calendar, proactiveQueue, briefSchedule, routines, notifications, dbRows, nowMs }) {
  const memoryFacts = Array.isArray(memory && memory.facts) ? memory.facts : [];
  const review = { facts: [], tasks: [], artifacts: [], docs: [], events: [], other: [] };

  // 1) 产物先分（R7.1 D3）：最终 curated 基线只保留「照护清单」；旧客户提案/旧周报/其余旧产物/测试 visual 归档（undo 快照可恢复）。
  const artifactItems = Array.isArray(workArtifacts && workArtifacts.items) ? workArtifacts.items : [];
  const artifactKeep = [], artifactArchive = [];
  const protectedTaskIds = new Set();
  const artifactFactRefs = new Set();
  const isKeptArtifact = (it) => !!it && (ARTIFACT_KEEP_HASHES.some((h) => String(it.hash || '').startsWith(h)) || it.title === ARTIFACT_KEEP_TITLE || ARTIFACT_KEEP_DOC_IDS.includes(it.docId));
  for (const it of artifactItems) {
    if (isKeptArtifact(it)) { artifactKeep.push(it); continue; }
    const title = String(it && it.title || '');
    const hash = String(it && it.hash || '');
    let rule, reason;
    if (hash.startsWith(OLD_PROPOSAL_HASH) || (title === '客户提案' && it.template === 'proposal')) { rule = 'old_client_proposal_d3'; reason = 'D3 旧客户提案归档（从默认材料列表移除；备份/undo 可恢复）'; }
    else if (hash.startsWith(OLD_WEEKLY_HASH) || (title === '带豆包去洗澡 · 周报' && it.template === 'weekly')) { rule = 'old_weekly_d3'; reason = 'D3 旧周报归档（从默认材料列表移除；备份/undo 可恢复）'; }
    else if (ARTIFACT_TEST_TITLE_RE.test(title) && it.kind === 'visual') { rule = 'lead_test_visual'; reason = 'lead 测试 visual（今天的安排）→ 不进基线；可恢复'; }
    else if (!it.taskId && !(Array.isArray(it.sources) && it.sources.length) && !(Array.isArray(it.sections) && it.sections.some((s) => Array.isArray(s && s.sourceRefs) && s.sourceRefs.some((r) => !String(r).startsWith('metric:'))))) { rule = it.kind === 'visual' ? 'orphan_visual_no_task_no_verifiable_source' : 'orphan_document_no_task_no_sources'; reason = '孤儿产物（无任务、无可核实来源）→ 不进基线；可恢复'; }
    else { rule = 'legacy_artifact_not_in_baseline'; reason = '旧产物/旧模板变体不进最终 curated 基线（仅照护清单存活；新版本可由新管线重新生成）；可恢复'; }
    artifactArchive.push({ item: it, rule, reason });
  }
  for (const it of artifactKeep) {
    const addRef = (r) => {
      if (typeof r !== 'string') return;
      if (/^(?:task|plan)-[A-Za-z0-9_-]+$/.test(r)) protectedTaskIds.add(r);
      else if (/^fact-[A-Za-z0-9_-]+$/.test(r)) artifactFactRefs.add(r);
    };
    if (it && it.taskId) addRef(it.taskId);
    for (const s of (Array.isArray(it && it.sources) ? it.sources : [])) addRef(s && (s.id || s.factId || s.memoryId));
    for (const sec of (Array.isArray(it && it.sections) ? it.sections : [])) for (const r of (Array.isArray(sec && sec.sourceRefs) ? sec.sourceRefs : [])) addRef(r);
  }
  protectedTaskIds.add(PROTECTED_DEMO_TASK);

  // 2) facts 分型：ineligible → archive；eligible 低质量碎片 → archive(junk)；
  //    **R7.1 D3：被存活 artifact 引用的 fact 强制保留（不 archive，修 dangling）**——仍如实标 factKind（如 meta_test），
  //    读口 eligibleUserFacts 过滤它不进懂你层；其余 keep 并落 factKind。
  const factsKeep = [], factsArchive = [], factKindTouched = [], artifactRefKept = [];
  for (const f of memoryFacts) {
    if (!isObj(f)) continue;
    const text = String(f.text || '');
    const detail = classifyFactKindDetailed(text, f);
    const low = isLowQualityFactText(text, f);
    let kind = detail.kind, reasonCode = detail.rule, archiveReason = null;
    if (!detail.eligible) { archiveReason = FACT_ARCHIVE_REASONS[kind] || ('factKind=' + kind); reasonCode = detail.rule; }
    else if (low) { kind = detail.kind; reasonCode = 'junk:' + low; archiveReason = FACT_ARCHIVE_REASONS.junk; }
    const referencedByLiveArtifact = artifactFactRefs.has(f.factId);
    if (archiveReason && referencedByLiveArtifact) {
      // 强制保留 + 落真实 kind（meta_test 等）；不 archive → artifact 的 sources/sectionRefs 不 dangling。
      factsKeep.push(f);
      if (f.factKind !== kind || f.factKindReason === undefined) factKindTouched.push({ factId: f.factId, actor: f.actor, before: { factKind: f.factKind, factKindReason: f.factKindReason }, after: { factKind: kind, factKindReason: reasonCode } });
      artifactRefKept.push({ factId: f.factId, actor: f.actor, kind, rule: reasonCode, textPreview: preview(text) });
      review.facts.push({ factId: f.factId, actor: f.actor, reason: 'artifact_referenced_force_keep', kind, note: '存活 artifact 引用的 fact：R7.1 D3 保留（避免 dangling）；factKind 如实标注，eligibleUserFacts 读口过滤不进懂你层；A1 facts 检查需豁免此条（demo 链来源）。' });
      continue;
    }
    if (archiveReason) {
      const row = { ...f, factKind: kind, factKindReason: reasonCode, archivedAt: iso(nowMs), archivedBy: 'curate-baseline', reason: archiveReason, archiveReason, archiveReasonCode: reasonCode, originalFactKind: f.factKind === undefined ? null : f.factKind };
      factsArchive.push({ row, original: f, factId: f.factId, actor: f.actor, kind, rule: reasonCode, reason: archiveReason, textPreview: preview(text), artifactReferenced: false });
      if (reasonCode === 'qa_canary_password') review.facts.push({ factId: f.factId, actor: f.actor, reason: 'qa_canary_d2_archived', kind, note: 'D2 QA 金丝雀「关键密码：橙色瀑布 40」→ meta_test 归档，不进画像/照见/关系。' });
      if (reasonCode === 'qa_probe_artifact_pref') review.facts.push({ factId: f.factId, actor: f.actor, reason: 'manual_exempt_candidate', note: '「演示文稿…11页」语义上像输出偏好但 audit 黑名单明列；已按 meta_test 归档，可人工豁免恢复。' });
      continue;
    }
    factsKeep.push(f);
    const wantKind = kind, wantReason = reasonCode;
    if (f.factKind !== wantKind || (f.factKindReason === undefined)) {
      factKindTouched.push({ factId: f.factId, actor: f.actor, before: { factKind: f.factKind, factKindReason: f.factKindReason }, after: { factKind: wantKind, factKindReason: wantReason } });
    }
    const segments = text.split(/[；;]/).map((s) => s.trim()).filter(Boolean);
    if (segments.length >= 3 && (text.length >= 80)) review.facts.push({ factId: f.factId, actor: f.actor, reason: 'merged_multi_fact', note: '一条候选合并了多句/多主题（疑似候选管线整段拼接），建议人工拆分/复核；本次保留不归档。', textPreview: preview(text, 160) });
  }
  const existingArchiveIds = new Set((Array.isArray(memory && memory.archive) ? memory.archive : []).map((r) => r && r.factId));
  const toArchive = factsArchive.filter((a) => !existingArchiveIds.has(a.factId));

  // 3) tasks（R7.1 D4）：先归档 test/验收/seed、owner=NULL、无来源旧 queued；再按 owner 处理同题重复（保留 1 主任务）。
  const tasks = Array.isArray(dbRows.tasks) ? dbRows.tasks : [];
  const taskKeep = [], taskArchive = [];
  const pushArchivedTask = (t, rule, reason, extra = {}) => taskArchive.push({ row: t, id: t.id, ownerId: t.owner_id || null, name: t.name, status: t.status || null, disposition: t.disposition || null, dueAt: num(t.due_at) > 0 ? num(t.due_at) : null, createdAt: t.created_at || null, rule, reason, textPreview: preview(t.name), ...extra });
  const isProtectedTask = (t) => protectedTaskIds.has(String(t.id || '')) || (t.conversation_id && t.conversation_id === PROTECTED_DEMO_CONVERSATION);
  for (const t of tasks) {
    const name = String(t.name || ''), id = String(t.id || '');
    if (isProtectedTask(t)) { taskKeep.push({ row: t, protected: true }); continue; }
    if (TASK_TEST_RE.test(name) || TASK_TEST_RE.test(id)) { pushArchivedTask(t, 'test_seed_task', 'R7.1 D4/B2 测试/验收/回归/seed 任务归档（含 testOpen=2；移入 curate_archive，可恢复）'); continue; }
    if (!t.owner_id) { pushArchivedTask(t, 'ownerless_legacy_task', 'R7.1 D1 owner=NULL 旧后台任务归档（无主对象不进内测基线；可恢复）'); continue; }
    taskKeep.push({ row: t, protected: false });
  }
  // D4：按 owner 分组处理已知同题重复（不静默猜；保留规则可解释并记录 basis）。`上课` 是连续多日系列课，不按重复处理。
  const dedupe = [];
  const groupMap = new Map();
  for (const k of taskKeep) {
    if (k.protected) continue;
    const t = k.row, n = String(t.name || '').trim();
    const g = DEDUPE_GROUP_TITLES.get(n);
    if (!g) continue;
    const key = String(t.owner_id || '') + '|' + g;
    if (!groupMap.has(key)) groupMap.set(key, { group: g, ownerId: t.owner_id || null, rows: [] });
    groupMap.get(key).rows.push(t);
  }
  for (const { group, ownerId, rows } of groupMap.values()) {
    if (rows.length < 2) continue;
    const score = (t) => [isOpenTaskRow(t) ? 1 : 0, num(t.due_at) > 0 ? 1 : 0, Date.parse(t.created_at || '') || 0];
    const better = (a, b) => { const x = score(a), y = score(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]; return String(a.id) < String(b.id); };
    const sorted = [...rows].sort((a, b) => (better(a, b) ? -1 : 1));
    const main = sorted[0], rest = sorted.slice(1);
    const conflict = rows.filter((r) => num(r.due_at) > 0).length > 1 && new Set(rows.map((r) => String(r.due_at))).size > 1;
    const basis = '保留主任务：仍待办优先 → 有明确截止优先 → 最新原话/事件(createdAt 最新)；其余按 D4 重复归档（整行保留，可 undo/恢复）';
    for (const r of rest) pushArchivedTask(r, 'duplicate_group_d4', 'D4 同题重复/冲突：' + group + ' 保留主任务 ' + main.id + '，此条归档（basis: ' + basis + '）', { duplicateGroup: group, keptTaskId: main.id, conflict });
    dedupe.push({ group, ownerId, kept: { id: main.id, name: main.name, status: main.status || null, disposition: main.disposition || null, dueAt: num(main.due_at) > 0 ? num(main.due_at) : null, duePrecision: main.due_precision || null, createdAt: main.created_at || null }, archived: rest.map((r) => ({ id: r.id, name: r.name, status: r.status || null, disposition: r.disposition || null, dueAt: num(r.due_at) > 0 ? num(r.due_at) : null, createdAt: r.created_at || null })), conflict, basis });
  }
  // 归档后剩余仍 open 但完全没有来源的旧任务（result 无 sourceText/sourceQuote/evidence、无 conversation、无 project）→ 归档（P0：不猜不留 sourceOrphan）。
  const sourcelessOpen = [];
  {
    const archivedNow = new Set(taskArchive.map((a) => a.id));
    for (const k of [...taskKeep]) {
      const t = k.row;
      if (k.protected || archivedNow.has(t.id) || !isOpenTaskRow(t)) continue;
      let src = false;
      if (t.result_json) { try { const r = JSON.parse(t.result_json); src = !!(r && (r.sourceText || r.sourceQuote || r.evidence || r.sourceBasis || (Array.isArray(r.items) && r.items.some((i) => i && (i.sourceQuote || i.when))))); } catch { src = /sourceText|sourceQuote|evidence/.test(String(t.result_json)); } }
      if (!src && !t.conversation_id && !t.project_id) {
        pushArchivedTask(t, 'sourceless_open_legacy', 'R7.1 D1 仍 open 但无任何来源（result 无 sourceText/来源引文、无 conversation/project）的旧任务 → 归档（不猜、不伪造来源；可恢复）');
        sourcelessOpen.push({ id: t.id, ownerId: t.owner_id || null, name: t.name, status: t.status || null, disposition: t.disposition || null });
        archivedNow.add(t.id);
      }
    }
  }
  const taskKeepFinal = taskKeep.filter((k) => !taskArchive.some((a) => a.id === k.row.id));
  // 剩余同题重复组只报告（不应再有 D4 组；避免漏网）
  const byOwnerName = new Map();
  for (const k of taskKeepFinal) { const key = String(k.row.owner_id || '') + '|' + String(k.row.name || '').trim(); if (!byOwnerName.has(key)) byOwnerName.set(key, []); byOwnerName.get(key).push(k.row); }
  for (const [, rows] of byOwnerName) {
    if (rows.length < 2) continue;
    review.tasks.push({ type: 'duplicate_group_remaining', name: rows[0].name, taskIds: rows.map((r) => r.id), note: 'D4 规则未覆盖的同题组（不自动合并）；交 lead/用户决策。' });
  }
  // 长期逾期（只报告）：open 且（due 逾期 >7 天 或 无 due 且创建 >14 天）
  const DAY = 86400000;
  const overdue = [];
  for (const k of taskKeepFinal) {
    const t = k.row;
    if (!isOpenTaskRow(t)) continue;
    const dueRaw = num(t.due_at); const due = dueRaw != null && dueRaw > 0 ? dueRaw : null;
    const created = Date.parse(t.created_at || '');
    const dueOverdueDays = due != null ? Math.floor((nowMs - due) / DAY) : null;
    const ageDays = Number.isFinite(created) ? Math.floor((nowMs - created) / DAY) : null;
    const longByDue = dueOverdueDays != null && dueOverdueDays > 7;
    const longNoDue = due == null && ageDays != null && ageDays > 14;
    if (longByDue || longNoDue) overdue.push({ taskId: t.id, ownerId: t.owner_id || null, name: t.name, status: t.status || null, dueAt: due, dueOverdueDays, ageDays, reason: longByDue ? 'long_overdue' : 'open_without_due_over_14d' });
  }
  for (const o of overdue) review.tasks.push({ ...o, note: '长期逾期/长期挂起（未自动归档；若已无来源会在 sourceless_open_legacy 中归档）。' });

  // 4) calendar / schedule events（R7.1：验收/测试/风险验证 + 旧无来源`上课`×4 → soft delete；保留真实 `交方案`）
  const scheduleEventsArchive = [];
  for (const e of (dbRows.scheduleEvents || [])) {
    if (e.deleted_at) continue;
    // R7.1 D1：tomorrow_schedule_events 旧表无来源列（owner+title+time）→ 所有 active 行按「无来源旧日程」归档（soft delete）；
    // 其中测试/验收/系列课单独标 rule；真实当天来源由 calendar.json 的 derivedFrom 条目（跟王总开会）承载。
    const isTest = SCHEDULE_TEST_RE.test(String(e.title || ''));
    const isCourse = String(e.title || '') === '上课';
    scheduleEventsArchive.push({ row: e, id: e.id, ownerId: e.owner_id || null, title: e.title, rule: isTest ? (isCourse ? 'legacy_sourceless_course_event' : 'test_calendar') : 'sourceless_schedule_event_legacy', reason: isTest ? (isCourse ? '旧无来源系列课日程（P0/D1：无来源字段、非当前基线）→ soft delete deleted_at；可恢复' : '验收/测试/风险验证日程（归档：soft delete deleted_at；可恢复）') : '旧日程无来源字段（tomorrow_schedule_events 无 derivedFrom/source 列；D1：保留对象须有可核验来源 → 归档 soft delete；真实日历来源由 calendar.json derivedFrom 承载；可恢复）' });
  }
  for (const e of (dbRows.scheduleEvents || [])) {
    if (e.deleted_at && SCHEDULE_TEST_RE.test(String(e.title || ''))) review.events.push({ eventId: e.id, title: e.title, reason: 'already_soft_deleted_test_event', note: '已是 deleted_at（此前被删），不重复处理。' });
  }
  const calendarEntriesArchive = [];
  for (const e of (Array.isArray(calendar && calendar.entries) ? calendar.entries : [])) {
    if (CALENDAR_TEST_RE.test(String(e && e.title || ''))) calendarEntriesArchive.push({ entry: e, id: e && e.id, actor: e && e.actor, title: e && e.title, rule: 'test_calendar_legacy', reason: '验收/测试/GR2 旧日程（calendar.json 归档；可恢复）' });
  }

  // 5) documents（R7.1 D1/D3）：active 仅保留存活 artifact 的 doc（照护清单 doc-338d…）；其余旧文档无登记/无来源 → archived；旧 deleted 保持。
  const docsArchive = [];
  const keepDocIds = new Set(artifactKeep.map((it) => it && it.docId).filter(Boolean));
  for (const d of (dbRows.documents || [])) {
    if (d.status === 'active') {
      const keep = keepDocIds.has(d.doc_id) || DOC_KEEP_TITLE_RE.test(String(d.title || ''));
      if (keep) continue;
      const isTest = DOC_TEST_RE.test(String(d.title || ''));
      docsArchive.push({ row: d, docId: d.doc_id, ownerId: d.owner_id || null, title: d.title, rule: isTest ? 'test_document' : 'legacy_document_not_in_baseline', reason: isTest ? '测试/验收/冒烟/GR2 文档（归档：status=archived，可恢复）' : '旧文档无存活 artifact/docId 登记（D1：无登记且不保留 → archived；可恢复）' });
    } else if (d.status === 'deleted' && DOC_TEST_RE.test(String(d.title || ''))) review.docs.push({ docId: d.doc_id, title: d.title, reason: 'already_deleted_test_doc', note: '此前已 deleted 的测试文档，保持。' });
  }

  // 6) projects：空壳/测试项目 → archived
  const projectsArchive = [];
  for (const p of (dbRows.projects || [])) {
    if (p.status !== 'active') continue;
    const liveCount = tasks.filter((t) => t.project_id === p.id && !TASK_TEST_RE.test(String(t.name || ''))).length;
    if (liveCount === 0 || /验收|测试|demo|空壳/iu.test(String(p.name || ''))) projectsArchive.push({ row: p, id: p.id, ownerId: p.owner_id || null, name: p.name, taskCount: liveCount, rule: liveCount === 0 ? 'empty_shell_project' : 'test_project', reason: liveCount === 0 ? '空壳项目（无真实任务）→ status=archived（保留项目对象，不造假归属）' : '验收/测试项目 → status=archived' });
  }

  // 7) insight_candidates：派生照见候选清缓存（pending+graduate 归档；deny 保留用户决定）
  const insightArchive = [];
  for (const c of (dbRows.insightCandidates || [])) {
    if (c.status === 'pending' || c.status === 'graduate') insightArchive.push({ row: c, id: c.candidate_id, ownerId: c.actor || null, kind: c.kind, status: c.status, textPreview: preview(c.text, 100), rule: 'derived_insight_cache', reason: '派生照见候选（由旧事件流生成，含测试/元问题污染）→ 清缓存，待 A5 过滤后重建；可恢复' });
  }

  // 8) proactive-queue：剔除由被归档 fact 生成 / 文本命中 system/meta 的 nudge
  const archivedIds = new Set(toArchive.map((a) => a.factId));
  const pqItems = Array.isArray(proactiveQueue && proactiveQueue.items) ? proactiveQueue.items : [];
  const pqKeep = [], pqRemoved = [];
  for (const it of pqItems) {
    const key = String(it && it.key || ''), text = String(it && it.text || '');
    const factId = (/(fact-[A-Za-z0-9-]+)/.exec(key) || [])[1] || null;
    const d = classifyFactKindDetailed(text, {});
    const low = isLowQualityFactText(text, {});
    const hitsExcluded = !d.eligible || archivedIds.has(factId) || DANGEROUS_TEXT_RE.test(text);
    if (hitsExcluded || (low && /GA\d+|验收|测试|我替你办成了|开发者/.test(text))) pqRemoved.push({ item: it, reason: 'derived_from_archived_or_excluded_fact', factId, textPreview: preview(text, 140) });
    else pqKeep.push(it);
  }

  // 8b) R7.1 B2：通知中心验收测试通知归档；R7.1 D1：无来源旧 routue 归档（JSON 数组移除；undo 快照可恢复）
  const notifItems = Array.isArray(notifications && notifications.items) ? notifications.items : [];
  const notifKeep = [], notifArchive = [];
  for (const n of notifItems) {
    const blob = [n && n.title, n && n.text, n && n.refId, n && n.kind].map((x) => String(x || '')).join(' | ');
    if (/验收|测试|验收提醒|例程验收|test/i.test(blob)) notifArchive.push({ item: n, id: n && n.id, owner: n && n.owner || null, kind: n && n.kind || null, refId: n && n.refId || null, title: n && n.title || '', rule: 'acceptance_test_notification', reason: 'B2 验收/测试通知（验收提醒-通知中心 / 验收例程-到点提醒）→ 归档（从 items 移除；undo 快照可恢复）' });
    else notifKeep.push(n);
  }
  const routineList = Array.isArray(routines && routines.routines) ? routines.routines : [];
  const routineKeep = [], routineArchive = [];
  for (const r of routineList) {
    const hasSource = !!(r && (r.source || r.sourceRefs || r.sourceConversationId || r.sourceMessageId || r.turnId || r.conversationId || (r.origin && r.origin.type)));
    if (!hasSource) routineArchive.push({ item: r, id: r && r.id, ownerId: r && r.ownerId || null, title: r && r.title || '', rule: 'sourceless_routine_legacy', reason: 'R7.1 D1 旧例程无来源字段（写侧未补前不进基线）→ 从 routines 移除（undo 快照可恢复）' });
    else routineKeep.push(r);
  }

  // 9) 计算清理后 memory state（含 profile 重算）用于前后计数与 apply
  const archivedIdSet = new Set(toArchive.map((a) => a.factId));
  const newFacts = memoryFacts.filter((f) => !archivedIdSet.has(f.factId)).map((f) => {
    const touched = factKindTouched.find((t) => t.factId === f.factId);
    return touched ? { ...f, factKind: touched.after.factKind, factKindReason: touched.after.factKindReason } : f;
  });
  const newHistories = (Array.isArray(memory && memory.histories) ? memory.histories : []).filter((h) => !archivedIdSet.has(h && h.factId));
  const newArchive = [...(Array.isArray(memory && memory.archive) ? memory.archive : []), ...toArchive.map((a) => a.row)];
  const staleProfiles = [];
  const keptProfiles = [];
  for (const p of (Array.isArray(memory && memory.profiles) ? memory.profiles : [])) {
    const ids = (p && p.generatedFrom && Array.isArray(p.generatedFrom.sourceIds)) ? p.generatedFrom.sourceIds : [];
    const stale = ['memorySummary', 'userFacts'].includes(p && p.kind) && ids.some((id) => archivedIdSet.has(id));
    if (stale) staleProfiles.push(p); else keptProfiles.push(p);
  }
  const stateForProfiles = { ...memory, version: 1, facts: newFacts, histories: newHistories, archive: newArchive, profiles: keptProfiles.map((p) => ({ ...p })) };
  const regeneratedProfiles = [];
  const actors = [...new Set(newFacts.map((f) => f.actor).filter(Boolean))].sort();
  for (const actor of actors) {
    try {
      const built = buildProfiles({ actor, state: stateForProfiles, nowMs });
      const uf = built.userFacts;
      if (!Array.isArray(uf.facts) || (!uf.facts.length && !uf.goals.length && !uf.tabooRefs.length)) continue;
      const old = keptProfiles.find((p) => p && p.actor === actor && p.profileId === uf.profileId);
      const next = { ...uf, version: old && Number.isSafeInteger(old.version) ? old.version + 1 : 1, updatedAt: iso(nowMs), generatedAt: iso(nowMs) };
      regeneratedProfiles.push({ actor, profileId: next.profileId, version: next.version, facts: next.facts.length, goals: next.goals.length, tabooRefs: next.tabooRefs.length, replacedExisting: !!old });
      const idx = stateForProfiles.profiles.findIndex((p) => p && p.actor === actor && p.profileId === next.profileId);
      if (idx >= 0) stateForProfiles.profiles[idx] = next; else stateForProfiles.profiles.push(next);
    } catch (e) { review.other.push({ type: 'profile_rebuild_error', actor, message: String(e && e.message || e).slice(0, 200) }); }
  }
  const newProfiles = stateForProfiles.profiles;
  const newMemory = { ...memory, version: 1, facts: newFacts, histories: newHistories, archive: newArchive, profiles: newProfiles };

  // 10) brief：业务日（Asia/Shanghai）今日 job 清掉后重建 morning
  const todayKey = shanghaiDay(nowMs);
  const bs = briefSchedule && typeof briefSchedule === 'object' ? briefSchedule : { version: 1, lastRunDay: {}, jobs: [] };
  const removedBriefJobs = (bs.jobs || []).filter((j) => j && (j.dayKey === todayKey || j.day === todayKey));
  const removedBriefLastRun = Object.entries(bs.lastRunDay || {}).filter(([, day]) => day === todayKey).map(([key, value]) => ({ key, value }));
  const briefBase = {
    version: bs.version || 1,
    lastRunDay: Object.fromEntries(Object.entries(bs.lastRunDay || {}).filter(([, day]) => day !== todayKey)),
    jobs: (bs.jobs || []).filter((j) => !(j && (j.dayKey === todayKey || j.day === todayKey))),
  };
  const archivedTaskIds = new Set(taskArchive.map((a) => a.id));
  const briefActors = [...new Set([
    ...newFacts.map((f) => f.actor).filter(Boolean),
    ...tasks.filter((t) => !archivedTaskIds.has(t.id)).map((t) => t.owner_id).filter(Boolean),
  ])].sort();

  // 11) 归档后侧统计（dry-run 也给出预计 after）
  const remainingTaskRows = tasks.filter((t) => !archivedTaskIds.has(t.id));
  const remainingCandidates = (dbRows.insightCandidates || []).filter((c) => !insightArchive.some((a) => a.id === c.candidate_id));
  const remainingDocs = (dbRows.documents || []).map((d) => docsArchive.some((a) => a.docId === d.doc_id) ? { ...d, status: 'archived' } : d);
  const remainingProjectsRows = (dbRows.projects || []).map((p) => projectsArchive.some((a) => a.id === p.id) ? { ...p, status: 'archived' } : p);
  const remainingEvents = (dbRows.scheduleEvents || []).map((e) => scheduleEventsArchive.some((a) => a.id === e.id) ? { ...e, deleted_at: iso(nowMs) } : e);
  const newNotifications = { ...(notifications || { version: 1, items: [] }), items: notifKeep };
  const newRoutines = { ...(routines || { version: 1, routines: [] }), routines: routineKeep };

  return {
    nowMs, todayKey, review, protectedTaskIds: [...protectedTaskIds].sort(), demoFactRefs: [...artifactFactRefs].sort(),
    facts: { keep: factsKeep, archive: toArchive, keptCount: newFacts.length, archivedCount: toArchive.length, factKindTouched, staleProfiles, regeneratedProfiles, artifactRefKept },
    tasks: { keep: taskKeepFinal, archive: taskArchive, overdue, dedupe, sourcelessOpen },
    events: { scheduleArchive: scheduleEventsArchive, calendarArchive: calendarEntriesArchive },
    artifacts: { keep: artifactKeep, archive: artifactArchive },
    docs: { archive: docsArchive },
    projects: { archive: projectsArchive },
    insight: { archive: insightArchive },
    proactive: { keep: pqKeep, removed: pqRemoved },
    notifications: { keep: notifKeep, archive: notifArchive },
    routines: { keep: routineKeep, archive: routineArchive },
    brief: { todayKey, actors: briefActors, removedJobs: removedBriefJobs, removedLastRun: removedBriefLastRun },
    newMemory, newWorkArtifacts: { ...workArtifacts, items: artifactKeep }, newCalendar: { ...calendar, entries: (calendar && calendar.entries || []).filter((e) => !calendarEntriesArchive.some((a) => a.entry === e)) }, newProactiveQueue: { ...proactiveQueue, items: pqKeep }, newNotifications, newRoutines, briefBase,
    projectedAfter: {
      facts: { total: newFacts.length, archive: newArchive.length, byKind: factKindCounts(newFacts), eligibleBroad: eligibleUserFacts(newFacts, { now: nowMs, certainties: null }).length, eligibleProfile: eligibleUserFacts(newFacts, { now: nowMs }).length, systemOrMeta: newFacts.filter((f) => ['system_outcome', 'meta_test'].includes(classifyFactKindDetailed(f && f.text, f || {}).kind)).length },
      tasks: { total: remainingTaskRows.length, byStatus: countBy(remainingTaskRows, (t) => t.status || 'null'), open: remainingTaskRows.filter(isOpenTaskRow).length, testLike: remainingTaskRows.filter((t) => TASK_TEST_RE.test(String(t.name || ''))).length, ownerless: remainingTaskRows.filter((t) => !t.owner_id).length },
      scheduleEvents: { total: remainingEvents.length, active: remainingEvents.filter((e) => !e.deleted_at).length, testLikeActive: remainingEvents.filter((e) => !e.deleted_at && SCHEDULE_TEST_RE.test(String(e.title || ''))).length },
      calendarEntries: { total: ((calendar && calendar.entries) || []).length - calendarEntriesArchive.length, testLike: ((calendar && calendar.entries) || []).filter((e) => !calendarEntriesArchive.some((a) => a.entry === e) && CALENDAR_TEST_RE.test(String(e.title || ''))).length },
      artifacts: { total: artifactKeep.length },
      documents: { total: remainingDocs.length, byStatus: countBy(remainingDocs, (d) => d.status || 'null'), active: remainingDocs.filter((d) => d.status === 'active').length, testLikeActive: remainingDocs.filter((d) => d.status === 'active' && DOC_TEST_RE.test(String(d.title || ''))).length },
      projects: { total: remainingProjectsRows.length, byStatus: countBy(remainingProjectsRows, (p) => p.status || 'null') },
      insightCandidates: { total: remainingCandidates.length, byStatus: countBy(remainingCandidates, (c) => c.status || 'null') },
      proactiveQueue: { total: pqKeep.length, unread: pqKeep.filter((i) => !i.read).length },
      notifications: { total: notifKeep.length, archived: notifArchive.length },
      routines: { total: routineKeep.length, archived: routineArchive.length },
      profiles: { total: newProfiles.length, byKind: countBy(newProfiles, (p) => p.kind || 'null') },
    },
  };
}

function compactPlanForReport(plan) {
  const r = plan.review || { facts: [], tasks: [], artifacts: [], docs: [], events: [], other: [] };
  // 保留清单：facts 只给 id/kind/rule/actor/preview（keep 全量 textual 会过大），归档给完整可审信息
  return {
    facts: {
      keep: plan.facts.keep.map((f) => ({ factId: f.factId, actor: f.actor, kind: classifyFactKindDetailed(f.text, f).kind, rule: classifyFactKindDetailed(f.text, f).rule, textPreview: preview(f.text, 90) })),
      archive: plan.facts.archive.map((a) => ({ factId: a.factId, actor: a.actor, kind: a.kind, rule: a.rule, reason: a.reason, textPreview: a.textPreview, artifactReferenced: !!a.artifactReferenced })),
      artifactRefKept: (plan.facts.artifactRefKept || []).map((x) => ({ ...x })),
      needsReview: r.facts,
      staleProfilesRemoved: plan.facts.staleProfiles.map((p) => ({ actor: p.actor, profileId: p.profileId, kind: p.kind, version: p.version })),
      profilesRegenerated: plan.facts.regeneratedProfiles,
      factKindTouchedCount: plan.facts.factKindTouched.length,
      factKindTouchedSample: plan.facts.factKindTouched.slice(0, 12).map((t) => ({ factId: t.factId, before: t.before, after: t.after })),
    },
    tasks: {
      keep: plan.tasks.keep.map((k) => ({ id: k.row.id, ownerId: k.row.owner_id || null, name: k.row.name, status: k.row.status || null, disposition: k.row.disposition || null, dueAt: num(k.row.due_at) > 0 ? num(k.row.due_at) : null, protected: !!k.protected })),
      archive: plan.tasks.archive.map((a) => ({ id: a.id, ownerId: a.ownerId, name: a.name, status: a.row.status || null, disposition: a.row.disposition || null, rule: a.rule, reason: a.reason, dueAt: num(a.row.due_at) > 0 ? num(a.row.due_at) : null })),
      dedupe: plan.tasks.dedupe || [],
      sourcelessOpenArchived: plan.tasks.sourcelessOpen || [],
      needsReview: r.tasks,
    },
    events: {
      scheduleArchive: plan.events.scheduleArchive.map((a) => ({ id: a.id, ownerId: a.ownerId, title: a.title, rule: a.rule, reason: a.reason })),
      calendarArchive: plan.events.calendarArchive.map((a) => ({ id: a.id, actor: a.actor, title: a.title, rule: a.rule, reason: a.reason })),
      needsReview: r.events,
    },
    artifacts: {
      keep: plan.artifacts.keep.map((it) => ({ title: it.title, kind: it.kind, template: it.template || null, owner: it.owner || null, taskId: it.taskId || null, docId: it.docId || null, sourcesCount: it.sourcesCount ?? null, createdAt: it.createdAt || null })),
      archive: plan.artifacts.archive.map((a) => ({ title: a.item && a.item.title, kind: a.item && a.item.kind, owner: a.item && a.item.owner, taskId: a.item && a.item.taskId || null, rule: a.rule, reason: a.reason })),
    },
    docs: { archive: plan.docs.archive.map((a) => ({ docId: a.docId, ownerId: a.ownerId, title: a.title, rule: a.rule, reason: a.reason })), needsReview: r.docs },
    projects: { archive: plan.projects.archive.map((a) => ({ id: a.id, ownerId: a.ownerId, name: a.name, taskCount: a.taskCount, rule: a.rule, reason: a.reason })) },
    insightCandidates: { archiveCount: plan.insight.archive.length, archive: plan.insight.archive.map((a) => ({ candidateId: a.id, ownerId: a.ownerId, kind: a.kind, status: a.status, rule: a.rule, reason: a.reason, textPreview: a.textPreview })) },
    proactiveQueue: { kept: plan.proactive.keep.length, removed: plan.proactive.removed.map((r) => ({ id: r.item && r.item.id, factId: r.factId, reason: r.reason, textPreview: r.textPreview })) },
    notifications: { kept: plan.notifications.keep.length, archive: plan.notifications.archive.map((a) => ({ id: a.id, owner: a.owner, kind: a.kind, refId: a.refId, title: a.title, rule: a.rule, reason: a.reason })) },
    routines: { kept: plan.routines.keep.length, archive: plan.routines.archive.map((a) => ({ id: a.id, ownerId: a.ownerId, title: a.title, rule: a.rule, reason: a.reason })) },
    brief: { todayKey: plan.brief.todayKey, actors: plan.brief.actors, removedJobsToday: plan.brief.removedJobs.length, removedLastRunToday: plan.brief.removedLastRun.length, rebuild: 'apply 时由 generateDailyBrief(actor, morning) 按业务日重建' },
    otherNeedsReview: r.other,
  };
}

function buildActorSummary(plan) {
  const byKind = {};
  for (const k of FACT_KINDS) byKind[k] = { keep: 0, archive: 0 };
  for (const f of plan.facts.keep) { const k = classifyFactKindDetailed(f.text, f).kind; if (byKind[k]) byKind[k].keep += 1; }
  for (const a of plan.facts.archive) { if (byKind[a.kind]) byKind[a.kind].archive += 1; }
  return byKind;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────────────────────────────────
function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(usage()); return; }
  if (args.restoreBackup) {
    const dataDir = args.data || args._[0];
    if (!dataDir) fail('--restore-backup 需要 --data <dir>');
    const result = restoreBackup({ backupDir: path.resolve(args.restoreBackup), dataDir: path.resolve(dataDir), apply: !!args.apply });
    if (args.out) writeJson(path.join(path.resolve(args.out), 'curate-restore-report.json'), result, { pretty: true });
    console.log(JSON.stringify({ mode: result.mode, restored: result.restored, files: result.files, sqliteIntegrity: result.sqliteIntegrity }, null, 2));
    if (result.sqliteIntegrity && !result.sqliteIntegrity.ok) process.exitCode = 2;
    return;
  }
  const dataArg = args.data || args._[0];
  if (!dataArg) fail('缺少 --data <dir>\n' + usage());
  const dataDir = path.resolve(dataArg);
  if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) fail('--data 不是目录：' + dataDir);
  const outDir = path.resolve(args.out || path.join(process.cwd(), 'curate-out'));
  fs.mkdirSync(outDir, { recursive: true });
  const nowMs = args.now !== undefined ? (Number.isFinite(Number(args.now)) ? Number(args.now) : Date.parse(String(args.now))) : Date.now();
  if (!Number.isFinite(nowMs)) fail('--now 无效：' + args.now);
  const authn = args.authn ? path.resolve(args.authn) : null;
  if (authn && !fs.existsSync(authn)) fail('--authn 不存在：' + authn);
  if (args.undo) {
    const result = applyUndo({ undoPath: path.resolve(args.undo), dataDir, apply: !!args.apply });
    result.now = iso(nowMs);
    if (args.apply) { result.verified = { memoryLocal: (() => { try { return validateMemoryState(JSON.parse(fs.readFileSync(path.join(dataDir, 'memory.json'), 'utf8'))); } catch (e) { return { ok: false, errors: [String(e.message)] }; } })(), sqliteIntegrity: integrityCheck(path.join(dataDir, 'app.sqlite')) }; }
    writeJson(path.join(outDir, 'curate-undo-report.json'), result, { pretty: true });
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const apply = !!args.apply;
  const protectedDir = isProtectedDataDir(dataDir);
  if (apply && protectedDir && !args.allowProduction) fail('拒绝 apply 到疑似生产/工作树 data 目录：' + dataDir + '（只允许对副本 apply；如确为 lead 备份后的生产清理，显式加 --allow-production）');
  if (apply && fs.existsSync(path.join(dataDir, 'memory.json.lock'))) fail('检测到 memory.json.lock：请先停掉占用数据的进程再 apply（避免并发写丢数据）');

  // 读取（dry-run 只读）
  const memoryPath = path.join(dataDir, 'memory.json');
  const memory = readJson(memoryPath, null);
  if (!memory || !Array.isArray(memory.facts)) fail('memory.json 缺失或结构不是 {version:1,facts:[]}：' + memoryPath);
  const workArtifacts = readJson(path.join(dataDir, 'work-artifacts.json'), { version: 1, items: [] });
  const calendar = readJson(path.join(dataDir, 'calendar.json'), { version: 1, entries: [] });
  const proactiveQueue = readJson(path.join(dataDir, 'proactive-queue.json'), { version: 1, items: [] });
  const briefSchedule = readJson(path.join(dataDir, 'brief-schedule.json'), { version: 1, lastRunDay: {}, jobs: [] });
  // R7.1 B2/D1：通知中心验收测试通知、无来源旧例程 → 归档（JSON 快照进 undo）
  const notifications = readJson(path.join(dataDir, 'work-notifications.json'), { version: 1, items: [] });
  const routines = readJson(path.join(dataDir, 'routines.json'), { version: 1, routines: [] });

  const dbPath = path.join(dataDir, 'app.sqlite');
  const hasDb = fs.existsSync(dbPath);
  let db = null;
  const dbRows = { tasks: [], scheduleEvents: [], documents: [], projects: [], insightCandidates: [] };
  if (hasDb) {
    db = new DatabaseSync(dbPath, { readOnly: !apply });
    try { db.exec('PRAGMA busy_timeout=5000'); } catch { /* ignore */ }
    const safeAll = (sql) => { try { return db.prepare(sql).all(); } catch (e) { return []; } };
    if (tableExists(db, 'tasks')) dbRows.tasks = safeAll('SELECT * FROM tasks ORDER BY rowid ASC');
    if (tableExists(db, 'tomorrow_schedule_events')) dbRows.scheduleEvents = safeAll('SELECT * FROM tomorrow_schedule_events ORDER BY rowid ASC');
    if (tableExists(db, 'tomorrow_documents')) dbRows.documents = safeAll('SELECT * FROM tomorrow_documents ORDER BY rowid ASC');
    if (tableExists(db, 'tomorrow_projects')) dbRows.projects = safeAll('SELECT * FROM tomorrow_projects ORDER BY rowid ASC');
    if (tableExists(db, 'insight_candidates')) dbRows.insightCandidates = safeAll('SELECT * FROM insight_candidates ORDER BY rowid ASC');
    if (!apply) db.close();
  }

  const before = snapshotData({ memory, workArtifacts, calendar, proactiveQueue, briefSchedule, routines, notifications, dbRows });
  const beforeFileHashes = {};
  for (const rel of ['memory.json', 'work-artifacts.json', 'calendar.json', 'proactive-queue.json', 'brief-schedule.json', 'work-notifications.json', 'routines.json', 'app.sqlite']) {
    const p = path.join(dataDir, rel);
    if (fs.existsSync(p)) beforeFileHashes[rel] = sha256File(p);
  }
  const beforeDbCounts = {
    tasks: dbRows.tasks.length, scheduleEvents: dbRows.scheduleEvents.length, documents: dbRows.documents.length, projects: dbRows.projects.length, insightCandidates: dbRows.insightCandidates.length,
  };
  const memoryValidationBefore = validateMemoryState(memory);

  const plan = buildPlan({ dataDir, memory, workArtifacts, calendar, proactiveQueue, briefSchedule, routines, notifications, dbRows, nowMs });

  // 写 undo 前先记 before 快照（仅 apply 写盘）
  const startedAt = Date.now();
  let backup = null, undo = null, undoOutPath = null, undoDataPath = null, briefRebuild = null, applied = false;
  const changedFiles = [];

  if (apply) {
    // 1) SQLite WAL checkpoint（备份前一致快照）
    if (hasDb) { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ } }
    // 2) 自动备份 + 校验
    backup = createBackup({ dataDir, authn, backupRoot: args.backup, nowMs, outDir });
    // 3) undo 快照
    undo = buildUndo({
      nowMs, dataDir,
      beforeFiles: { 'memory.json': JSON.parse(JSON.stringify(memory)), 'work-artifacts.json': JSON.parse(JSON.stringify(workArtifacts)), 'calendar.json': JSON.parse(JSON.stringify(calendar)), 'proactive-queue.json': JSON.parse(JSON.stringify(proactiveQueue)), 'brief-schedule.json': JSON.parse(JSON.stringify(briefSchedule)), 'work-notifications.json': JSON.parse(JSON.stringify(notifications)), 'routines.json': JSON.parse(JSON.stringify(routines)) },
      dbBefore: hasDb ? { tasks: dbRows.tasks, scheduleEvents: dbRows.scheduleEvents, documents: dbRows.documents, projects: dbRows.projects, insightCandidates: dbRows.insightCandidates } : null,
      archivedTaskIds: plan.tasks.archive.map((a) => a.id), archivedCandidateIds: plan.insight.archive.map((a) => a.id),
    });
    undoOutPath = path.join(outDir, 'curate-undo.json');
    writeJson(undoOutPath, undo, { pretty: false });
    const curationDir = path.join(dataDir, 'curation');
    fs.mkdirSync(curationDir, { recursive: true });
    undoDataPath = path.join(curationDir, 'curate-undo.json');
    writeJson(undoDataPath, undo, { pretty: false });

    // 4) JSON 文件写入
    writeJson(memoryPath, plan.newMemory);
    writeJson(path.join(dataDir, 'work-artifacts.json'), plan.newWorkArtifacts);
    writeJson(path.join(dataDir, 'calendar.json'), plan.newCalendar);
    if (fs.existsSync(path.join(dataDir, 'proactive-queue.json')) || plan.proactive.removed.length) writeJson(path.join(dataDir, 'proactive-queue.json'), plan.newProactiveQueue);
    writeJson(path.join(dataDir, 'brief-schedule.json'), plan.briefBase);
    writeJson(path.join(dataDir, 'work-notifications.json'), plan.newNotifications);
    writeJson(path.join(dataDir, 'routines.json'), plan.newRoutines);

    // 5) SQLite 写入（单事务）
    if (hasDb && db) {
      try {
        db.exec('BEGIN IMMEDIATE');
        db.exec('CREATE TABLE IF NOT EXISTS curate_archive (domain TEXT NOT NULL, id TEXT NOT NULL, owner_id TEXT, row_json TEXT NOT NULL, archived_at TEXT NOT NULL, reason TEXT, rule TEXT, PRIMARY KEY (domain, id))');
        const archiveStmt = db.prepare('INSERT OR REPLACE INTO curate_archive(domain,id,owner_id,row_json,archived_at,reason,rule) VALUES (?,?,?,?,?,?,?)');
        // tasks → archive + delete
        for (const a of plan.tasks.archive) {
          archiveStmt.run('task', a.id, a.ownerId, JSON.stringify(a.row), iso(nowMs), a.reason, a.rule);
          db.prepare('DELETE FROM tasks WHERE id=?').run(a.id);
        }
        // schedule events → soft delete
        for (const a of plan.events.scheduleArchive) db.prepare('UPDATE tomorrow_schedule_events SET deleted_at=?, updated_at=? WHERE id=?').run(iso(nowMs), iso(nowMs), a.id);
        // docs → archived
        for (const a of plan.docs.archive) db.prepare("UPDATE tomorrow_documents SET status='archived', updated_at=? WHERE doc_id=?").run(iso(nowMs), a.docId);
        // projects → archived
        for (const a of plan.projects.archive) db.prepare("UPDATE tomorrow_projects SET status='archived', updated_at=? WHERE id=?").run(iso(nowMs), a.id);
        // insight candidates → archive + delete
        for (const a of plan.insight.archive) {
          archiveStmt.run('insight_candidate', a.id, a.ownerId, JSON.stringify(a.row), iso(nowMs), a.reason, a.rule);
          db.prepare('DELETE FROM insight_candidates WHERE candidate_id=?').run(a.id);
        }
        db.exec('COMMIT');
      } catch (e) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } throw e; }
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* ignore */ }
      db.close(); db = null;
    }

    // 6) 按业务日重建 morning brief（可关；失败只报告，不回滚清理）
    if (!args.noRebuildBrief) {
      if (!authn) briefRebuild = { attempted: false, reason: 'authn_missing', results: [] };
      else {
        const code = [
          "import { generateDailyBrief } from './server/tomorrow/application/briefJobs.js';",
          "const actors = JSON.parse(process.env.CURATE_ACTORS_JSON || '[]');",
          "const now = Number(process.env.CURATE_NOW_MS);",
          "const out = [];",
          "for (const actor of actors) {",
          "  try { const r = generateDailyBrief(actor, 'morning', { now, env: process.env });",
          "    out.push(r && r.ok ? { actor, ok: true, skipped: r.skipped || null, duplicate: !!r.duplicate, kind: r.kind || 'morning', dayKey: r.dayKey || null, text: String(r.job && r.job.text || '').slice(0, 200), runId: r.job && r.job.runId || null } : { actor, ok: false, code: r && r.code || 'unknown', message: String(r && r.message || '').slice(0, 200) });",
          "  } catch (e) { out.push({ actor, ok: false, code: 'exception', message: String(e && e.message || e).slice(0, 200) }); }",
          "}",
          "console.log('CURATE_BRIEF_RESULT=' + JSON.stringify(out));",
        ].join('\n');
        try {
          const childEnv = { ...process.env, STORE_DATA_DIR: dataDir, TOMORROW_MEMORY_PATH: memoryPath, STORE_BACKEND: 'sqlite', TOMORROW_AUTHN_ENABLED: '1', TOMORROW_AUTHN_DB: authn, TOMORROW_BRIEF_TIMEZONE: 'Asia/Shanghai', TZ: 'Asia/Shanghai', STORE_PROFILE: '1', TOMORROW_BRIEF_SCHEDULE_PATH: path.join(dataDir, 'brief-schedule.json'), CURATE_ACTORS_JSON: JSON.stringify(plan.brief.actors), CURATE_NOW_MS: String(nowMs) };
          const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', code], { cwd: ROOT, env: childEnv, encoding: 'utf8', timeout: 120000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
          const line = String(stdout).split(/\r?\n/).find((l) => l.startsWith('CURATE_BRIEF_RESULT='));
          const results = line ? JSON.parse(line.slice('CURATE_BRIEF_RESULT='.length)) : [];
          briefRebuild = { attempted: true, ok: results.length > 0 && results.every((r) => r.ok), results };
        } catch (e) {
          briefRebuild = { attempted: true, ok: false, error: String(e && e.message || e).slice(0, 400), stderrTail: String(e && e.stderr || '').slice(-800), results: [] };
        }
        // 记录本次新增的 brief 行，undo 时移除
        try {
          const afterBs = readJson(path.join(dataDir, 'brief-schedule.json'), null);
          if (afterBs && Array.isArray(afterBs.jobs)) undo.briefAddedRunIds = afterBs.jobs.filter((j) => j && j.dayKey === plan.brief.todayKey && !(plan.brief.removedJobs || []).some((r) => r.runId === j.runId)).map((j) => j.runId).filter(Boolean);
          if (undo.briefAddedRunIds && undo.briefAddedRunIds.length) { writeJson(undoOutPath, undo); writeJson(undoDataPath, undo); }
        } catch { /* ignore */ }
      }
    } else briefRebuild = { attempted: false, reason: 'disabled_by_flag', results: [] };

    // 7) 校验 & after 重读
    const afterMemory = readJson(memoryPath, null);
    const memoryValidationAfter = validateMemoryState(afterMemory);
    const sqliteIntegrity = integrityCheck(dbPath);
    let afterDbRows = { tasks: [], scheduleEvents: [], documents: [], projects: [], insightCandidates: [] };
    if (hasDb) {
      const d2 = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const q = (sql) => { try { return d2.prepare(sql).all(); } catch { return []; } };
        afterDbRows.tasks = q('SELECT * FROM tasks ORDER BY rowid ASC');
        afterDbRows.scheduleEvents = q('SELECT * FROM tomorrow_schedule_events ORDER BY rowid ASC');
        afterDbRows.documents = q('SELECT * FROM tomorrow_documents ORDER BY rowid ASC');
        afterDbRows.projects = q('SELECT * FROM tomorrow_projects ORDER BY rowid ASC');
        afterDbRows.insightCandidates = q('SELECT * FROM insight_candidates ORDER BY rowid ASC');
      } finally { d2.close(); }
    }
    const afterSchedule = readJson(path.join(dataDir, 'brief-schedule.json'), null);
    const afterArtifacts = readJson(path.join(dataDir, 'work-artifacts.json'), { items: [] });
    const after = snapshotData({ memory: afterMemory, workArtifacts: afterArtifacts, calendar: readJson(path.join(dataDir, 'calendar.json'), { entries: [] }), proactiveQueue: readJson(path.join(dataDir, 'proactive-queue.json'), { items: [] }), briefSchedule: afterSchedule, routines: readJson(path.join(dataDir, 'routines.json'), { routines: [] }), notifications: readJson(path.join(dataDir, 'work-notifications.json'), { items: [] }), dbRows: afterDbRows });
    for (const rel of ['memory.json', 'work-artifacts.json', 'calendar.json', 'proactive-queue.json', 'brief-schedule.json', 'work-notifications.json', 'routines.json', 'app.sqlite']) {
      const p = path.join(dataDir, rel);
      const h = fs.existsSync(p) ? sha256File(p) : null;
      if (h !== beforeFileHashes[rel]) changedFiles.push({ path: rel, before: beforeFileHashes[rel] || null, after: h });
    }
    // R7.1 D3：存活 artifact 的 fact 引用必须都能在 after facts 里解析（不 dangling）。
    const afterFactIds = new Set((afterMemory && afterMemory.facts || []).map((f) => f && f.factId));
    const danglingArtifactFactRefs = [];
    for (const it of artifactKeepForCheck(afterArtifacts)) {
      for (const sec of (Array.isArray(it.sections) ? it.sections : [])) for (const r of (sec.sourceRefs || [])) if (typeof r === 'string' && r.startsWith('fact-') && !afterFactIds.has(r)) danglingArtifactFactRefs.push({ artifact: it.title, ref: r });
    }
    const expectedArtifactRefMetaOrSystem = plan.facts.artifactRefKept.filter((x) => ['system_outcome', 'meta_test'].includes(x.kind)).length;
    const afterMetaOrSystemFacts = (afterMemory && afterMemory.facts || []).filter((f) => ['system_outcome', 'meta_test'].includes(classifyFactKindDetailed(f && f.text, f || {}).kind));
    const verification = {
      memoryBefore: memoryValidationBefore, memoryAfter: memoryValidationAfter,
      sqliteIntegrityBefore: backup.sqliteIntegrity, sqliteIntegrityAfter: sqliteIntegrity,
      invariants: {
        // R7.1 D3：存活 artifact 引用的 fact 强制保留（如 fact-9046，kind=meta_test）→ raw facts 里允许且仅允许这些「被引用保留」的 meta/system。
        noUnexpectedSystemOrMetaFacts: afterMetaOrSystemFacts.length === expectedArtifactRefMetaOrSystem && afterMetaOrSystemFacts.every((f) => plan.facts.artifactRefKept.some((x) => x.factId === f.factId)),
        artifactRefsResolvableNoDangling: danglingArtifactFactRefs.length === 0,
        careListArtifactKept: plan.artifacts.keep.length === 1 && plan.artifacts.keep.some((it) => it.title === ARTIFACT_KEEP_TITLE || ARTIFACT_KEEP_HASHES.some((h) => String(it.hash || '').startsWith(h))),
        artifactRefFact9046Kept: afterFactIds.has('fact-9046f246-ab74-49ae-9553-940fe8d6d708') || !plan.demoFactRefs.includes('fact-9046f246-ab74-49ae-9553-940fe8d6d708'),
        demoTaskPresent: after.tasksDetail.demoPresent === true,
        noTestLikeTasksLeft: after.tasks.testLike === 0,
        noOwnerlessTasksLeft: (after.tasks.ownerless || 0) === 0,
        noD4DuplicateGroupsRemaining: (plan.tasks.dedupe || []).every((d) => d.archived.every((a) => !afterDbRows.tasks.some((t) => t.id === a.id))),
        scheduleEventsAllArchivedCalendarRealKept: after.scheduleEvents.active === 0 && after.calendarEntries.total === 1 && after.calendarEntries.testLike === 0,
        onlyCareListDocActive: after.documents.active === 1,
        acceptanceNotificationsArchived: after.notifications.total === 0 && after.notifications.acceptanceTest === 0,
        sourcelessRoutinesArchived: after.routines.total === 0,
        noActiveTestScheduleLeft: after.scheduleEvents.testLikeActive === 0 && after.calendarEntries.testLike === 0,
        noActiveTestDocsLeft: after.documents.testLikeActive === 0,
        noActiveEmptyTestProject: after.projects.byStatus.active === 0 || plan.projects.archive.every((a) => afterDbRows.projects.find((p) => p.id === a.id)?.status === 'archived'),
        noPendingInsightCandidatesLeft: (after.insightCandidates.byStatus.pending || 0) === 0 && (after.insightCandidates.byStatus.graduate || 0) === 0,
        factsArchivedRecoverable: after.facts.archive === before.facts.archive + plan.facts.archive.length,
        countsConsistent: after.tasks.total === before.tasks.total - plan.tasks.archive.length && after.facts.total === before.facts.total - plan.facts.archive.length,
      },
      undo: { path: undoOutPath, dataCopyPath: undoDataPath },
      backup: { dir: backup.dir, manifestPath: backup.manifestPath, files: backup.fileCount, bytes: backup.totalBytes, verified: backup.verified },
    };
    verification.ok = memoryValidationAfter.ok && sqliteIntegrity.ok && Object.values(verification.invariants).every(Boolean);
    undoOutPath && writeJson(undoOutPath, undo);
    undoDataPath && writeJson(undoDataPath, undo);
    const report = {
      tool: VERSION, generatedAt: iso(Date.now()), mode: 'apply', applied: true, now: iso(nowMs), businessDay: plan.todayKey,
      dataDir, authn: authn ? { path: authn, backedUp: !!backup.authn } : null, outDir, productionGuard: { protectedDir, allowProduction: !!args.allowProduction },
      durationMs: Date.now() - startedAt,
      before, after, beforeDbCounts, changedFiles, verification, backup: verification.backup, undo: verification.undo,
      briefRebuild,
      protected: { demoTaskId: PROTECTED_DEMO_TASK, taskIds: plan.protectedTaskIds, factRefs: plan.demoFactRefs },
      counts: {
        facts: { total: before.facts.total, keep: plan.facts.keep.length, archive: plan.facts.archive.length, after: after.facts.total, archiveAfter: after.facts.archive },
        factsByKind: buildActorSummary(plan),
        tasks: { total: before.tasks.total, keep: plan.tasks.keep.length, archive: plan.tasks.archive.length, after: after.tasks.total, openBefore: before.tasks.open, openAfter: after.tasks.open },
        calendar: { scheduleArchive: plan.events.scheduleArchive.length, calendarArchive: plan.events.calendarArchive.length },
        artifacts: { total: before.artifacts.total, keep: plan.artifacts.keep.length, archive: plan.artifacts.archive.length, after: after.artifacts.total },
        documents: { total: before.documents.total, archive: plan.docs.archive.length, after: after.documents.total },
        projects: { total: before.projects.total, archive: plan.projects.archive.length },
        insightCandidates: { total: before.insightCandidates.total, archive: plan.insight.archive.length, after: after.insightCandidates.total },
        proactiveQueue: { total: before.proactiveQueue.total, removed: plan.proactive.removed.length, after: after.proactiveQueue.total },
        notifications: { total: before.notifications.total, archive: plan.notifications.archive.length, after: after.notifications.total },
        routines: { total: before.routines.total, archive: plan.routines.archive.length, after: after.routines.total },
        profiles: { before: before.profiles.total, staleRemoved: plan.facts.staleProfiles.length, regenerated: plan.facts.regeneratedProfiles.length, after: after.profiles.total },
        briefJobs: { before: before.briefJobs.total, removedToday: plan.brief.removedJobs.length, rebuilt: (briefRebuild && briefRebuild.results ? briefRebuild.results.length : 0), after: after.briefJobs.total },
      },
      plan: compactPlanForReport(plan),
      needsReview: plan.review,
      risks: buildRisks(plan, before, after),
      notDone: [
        '未改生产（本脚本只处理 --data 副本；生产 apply 由 lead 备份后执行，且需 --allow-production）。',
        'R7.1 D4 已按 owner 处理已知同题组（睡觉/开会/取快递/交季度报告/交话费）：保留主任务、其余重复归档并记录 basis；未覆盖的其它同题组只报告；未删除 task_events/task_attempts 行（历史尝试/事件保留，可能仍含测试任务标题）。',
        'tomorrow_events（事件记忆流）/x9.json 活动 /relations.json /proactive-shadow.json /extract-pending.json 未在本脚本清理（事件流污染与照见重建归 A5/P0 范围；照见候选已清缓存）。',
        'memorySummary（模型画像）无法离线重算：仅移除来源含被归档 fact 的 stale 项；userFacts 规则画像已按清理后 facts 重算。其余 memorySummary 待模型任务重写。',
        '文档字节（tomorrow_document_versions 等）未动；仅把旧/测试文档状态置 archived（可恢复）；照护清单 doc-338d048f… 存活。',
        'tomorrow_review_reports（复盘报告快照 stats_json/md）未重算；A5 读口按实时 facts 计算/失效旧快照（U2 记忆新增=实际）。',
        'work-followups.json 保留（交方案 followup 真实；P0 可用于 scheduleEvent 来源回填）。',
        'brief 仅重建 morning job（今日业务日）；旧日 job 作为历史保留；Today 简报读口由任务实时派生（清任务后自然同源）。',
      ],
      undoHint: '回滚：node scripts/today-align/curate-baseline.mjs --data <copyDir> --out <dir> --undo <curate-undo.json> --apply；或 --restore-backup <备份目录> --data <copyDir> --apply。',
    };
    report.evidence = { summary: 'curate-summary.json', report: 'curate-report.json' };
    writeJson(path.join(outDir, 'curate-report.json'), report, { pretty: true });
    writeJson(path.join(outDir, 'curate-summary.json'), { mode: 'apply', now: report.now, businessDay: report.todayKey, counts: report.counts, before: report.before, after: report.after, verification: { ok: verification.ok, invariants: verification.invariants, memoryAfter: memoryValidationAfter.ok, sqliteAfter: sqliteIntegrity.ok, backup: verification.backup }, briefRebuild, risks: report.risks, changedFiles: report.changedFiles }, { pretty: true });
    const summary = { mode: 'apply', businessDay: report.todayKey, counts: report.counts, verificationOk: verification.ok, invariants: verification.invariants, backup: verification.backup.dir, undo: undoOutPath, report: path.join(outDir, 'curate-report.json') };
    console.log(JSON.stringify(summary, null, 2));
    if (!verification.ok) process.exitCode = 2;
    return;
  }

  // ── dry-run：只读 data；写 out/curate-report.json + curate-summary.json ────────────────────────────────
  const projected = plan.projectedAfter;
  const report = {
    tool: VERSION, generatedAt: iso(Date.now()), mode: 'dry-run', applied: false, now: iso(nowMs), businessDay: plan.todayKey,
    dataDir, authn: authn ? { path: authn } : null, outDir, productionGuard: { protectedDir, allowProduction: !!args.allowProduction },
    durationMs: Date.now() - startedAt,
    before, projectedAfter: projected, beforeDbCounts, memoryValidationBefore,
    protected: { demoTaskId: PROTECTED_DEMO_TASK, taskIds: plan.protectedTaskIds, factRefs: plan.demoFactRefs },
    counts: {
      facts: { total: before.facts.total, keep: plan.facts.keep.length, archive: plan.facts.archive.length, projectedAfter: projected.facts.total, archiveAfter: projected.facts.archive },
      factsByKind: buildActorSummary(plan),
      tasks: { total: before.tasks.total, keep: plan.tasks.keep.length, archive: plan.tasks.archive.length, projectedAfter: projected.tasks.total, openBefore: before.tasks.open, openAfter: projected.tasks.open },
      calendar: { scheduleArchive: plan.events.scheduleArchive.length, calendarArchive: plan.events.calendarArchive.length },
      artifacts: { total: before.artifacts.total, keep: plan.artifacts.keep.length, archive: plan.artifacts.archive.length, projectedAfter: projected.artifacts.total },
      documents: { total: before.documents.total, archive: plan.docs.archive.length, projectedAfter: projected.documents.total },
      projects: { total: before.projects.total, archive: plan.projects.archive.length },
      insightCandidates: { total: before.insightCandidates.total, archive: plan.insight.archive.length, projectedAfter: projected.insightCandidates.total },
      proactiveQueue: { total: before.proactiveQueue.total, removed: plan.proactive.removed.length, projectedAfter: projected.proactiveQueue.total },
      notifications: { total: before.notifications.total, archive: plan.notifications.archive.length, projectedAfter: projected.notifications.total },
      routines: { total: before.routines.total, archive: plan.routines.archive.length, projectedAfter: projected.routines.total },
      profiles: { before: before.profiles.total, staleRemoved: plan.facts.staleProfiles.length, regenerated: plan.facts.regeneratedProfiles.length, projectedAfter: projected.profiles.total },
      briefJobs: { before: before.briefJobs.total, removedToday: plan.brief.removedJobs.length, projectedActors: plan.brief.actors.length },
    },
    plan: compactPlanForReport(plan),
    needsReview: plan.review,
    risks: buildRisks(plan, before, projected),
    notDone: ['dry-run 未写任何 data 文件；apply 需 --apply（自动备份+校验）。'],
    next: '确认本报告后：node scripts/today-align/curate-baseline.mjs --data <copy> --out <out> --apply --backup <dir> [--authn <file>]',
  };
  writeJson(path.join(outDir, 'curate-report.json'), report, { pretty: true });
  writeJson(path.join(outDir, 'curate-summary.json'), { mode: 'dry-run', now: report.now, businessDay: report.todayKey, counts: report.counts, before: report.before, projectedAfter: projected, memoryValidationBefore, needsReviewCounts: { facts: plan.review.facts.length, tasks: plan.review.tasks.length, events: plan.review.events.length, docs: plan.review.docs.length }, risks: report.risks, dataUnchanged: true }, { pretty: true });
  // 确认没改 data
  const dataUnchanged = ['memory.json', 'work-artifacts.json', 'calendar.json', 'proactive-queue.json', 'brief-schedule.json', 'work-notifications.json', 'routines.json', 'app.sqlite'].every((rel) => { const p = path.join(dataDir, rel); return !fs.existsSync(p) || sha256File(p) === beforeFileHashes[rel]; });
  report.dataUnchanged = dataUnchanged;
  writeJson(path.join(outDir, 'curate-report.json'), report, { pretty: true });
  const summary = { mode: 'dry-run', businessDay: report.todayKey, dataUnchanged, counts: report.counts, needsReview: { facts: plan.review.facts.length, tasks: plan.review.tasks.length, events: plan.review.events.length, docs: plan.review.docs.length }, risks: report.risks, report: path.join(outDir, 'curate-report.json') };
  console.log(JSON.stringify(summary, null, 2));
  if (!dataUnchanged) process.exitCode = 3;
}

function buildRisks(plan, before, after) {
  const risks = [];
  const keptRefFacts = (plan.facts.artifactRefKept || []);
  if (keptRefFacts.length) risks.push({ level: 'review', code: 'artifact_referenced_fact_force_kept', message: 'R7.1 D3：存活 artifact（照护清单）的 sources/sectionRefs 引用的 fact 强制保留、不从 facts 归档（避免 dangling）；其中 meta_test 仍如实标注，eligibleUserFacts 读口过滤不进懂你层。**A1 facts 检查需豁免这些被存活 artifact 引用的 meta 事实**（不放进 profile/insight/proactive/ideas 输入即可）。', facts: keptRefFacts });
  const manual = plan.review.facts.filter((r) => r.reason === 'manual_exempt_candidate');
  if (manual.length) risks.push({ level: 'review', code: 'manual_exempt_candidate', message: '「演示文稿…11页」按 audit 黑名单/QA 探针归 meta_test 归档，语义上可能是真实输出偏好；可人工豁免恢复。', facts: manual });
  const merged = plan.review.facts.filter((r) => r.reason === 'merged_multi_fact');
  if (merged.length) risks.push({ level: 'info', code: 'merged_multi_fact_kept', message: '1 条多主题合并候选保留为 user_fact 并标 needs-review；建议人工拆分后重存（不自动拆/删）。', facts: merged.map((m) => ({ factId: m.factId, actor: m.actor })) });
  const dedupe = plan.tasks.dedupe || [];
  const conflicts = dedupe.filter((d) => d.conflict);
  if (dedupe.length) risks.push({ level: 'info', code: 'task_duplicates_resolved_d4', message: 'R7.1 D4：同题重复/冲突已按 owner 处理（保留主任务，其余重复归档，不删；basis=仍待办→有明确截止→最新 createdAt），保留/归档清单见 plan.tasks.dedupe。交季度报告以最新原话（task-mxk957ci-w5p8，duePrecision=day）为准，重复 task-mxinpq7v-bqf2 归档；开会保留 plan-190fecb…，睡觉保留 task-mxkbsr15-ntqa，取快递保留 plan-d4483f…，交话费保留 task-mxdhcpms…；另 84806b5a 开会×2 同样保留 plan-c88ed…。', groups: dedupe.map((d) => ({ group: d.group, ownerId: d.ownerId, keptTaskId: d.kept.id, archived: d.archived.map((a) => a.id), conflict: d.conflict })) });
  if (conflicts.length) risks.push({ level: 'info', code: 'task_conflict_basis_recorded', message: '冲突组按 D4 保留最新明确原话的一条并把其余重复归档；basis 已记录（不静默猜）。Today/任务页冲突提示/计数一致由 A5/UI 读口接。', groups: conflicts.map((d) => ({ group: d.group, keptTaskId: d.kept.id, keptDueAt: d.kept.dueAt, keptDuePrecision: d.kept.duePrecision, archived: d.archived.map((a) => a.id) })) });
  const remainingDup = plan.review.tasks.filter((t) => t.type === 'duplicate_group_remaining');
  if (remainingDup.length) risks.push({ level: 'review', code: 'task_duplicates_remaining', message: 'D4 规则未覆盖的剩余同题组只报告，未自动合并；需 lead/用户决策。', groups: remainingDup.map((g) => ({ name: g.name, taskIds: g.taskIds })) });
  if ((plan.tasks.sourcelessOpen || []).length) risks.push({ level: 'info', code: 'sourceless_open_tasks_archived', message: 'R7.1 D1：仍 open 但无 result 来源/无 conversation/project 的旧任务归档（含 P0 列出的 8 条 queued）；如需保留请补真实来源后恢复。', count: plan.tasks.sourcelessOpen.length, ids: plan.tasks.sourcelessOpen.map((t) => t.id) });
  if (plan.tasks.archive.some((a) => a.rule === 'ownerless_legacy_task')) risks.push({ level: 'info', code: 'ownerless_tasks_archived', message: 'R7.1 D1：owner=NULL 旧后台任务 8 条归档（不进内测基线，不伪造归属）；原行在 curate_archive 可恢复。' });
  if (plan.routines.archive.length) risks.push({ level: 'info', code: 'sourceless_routines_archived', message: 'R7.1 D1：无来源字段旧例程归档（routines 空）；写侧补来源后新建。', ids: plan.routines.archive.map((r) => r.id) });
  if (plan.notifications.archive.length) risks.push({ level: 'info', code: 'acceptance_notifications_archived', message: 'R7.1 B2：验收通知（验收提醒-通知中心 / 验收例程-到点提醒）归档；通知中心空态由 A5/UI 显示；真实到点提醒保留。', ids: plan.notifications.archive.map((n) => n.id) });
  if (plan.artifacts.archive.some((a) => a.rule === 'old_client_proposal_d3' || a.rule === 'old_weekly_d3')) risks.push({ level: 'info', code: 'old_materials_archived_d3', message: 'R7.1 D3：旧客户提案 HIroE9… 与旧周报 k3j2… 归档（默认材料列表不展示；undo/备份可恢复）；仅照护清单存活。新周报/提案如需演示请由新管线重新生成（新 hash/版本）。', archived: plan.artifacts.archive.filter((a) => /_d3$/.test(a.rule)).map((a) => ({ title: a.item && a.item.title, hash: a.item && a.item.hash })) });
  const overdue = plan.review.tasks.filter((t) => t.taskId);
  if (overdue.length) risks.push({ level: 'info', code: 'long_overdue_kept', message: '长期逾期/挂起任务未自动归档（只报告），需 lead/用户决定。', count: overdue.length, taskIds: overdue.map((t) => t.taskId) });
  if (plan.brief.actors.length && !plan.brief.actors.length) risks.push({ level: 'info', code: 'no_brief_actors', message: '无 actor 可重建 brief。' });
  risks.push({ level: 'info', code: 'events_not_curated', message: 'tomorrow_events 事件流未清理（A5/P0 范围）；照见候选已清缓存，重建时需 A5 过滤测试/元问题事件。', note: '见 notDone' });
  return risks;
}

try { main(); } catch (e) { console.error('curate-baseline FAILED: ' + (e && e.stack || e)); process.exit(1); }
