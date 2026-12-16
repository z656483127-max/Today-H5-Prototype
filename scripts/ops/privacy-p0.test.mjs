#!/usr/bin/env node
// privacy-p0.test.mjs -- 隐私 P0 运维修复的自动化验收（node --test）
//
// 覆盖：
//   A. backup.ps1 静态契约：数据/密钥分离、DPAPI 加密、VACUUM INTO 快照、-NoSecrets、WAL 过滤
//   B. start-all.ps1 重启前 WAL checkpoint 钩子
//   C. privacy-harden-acl.ps1 静态契约：icacls 收紧步骤 / 只授 Administrator+SYSTEM+Administrators / 回滚
//   D. sqlite-checkpoint.mjs 功能：checkpoint 截断 WAL、snapshot 一致性 + integrity_check
//   E. log-audit.mjs 功能：密钥/个人正文检出、干净日志判定、脱敏输出
//   F. privacy-harden-acl.ps1 功能（仅 Windows 管理员）：对临时目录幂等收紧并校验
//
// 运行：node --test scripts/ops/privacy-p0.test.mjs
'use strict';

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NODE = process.execPath;
const NODE_ARGS = ['--disable-warning=ExperimentalWarning'];

function read(rel) { return fs.readFileSync(path.join(HERE, rel), 'utf8'); }
function mkTmp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function runNode(args, opts = {}) {
  const r = spawnSync(NODE, NODE_ARGS.concat(args), { encoding: 'utf8', timeout: 120000, ...opts });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
function runPowershell(args, opts = {}) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass'].concat(args), { encoding: 'utf8', timeout: 180000, ...opts });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}
function isWindowsAdmin() {
  if (process.platform !== 'win32') return false;
  const check = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    '([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)'],
  { encoding: 'utf8', timeout: 30000 });
  return String(check.stdout || '').trim().toLowerCase() === 'true';
}

// ---------- A. backup.ps1 静态契约 ----------
test('backup.ps1: 数据/密钥分离 + DPAPI 加密 + SQLite 快照 + NoSecrets + 排除 -wal/-shm', () => {
  const script = read('backup.ps1');
  assert.match(script, /tomorrow-backup-/, '数据备份文件名');
  assert.match(script, /tomorrow-secrets-.*\.zip\.dpapi/, '密钥备份必须是 .dpapi 加密文件');
  assert.match(script, /ProtectedData\]::Protect/, '必须使用 DPAPI 加密密钥备份');
  assert.match(script, /Invoke-SqliteSnapshot/, 'DB 必须用 VACUUM INTO 快照而不是直接 copy');
  assert.match(script, /-NoSecrets/, '必须支持 -NoSecrets');
  assert.match(script, /-\(wal\|shm\)\$/, '必须按真实后缀排除 -wal/-shm');
  assert.match(script, /数据 zip 混入密钥条目/, '必须校验主 zip 不含密钥条目');
  assert.match(script, /Set-PrivateDirAcl/, 'secrets 目录必须单独收紧 ACL');
  // 主备份 staging 目录名必须是 view-data（旧版把 view-authn/env 一起打进去）
  assert.match(script, /'view-data'/, '主备份 staging 为 view-data');
});

test('start-all.ps1: 重启前执行 WAL checkpoint（truncate）', () => {
  const script = read('start-all.ps1');
  assert.match(script, /sqlite-checkpoint\.mjs/, 'start-all 必须调用 checkpoint 脚本');
  assert.match(script, /'checkpoint'/, '必须执行 checkpoint 子命令');
  assert.match(script, /'truncate'/, '重启时用 TRUNCATE 收敛 WAL');
  assert.match(script, /view-data/, 'checkpoint 目标为 view-data');
});

