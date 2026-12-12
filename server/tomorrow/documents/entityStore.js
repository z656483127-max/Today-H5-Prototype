// D1 文档实体化 · 存储层（2026-12-12 DSH，L3，migration 056）。
//
// 三张表：tomorrow_documents（文档身份）/ tomorrow_document_versions（版本快照）/ tomorrow_document_migration（迁移映射）。
// 关键口径（S0 v4）：
//   · 同标题只允许一个 active（唯一索引 WHERE status='active'）；归档/删除释放唯一位；
//   · 版本单调递增，current_version 恒为最大版本（恢复 = append-only 新版本）；
//   · versions 表无 owner_id → 所有 versions 查询 JOIN documents 过滤 owner（跨 owner 一律 not_found）；
//   · 事务：BEGIN IMMEDIATE 包住「取 max(version) → 插 version → 更新 current_version」；并发唯一冲突 → conflict。
// 只由 L4 entityService 调用；读失败/写失败都返回显式错误码，不静默丢。
import { randomUUID } from 'node:crypto';
import { ensureSqlite } from '../../store/sqlite.js';
import { isDocId, isFormat, isStatus, normalizeTitle, nextVersion, transitionStatus } from './entityContract.js';

export const DOCS_TABLE = 'tomorrow_documents';
export const VERSIONS_TABLE = 'tomorrow_document_versions';

const fail = (code, message) => ({ ok: false, code, message });
const nowIso = () => new Date().toISOString();

