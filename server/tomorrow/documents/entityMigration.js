// D1 文档实体化迁移（2026-12-12 DSH，L4 application）：把旧 artifact 归并成文档实体。
//
// 输入：generate/service 的内容寻址产物目录（主根 + legacy 根），只读 meta.json。
// 规则（S0 v4 §一/§五）：
//   · 只归并 source === 'chat.document'（chat.visual / 其他散件不迁，只列清单）；
//   · 按 (owner, title, format) 分组，组内按 createdAt 升序 → version 1..N；
//   · 幂等：tomorrow_document_migration(owner_key, artifact_hash) 已映射复用，新 hash 追加 max(version)+1；
//   · 每组「建 doc + 写 version + 写映射」同一事务；失败 ROLLBACK，重跑不重复建 doc；
//   · 对账：唯一 (ownerKey, hash) 集合 = 被引用 ∪ 散件；被引用 hash 必须 readArtifact 成功。
//
// 本模块不删不改 artifact；只写 056 的三张表。由 scripts/ops/migrate-doc-entity.mjs 调用。
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { artifactRoot, legacyArtifactRoot, ownerKey, readArtifact } from '../generate/service.js';

const FORMAT_BY_MIME = Object.freeze({
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/pdf': 'pdf',
});

function ownerOfKey(key) {
  try { return Buffer.from(key, 'base64url').toString('utf8'); } catch { return null; }
}

function titleFromFilename(filename) {
  const base = String(filename || '').replace(/\.[A-Za-z0-9]{2,5}$/, '').trim();
  return base || null;
}

/**
 * 扫两个 artifact 根下的 meta.json，返回 chat.document 产物清单。
 * 主根命中优先；同 (ownerKey, hash) 的 legacy 副本忽略（双根去重）。
 * @returns {{items: Array, roots: string[], errors: string[]}}
 */
export function scanChatDocumentArtifacts({ env = process.env } = {}) {
  const roots = [artifactRoot({ env }), legacyArtifactRoot()];
  const seen = new Set();
  const items = [];
  const errors = [];
  for (const root of roots) {
    if (!root || !fs.existsSync(root)) continue;
    for (const keyDir of fs.readdirSync(root, { withFileTypes: true })) {
      if (!keyDir.isDirectory()) continue;
      const key = keyDir.name;
      const owner = ownerOfKey(key);
      if (!owner) { errors.push('bad_owner_key:' + key); continue; }
      const ownerPath = path.join(root, key);
      for (const hashDir of fs.readdirSync(ownerPath, { withFileTypes: true })) {
        if (!hashDir.isDirectory()) continue;
        const hash = hashDir.name;
        if (!/^[A-Za-z0-9_-]{43,64}$/.test(hash)) continue;
        if (seen.has(key + '/' + hash)) continue;
        seen.add(key + '/' + hash);
        const metaPath = path.join(ownerPath, hash, 'meta.json');
        let meta = null;
        try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { errors.push('bad_meta:' + key + '/' + hash); continue; }
        if (!meta || meta.owner !== owner) { errors.push('owner_mismatch:' + key + '/' + hash); continue; }
        if (meta.source !== 'chat.document') continue; // chat.visual / 生成器产物不迁
        const format = FORMAT_BY_MIME[String(meta.mime || '')];
        if (!format) { errors.push('bad_mime:' + key + '/' + hash); continue; }
        const title = titleFromFilename(meta.filename);
        if (!title) { errors.push('bad_filename:' + key + '/' + hash); continue; }
        items.push({
          owner, hash, title, format,
          filename: String(meta.filename),
          createdAt: String(meta.createdAt || new Date(0).toISOString()),
        });
      }
    }
  }
  // P0-2 对账要 fail-closed：被引用的 hash 必须能 readArtifact（owner 校验 + payload 存在）
  for (const it of items) {
    const r = readArtifact(it.owner, it.hash, { env });
    if (!r || !r.ok) errors.push('read_failed:' + ownerKey(it.owner) + '/' + it.hash + ':' + ((r && r.code) || 'unknown'));
  }
  return { items, roots, errors };
}

/**
 * 归并并写库（幂等）。
 * @param {{db: import('node:sqlite').DatabaseSync, items: Array}} args
 * @returns {{docs: number, versions: number, skipped: number, reconciled: boolean, detail: Object}}
 */
