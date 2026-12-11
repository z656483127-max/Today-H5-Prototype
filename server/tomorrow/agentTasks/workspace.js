// 后台任务·运行工作区（E1 第 5 项，2026-12-11；对齐 Today `/tmp/task-agent-runs/<uuid>/work`）【L3】
// 每次运行一个独立临时目录：<root>/<runId>/work/ 放产物，<root>/<runId>/run.json 记元数据。
//   · 结束清理：服务端 run 的 finally 删掉整个 run 目录（成功 / 失败 / 停止 / 停下来等他回答都清）；
//   · 断线不丢：生命周期绑在服务端 run 上，不绑 HTTP 请求；客户端断开不删，本进程在跑的目录永不被清扫；
//   · 并发不串：每次运行一个 uuid 目录；写入限制在 work/ 内，拒绝 ../、绝对路径、符号链接穿透；
//   · 崩溃遗留：进程内首次建目录时顺带清扫超过保留期（默认 1 小时）的旧目录，10 分钟内最多一次；
//   · 大小上限：默认 64 MiB（可配），超限写入显式失败（workspace.too_large），不截断、不静默。
// 失败口径：建目录失败不算任务失败（调用方 fail-open：workspace=null）；写入 / 读取 / 清扫失败只返回错误码，不抛。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const TASK_WORKSPACE_DIR_NAME = 'task-agent-runs';
export const TASK_WORKSPACE_DEFAULT_MAX_BYTES = 64 * 1024 * 1024;
export const TASK_WORKSPACE_DEFAULT_RETAIN_MS = 60 * 60 * 1000;
export const TASK_WORKSPACE_MAX_FILES = 256;
export const TASK_WORKSPACE_MAX_DEPTH = 8;
const SWEEP_MIN_INTERVAL_MS = 10 * 60 * 1000;
const RESERVED_NAMES = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const BAD_NAME_CHARS = /[\u0000-\u001f<>:"|?*]/;

const fail = (code, message) => ({ ok: false, code, message });
const active = new Set(); // 本进程里还开着的工作区 runId：清扫永远跳过它们（断线/重连期间不误删）
const lastSweep = new Map(); // root → 上次清扫时间（懒清扫节流）

const positiveInt = (value, fallback, min, max) => {
  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
};
const dataBytes = (data) => (Buffer.isBuffer(data) ? data.length : Buffer.byteLength(String(data == null ? '' : data), 'utf8'));

// TOMORROW_TASK_WORKSPACE=0 显式关；其余（含未设）按默认开——工作区是内部行为，不改变用户可见输出。
export function taskWorkspaceEnabled(env = process.env) {
  return String((env && env.TOMORROW_TASK_WORKSPACE) || '').trim() !== '0';
}

export function taskWorkspaceRoot(env = process.env) {
  const configured = String((env && env.TOMORROW_TASK_WORKSPACE_DIR) || '').trim();
  return configured || path.join(os.tmpdir(), TASK_WORKSPACE_DIR_NAME);
}

export function taskWorkspaceLimits(env = process.env) {
  return {
    maxBytes: positiveInt(env && env.TOMORROW_TASK_WORKSPACE_MAX_BYTES, TASK_WORKSPACE_DEFAULT_MAX_BYTES, 1, 2 ** 40),
    retainMs: positiveInt(env && env.TOMORROW_TASK_WORKSPACE_RETAIN_MS, TASK_WORKSPACE_DEFAULT_RETAIN_MS, 1000, 365 * 86400e3),
  };
}

// 目录名只允许 uuid / 任务 id 这类安全字符；不合法时由调用方回退到随机 uuid。
export function normalizeRunId(value) {
  const id = String(value == null ? '' : value).trim();
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(id) ? id : null;
}

// 工作区内的相对路径（用 / 分隔）：拒绝绝对路径、..、控制字符、Windows 非法字符与保留名。
export function normalizeWorkspacePath(value) {
  const raw = String(value == null ? '' : value).replace(/\\/g, '/').trim();
  if (!raw || raw.length > 240 || raw.includes('\u0000')) return null;
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) return null;
  const parts = raw.split('/').filter(Boolean);
  if (!parts.length || parts.length > TASK_WORKSPACE_MAX_DEPTH) return null;
  for (const part of parts) {
    if (part === '.' || part === '..' || part.length > 120) return null;
    if (BAD_NAME_CHARS.test(part) || /[. ]$/.test(part) || RESERVED_NAMES.test(part)) return null;
  }
  return parts.join('/');
}

