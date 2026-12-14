// D1 文档实体化 · 应用服务（2026-12-12 DSH，L4）。
//
// 编排：校验（未知字段/长度）→ 渲染文档 → 存内容寻址产物 → 写文档实体（新建/新版本/恢复）。
// 口径（S0 v4）：
//   · 改文档 = 新版本（append-only），标题不变；改名走 rename；
//   · 恢复 = 新版本指向旧版本的 artifact（内容复刻），note=restoredFrom=v；
//   · 未知字段在 service 层拒绝（parseJsonObject 只管 400/413，不管字段白名单）；
//   · 失败返回显式 {ok:false, code, status}，由路由转错误信封。
import { renderDocument } from './service.js';
import { persistChatArtifact } from '../generate/service.js';
import { DOC_FORMATS, isDocId, isFormat, normalizeTitle } from './entityContract.js';
import { createMessageStore } from '../messageStore.js';
import { appendVersion, createDocWithFirstVersion, getDoc, getVersion, listDocs, renameDoc, setStatus } from './entityStore.js';

export const ENTITY_SOURCE = 'chat.document';
const MARKDOWN_MAX = 20000;
const NOTE_MAX = 200;

const fail = (code, message, status = 400) => ({ ok: false, code, message, status });

/** 未知字段拒绝（不把多余字段静默吞掉）。 */
export function unknownKeys(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return [];
  return Object.keys(body).filter((k) => !allowed.includes(k));
}

const pick = (body, keys) => keys.reduce((acc, k) => { if (body && Object.hasOwn(body, k)) acc[k] = body[k]; return acc; }, {});

/**
 * 新建文档（渲染 v1）。
 * @returns {{ok:true, doc, version:1}|{ok:false, code, message, status}}
 */
export async function createDocument({ owner, body } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  const bad = unknownKeys(body, ['format', 'title', 'markdown', 'note', 'conversationId', 'taskId', 'projectId']);
  if (bad.length) return fail('doc.invalid_input', '不认识的字段：' + bad.join(','));
  if (typeof body?.format !== 'string' || !isFormat(body.format)) return fail('doc.invalid_format', '格式不支持（支持 ' + DOC_FORMATS.join('/') + '）');
  const title = normalizeTitle(body?.title);
  if (!title) return fail('doc.invalid_title', '标题不能为空');
  const markdown = typeof body?.markdown === 'string' ? body.markdown : '';
  if (!markdown.trim()) return fail('doc.empty_content', '正文不能为空', 422);
  if (markdown.length > MARKDOWN_MAX) return fail('doc.too_large', '正文过长', 413);
  const rendered = await renderDocument({ format: body.format, title, markdown });
  if (!rendered.ok) return { ok: false, code: rendered.code || 'documents.render_failed', message: rendered.message || '文档生成失败', status: rendered.status || 500 };
  const stored = persistChatArtifact({
    owner,
    source: ENTITY_SOURCE,
    mime: rendered.mime,
    filename: rendered.filename,
    bytes: rendered.buffer,
  });
  if (!stored.ok) return fail('doc.artifact_failed', stored.message || '产物保存失败', 500);
  const hash = stored.meta?.hash || stored.artifact?.hash;
  const saved = createDocWithFirstVersion({ owner, title, format: body.format, artifactHash: hash, filename: rendered.filename, note: body?.note });
  if (!saved.ok) return { ...saved, status: saved.code === 'doc.title_conflict' ? 409 : 500 };
  // P0-1 写侧归属（R7.1，additive）：新文档实体登记进 work-artifacts（docId 外键），让「新建文档 → coverage」的
  // document.registration 达标；同时把调用方给出的真实归属锚点（conversationId/taskId/projectId）带给登记，
  // 让 artifact.anchor 也可解析——不猜、不硬挂：会话须同 owner 真实有消息，task/project 由 registerChatArtifact 校验存在/同 owner。
  // 无锚点上下文时仍登记（docId 可查），但 artifact.anchor 为空需调用方补真实上下文或由规则侧裁决。登记失败 fail-open。
  let anchorConversationId = null;
  if (typeof body.conversationId === 'string' && body.conversationId.trim()) {
    try {
      const cid = body.conversationId.trim().slice(0, 100);
      const listed = createMessageStore().list({ actor: owner, conversationId: cid, limit: 1 });
      if (listed && listed.ok && Array.isArray(listed.items) && listed.items.length > 0) anchorConversationId = cid;
    } catch { anchorConversationId = null; }
  }
  const anchorTaskId = typeof body.taskId === 'string' && body.taskId.trim() ? body.taskId.trim().slice(0, 160) : null;
  const anchorProjectId = typeof body.projectId === 'string' && body.projectId.trim() ? body.projectId.trim().slice(0, 160) : null;
  try {
    const { registerChatArtifact } = await import('../application/chatArtifactRegistry.js');
    const reg = registerChatArtifact({
      actor: owner, kind: 'document', source: ENTITY_SOURCE, hash, title,
      filename: rendered.filename, downloadUrl: stored.artifact && stored.artifact.downloadUrl,
      docId: saved.doc.docId, docVersion: saved.version, nowMs: Date.now(),
      ...(anchorConversationId ? { conversationId: anchorConversationId } : {}),
      ...(anchorTaskId ? { taskId: anchorTaskId } : {}),
      ...(anchorProjectId ? { projectId: anchorProjectId } : {}),
    });
    if (!reg || reg.ok !== true) console.warn('[documents] entity.register_failed:', JSON.stringify({ code: reg && reg.code }));
  } catch { /* 登记失败不影响文档创建 */ }
  return { ok: true, doc: saved.doc, version: saved.version, artifactHash: hash, filename: rendered.filename };
}