// ---------- C. ACL 脚本静态契约 ----------
test('privacy-harden-acl.ps1: icacls 三步收紧、只授 Admin+SYSTEM+服务账户、可回滚/可复跑', () => {
  const script = read('privacy-harden-acl.ps1');
  assert.match(script, /\/grant:r/, '必须用 icacls /grant:r');
  assert.match(script, /\/inheritance:r/, '必须移除继承以去掉 BUILTIN\\Users / Authenticated Users');
  assert.match(script, /BUILTIN\\Administrators/, '必须授权 BUILTIN\\Administrators');
  assert.match(script, /NT AUTHORITY\\SYSTEM/, '必须授权 NT AUTHORITY\\SYSTEM');
  assert.match(script, /service-account/, '必须把运行中服务账户加入授权集合（防锁死服务）');
  assert.match(script, /-Rollback/, '必须支持 -Rollback');
  assert.match(script, /-DryRun/, '必须支持 -DryRun');
  assert.match(script, /-VerifyOnly/, '必须支持 -VerifyOnly');
  assert.match(script, /Test-AclTight/, '必须判断是否已达标（可复跑）');
  // 不得出现把 Users/Authenticated Users 授权给数据目录的 icacls 参数
  assert.doesNotMatch(script, /'BUILTIN\\Users:\(/, '不得再授予 BUILTIN\\Users');
  assert.doesNotMatch(script, /'NT AUTHORITY\\Authenticated Users:\(/, '不得再授予 Authenticated Users');
});

// ---------- D. sqlite-checkpoint.mjs 功能 ----------
test('sqlite-checkpoint.mjs: checkpoint 截断 WAL 且数据不丢', () => {
  let DatabaseSync;
  try { ({ DatabaseSync } = process.getBuiltinModule('node:sqlite')); } catch { return; }
  if (!DatabaseSync) return;
  const dir = mkTmp('ckpt-test-');
  const dbPath = path.join(dir, 'app.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('CREATE TABLE t(x TEXT)');
  const ins = db.prepare('INSERT INTO t VALUES(?)');
  db.exec('BEGIN');
  for (let i = 0; i < 5000; i++) ins.run('row-' + i);
  db.exec('COMMIT');
  const walPath = dbPath + '-wal';
  const walBefore = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  assert.ok(walBefore > 0, '测试前提：WAL 文件应存在且 > 0');
  const r = runNode([path.join(HERE, 'sqlite-checkpoint.mjs'), 'checkpoint', '--data-dir', dir, '--authn-dir', dir, '--json']);
  assert.ok(r.status === 0 || r.status === 3, 'checkpoint 退出码应为 0/3，实际 ' + r.status + ' stderr=' + r.stderr);
  const json = JSON.parse(r.stdout);
  const app = json.databases.find((d) => /app\.sqlite$/.test(d.db));
  assert.ok(app, '结果应包含 app.sqlite');
  assert.equal(app.ok, true, 'checkpoint 应成功（busy=0）');
  const walAfter = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  assert.ok(walAfter < walBefore || walAfter === 0, 'TRUNCATE 后 WAL 应变小或归零（before=' + walBefore + ' after=' + walAfter + '）');
  if (walAfter > 0) assert.equal(walAfter, 0, 'TRUNCATE 后 WAL 应为 0 字节');
  const row = db.prepare('SELECT count(*) AS c FROM t').get();
  assert.equal(row.c, 5000, 'checkpoint 后行数不变');
  db.close();
});

test('sqlite-checkpoint.mjs: snapshot 产出可读且 integrity_check=ok 的副本', () => {
  let DatabaseSync;
  try { ({ DatabaseSync } = process.getBuiltinModule('node:sqlite')); } catch { return; }
  if (!DatabaseSync) return;
  const dir = mkTmp('snap-test-');
  const dbPath = path.join(dir, 'app.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = NORMAL');
  db.exec('CREATE TABLE t(x TEXT)');
  const ins = db.prepare('INSERT INTO t VALUES(?)');
  db.exec('BEGIN');
  for (let i = 0; i < 200; i++) ins.run('row-' + i);
  db.exec('COMMIT');
  const out = path.join(dir, 'snapshot.sqlite');
  const r = runNode([path.join(HERE, 'sqlite-checkpoint.mjs'), 'snapshot', '--db', dbPath, '--out', out, '--json']);
  assert.equal(r.status, 0, 'snapshot 应成功，stderr=' + r.stderr);
  const json = JSON.parse(r.stdout);
  assert.equal(json.ok, true);
  assert.equal(json.result.integrity, 'ok');
  const snap = new DatabaseSync(out, { readOnly: true });
  assert.equal(snap.prepare('SELECT count(*) AS c FROM t').get().c, 200);
  snap.close();
  db.close();
});

// ---------- E. log-audit.mjs 功能 ----------
test('log-audit.mjs: 检出密钥与个人正文、干净判定、脱敏输出', () => {
  const dataDir = mkTmp('la-data-');
  fs.writeFileSync(path.join(dataDir, 'messages.json'), JSON.stringify({
    version: 1,
    conversations: [{ actor: 'own-x', conversationId: 'main', items: [
      { id: 'm1', role: 'user', text: '我是用户A，记住我喜欢蓝色，别告诉别人' },
    ] }],
  }), 'utf8');
  fs.writeFileSync(path.join(dataDir, 'memory.json'), JSON.stringify({
    facts: [{ text: '我对花生过敏，吃饭要避开花生酱' }],
  }), 'utf8');

  const logDir = mkTmp('la-log-');
  const demo = mkTmp('la-demo-');
  const voice = mkTmp('la-voice-');
  const dirty = path.join(logDir, 'view-out.log');
  fs.writeFileSync(dirty, [
    '[req] {"path":"/api/health","durMs":1}',
    'DEEPSEEK_API_KEY=sk-FAKE1234567890abcdefABCDEF',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJhZG1pbiJ9.sig123',
    'user said: 我是用户A，记住我喜欢蓝色，别告诉别人',
  ].join('\n') + '\n', 'utf8');

  const reportPath = path.join(logDir, 'out.json');
  const r = runNode([path.join(HERE, 'log-audit.mjs'), '--log-dir', logDir, '--demo-dir', demo, '--voice-dir', voice,
    '--data-dir', dataDir, '--json', reportPath]);
  assert.equal(r.status, 1, '脏日志应退出码 1');
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.ok(report.secretFindings.length > 0, '应检出密钥规则');
  assert.ok(report.personalFindings.length > 0, '应检出个人正文');
  assert.equal(report.verdict, 'needs-action');

  // 脱敏：输出不得含原始 key，含 [REDACTED:
  const redacted = path.join(logDir, 'redacted.log');
  const r2 = runNode([path.join(HERE, 'log-audit.mjs'), '--redact', dirty, '--out', redacted, '--data-dir', dataDir]);
  assert.equal(r2.status, 0);
  const text = fs.readFileSync(redacted, 'utf8');
  assert.match(text, /\[REDACTED:/, '脱敏输出应含 [REDACTED:');
  assert.ok(!text.includes('sk-FAKE1234567890abcdefABCDEF'), '脱敏后不得含原始 key');

  // 干净日志：退出码 0
  const cleanDir = mkTmp('la-clean-');
  fs.writeFileSync(path.join(cleanDir, 'view-out.log'), '[req] {"path":"/api/health","durMs":1}\n', 'utf8');
  const cleanReport = path.join(cleanDir, 'out.json');
  const r3 = runNode([path.join(HERE, 'log-audit.mjs'), '--log-dir', cleanDir, '--demo-dir', demo, '--voice-dir', voice,
    '--data-dir', dataDir, '--json', cleanReport]);
  assert.equal(r3.status, 0, '干净日志应退出码 0');
  assert.equal(JSON.parse(fs.readFileSync(cleanReport, 'utf8')).verdict, 'clean');
});

// ---------- F. ACL 脚本功能（仅 Windows 管理员） ----------
test('privacy-harden-acl.ps1: 临时目录收紧后无 Users/Authenticated Users，且可复跑/可回滚', (t) => {
  if (!isWindowsAdmin()) { t.skip('non-Windows or not elevated'); return; }
  // 建一层父目录并把 Users 作为「可继承」ACE 种在父目录上：目标目录的 Users 就是继承来的，
  // 既保证 apply 一定会改动/写回滚备份（CI 的 runner 临时目录可能已经收紧），也不引入“显式非目标 ACE”这一另一场景。
  const parent = mkTmp('acl-parent-');
  const dir = path.join(parent, 'child');
  fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'x', 'utf8');
  fs.writeFileSync(path.join(dir, 'sub', 'b.txt'), 'y', 'utf8');
  const seed = spawnSync('icacls.exe', [parent, '/grant', 'BUILTIN\\Users:(OI)(CI)R'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(seed.status, 0, 'seed Users ACE 失败: ' + (seed.stdout || '') + (seed.stderr || ''));
  const report = path.join(dir, 'report.json');
  const backup = path.join(dir, 'backup.json');
  const logDir = mkTmp('acl-log-');
  const script = path.join(HERE, 'privacy-harden-acl.ps1');
  const apply1 = runPowershell(['-File', script, '-Path', dir, '-ReportPath', report, '-BackupFile', backup, '-LogDir', logDir]);
  assert.equal(apply1.status, 0, 'apply 应 exit 0，输出=' + apply1.stdout + apply1.stderr);
  const acl = runPowershell(['-File', script, '-Path', dir, '-VerifyOnly', '-ReportPath', path.join(dir, 'verify.json'), '-LogDir', logDir]);
  assert.equal(acl.status, 0, '应用后 VerifyOnly 应通过，输出=' + acl.stdout + acl.stderr);
  const icacls = spawnSync('icacls.exe', [dir], { encoding: 'utf8', timeout: 30000 }).stdout || '';
  assert.doesNotMatch(icacls, /BUILTIN\\Users/);
  assert.doesNotMatch(icacls, /Authenticated Users/);
  assert.match(icacls, /Administrators/);
  assert.match(icacls, /SYSTEM/);
  // 幂等：第二次应用不再改动、报告 changed=0
  const report2 = path.join(dir, 'report2.json');
  const apply2 = runPowershell(['-File', script, '-Path', dir, '-ReportPath', report2, '-BackupFile', path.join(dir, 'backup2.json'), '-LogDir', logDir]);
  assert.equal(apply2.status, 0);
  const parsed2 = JSON.parse(fs.readFileSync(report2, 'utf8'));
  assert.equal(parsed2.roots[0].changed, 0, '第二次运行不应再改动（幂等）');
  assert.ok(fs.existsSync(backup), 'apply 应写出回滚备份: ' + backup);
  // 回滚
  const rollback = runPowershell(['-File', script, '-Rollback', backup, '-LogDir', logDir]);
  assert.equal(rollback.status, 0, 'rollback 应 exit 0，输出=' + rollback.stdout + rollback.stderr);
});
