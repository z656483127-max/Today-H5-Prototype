// 文档/可视化修订底稿的 owner-scoped 内容存储（L3）。
// 背景（2026-12-16）：R9.0 曾把 revisionMarkdown 正文写进 work-artifacts.json；这会破坏
// “work-artifacts 只存元数据、不落正文/敏感原文”的既有隐私契约，也让登记表无限膨胀。
// 这里把正文移出登记表：文件按 owner 隔离、hash 命名，registry 只保留 revisionStored 标记。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const REVISION_MAX_CHARS = 12000;
const HASH_RE = /^[A-Za-z0-9_-]{16,128}$/;
const actorKey = (actor) => createHash('sha256').update(String(actor)).digest('hex').slice(0, 32);

export function revisionsRoot(env = process.env) {
  return env.TOMORROW_REVISIONS_DIR
    || path.join(env.STORE_DATA_DIR || path.join(process.cwd(), 'data'), 'revisions');
}

export function revisionPath(actor, hash, env = process.env) {
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 200) return '';
  if (typeof hash !== 'string' || !HASH_RE.test(hash)) return '';
  return path.join(revisionsRoot(env), actorKey(actor), hash + '.md');
}

export function saveRevisionMarkdown({ actor, hash, markdown, env = process.env } = {}) {
  try {
    const file = revisionPath(actor, hash, env);
    if (!file) return { ok: false, code: 'revision.invalid_input' };
    const text = String(markdown == null ? '' : markdown).trim().slice(0, REVISION_MAX_CHARS);
    if (!text) return { ok: false, code: 'revision.empty' };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // 用临时文件 + rename 原子替换；文件权限只给当前进程用户可读写（Windows 上 mode 位受限，靠目录 ACL）。
    const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
    return { ok: true, hash };
  } catch {
    return { ok: false, code: 'revision.storage_error' };
  }
}

export function readRevisionMarkdown({ actor, hash, env = process.env } = {}) {
  try {
    const file = revisionPath(actor, hash, env);
    if (!file || !fs.existsSync(file)) return '';
    return fs.readFileSync(file, 'utf8').slice(0, REVISION_MAX_CHARS);
  } catch {
    return '';
  }
}
