import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hardenDataPermissions, dataRoots } from './dataPermissions.js';

const posix = process.platform !== 'win32';

test('dataRoots dedupes data dir, memory dir and billing dir', () => {
  // 平台无关：dataRoots 用 path.resolve 规范化，Windows 下 '/x/d' 会变成 'C:\\x\\d'
  const r = dataRoots({ STORE_DATA_DIR: '/x/d', TOMORROW_MEMORY_PATH: '/x/d/memory.json', TOMORROW_BILLING_DB: '/y/b.sqlite' }, '/c');
  assert.deepEqual(r, [path.resolve('/x/d'), path.resolve('/y')]);
  assert.deepEqual(dataRoots({}, '/c'), [path.resolve('/c/data')]);
});

test('win32 is skipped honestly, nothing touched', () => {
  const r = hardenDataPermissions({ env: { STORE_DATA_DIR: '/nonexistent' }, platform: 'win32', setUmask: false });
  assert.equal(r.applied, false);
  assert.equal(r.skipped, 'win32');
});

test('existing 644 files / 755 dirs are tightened to 600 / 700; symlinks not followed', { skip: !posix }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'perm-out-'));
  try {
    const sub = path.join(root, 'sub');
    fs.mkdirSync(sub, { mode: 0o755 });
    fs.chmodSync(root, 0o755);
    fs.writeFileSync(path.join(root, 'messages.json'), '{}', { mode: 0o644 });
    fs.writeFileSync(path.join(sub, 'app.sqlite-wal'), '', { mode: 0o644 });
    const victim = path.join(outside, 'victim.txt');
    fs.writeFileSync(victim, 'x', { mode: 0o644 });
    // 创建时 mode 仍受 umask 过滤，显式构造需要修复的历史权限。
    fs.chmodSync(sub, 0o755);
    for (const file of [victim, path.join(root, 'messages.json'), path.join(sub, 'app.sqlite-wal')]) {
      fs.chmodSync(file, 0o644);
    }
    fs.symlinkSync(victim, path.join(root, 'link'));
    const r = hardenDataPermissions({ env: { STORE_DATA_DIR: root }, setUmask: false });
    assert.equal(r.applied, true);
    assert.deepEqual(r.errors, []);
    const mode = (p) => fs.statSync(p).mode & 0o777;
    assert.equal(mode(root), 0o700);
    assert.equal(mode(sub), 0o700);
    assert.equal(mode(path.join(root, 'messages.json')), 0o600);
    assert.equal(mode(path.join(sub, 'app.sqlite-wal')), 0o600);
    assert.equal(mode(victim), 0o644, 'symlink target outside data dir untouched');
    const again = hardenDataPermissions({ env: { STORE_DATA_DIR: root }, setUmask: false });
    assert.equal(again.changed, 0, 'idempotent');

    // 硬链接与目录外文件共享权限，无法只收紧其中一个路径。
    fs.linkSync(victim, path.join(sub, 'shared'));
    const linked = hardenDataPermissions({ env: { STORE_DATA_DIR: root }, setUmask: false });
    assert.equal(mode(victim), 0o644, 'hard link target outside data dir untouched');
    assert.equal(linked.changed, 0);
    assert.deepEqual(linked.errors, ['MULTIPLE_HARD_LINKS']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
