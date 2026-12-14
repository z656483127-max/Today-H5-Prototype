// 产物登记表（L3 · owner 域 JSON 存储，2026-12-14 工作域契约）：STORE_DATA_DIR/work-artifacts.json。
// 与 routines/store.js 同模式：文件锁（withFileLock）+ 原子写（persistStateAtomic），读路径 fail-closed。
// 只登记元数据（hash/模板/来源数/缺口/归属/version/requestKey）；产物字节仍在 generate/service 内容寻址目录。
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from './fileLock.js';
import { persistStateAtomic } from '../../lib/atomicJson.js';

export const WORK_ARTIFACTS_VERSION = 1;
export const MAX_ARTIFACTS_PER_OWNER = 500;

export function workArtifactsPath(env = process.env) {
  return env.TOMORROW_WORK_ARTIFACTS_PATH
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'work-artifacts.json');
}

const fail = (code, message) => ({ ok: false, code, message });
const validActor = (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 200;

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
  const file = workArtifactsPath(env);
  try {
    return withFileLock(file, () => {
      const s = readStore(file);
      const existing = s.items.find((x) => x && x.owner === entry.owner && x.requestKey === entry.requestKey);
      if (existing) return { ok: true, entry: existing, duplicate: true };
      if (s.items.filter((x) => x && x.owner === entry.owner).length >= MAX_ARTIFACTS_PER_OWNER) {
        return fail('artifact.limit', '产物数量已达上限（' + MAX_ARTIFACTS_PER_OWNER + '），先清理旧产物');
      }
      s.items.push(entry);
      writeStore(file, s);
      return { ok: true, entry, duplicate: false };
    }, { waitMs: 3000 });
  } catch { return fail('artifact.storage_error', '产物登记失败'); }
}

export default { workArtifactsPath, listWorkArtifacts, findWorkArtifactByRequestKey, getWorkArtifact, registerWorkArtifact };