// 逐段 lstat：已存在的符号链接一律拒绝（防止写穿到工作区外）。
function symlinkInPath(base, parts) {
  let current = base;
  for (const part of parts) {
    current = path.join(current, part);
    let st;
    try { st = fs.lstatSync(current); } catch (e) {
      if (e && e.code === 'ENOENT') return null; // 后面的段还不存在，安全
      return 'workspace.io';
    }
    if (st.isSymbolicLink()) return 'workspace.symlink';
  }
  return null;
}

function walkFiles(rootDir, rel = '', out = []) {
  let entries;
  try { entries = fs.readdirSync(rel ? path.join(rootDir, ...rel.split('/')) : rootDir, { withFileTypes: true }); }
  catch { return out; }
  for (const entry of entries) {
    const next = rel ? rel + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walkFiles(rootDir, next, out);
    else if (entry.isFile()) {
      let bytes = 0;
      try { bytes = fs.statSync(path.join(rootDir, ...next.split('/'))).size; } catch { /* 读不到大小按 0 计 */ }
      out.push({ path: next, bytes });
    }
  }
  return out;
}

// 崩溃遗留清扫：只删超过保留期的目录；本进程在跑的（active）与显式 keep 的永不动。
export function sweepTaskWorkspaces({ env = process.env, root = null, maxAgeMs = null, now = Date.now, keep = [] } = {}) {
  const base = path.resolve(root || taskWorkspaceRoot(env));
  const age = positiveInt(maxAgeMs == null ? taskWorkspaceLimits(env).retainMs : maxAgeMs, TASK_WORKSPACE_DEFAULT_RETAIN_MS, 1000, 365 * 86400e3);
  const nowMs = Number(typeof now === 'function' ? now() : now);
  const keepSet = new Set((Array.isArray(keep) ? keep : []).map(String));
  let removed = 0;
  let skipped = 0;
  let failed = 0;
  let entries;
  try { entries = fs.readdirSync(base, { withFileTypes: true }); }
  catch (e) {
    if (e && e.code === 'ENOENT') return { ok: true, removed: 0, skipped: 0, failed: 0 };
    return fail('workspace.io', '工作区目录读不了：' + String((e && e.message) || e).slice(0, 120));
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) { skipped += 1; continue; }
    const id = entry.name;
    if (keepSet.has(id) || active.has(id)) { skipped += 1; continue; }
    const dir = path.join(base, id);
    let startedAt = NaN;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'run.json'), 'utf8'));
      startedAt = Date.parse(meta && meta.startedAt);
    } catch { /* run.json 缺失/损坏：按目录 mtime 判 */ }
    if (!Number.isFinite(startedAt)) {
      try { startedAt = fs.statSync(dir).mtimeMs; } catch { startedAt = nowMs; }
    }
    if (nowMs - startedAt < age) { skipped += 1; continue; }
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
      removed += 1;
    } catch { failed += 1; }
  }
  return { ok: true, removed, skipped, failed };
}

function maybeSweep(base, retainMs, nowMs) {
  const last = lastSweep.get(base) || 0;
  if (nowMs - last < SWEEP_MIN_INTERVAL_MS) return;
  lastSweep.set(base, nowMs);
  try { sweepTaskWorkspaces({ root: base, maxAgeMs: retainMs, now: () => nowMs }); } catch { /* 清扫失败不影响任务 */ }
}

/**
 * 建一个运行工作区（调用方在 finally 里 cleanup）。
 * @returns {{ok:true, workspace:object}|{ok:false, code:string, message:string}}
 */
