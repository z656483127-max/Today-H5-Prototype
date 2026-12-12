// D1 文档实体化 · 共享契约（2026-12-12 DSH，L1 shared-contract）。
// 纯函数、零 IO：格式白名单 / 标题归一 / docId 校验 / 版本推进 / 状态机 / 文件名。
// 被 L3 entityStore、L4 entityService、L5 路由与前端共用同一口径（不各写一套）。
export const DOC_FORMATS = Object.freeze(['pptx', 'docx', 'xlsx', 'pdf']);
export const DOC_STATUSES = Object.freeze(['active', 'archived', 'deleted']);
export const DOC_MIME = Object.freeze({
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
});
export const DOC_EXT = Object.freeze({ pptx: 'pptx', docx: 'docx', xlsx: 'xlsx', pdf: 'pdf' });
export const TITLE_MAX = 120;
export const DOC_ID_RE = /^doc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const isFormat = (value) => DOC_FORMATS.includes(value);
export const isStatus = (value) => DOC_STATUSES.includes(value);
export const isDocId = (value) => typeof value === 'string' && DOC_ID_RE.test(value);

/** 标题归一：trim、去尾部扩展名、压缩空白、限长。空 → null。 */
export function normalizeTitle(value) {
  if (typeof value !== 'string') return null;
  const t = value.trim().replace(/\.[A-Za-z0-9]{2,5}$/, '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > TITLE_MAX) return null;
  return t;
}

/** 版本推进：恢复/新版本都是 append-only，current_version 恒为最大版本。 */
export function nextVersion(currentVersion) {
  const n = Number(currentVersion);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) + 1 : 1;
}

/** 状态机：active ↔ archived；deleted 终态（不可回退）。返回目标状态或 null（非法转移）。 */
export function transitionStatus(from, to) {
  if (!isStatus(from) || !isStatus(to)) return null;
  if (from === 'deleted') return null; // 终态
  if (to === 'deleted') return 'deleted';
  if (from === 'active' && to === 'archived') return 'archived';
  if (from === 'archived' && to === 'active') return 'active';
  return from === to ? from : null;
}

/** 同一文档的产物文件名：标题 + 扩展名（版本不进文件名，避免"同名旧版并存"）。 */
export function docFilename(title, format) {
  const t = normalizeTitle(title);
  if (!t || !isFormat(format)) return null;
  return t + '.' + DOC_EXT[format];
}
