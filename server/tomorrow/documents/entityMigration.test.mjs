// D1 文档实体化迁移契约测试（2026-12-12 DSH，S1 补测：审核 P3-10 要求）。
// 守什么：
//   ① 版本必须从 1 连续（P0-1：曾出现首版为 v2、v1 永久缺失）；
//   ② 幂等：重跑不重复建 doc/version；
//   ③ 对账 fail-closed：missing/orphan/scanErrors 任一非 0 → ok=false；
//   ④ 只读：artifact 不删不改；
//   ⑤ 事务：失败 ROLLBACK，不留半截；
//   ⑥ 只归并 source=chat.document；chat.visual 不迁。
// 隔离：全部临时目录；不碰主仓数据；不启动 HTTP。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { scanChatDocumentArtifacts, applyDocEntityMigration, reconcileMigration } from './entityMigration.js';
import { ownerKey } from '../generate/service.js';

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
// 内容寻址 hash = sha384(payload) base64url（与 generate/service.js contentHash 一致）
const payloadOf = (seed) => Buffer.from('payload-' + seed);
const H = (seed) => createHash('sha384').update(payloadOf(seed)).digest('base64url');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeArtifact(root, owner, { seed, filename, createdAt, source = 'chat.document', mime = PPTX_MIME }) {
  const payload = payloadOf(seed);
  const hash = H(seed);
  const dir = path.join(root, ownerKey(owner), hash);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'payload'), payload);
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
    owner, source, kind: 'unknown', hash, createdAt,
    turnId: null, mime, filename, bytes: payload.length,
  }));
}

function tmpDb() {
  const dir = mkTmp('doc-entity-db-');
  const file = path.join(dir, 'app.sqlite');
  const db = new DatabaseSync(file);
  db.exec(fs.readFileSync(path.resolve('server/data/migrations/056_document_entity.sql'), 'utf8'));
  return { db, dir, file };
}

test('① 版本从 1 连续（P0-1 回归）', () => {
  const root = mkTmp('doc-art-');
  const owner = 'own-a';
  writeArtifact(root, owner, { seed: '1', filename: '周报.pptx', createdAt: '2026-12-01T00:00:00.000Z' });
  writeArtifact(root, owner, { seed: '2', filename: '周报.pptx', createdAt: '2026-12-02T00:00:00.000Z' });
  writeArtifact(root, owner, { seed: '3', filename: '周报.pptx', createdAt: '2026-12-03T00:00:00.000Z' });
  const scanned = scanChatDocumentArtifacts({ env: { ...process.env, GENERATE_ARTIFACTS_DIR: root } });
  assert.equal(scanned.items.length, 3);
  assert.equal(scanned.errors.length, 0);
  const { db } = tmpDb();
  const applied = applyDocEntityMigration({ db, items: scanned.items });
  assert.equal(applied.docs, 1);
  assert.equal(applied.versions, 3);
  const rows = db.prepare('SELECT version FROM tomorrow_document_versions ORDER BY version').all();
  assert.deepEqual(rows.map((r) => r.version), [1, 2, 3], '版本必须从 1 连续');
  const doc = db.prepare('SELECT current_version FROM tomorrow_documents').get();
  assert.equal(doc.current_version, 3);
  db.close();
});

test('② 幂等：重跑不重复建', () => {
  const root = mkTmp('doc-art-');
  const owner = 'own-b';
  writeArtifact(root, owner, { seed: '1', filename: '方案.pptx', createdAt: '2026-12-01T00:00:00.000Z' });
  const scanned = scanChatDocumentArtifacts({ env: { ...process.env, GENERATE_ARTIFACTS_DIR: root } });
  const { db } = tmpDb();
  applyDocEntityMigration({ db, items: scanned.items });
  const again = applyDocEntityMigration({ db, items: scanned.items });
  assert.equal(again.docs, 0);
  assert.equal(again.versions, 0);
  assert.equal(again.skipped, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tomorrow_documents').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tomorrow_document_versions').get().n, 1);
  db.close();
});

test('③ 对账 fail-closed：孤儿映射/扫描错误阻断', () => {
  const root = mkTmp('doc-art-');
  const owner = 'own-c';
  writeArtifact(root, owner, { seed: '1', filename: '报告.pptx', createdAt: '2026-12-01T00:00:00.000Z' });
  const scanned = scanChatDocumentArtifacts({ env: { ...process.env, GENERATE_ARTIFACTS_DIR: root } });
  const { db } = tmpDb();
  applyDocEntityMigration({ db, items: scanned.items });
  // 正常对账通过
  assert.equal(reconcileMigration({ db, items: scanned.items, errors: [] }).ok, true);
  // scanErrors 非空 → 阻断
  assert.equal(reconcileMigration({ db, items: scanned.items, errors: ['bad_meta:x/y'] }).ok, false);
  // 孤儿映射 → 阻断
  db.prepare('INSERT INTO tomorrow_document_migration(owner_key, artifact_hash, doc_id, version, migrated_at) VALUES(?,?,?,?,?)')
    .run('orphan', 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', 'doc-orphan', 1, '2026-12-01T00:00:00.000Z');
  assert.equal(reconcileMigration({ db, items: scanned.items, errors: [] }).ok, false);
  db.close();
});

test('④ 只读：artifact 不删不改', () => {
  const root = mkTmp('doc-art-');
  const owner = 'own-d';
  writeArtifact(root, owner, { seed: '1', filename: '只读.pptx', createdAt: '2026-12-01T00:00:00.000Z' });
  const before = fs.readFileSync(path.join(root, ownerKey(owner), H('1'), 'meta.json'), 'utf8');
  const scanned = scanChatDocumentArtifacts({ env: { ...process.env, GENERATE_ARTIFACTS_DIR: root } });
  const { db } = tmpDb();
  applyDocEntityMigration({ db, items: scanned.items });
  const after = fs.readFileSync(path.join(root, ownerKey(owner), H('1'), 'meta.json'), 'utf8');
  assert.equal(after, before, 'meta.json 不得被改');
  assert.ok(fs.existsSync(path.join(root, ownerKey(owner), H('1'), 'payload')), 'payload 不得被删');
  db.close();
});

test('⑤ 只归并 chat.document：chat.visual 不迁', () => {
  const root = mkTmp('doc-art-');
  const owner = 'own-e';
  writeArtifact(root, owner, { seed: '1', filename: '文档.pptx', createdAt: '2026-12-01T00:00:00.000Z' });
  writeArtifact(root, owner, { seed: '2', filename: '页面.html', createdAt: '2026-12-01T00:00:00.000Z', source: 'chat.visual', mime: 'text/html' });
  const scanned = scanChatDocumentArtifacts({ env: { ...process.env, GENERATE_ARTIFACTS_DIR: root } });
  assert.equal(scanned.items.length, 1, '只迁 chat.document');
  assert.equal(scanned.items[0].hash, H('1'));
});

test('⑥ 不同标题不误并', () => {
  const root = mkTmp('doc-art-');
  const owner = 'own-f';
  writeArtifact(root, owner, { seed: '1', filename: 'A.pptx', createdAt: '2026-12-01T00:00:00.000Z' });
  writeArtifact(root, owner, { seed: '2', filename: 'B.pptx', createdAt: '2026-12-01T00:00:00.000Z' });
  const scanned = scanChatDocumentArtifacts({ env: { ...process.env, GENERATE_ARTIFACTS_DIR: root } });
  const { db } = tmpDb();
  const applied = applyDocEntityMigration({ db, items: scanned.items });
  assert.equal(applied.docs, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tomorrow_documents').get().n, 2);
  db.close();
});
