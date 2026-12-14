// backup-data-20261214.test.mjs —— P0-6：一致性备份脚本测试（只读源、WAL 含未 checkpoint 行、manifest 校验、
// 生产目录护栏、--verify-backup 复核）。全部在系统临时目录/临时库上跑，不读写仓库 data/ 或 C:\todaycap。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('./backup-data-20261214.mjs', import.meta.url));

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-data-test-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function run(args, timeout = 30000) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', timeout, windowsHide: true });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
function names(dir) {
  return fs.readdirSync(dir).sort();
}

test('备份 SQLite（WAL 活跃 / 停写两态）+ JSON：快照一致、manifest 完整、不改源目录，--verify-backup 复核通过', (t) => {
  const root = tmp(t);
  const src = path.join(root, 'source');
  fs.mkdirSync(path.join(src, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(src, 'memory.json'), JSON.stringify({ facts: [{ id: 'f1', text: 'hello' }] }));
  fs.writeFileSync(path.join(src, 'work-artifacts.json'), JSON.stringify({ version: 1, items: [{ owner: 'a', hash: 'h' }] }));
  fs.writeFileSync(path.join(src, 'artifacts', 'note.txt'), 'nested artifact bytes');

  // 1) 活跃写者：WAL 中有未 checkpoint 的已提交行（-wal/-shm 存在），不关连接就跑备份。
  const dbFile = path.join(src, 'app.sqlite');
  const writer = new DatabaseSync(dbFile);
  writer.exec('PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;');
  writer.exec("CREATE TABLE items(id INTEGER PRIMARY KEY, v TEXT); INSERT INTO items(v) VALUES ('in-wal');");
  try {
    const sourceBefore = names(src);
    const mainHashBefore = fs.readFileSync(dbFile).toString('base64');
    const out1 = path.join(root, 'backup-active');
    const r1 = run(['--source', src, '--out', out1, '--json']);
    assert.equal(r1.status, 0, r1.stderr);
    const summary1 = JSON.parse(r1.stdout);
    assert.equal(summary1.ok, true);
    assert.equal(summary1.summary.sqliteCount, 1);
    assert.equal(summary1.summary.fileCount, 3);
    assert.deepEqual(names(src), sourceBefore, '备份不得在源目录新增/删除文件');
    assert.equal(fs.readFileSync(dbFile).toString('base64'), mainHashBefore, '备份不得改写源主库');

    const manifest1 = JSON.parse(fs.readFileSync(path.join(out1, 'manifest.json'), 'utf8'));
    assert.equal(manifest1.version, 1);
    assert.equal(manifest1.source, src);
    assert.equal(manifest1.summary.totalFiles, 4);
    const dbEntry = manifest1.files.find((f) => f.kind === 'sqlite');
    assert.equal(dbEntry.path, 'app.sqlite');
    assert.deepEqual(dbEntry.sqlite.integrity_check, ['ok']);
    assert.equal(dbEntry.sqlite.rowCounts.items, 1, 'WAL 中已提交的行必须进入快照');
    assert.equal(dbEntry.sqlite.rowCountTotal, 1);
    assert.equal(dbEntry.size, fs.statSync(path.join(out1, 'sqlite', 'app.sqlite')).size);
    assert.match(dbEntry.sha256, /^[0-9a-f]{64}$/);
    for (const entry of manifest1.files) {
      const target = path.join(out1, ...entry.backupPath.split('/'));
      assert.equal(fs.statSync(target).size, entry.size);
      assert.equal(entry.sha256.length, 64);
    }
    const jsonEntry = manifest1.files.find((f) => f.path === 'artifacts/note.txt');
    assert.equal(jsonEntry.kind, 'file');
    assert.equal(jsonEntry.size, 21);
    // 逐表行数 & 校验模式
    const v1 = run(['--verify-backup', out1, '--json']);
    assert.equal(v1.status, 0, v1.stderr);
    const verified = JSON.parse(v1.stdout);
    assert.equal(verified.ok, true);
    assert.equal(verified.filesChecked, 4);
    assert.equal(verified.sqliteChecked, 1);
    assert.equal(verified.rowCountTotal, 1);

    // --verify-restored：按 manifest 复核一个“还原后的数据目录”（sqlite/files 都平铺在 <target>/<path>）
    const restored = path.join(root, 'restored');
    fs.mkdirSync(restored, { recursive: true });
    for (const entry of manifest1.files) {
      const dst = path.join(restored, ...entry.path.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(path.join(out1, ...entry.backupPath.split('/')), dst);
    }
    const rv = run(['--verify-restored', out1, '--target', restored, '--json']);
    assert.equal(rv.status, 0, rv.stderr + rv.stdout);
    const restoredCheck = JSON.parse(rv.stdout);
    assert.equal(restoredCheck.ok, true);
    assert.equal(restoredCheck.mode, 'verify-restored');
    assert.equal(restoredCheck.filesChecked, 4);
    assert.equal(restoredCheck.rowCountTotal, 1);
    // 残留非空旧 -wal：必须报错（否则旧 WAL 可能盖过快照/让 SQLite 打不开）
    fs.writeFileSync(path.join(restored, 'app.sqlite-wal'), 'stale wal');
    const rvBad = run(['--verify-restored', out1, '--target', restored, '--json']);
    assert.notEqual(rvBad.status, 0);
    assert.ok(JSON.parse(rvBad.stdout).errors.some((e) => /残留非空 -wal/.test(e)));
  } finally {
    writer.close();
  }

  // 2) 停写态（writer 关闭后 WAL 已被 checkpoint/清理，没有 -wal/-shm）：仍不得在源目录新建 sidecar。
  const sourceBeforeQuiet = names(src);
  const out2 = path.join(root, 'backup-quiet');
  const r2 = run(['--source', src, '--out', out2, '--json']);
  assert.equal(r2.status, 0, r2.stderr);
  assert.deepEqual(names(src), sourceBeforeQuiet, '停写态备份也不得在源目录留下 -shm/-wal');
  const manifest2 = JSON.parse(fs.readFileSync(path.join(out2, 'manifest.json'), 'utf8'));
  const dbEntry2 = manifest2.files.find((f) => f.kind === 'sqlite');
  assert.equal(dbEntry2.sqlite.rowCounts.items, 1);
  assert.deepEqual(dbEntry2.sqlite.integrity_check, ['ok']);

  // 3) 篡改备份文件后 --verify-backup 必须失败（能发现坏快照/坏文件）。
  fs.appendFileSync(path.join(out2, 'files', 'memory.json'), 'tampered');
  const v2 = run(['--verify-backup', out2, '--json']);
  assert.notEqual(v2.status, 0);
  const bad = JSON.parse(v2.stdout);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => /sha256|大小/.test(e)), '应报告 sha256/大小不一致: ' + JSON.stringify(bad.errors));
});

