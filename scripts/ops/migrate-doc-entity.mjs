// D1 文档实体化迁移 CLI（2026-12-12 DSH）。
// 用法：
//   STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-doc-entity.mjs            # dry-run（默认，副本 DB）
//   STORE_DATA_DIR=<数据目录> node scripts/ops/migrate-doc-entity.mjs --apply    # 真实库（先备份 + 对账）
//
// 安全（S0 v4 §一/§二）：
//   · dry-run：复制 data/app.sqlite 到临时目录 → 在副本上跑 056 建表 + 归并 + 对账，不碰真实库；
//   · --apply：先要求已备份（检查 .bak 存在或用户显式 --no-backup-check），执行归并 + 对账，失败提示手工 down；
//   · artifact 只读（经 generate/service API），不删不改。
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
const apply = process.argv.includes('--apply');

function ensureTables(db) {
  // 只应用 056（幂等 CREATE IF NOT EXISTS）；迁移器正常启动也会跑，这里为副本/独立执行兜底。
  const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, '056_document_entity.sql'), 'utf8');
  db.exec(sql);
}

function run(db) {
  const scanned = scanChatDocumentArtifacts({ env: process.env });
  ensureTables(db);
  const applied = applyDocEntityMigration({ db, items: scanned.items });
  const recon = reconcileMigration({ db, items: scanned.items, errors: scanned.errors });
  return { scanned: scanned.items.length, ...applied, recon };
}

if (!fs.existsSync(SRC_DB)) {
  console.error('找不到 app.sqlite：', SRC_DB);
  process.exit(1);
}

if (!apply) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'doc-entity-migrate-'));
  const tmpDb = path.join(tmpDir, 'app.sqlite');
  fs.copyFileSync(SRC_DB, tmpDb);
  const db = new DatabaseSync(tmpDb);
  try {
    const r = run(db);
    console.log('[dry-run] 扫描 chat.document 产物：', r.scanned);
    console.log('[dry-run] 归并：docs=' + r.docs + ' versions=' + r.versions + ' skipped=' + r.skipped);
    console.log('[dry-run] 对账：referenced=' + r.recon.referenced + ' scanned=' + r.recon.scanned
      + ' missing=' + r.recon.missing.length + ' unreferenced=' + r.recon.unreferenced.length);
    if (r.recon.scanErrors.length) console.log('[dry-run] 扫描告警：', r.recon.scanErrors.slice(0, 10));
    console.log(r.recon.ok ? '[dry-run] 对账一致 ✅（副本：' + tmpDir + '）' : '[dry-run] 对账不一致 ❌');
    process.exit(r.recon.ok ? 0 : 2);
  } finally {
    db.close();
  }
}

// --apply：真实库
const backupHint = SRC_DB + '.bak';
if (!fs.existsSync(backupHint) && !process.argv.includes('--no-backup-check')) {
  console.error('--apply 前请先备份（或加 --no-backup-check）：建议 node scripts/backup-db.mjs');
  process.exit(1);
}
const db = new DatabaseSync(SRC_DB);
try {
  const r = run(db);
  console.log('[apply] 扫描：', r.scanned, '| docs=' + r.docs + ' versions=' + r.versions + ' skipped=' + r.skipped);
  console.log('[apply] 对账：referenced=' + r.recon.referenced + ' missing=' + r.recon.missing.length + ' unreferenced=' + r.recon.unreferenced.length);
  if (!r.recon.ok) {
    console.error('[apply] 对账不一致，请手工执行 down/056_document_entity.down.sql 回滚');
    process.exit(2);
  }
  console.log('[apply] 完成 ✅');
} finally {
  db.close();
}