export function createTaskWorkspace({ taskId = '', actor = null, env = process.env, runId = null, root = null, maxBytes = null, maxFiles = null, now = Date.now } = {}) {
  if (!taskWorkspaceEnabled(env)) return fail('workspace.disabled', '后台任务工作区没开');
  const limits = taskWorkspaceLimits(env);
  const base = path.resolve(root || taskWorkspaceRoot(env));
  const id = normalizeRunId(runId) || randomUUID();
  if (active.has(id)) return fail('workspace.busy', '这个运行的工作区正在使用');
  const dir = path.join(base, id);
  const workDir = path.join(dir, 'work');
  const cap = positiveInt(maxBytes, limits.maxBytes, 1, 2 ** 40);
  const fileCap = positiveInt(maxFiles, TASK_WORKSPACE_MAX_FILES, 1, 100000);
  let created = false;
  try {
    fs.mkdirSync(base, { recursive: true });
    let existing = null;
    try { existing = fs.lstatSync(dir); } catch (e) { if (e && e.code !== 'ENOENT') throw e; }
    if (existing) {
      // 同一 runId 的崩溃遗留：确认是普通目录后整份重来；符号链接/同名文件一律拒绝。
      if (existing.isSymbolicLink() || !existing.isDirectory()) return fail('workspace.unsafe_path', '工作区路径被占用，不敢往里写');
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 20 });
    }
    fs.mkdirSync(workDir, { recursive: true });
    const st = fs.lstatSync(workDir);
    if (!st.isDirectory() || st.isSymbolicLink()) return fail('workspace.unsafe_path', '工作区路径不是普通目录');
    const meta = {
      version: 1,
      runId: id,
      taskId: String(taskId || '').slice(0, 80),
      ownerHash: actor ? createHash('sha256').update(String(actor)).digest('hex').slice(0, 16) : null,
      startedAt: new Date(typeof now === 'function' ? now() : now).toISOString(),
      pid: process.pid,
    };
    fs.writeFileSync(path.join(dir, 'run.json'), JSON.stringify(meta, null, 2) + '\n', { mode: 0o600 });
    created = true;
  } catch (e) {
    try { if (created || fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 清理尽力而为 */ }
    return fail('workspace.create_failed', '工作区建不了：' + String((e && e.message) || e).slice(0, 120));
  }
  active.add(id);
  const state = { closed: false, id, dir, workDir, maxBytes: cap, maxFiles: fileCap };
  maybeSweep(base, limits.retainMs, Number(typeof now === 'function' ? now() : now));

  const workspace = {
    runId: id,
    dir,
    workDir,
    maxBytes: cap,
    get closed() { return state.closed; },
    // 写一个产物：路径限制在 work/ 内；总字节 / 文件数超限显式失败。
    write(rel, data) {
      if (state.closed) return fail('workspace.closed', '工作区已经清理');
      const normalized = normalizeWorkspacePath(rel);
      if (!normalized) return fail('workspace.bad_path', '工作区路径不合法（只允许 work/ 内的相对路径）');
      const unsafe = symlinkInPath(workDir, normalized.split('/'));
      if (unsafe) return fail(unsafe, unsafe === 'workspace.symlink' ? '工作区路径里有符号链接，拒绝写入' : '工作区路径不可用');
      const bytes = dataBytes(data);
      const before = walkFiles(workDir);
      const existing = before.find((f) => f.path === normalized);
      const total = before.reduce((n, f) => n + f.bytes, 0);
      const delta = bytes - (existing ? existing.bytes : 0);
      if (total + delta > cap) return fail('workspace.too_large', '工作区最多 ' + cap + ' 字节，这次写入会超限');
      if (!existing && before.length >= fileCap) return fail('workspace.too_many_files', '工作区最多 ' + fileCap + ' 个文件');
      try {
        fs.mkdirSync(path.dirname(path.join(workDir, ...normalized.split('/'))), { recursive: true });
        fs.writeFileSync(path.join(workDir, ...normalized.split('/')), data, { mode: 0o600 });
      } catch (e) { return fail('workspace.io', '工作区写入失败：' + String((e && e.message) || e).slice(0, 120)); }
      return { ok: true, path: normalized, bytes, totalBytes: total + delta };
    },
    read(rel) {
      if (state.closed) return fail('workspace.closed', '工作区已经清理');
      const normalized = normalizeWorkspacePath(rel);
      if (!normalized) return fail('workspace.bad_path', '工作区路径不合法（只允许 work/ 内的相对路径）');
      const unsafe = symlinkInPath(workDir, normalized.split('/'));
      if (unsafe) return fail(unsafe, unsafe === 'workspace.symlink' ? '工作区路径里有符号链接，拒绝读取' : '工作区路径不可用');
      try {
        const text = fs.readFileSync(path.join(workDir, ...normalized.split('/')), 'utf8');
        return { ok: true, path: normalized, text, bytes: Buffer.byteLength(text, 'utf8') };
      } catch (e) {
        return e && e.code === 'ENOENT' ? fail('workspace.not_found', '工作区里没有这个文件') : fail('workspace.io', '工作区读取失败：' + String((e && e.message) || e).slice(0, 120));
      }
    },
    list() {
      if (state.closed) return fail('workspace.closed', '工作区已经清理');
      return { ok: true, files: walkFiles(workDir) };
    },
    size() {
      if (state.closed) return { ok: true, bytes: 0, files: 0, closed: true };
      const files = walkFiles(workDir);
      return { ok: true, bytes: files.reduce((n, f) => n + f.bytes, 0), files: files.length };
    },
    cleanup() {
      if (state.closed) return { ok: true, removed: false, already: true };
      state.closed = true;
      active.delete(id);
      if (!fs.existsSync(dir)) return { ok: true, removed: false };
      try {
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
        return { ok: true, removed: !fs.existsSync(dir) };
      } catch (e) {
        return fail('workspace.cleanup_failed', '工作区清理失败（交给过期清扫）：' + String((e && e.message) || e).slice(0, 120));
      }
    },
  };
  return { ok: true, workspace };
}
