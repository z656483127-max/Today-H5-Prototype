// 数据落盘权限加固（总问题清单 C1，cc 2026-12-08）：用户数据只给运行账号本人读写。
// 一个收口点，不去改散落在约 30 个模块里的写文件调用：
//   ① 进程 umask 077 → 之后新建的文件是 0600、目录是 0700，sqlite 的 -wal/-shm 也一样；
//   ② 启动时把数据目录下已经存在的文件 / 目录收紧到 0600 / 0700（修复历史上已落成 644 的文件）。
// Windows 上 POSIX 权限位不起作用（DSH 侧用 ACL 处理，见总问题清单 C5/PR-01），这里直接跳过并如实返回。
// 加固失败不阻断启动：返回结果里带出错误，由调用方记日志。
import fs from 'node:fs';
import path from 'node:path';

const FILE_MODE = 0o600;
const DIR_MODE = 0o700;
const MAX_ENTRIES = 50000;

// 需要加固的根目录：数据目录、记忆文件所在目录、计费库所在目录（去重）
export function dataRoots(env = process.env, cwd = process.cwd()) {
  const roots = new Set();
  roots.add(path.resolve(env.STORE_DATA_DIR || path.join(cwd, 'data')));
  if (env.TOMORROW_MEMORY_PATH) roots.add(path.resolve(path.dirname(env.TOMORROW_MEMORY_PATH)));
  if (env.TOMORROW_BILLING_DB) roots.add(path.resolve(path.dirname(env.TOMORROW_BILLING_DB)));
  return [...roots];
}

function tighten(target, mode, stat, out) {
  if ((stat.mode & 0o777) === mode) return;
  // chmod 作用于 inode，无法确认其他硬链接是否在数据目录内。
  // 交给运维核实，启动日志中不暴露用户文件名。
  if (stat.isFile() && stat.nlink > 1) {
    out.errors.push('MULTIPLE_HARD_LINKS');
    return;
  }
  try { fs.chmodSync(target, mode); out.changed++; } catch (e) { out.errors.push(target + ': ' + e.code); }
}

export function hardenDataPermissions({ env = process.env, cwd = process.cwd(), platform = process.platform, setUmask = true } = {}) {
  const out = { applied: false, platform, roots: [], changed: 0, scanned: 0, errors: [], truncated: false };
  if (platform === 'win32') return { ...out, skipped: 'win32' };
  if (setUmask) process.umask(0o077);
  out.applied = true;
  for (const root of dataRoots(env, cwd)) {
    let st;
    try { st = fs.lstatSync(root); } catch { continue; }
    if (!st.isDirectory()) continue;
    out.roots.push(root);
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      let dst;
      try { dst = fs.lstatSync(dir); } catch { continue; }
      if (!dst.isDirectory()) continue; // 入栈后可能已被替换为链接
      tighten(dir, DIR_MODE, dst, out);
      let names;
      try { names = fs.readdirSync(dir); } catch (e) { out.errors.push(dir + ': ' + e.code); continue; }
      for (const name of names) {
        if (++out.scanned > MAX_ENTRIES) { out.truncated = true; return out; }
        const p = path.join(dir, name);
        let s;
        try { s = fs.lstatSync(p); } catch { continue; }
        if (s.isSymbolicLink()) continue; // 不跟随链接，不改数据目录以外的东西
        if (s.isDirectory()) stack.push(p);
        else if (s.isFile()) tighten(p, FILE_MODE, s, out);
      }
    }
  }
  return out;
}