/**
 * 追加新版本（改文档 = 改正文；标题不变）。
 * @returns {{ok:true, doc, version}|{ok:false,...}}
 */
export async function updateDocument({ owner, docId, body } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  if (!isDocId(docId)) return fail('doc.not_found', '文档不存在', 404);
  const bad = unknownKeys(body, ['markdown', 'note', 'format']);
  if (bad.length) return fail('doc.invalid_input', '不认识的字段：' + bad.join(','));
  if (body && Object.hasOwn(body, 'format')) return fail('doc.format_immutable', '文档格式不可修改（如需换格式请新建文档）');
  const current = getDoc({ owner, docId });
  if (!current.ok) return { ...current, status: current.code === 'doc.gone' ? 410 : 404 };
  const markdown = typeof body?.markdown === 'string' ? body.markdown : '';
  if (!markdown.trim()) return fail('doc.empty_content', '正文不能为空', 422);
  if (markdown.length > MARKDOWN_MAX) return fail('doc.too_large', '正文过长', 413);
  const { doc } = current;
  const rendered = await renderDocument({ format: doc.format, title: doc.title, markdown });
  if (!rendered.ok) return { ok: false, code: rendered.code || 'documents.render_failed', message: rendered.message || '文档生成失败', status: rendered.status || 500 };
  const stored = persistChatArtifact({
    owner, source: ENTITY_SOURCE, mime: rendered.mime, filename: rendered.filename, bytes: rendered.buffer,
  });
  if (!stored.ok) return fail('doc.artifact_failed', stored.message || '产物保存失败', 500);
  const hash = stored.meta?.hash || stored.artifact?.hash;
  const note = typeof body?.note === 'string' ? body.note.slice(0, NOTE_MAX) : null;
  const saved = appendVersion({ owner, docId, artifactHash: hash, filename: rendered.filename, format: doc.format, note });
  if (!saved.ok) return { ...saved, status: saved.code === 'doc.not_found' ? 404 : saved.code === 'doc.gone' ? 410 : 500 };
  return { ok: true, doc: saved.doc, version: saved.version, artifactHash: hash, filename: rendered.filename };
}

/**
 * 恢复某版本（append-only：新版本指向旧版本 artifact，内容复刻）。
 */
export function restoreVersion({ owner, docId, version, body } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  const bad = unknownKeys(body, ['note']);
  if (bad.length) return fail('doc.invalid_input', '不认识的字段：' + bad.join(','));
  const v = getVersion({ owner, docId, version });
  if (!v.ok) return { ...v, status: v.code === 'doc.gone' ? 410 : 404 };
  const note = 'restoredFrom=' + v.version.version;
  const saved = appendVersion({
    owner, docId,
    artifactHash: v.version.artifactHash,
    filename: v.version.filename,
    format: v.version.format,
    note: typeof body?.note === 'string' ? (body.note.slice(0, NOTE_MAX) + '; ' + note) : note,
  });
  if (!saved.ok) return { ...saved, status: saved.code === 'doc.not_found' ? 404 : saved.code === 'doc.gone' ? 410 : 500 };
  return { ok: true, doc: saved.doc, version: saved.version, restoredFrom: v.version.version };
}