function mapDoc(row) {
  if (!row) return null;
  return {
    docId: row.doc_id,
    ownerId: row.owner_id,
    title: row.title,
    format: row.format,
    currentVersion: Number(row.current_version),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapVersion(row) {
  if (!row) return null;
  return {
    docId: row.doc_id,
    version: Number(row.version),
    artifactHash: row.artifact_hash,
    format: row.format,
    filename: row.filename,
    note: row.note || null,
    createdAt: row.created_at,
  };
}

function db() {
  return ensureSqlite();
}

/** 列表：按 docId 聚合（每个文档一行 = 当前版本）。默认只返 active；可指定 status。 */
export function listDocs({ owner, status = 'active' } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner');
  if (!isStatus(status)) return fail('doc.invalid_status', '状态非法');
  const rows = db().prepare(
    'SELECT * FROM tomorrow_documents WHERE owner_id=? AND status=? ORDER BY updated_at DESC, doc_id'
  ).all(owner, status);
  return { ok: true, items: rows.map(mapDoc), count: rows.length };
}

/** 读文档详情（含版本列表）；跨 owner / 不存在 → not_found；deleted → gone。 */
export function getDoc({ owner, docId } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner');
  if (!isDocId(docId)) return fail('doc.not_found', '文档不存在');
  const row = db().prepare('SELECT * FROM tomorrow_documents WHERE doc_id=? AND owner_id=?').get(docId, owner);
  if (!row) return fail('doc.not_found', '文档不存在');
  if (row.status === 'deleted') return fail('doc.gone', '文档已删除');
  const versions = db().prepare(
    'SELECT v.* FROM tomorrow_document_versions v JOIN tomorrow_documents d ON d.doc_id=v.doc_id AND d.owner_id=? WHERE v.doc_id=? ORDER BY v.version DESC'
  ).all(owner, docId);
  return { ok: true, doc: mapDoc(row), versions: versions.map(mapVersion) };
}

/** 新建文档 + 首个版本（v1），同一事务。同标题已有 active → 转为新版本（upsert 语义由 service 决定，这里只报 conflict）。 */
export function createDocWithFirstVersion({ owner, title, format, artifactHash, filename, note = null } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner');
  const t = normalizeTitle(title);
  if (!t) return fail('doc.invalid_title', '标题不能为空');
  if (!isFormat(format)) return fail('doc.invalid_format', '格式不支持');
  if (typeof artifactHash !== 'string' || !artifactHash) return fail('doc.invalid_artifact', '缺少产物');
  const now = nowIso();
  const docId = 'doc-' + randomUUID();
  const conn = db();
  conn.exec('BEGIN IMMEDIATE');
  try {
    const existing = conn.prepare(
      "SELECT doc_id FROM tomorrow_documents WHERE owner_id=? AND title=? AND format=? AND status='active'"
    ).get(owner, t, format);
    if (existing) {
      conn.exec('ROLLBACK');
      return { ok: false, code: 'doc.title_conflict', message: '同标题文档已存在', existingDocId: existing.doc_id };
    }
    conn.prepare(
      'INSERT INTO tomorrow_documents(doc_id, owner_id, title, format, current_version, status, created_at, updated_at) VALUES(?,?,?,?,?,?,?,?)'
    ).run(docId, owner, t, format, 1, 'active', now, now);
    conn.prepare(
      'INSERT INTO tomorrow_document_versions(doc_id, version, artifact_hash, format, filename, note, created_at) VALUES(?,?,?,?,?,?,?)'
    ).run(docId, 1, artifactHash, format, filename || t + '.' + format, note, now);
    conn.exec('COMMIT');
  } catch (e) {
    try { conn.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
    if (/UNIQUE constraint failed/i.test(String(e && e.message || e))) return fail('doc.title_conflict', '同标题文档已存在');
    return fail('doc.storage_error', '文档创建失败');
  }
  return { ok: true, doc: mapDoc(conn.prepare('SELECT * FROM tomorrow_documents WHERE doc_id=?').get(docId)), version: 1 };
}

/** 追加新版本（append-only）：BEGIN IMMEDIATE 取 max(version)+1 → 插入 → 更新 current_version。 */
export function appendVersion({ owner, docId, artifactHash, filename, format, note = null } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner');
  if (!isDocId(docId)) return fail('doc.not_found', '文档不存在');
  if (typeof artifactHash !== 'string' || !artifactHash) return fail('doc.invalid_artifact', '缺少产物');
  const conn = db();
  conn.exec('BEGIN IMMEDIATE');
  try {
    const doc = conn.prepare('SELECT * FROM tomorrow_documents WHERE doc_id=? AND owner_id=?').get(docId, owner);
    if (!doc) { conn.exec('ROLLBACK'); return fail('doc.not_found', '文档不存在'); }
    if (doc.status === 'deleted') { conn.exec('ROLLBACK'); return fail('doc.gone', '文档已删除'); }
    const fmt = format && isFormat(format) ? format : doc.format;
    const max = conn.prepare('SELECT MAX(version) AS m FROM tomorrow_document_versions WHERE doc_id=?').get(docId);
    const version = nextVersion(max && max.m);
    const now = nowIso();
    conn.prepare(
      'INSERT INTO tomorrow_document_versions(doc_id, version, artifact_hash, format, filename, note, created_at) VALUES(?,?,?,?,?,?,?)'
    ).run(docId, version, artifactHash, fmt, filename || doc.title + '.' + fmt, note, now);
    conn.prepare('UPDATE tomorrow_documents SET current_version=?, updated_at=? WHERE doc_id=?').run(version, now, docId);
    conn.exec('COMMIT');
    return { ok: true, doc: mapDoc({ ...doc, current_version: version, updated_at: now }), version };
  } catch (e) {
    try { conn.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
    if (/UNIQUE constraint failed/i.test(String(e && e.message || e))) return fail('doc.version_conflict', '并发写入冲突，请重试');
    return fail('doc.storage_error', '版本写入失败');
  }
}

/** 改名（docId 不变）；目标 title+format 已有 active → conflict。 */
export function renameDoc({ owner, docId, title } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner');
  if (!isDocId(docId)) return fail('doc.not_found', '文档不存在');
  const t = normalizeTitle(title);
  if (!t) return fail('doc.invalid_title', '标题不能为空');
  const conn = db();
  conn.exec('BEGIN IMMEDIATE');
  try {
    const doc = conn.prepare('SELECT * FROM tomorrow_documents WHERE doc_id=? AND owner_id=?').get(docId, owner);
    if (!doc) { conn.exec('ROLLBACK'); return fail('doc.not_found', '文档不存在'); }
    if (doc.status === 'deleted') { conn.exec('ROLLBACK'); return fail('doc.gone', '文档已删除'); }
    if (doc.status === 'active' && t !== doc.title) {
      const clash = conn.prepare(
        "SELECT doc_id FROM tomorrow_documents WHERE owner_id=? AND title=? AND format=? AND status='active' AND doc_id<>?"
      ).get(owner, t, doc.format, docId);
      if (clash) { conn.exec('ROLLBACK'); return fail('doc.title_conflict', '同标题文档已存在'); }
    }
    conn.prepare('UPDATE tomorrow_documents SET title=?, updated_at=? WHERE doc_id=?').run(t, nowIso(), docId);
    conn.exec('COMMIT');
    return { ok: true, doc: mapDoc(conn.prepare('SELECT * FROM tomorrow_documents WHERE doc_id=?').get(docId)) };
  } catch {
    try { conn.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
    return fail('doc.storage_error', '改名失败');
  }
}

/** 状态变更：active↔archived；deleted 终态（→ gone）。 */
export function setStatus({ owner, docId, status } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner');
  if (!isDocId(docId)) return fail('doc.not_found', '文档不存在');
  const conn = db();
  conn.exec('BEGIN IMMEDIATE');
  try {
    const doc = conn.prepare('SELECT * FROM tomorrow_documents WHERE doc_id=? AND owner_id=?').get(docId, owner);
    if (!doc) { conn.exec('ROLLBACK'); return fail('doc.not_found', '文档不存在'); }
    const target = transitionStatus(doc.status, status);
    if (!target) { conn.exec('ROLLBACK'); return fail('doc.gone', '文档已删除或状态非法'); }
    if (target === 'active' && doc.status === 'archived') {
      const clash = conn.prepare(
        "SELECT doc_id FROM tomorrow_documents WHERE owner_id=? AND title=? AND format=? AND status='active' AND doc_id<>?"
      ).get(owner, doc.title, doc.format, docId);
      if (clash) { conn.exec('ROLLBACK'); return fail('doc.title_conflict', '同标题已有 active 文档'); }
    }
    conn.prepare('UPDATE tomorrow_documents SET status=?, updated_at=? WHERE doc_id=?').run(target, nowIso(), docId);
    conn.exec('COMMIT');
    return { ok: true, doc: mapDoc(conn.prepare('SELECT * FROM tomorrow_documents WHERE doc_id=?').get(docId)) };
  } catch {
    try { conn.exec('ROLLBACK'); } catch { /* 回滚失败不掩盖原始错误 */ }
    return fail('doc.storage_error', '状态变更失败');
  }
}

/** 读某版本（owner 通过 JOIN 过滤）；deleted → gone。 */
export function getVersion({ owner, docId, version } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner');
  if (!isDocId(docId)) return fail('doc.not_found', '文档不存在');
  const v = Number(version);
  if (!Number.isInteger(v) || v < 1) return fail('doc.invalid_version', '版本号非法');
  const req = db().prepare(
    'SELECT d.status, v.* FROM tomorrow_document_versions v JOIN tomorrow_documents d ON d.doc_id=v.doc_id AND d.owner_id=? WHERE v.doc_id=? AND v.version=?'
  ).get(owner, docId, v);
  if (!req) return fail('doc.not_found', '版本不存在');
  if (req.status === 'deleted') return fail('doc.gone', '文档已删除');
  return { ok: true, version: mapVersion(req), docStatus: req.status };
}
