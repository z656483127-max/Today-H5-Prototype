import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const LOCK_GRACE_MS = 30_000;

function isStaleLock(lockPath) {
  try {
    // 刚创建的锁在 PID 写入前可能暂时为空，给持有者留出写入时间。
    if (Date.now() - fs.statSync(lockPath).mtimeMs < LOCK_GRACE_MS) return false;
    const pid = Number(fs.readFileSync(lockPath, 'utf8').trim());
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return false;
    } catch (error) {
      return error.code === 'ESRCH';
    }
  } catch {
    return false;
  }
}

function acquireLock(lockPath) {
  try {
    return publishLock(lockPath);
  } catch (error) {
    if (error.code !== 'EEXIST' || !isStaleLock(lockPath)) throw error;
    // 串行清理：只有持有清理锁的进程能重查并移除旧锁。
    const cleanupPath = lockPath + '.reclaim';
    const cleanup = publishLock(cleanupPath);
    try {
      // TOCTOU 收口：判 stale 前先取锁的内容+inode，只有复查仍一致才 unlink——
      // 旧持有者在此期间释放并发布新锁（新链接 = 新 inode）时不会被误删。
      const before = fs.readFileSync(lockPath, 'utf8');
      const ino = fs.statSync(lockPath).ino;
      if (isStaleLock(lockPath)
        && fs.readFileSync(lockPath, 'utf8') === before
        && fs.statSync(lockPath).ino === ino) {
        fs.unlinkSync(lockPath);
      }
      return publishLock(lockPath);
    } finally {
      releaseLock(cleanup, cleanupPath);
    }
  }
}

function publishLock(lockPath) {
  const candidate = lockPath + '.' + randomUUID();
  const fd = fs.openSync(candidate, 'wx');
  try {
    fs.writeFileSync(fd, String(process.pid), 'utf8');
    // 把已经包含 PID 的文件原子发布为锁，避免空锁卡死或被其他进程误删。
    fs.linkSync(candidate, lockPath);
    return fd;
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  } finally {
    try { fs.unlinkSync(candidate); } catch {}
  }
}

function releaseLock(fd, lockPath) {
  try { fs.closeSync(fd); } catch {}
  try { fs.unlinkSync(lockPath); } catch {}
}

const lockWait = new Int32Array(new SharedArrayBuffer(4));

function acquireWithWait(lockPath, waitMs) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      return acquireLock(lockPath);
    } catch (error) {
      // Windows can report transient access errors while another process releases a lock.
      const contention = error.code === 'EEXIST' ||
        (process.platform === 'win32' && ['EPERM', 'EBUSY'].includes(error.code));
      const remaining = deadline - Date.now();
      if (!contention || remaining <= 0) throw error;
      Atomics.wait(lockWait, 0, 0, Math.min(remaining, 5));
    }
  }
}

export function withFileLock(filePath, write, { waitMs = 0 } = {}) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lockPath = filePath + '.lock';
  const fd = acquireWithWait(lockPath, waitMs);
  try {
    return write();
  } finally {
    releaseLock(fd, lockPath);
  }
}

export async function withAsyncFileLock(filePath, work) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const lockPath = filePath + '.lock';
  const fd = acquireLock(lockPath);
  try {
    return await work();
  } finally {
    releaseLock(fd, lockPath);
  }
}