/**
 * 聊天/工具生成的产物 → 文档实体（S5 接入，加性：失败不阻断生成结果）。
 * 带 docId → 该文档追加新版本；不带 → 同标题 active 文档追加版本，没有则新建文档。
 * 不重新渲染（产物已生成，直接复用 artifactHash）。
 * @returns {{ok:true, docId, version}|{ok:false, code, message}}
 */
export function persistToEntity({ owner, format, title, artifactHash, filename, docId = null } = {}) {
  // 开关（加性）：TOMORROW_DOC_ENTITY=0 → 不实体化（旧行为：每次新文件），返回 skipped 供调用方判断
  if (process.env.TOMORROW_DOC_ENTITY === '0') return { ok: true, skipped: true };
  if (!owner || !isFormat(format) || typeof artifactHash !== 'string' || !artifactHash) {
    return fail('doc.invalid_input', '实体化参数不完整');
  }
  const t = normalizeTitle(title);
  if (docId) {
    const r = appendVersion({ owner, docId, artifactHash, filename: filename || docFile(filename, title, format), format });
    return r.ok ? { ok: true, docId, version: r.version } : r;
  }
  if (!t) return fail('doc.invalid_title', '标题为空');
  const existing = listDocs({ owner, status: 'active' });
  if (existing.ok) {
    const hit = existing.items.find((d) => d.title === t && d.format === format);
    if (hit) {
      const r = appendVersion({ owner, docId: hit.docId, artifactHash, filename: filename || docFile(filename, title, format), format });
      return r.ok ? { ok: true, docId: hit.docId, version: r.version } : r;
    }
  }
  const saved = createDocWithFirstVersion({ owner, title: t, format, artifactHash, filename: filename || docFile(filename, title, format) });
  return saved.ok ? { ok: true, docId: saved.doc.docId, version: saved.version } : saved;
}

function docFile(rawFilename, title, format) {
  if (typeof rawFilename === 'string' && rawFilename) return rawFilename;
  const t = normalizeTitle(title) || '文档';
  return t + '.' + format;
}

/** 读某版本（L5 不直连 L3：统一经 service）。 */
export function getDocumentVersion({ owner, docId, version } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  const r = getVersion({ owner, docId, version });
  return r.ok ? r : { ...r, status: r.code === 'doc.gone' ? 410 : 404 };
}

/** 列表（默认 active）。 */
export function listDocuments({ owner, status = 'active' } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  return listDocs({ owner, status });
}

/** 详情（含版本列表）；deleted → 410。 */
export function getDocument({ owner, docId } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  const r = getDoc({ owner, docId });
  return r.ok ? r : { ...r, status: r.code === 'doc.gone' ? 410 : 404 };
}

/** 改名 / 归档。 */
export function patchDocument({ owner, docId, body } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  const bad = unknownKeys(body, ['title', 'status']);
  if (bad.length) return fail('doc.invalid_input', '不认识的字段：' + bad.join(','));
  if (!body || (!Object.hasOwn(body, 'title') && !Object.hasOwn(body, 'status'))) return fail('doc.invalid_input', '需要 title 或 status');
  if (Object.hasOwn(body, 'title')) {
    const r = renameDoc({ owner, docId, title: body.title });
    if (!r.ok) return { ...r, status: r.code === 'doc.title_conflict' ? 409 : r.code === 'doc.gone' ? 410 : 404 };
    if (!Object.hasOwn(body, 'status')) return r;
  }
  if (Object.hasOwn(body, 'status')) {
    const r = setStatus({ owner, docId, status: body.status });
    if (!r.ok) return { ...r, status: r.code === 'doc.title_conflict' ? 409 : r.code === 'doc.gone' ? 410 : 404 };
    return r;
  }
  return getDocument({ owner, docId });
}

/** 软删（deleted 终态）。 */
export function deleteDocument({ owner, docId } = {}) {
  if (!owner) return fail('doc.owner_required', '缺少 owner', 401);
  const r = setStatus({ owner, docId, status: 'deleted' });
  if (!r.ok) return { ...r, status: r.code === 'doc.not_found' ? 404 : r.code === 'doc.gone' ? 410 : 400 };
  return { ok: true, doc: r.doc };
}
