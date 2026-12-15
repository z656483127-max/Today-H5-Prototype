// 产物登记表（L3 · owner 域 JSON 存储，2026-12-14 工作域契约）：STORE_DATA_DIR/work-artifacts.json。
// 与 routines/store.js 同模式：文件锁（withFileLock）+ 原子写（persistStateAtomic），读路径 fail-closed。
// 只登记元数据（hash/模板/来源数/缺口/归属/version/requestKey）；产物字节仍在 generate/service 内容寻址目录。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const WORK_ARTIFACTS_VERSION = 1;
export const MAX_ARTIFACTS_PER_OWNER = 500;
// P1-D（2026-12-14）产物来源明细（只增字段）：work-artifacts.json 条目可带 sources[] 有界快照。
// 上限：最多 20 条；label ≤120 字、excerpt ≤200 字、source ≤80 字；写入前脱敏（手机号/身份证/银行卡/邮箱/token 样式打码）
// 并压缩空白/控制字符。读端调用同一 sanitize（防手改/旧数据越界）。
export const MAX_ARTIFACT_SOURCES = 20;
export const MAX_SOURCE_LABEL = 120;
export const MAX_SOURCE_EXCERPT = 200;
export const MAX_SOURCE_ID = 120;
export const MAX_SOURCE_SOURCE = 80;
export const MAX_SOURCE_URL = 500;
// R8（2026-12-15，additive）：web = 本轮真实联网研究得到的公开网页来源（外部来源：带 url，不是同 owner 内部实体）。
export const ARTIFACT_SOURCE_TYPES = Object.freeze(['memory', 'task', 'event', 'project', 'metric', 'web', 'unknown']);

export function workArtifactsPath(env = process.env) {
  return env.TOMORROW_WORK_ARTIFACTS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'work-artifacts.json');
}

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;

