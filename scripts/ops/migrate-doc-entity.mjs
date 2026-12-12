// D1 文档实体化迁移 CLI（2026-12-12 DSH）。
// 用法：
//   STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-doc-entity.mjs            # dry-run（默认，副本 DB）
//   STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-doc-entity.mjs --apply    # 真实库（需先备份）
//
// 安全（S0 v4 §一/§五）：
//   · dry-run：VACUUM INTO 生成一致副本（含 WAL 已提交行）→ 在副本上跑 056 建表 + 归并 + 对账，不碰真实库；结束清理临时目录；
//   · --apply：要求 backups/ 下有 30 分钟内的 app-*.sqlite 快照（由 scripts/backup-db.mjs 生成），否则拒绝；
//   · 对账 fail-closed：missing/unreferenced/orphan/scanErrors 任一非 0 → 非 0 退出；
//   · artifact 只读（经 generate/service API + readArtifact 复检），不删不改。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { scanChatDocumentArtifacts, applyDocEntityMigration, reconcileMigration } from '../../server/tomorrow/documents/entityMigration.js';

const DATA_DIR = process.env.STORE_DATA_DIR
  ? path.resolve(process.env.STORE_DATA_DIR)
  : path.resolve(process.cwd(), 'data');
const SRC_DB = path.join(DATA_DIR, 'app.sqlite');
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'server/data/migrations');
// P1-3：backup-db.mjs 写 <repo>/backups（backup-scope.mjs），兼容 data/backups
const BACKUP_DIRS = [
  path.resolve(process.cwd(), 'backups'),
  path.join(DATA_DIR, 'backups'),
];
const BACKUP_MAX_AGE_MS = 30 * 60 * 1000;
const apply = process.argv.includes('--apply');

function ensureTables(db) {
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, '056_document_entity.sql'), 'utf8');
  db.exec(sql);
}

function run(db) {
  const scanned = scanChatDocumentArtifacts({ env: process.env });
  // R-2：scan 有错误时先不写（fail-closed），避免"先写后判"
  if (scanned.errors.length) return { scanned: scanned.items.length, docs: 0, versions: 0, skipped: 0, recon: { ok: false, referenced: 0, scanned: scanned.items.length, missing: [], unreferenced: [], orphan: [], scanErrors: scanned.errors } };
  ensureTables(db);
  const applied = applyDocEntityMigration({ db, items: scanned.items });
  const recon = reconcileMigration({ db, items: scanned.items, errors: scanned.errors });
  return { scanned: scanned.items.length, ...applied, recon };
}

function openDb(file) {
  const db = new DatabaseSync(file);
  try { db.exec('PRAGMA busy_timeout = 5000'); } catch { /* 老版本无 PRAGMA 不影响 */ }
  return db;
}

// P1-3：备份门读 backups/ 最新快照（backup-db.mjs 产物），不是不存在的 app.sqlite.bak
function freshBackupAgeMs() {
  let newest = null;
  for (const dir of BACKUP_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      if (!/^app-.*\.sqlite$/.test(f)) continue;
      const m = fs.statSync(path.join(dir, f)).mtimeMs;
      if (newest === null || m > newest) newest = m;
    }
  }
  return newest === null ? null : (Date.now() - newest);
}

if (!fs.existsSync(SRC_DB)) {
  console.error('找不到 app.sqlite：', SRC_DB);
  process.exit(1);
}

if (!apply) {
  // P2-7：VACUUM INTO 生成一致快照（含 WAL），不用 copyFileSync
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-entity-migrate-'));
  const tmpDb = path.join(tmpDir, 'app.sqlite');
  try {
    const src = openDb(SRC_DB);
    try { src.exec(`VACUUM INTO '${tmpDb.replace(/'/g, "''")}'`); } finally { src.close(); }
    const db = openDb(tmpDb);
    try {
      const r = run(db);
      console.log('[dry-run] 扫描 chat.document 产物：', r.scanned);
      console.log('[dry-run] 归并：docs=' + r.docs + ' versions=' + r.versions + ' skipped=' + r.skipped);
      console.log('[dry-run] 对账：referenced=' + r.recon.referenced + ' scanned=' + r.recon.scanned
        + ' missing=' + r.recon.missing.length + ' unreferenced=' + r.recon.unreferenced.length
        + ' orphan=' + (r.recon.orphan || []).length + ' scanErrors=' + r.recon.scanErrors.length);
      if (r.recon.scanErrors.length) console.log('[dry-run] 扫描告警：', r.recon.scanErrors.slice(0, 20));
      // P0-1 断言：每个 doc 版本必须从 1 连续
      const bad = db.prepare('SELECT doc_id, MIN(version) AS mn, COUNT(*) AS n FROM tomorrow_document_versions GROUP BY doc_id HAVING MIN(version) != 1').all();
      if (bad.length) {
        console.error('[dry-run] 版本不连续（应为 1..N）：', bad.slice(0, 5));
        process.exit(3);
      }
      console.log(r.recon.ok ? '[dry-run] 对账一致 ✅' : '[dry-run] 对账不一致 ❌');
      process.exit(r.recon.ok ? 0 : 2);
    } finally { db.close(); }
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* 清理失败不改变结论 */ }
  }
}

// --apply：真实库（先要求新鲜备份）
const age = freshBackupAgeMs();
if (age === null || age > BACKUP_MAX_AGE_MS) {
  console.error('--apply 前需要 30 分钟内的备份：请先跑 node scripts/backup-db.mjs'
    + (age === null ? '（未找到 backups/app-*.sqlite）' : '（最近备份 ' + Math.round(age / 60000) + ' 分钟前，已过期）'));
  process.exit(1);
}
const db = openDb(SRC_DB);
try {
  const r = run(db);
  console.log('[apply] 扫描：', r.scanned, '| docs=' + r.docs + ' versions=' + r.versions + ' skipped=' + r.skipped);
  console.log('[apply] 对账：referenced=' + r.recon.referenced + ' missing=' + r.recon.missing.length
    + ' unreferenced=' + r.recon.unreferenced.length + ' orphan=' + (r.recon.orphan || []).length
    + ' scanErrors=' + r.recon.scanErrors.length);
  if (r.recon.scanErrors.length) console.error('[apply] 扫描告警：', r.recon.scanErrors.slice(0, 20));
  if (!r.recon.ok) {
    console.error('[apply] 对账不一致（fail-closed），请手工执行 down/056_document_entity.down.sql 回滚');
    process.exit(2);
  }
  console.log('[apply] 完成 ✅');
} catch (e) {
  // P3-8：异常路径明确提示回滚（已提交的组保留，需人工确认）
  console.error('[apply] 迁移异常：', String(e && e.message || e).slice(0, 300));
  console.error('[apply] 请检查后手工执行 down/056_document_entity.down.sql 回滚（或重跑幂等）');
  process.exit(4);
} finally {
  db.close();
}