export function applyDocEntityMigration({ db, items }) {
  const byGroup = new Map();
  for (const it of items) {
    const key = it.owner + '\u0000' + it.title + '\u0000' + it.format;
    if (!byGroup.has(key)) byGroup.set(key, []);
    byGroup.get(key).push(it);
  }
  let docs = 0;
  let versions = 0;
  let skipped = 0;
  const now = new Date().toISOString();
  const findMapped = db.prepare('SELECT doc_id, version FROM tomorrow_document_migration WHERE owner_key=? AND artifact_hash=?');
  const findActiveDoc = db.prepare("SELECT doc_id, current_version FROM tomorrow_documents WHERE owner_id=? AND title=? AND format=? AND status='active'");
  const findAnyDoc = db.prepare("SELECT doc_id, current_version FROM tomorrow_documents WHERE owner_id=? AND title=? AND format=? ORDER BY created_at LIMIT 1");
  const insertDoc = db.prepare('INSERT INTO tomorrow_documents(doc_id, owner_id, title, format, current_version, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)');
  const insertVersion = db.prepare('INSERT INTO tomorrow_document_versions(doc_id, version, artifact_hash, format, filename, note, created_at) VALUES(?,?,?,?,?,?,?)');
  const bumpCurrent = db.prepare('UPDATE tomorrow_documents SET current_version=?, updated_at=? WHERE doc_id=?');
  const insertMigration = db.prepare('INSERT OR IGNORE INTO tomorrow_document_migration(owner_key, artifact_hash, doc_id, version, migrated_at) VALUES(?,?,?,?,?)');

  for (const [groupKey, group] of byGroup) {
    group.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    const { owner, title, format } = group[0];
    const keyOfOwner = ownerKey(owner);
    db.exec('BEGIN IMMEDIATE');
    try {
      let doc = findActiveDoc.get(owner, title, format) || findAnyDoc.get(owner, title, format) || null;
      if (!doc) {
        const docId = 'doc-' + randomUUID();
        // P0-1：current_version 先落 0，版本从 1 开始递增；循环结束再 bump 到实际最大版本
        insertDoc.run(docId, owner, title, format, 0, 'active', now, now);
        doc = { doc_id: docId, current_version: 0 };
        docs += 1;
      }
      let maxVersion = Number(doc.current_version) || 0;
      for (const it of group) {
        const mapped = findMapped.get(keyOfOwner, it.hash);
        if (mapped) { skipped += 1; continue; }
        const next = maxVersion + 1;
        insertVersion.run(doc.doc_id, next, it.hash, format, it.filename, 'migrated', it.createdAt || now);
        insertMigration.run(keyOfOwner, it.hash, doc.doc_id, next, now);
        maxVersion = next;
        versions += 1;
      }
      if (versions > 0 || docs > 0) bumpCurrent.run(maxVersion, now, doc.doc_id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  const detail = { docs, versions, skipped };
  return { ...detail, reconciled: true, detail };
}

/** 对账：唯一 (ownerKey,hash) 集合 = 被引用 ∪ 散件；被引用 hash 必须存在。 */
export function reconcileMigration({ db, items, errors = [] }) {
  const referenced = new Set();
  for (const row of db.prepare('SELECT owner_key, artifact_hash FROM tomorrow_document_migration').all()) {
    referenced.add(row.owner_key + '/' + row.artifact_hash);
  }
  const all = new Set(items.map((it) => ownerKey(it.owner) + '/' + it.hash));
  const missing = [...referenced].filter((k) => !all.has(k));
  const unreferenced = [...all].filter((k) => !referenced.has(k));
  // P3-9：映射目标必须真实存在（防孤儿映射假一致）
  const orphan = [];
  for (const row of db.prepare('SELECT m.owner_key, m.artifact_hash, m.doc_id, m.version FROM tomorrow_document_migration m').all()) {
    const v = db.prepare('SELECT 1 FROM tomorrow_document_versions WHERE doc_id=? AND version=?').get(row.doc_id, row.version);
    if (!v) orphan.push(row.owner_key + '/' + row.artifact_hash);
  }
  // R-1：零版本文档 = fail（防 current_version=0 空壳）
  const emptyDocs = db.prepare('SELECT doc_id FROM tomorrow_documents WHERE current_version = 0').all().map((r) => r.doc_id);
  const ok = missing.length === 0 && unreferenced.length === 0 && orphan.length === 0
    && emptyDocs.length === 0 && (!Array.isArray(errors) || errors.length === 0);
  return { ok, referenced: referenced.size, scanned: all.size, missing, unreferenced, orphan, emptyDocs, scanErrors: errors };
}