test('生产目录护栏：默认拒绝 C:\\todaycap 作为 source（不读不写）；--out 不得放进 source / 生产目录；非空 out 拒绝', (t) => {
  const root = tmp(t);
  const src = path.join(root, 'source');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'a.json'), '{}');

  const refusedOut = path.join(root, 'refused-out');
  const rProd = run(['--source', 'C:\\todaycap', '--out', refusedOut, '--json']);
  assert.equal(rProd.status, 2, rProd.stderr);
  assert.match(rProd.stderr, /拒绝把生产数据目录/);
  assert.equal(fs.existsSync(refusedOut), false, '护栏应在任何读写前拒绝，不创建 out');

  const rOutInSource = run(['--source', src, '--out', path.join(src, 'backup-inside'), '--json']);
  assert.equal(rOutInSource.status, 2, rOutInSource.stderr);
  assert.match(rOutInSource.stderr, /--out 放进 source/);
  assert.equal(fs.existsSync(path.join(src, 'backup-inside')), false);

  const rOutInProd = run(['--source', src, '--out', 'C:\\todaycap\\backup-should-not-exist', '--json']);
  assert.equal(rOutInProd.status, 2, rOutInProd.stderr);
  assert.match(rOutInProd.stderr, /C:\\todaycap/);

  // 非空 out 拒绝覆盖
  const nonEmpty = path.join(root, 'nonempty');
  fs.mkdirSync(nonEmpty);
  fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), 'keep');
  const rNonEmpty = run(['--source', src, '--out', nonEmpty, '--json']);
  assert.equal(rNonEmpty.status, 2, rNonEmpty.stderr);
  assert.match(rNonEmpty.stderr, /非空/);
  assert.equal(fs.readFileSync(path.join(nonEmpty, 'keep.txt'), 'utf8'), 'keep');

  // 缺 --out 参数：用法错误 2
  const rMissing = run(['--source', src]);
  assert.equal(rMissing.status, 2);
  assert.match(rMissing.stderr, /缺少 --out/);
});