const clipChars = (v, max) => {
  const s = String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max) : s;
};
// 轻量脱敏：只处理高置信度敏感串，避免误伤普通中文/数字（如「12 月 9 日」「2026-12-14」不受影响）。
export function maskSensitiveText(value, max = MAX_SOURCE_EXCERPT) {
  let s = clipChars(value, Math.max(max * 2, max + 32));
  s = s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => m.slice(0, 1) + '***@' + (m.split('@')[1] || ''));
  s = s.replace(/\b(?:sk|pk|rk|ghp|gho|glpat|xox[baprs]|AKIA)[-_A-Za-z0-9]{10,}\b/g, '[已脱敏]');
  // 只打码「像 token」的长串（32+ 且含数字/下划线/连字符）；普通长英文单词不误伤。
  s = s.replace(/\b(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{32,}\b/g, '[已脱敏]');
  s = s.replace(/(?<!\d)(1[3-9]\d)\d{4}(\d{4})(?!\d)/g, '$1****$2');
  s = s.replace(/(?<!\d)(\d{6})\d{8}(\d{3}[\dXx])(?!\d)/g, '$1********$2');
  s = s.replace(/(?<!\d)(\d{4})\d{8,11}(\d{4})(?!\d)/g, '$1********$2');
  return s.length > max ? s.slice(0, max) : s;
}
function cleanSourceItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawType = typeof raw.type === 'string' ? raw.type.trim().slice(0, 20) : '';
  let type = ARTIFACT_SOURCE_TYPES.includes(rawType) ? rawType : 'unknown';
  let id = clipChars(raw.id != null ? raw.id : (raw.factId != null ? raw.factId : (raw.memoryId != null ? raw.memoryId : '')), MAX_SOURCE_ID);
  let factId = clipChars(raw.factId != null ? raw.factId : '', MAX_SOURCE_ID);
  let memoryId = clipChars(raw.memoryId != null ? raw.memoryId : '', MAX_SOURCE_ID);
  const sourceUrl = cleanSourceUrl(raw.url);
  // R8：声明为 web（或 web: id）却没有合法 http(s) URL 的条目一律丢弃——宁缺勿错，绝不登记假来源。
  if ((rawType === 'web' || id.startsWith('web:')) && !sourceUrl) return null;
  if (!type || type === 'unknown') {
    if (factId || memoryId || id.startsWith('fact-')) type = 'memory';
    else if (id.startsWith('prj-')) type = 'project';
    else if (id.startsWith('task-') || id.startsWith('plan-')) type = 'task';
    else if (id.startsWith('cal-')) type = 'event';
    else if (id.startsWith('metric:')) type = 'metric';
    else if (id.startsWith('web:') || sourceUrl) type = 'web';
  }
  if (type === 'memory') {
    if (!id) id = factId || memoryId;
    if (!factId) factId = id;
    if (!memoryId) memoryId = id;
  }
  if (!id) return null;
  const out = { type, id };
  if (type === 'memory') { out.factId = factId; out.memoryId = memoryId; }
  if (sourceUrl) out.url = sourceUrl;
  const label = maskSensitiveText(raw.label != null ? raw.label : (raw.title != null ? raw.title : ''), MAX_SOURCE_LABEL);
  if (label) out.label = label;
  const excerpt = maskSensitiveText(raw.excerpt != null ? raw.excerpt : '', MAX_SOURCE_EXCERPT);
  if (excerpt) out.excerpt = excerpt;
  const source = maskSensitiveText(raw.source != null ? raw.source : '', MAX_SOURCE_SOURCE);
  if (source) out.source = source;
  return out;
}
// R8：外部网页 URL 清洗（additive）——只收合法 http(s)、去 userinfo/敏感查询参数；脱敏失败（不再是合法 URL）则丢弃。
// 说明：URL 是公开链接，不能整串套 maskSensitiveText（会打坏长数字/哈希路径）；凭证类信息在 userinfo 与敏感 query 名上拦截。
function cleanSourceUrl(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!s || s.length > 1500) return '';
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  if (u.username || u.password) return '';
  u.hash = '';
  for (const k of [...u.searchParams.keys()]) {
    if (/^(?:access_?token|token|auth|authorization|sign|signature|sig|key|api_?key|secret|password|passwd|session|sessionid|sid|cookie|credential)$/i.test(k)) u.searchParams.delete(k);
  }
  let out = u.toString();
  if (out.length > MAX_SOURCE_URL) return '';
  // 双保险：若 URL 里出现明显凭证样式（sk-/ghp_ 等），丢弃而不是落盘。
  if (/\b(?:sk|pk|rk|ghp|gho|glpat|xox[baprs]|AKIA)[-_A-Za-z0-9]{10,}\b/.test(out)) return '';
  return out;
}
/** 把任意来源明细收敛为有界/脱敏的存储形状（≤20 条，按 type:id 去重，保序）。非数组 → []。 */
export function sanitizeArtifactSources(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of list.slice(0, MAX_ARTIFACT_SOURCES * 3)) {
    const item = cleanSourceItem(raw);
    if (!item) continue;
    const key = item.type + ':' + item.id;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= MAX_ARTIFACT_SOURCES) break;
  }
  return out;
}

function readStore(file) {
  if (!fs.existsSync(file)) return { version: WORK_ARTIFACTS_VERSION, items: [] };
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!s || s.version !== WORK_ARTIFACTS_VERSION || !Array.isArray(s.items)) throw new Error('invalid work artifacts store');
  return s;
}
const writeStore = (file, s) => { persistStateAtomic(file, s); return { ok: true }; };

export function listWorkArtifacts(actor, { projectId = null, taskId = null, limit = 50, env = process.env } = {}) {
  if (!validActor(actor)) return fail('artifact.invalid_input', 'actor required');
  try {
    const s = readStore(workArtifactsPath(env));
    const n = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 200) : 50;
    const items = s.items
      .filter((x) => x && x.owner === actor)
      .filter((x) => (projectId ? x.projectId === projectId : true))
      .filter((x) => (taskId ? x.taskId === taskId : true))
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, n);
    return { ok: true, items };
  } catch { return fail('artifact.storage_error', '产物登记表暂时读不了'); }
}

export function findWorkArtifactByRequestKey(actor, requestKey, { env = process.env } = {}) {
  if (!validActor(actor) || typeof requestKey !== 'string' || !requestKey) return { ok: true, entry: null };
  try {
    const s = readStore(workArtifactsPath(env));
    const entry = s.items.find((x) => x && x.owner === actor && x.requestKey === requestKey) || null;
    return { ok: true, entry };
  } catch { return fail('artifact.storage_error', '产物登记表暂时读不了'); }
}

export function getWorkArtifact(actor, hash, { env = process.env } = {}) {
  if (!validActor(actor) || typeof hash !== 'string' || !hash) return fail('artifact.invalid_input', 'actor/hash required');
  try {
    const s = readStore(workArtifactsPath(env));
    const entry = s.items.find((x) => x && x.owner === actor && x.hash === hash) || null;
    return { ok: true, entry };
  } catch { return fail('artifact.storage_error', '产物登记表暂时读不了'); }
}

// 登记（幂等）：同 owner + 同 requestKey 已存在 → 返回既有条目，不重复登记/不覆盖。
export function registerWorkArtifact(entry, { env = process.env } = {}) {
  if (!entry || !validActor(entry.owner) || typeof entry.hash !== 'string' || !/^[A-Za-z0-9_-]{64}$/.test(entry.hash)
    || typeof entry.requestKey !== 'string' || !entry.requestKey) {
    return fail('artifact.invalid_input', 'artifact entry invalid');
  }
  // P1-D：带 sources 明细的登记统一过有界/脱敏（未带的旧调用保持原样，不加字段）。
  const safeEntry = entry.sources !== undefined
    ? { ...entry, sources: sanitizeArtifactSources(entry.sources) }
    : entry;
  const file = workArtifactsPath(env);
  try {
    return withFileLock(file, () => {
      const s = readStore(file);
      const existing = s.items.find((x) => x && x.owner === entry.owner && x.requestKey === entry.requestKey);
      if (existing) return { ok: true, entry: existing, duplicate: true };
      if (s.items.filter((x) => x && x.owner === entry.owner).length >= MAX_ARTIFACTS_PER_OWNER) {
        return fail('artifact.limit', '产物数量已达上限（' + MAX_ARTIFACTS_PER_OWNER + '），先清理旧产物');
      }
      s.items.push(safeEntry);
      writeStore(file, s);
      return { ok: true, entry: safeEntry, duplicate: false };
    }, { waitMs: 3000 });
  } catch { return fail('artifact.storage_error', '产物登记失败'); }
}

// R3（2026-12-15）：按 docId 查同 owner 的既有登记（聊天文档/可视化入产物登记表时「同一文档只登记一条」用：
// 同一文档实体的后续版本、或任务面板/规则分支已登记的同一 docId 不再追加第二行；只读、owner 隔离）。
export function findWorkArtifactByDocId(actor, docId, { env = process.env } = {}) {
  if (!validActor(actor) || typeof docId !== 'string' || !docId) return { ok: true, entry: null };
  try {
    const s = readStore(workArtifactsPath(env));
    const entry = s.items.find((x) => x && x.owner === actor && x.docId === docId) || null;
    return { ok: true, entry };
  } catch { return fail('artifact.storage_error', '产物登记表暂时读不了'); }
}

export default {
  workArtifactsPath, listWorkArtifacts, findWorkArtifactByRequestKey, findWorkArtifactByDocId, getWorkArtifact, registerWorkArtifact,
  maskSensitiveText, sanitizeArtifactSources, MAX_ARTIFACT_SOURCES, MAX_SOURCE_LABEL, MAX_SOURCE_EXCERPT, MAX_SOURCE_URL,
};
