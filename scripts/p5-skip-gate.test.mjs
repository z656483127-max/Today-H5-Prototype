// scripts/p5-skip-gate.test.mjs —— ⑤ p5 门禁「平台固有 skip 白名单」验收
//
// 合同（逐条断言）：
//   ① skip 归属：从 JUnit reporter 的 <testcase file="…"><skipped/></testcase> 取到仓库相对路径；
//      非 skip 用例不算，取不到 file 记 ''（门禁 fail-closed）；同一文件多条 skip 保留条数便于对账；
//   ② 白名单自检：manifest.allowedSkipFiles 必须是数组，条目非空、不重复、必须是 manifest.files 里已登记的测试文件；
//   ③ 判定：skip 全部落在白名单内才放行；白名单外 skip 报错（错误信息带文件名）；
//   ④ 对账：TAP skipped 总数与 JUnit 归属条数不一致时报「归属无法核对」，不允许静默放行。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { skippedFilesFromJunit, validateAllowedSkipFiles, assertSkippedFilesAllowed } = require('./p5-skip-gate.cjs');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const abs = (rel) => path.join(ROOT, rel);
const junit = (cases) => '<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n' + cases + '\n</testsuites>\n';
const caseOf = (file, skipped, name = 'case') => '<testcase name="' + name + '" time="0.001" classname="test" file="'
  + (file === null ? '' : file) + '">' + (skipped ? '<skipped type="skipped" message="true"/>' : '') + '</testcase>';

const PERM = 'server/tomorrow/dataPermissions.test.mjs';
const SLOTS = 'server/tomorrow/owner-slots.test.mjs';
const manifest = (allowedSkipFiles, files = [PERM, SLOTS]) => ({
  files: Object.fromEntries(files.map((file) => [file, 'hash'])),
  allowedSkipFiles,
});

test('① 归属：只认 <skipped/> 的 testcase；非 skip 不算；取不到 file 记空串；同文件多条 skip 保留条数', () => {
  const xml = junit([
    caseOf(abs(PERM), false, 'runs'),
    caseOf(abs(PERM), true, 'posix only #1'),
    caseOf(abs(PERM), true, 'posix only #2'),
    caseOf(abs(SLOTS), false, 'win32 runs'),
    caseOf(abs('server/tomorrow/other.test.mjs'), true, 'unexpected'),
    caseOf(null, true, 'unknown owner'),
  ].join('\n'));
  const files = skippedFilesFromJunit(xml, ROOT);
  assert.deepEqual(files, [PERM, PERM, 'server/tomorrow/other.test.mjs', '']);
  assert.deepEqual(skippedFilesFromJunit('', ROOT), []);
  assert.deepEqual(skippedFilesFromJunit(null, ROOT), []);
});

test('② 白名单自检：必须是数组；条目非空、不重复、必须是已登记测试文件', () => {
  assert.deepEqual(validateAllowedSkipFiles(manifest([PERM])), [PERM]);
  assert.deepEqual(validateAllowedSkipFiles(manifest([])), []);
  for (const bad of [undefined, null, PERM, { PERM }, [1], ['']]) {
    assert.throws(() => validateAllowedSkipFiles({ files: { [PERM]: 'hash' }, allowedSkipFiles: bad }), /allowedSkipFiles/);
  }
  assert.throws(() => validateAllowedSkipFiles(manifest([PERM, PERM])), /重复登记/);
  assert.throws(() => validateAllowedSkipFiles(manifest(['server/tomorrow/unregistered.test.mjs'])), /未登记测试文件/);
});

test('③ 判定：白名单内 skip 放行；白名单外 skip 报错且带文件名', () => {
  const okXml = junit(caseOf(abs(PERM), true));
  assert.deepEqual(
    assertSkippedFilesAllowed({ manifest: manifest([PERM]), junitXml: okXml, skipCount: 1, root: ROOT }),
    { skippedFiles: [PERM], allowedSkipFiles: [PERM] },
  );
  const outsideXml = junit([caseOf(abs(PERM), true), caseOf(abs(SLOTS), true)].join('\n'));
  assert.throws(
    () => assertSkippedFilesAllowed({ manifest: manifest([PERM]), junitXml: outsideXml, skipCount: 2, root: ROOT }),
    (error) => /白名单外 skip/.test(error.message) && error.message.includes(SLOTS),
  );
  // 空白名单 + 无 skip 放行；空白名单 + 有 skip 必红
  assert.deepEqual(assertSkippedFilesAllowed({ manifest: manifest([]), junitXml: '', skipCount: 0, root: ROOT }).skippedFiles, []);
  assert.throws(() => assertSkippedFilesAllowed({ manifest: manifest([]), junitXml: junit(caseOf(abs(PERM), true)), skipCount: 1, root: ROOT }), /白名单外 skip/);
});

test('④ 对账：TAP skipped 总数与 JUnit 归属条数不一致 → 归属无法核对（fail-closed）', () => {
  const oneSkip = junit(caseOf(abs(PERM), true));
  assert.throws(() => assertSkippedFilesAllowed({ manifest: manifest([PERM]), junitXml: oneSkip, skipCount: 2, root: ROOT }), /归属无法核对/);
  assert.throws(() => assertSkippedFilesAllowed({ manifest: manifest([PERM]), junitXml: '', skipCount: 1, root: ROOT }), /归属无法核对/);
  assert.throws(() => assertSkippedFilesAllowed({ manifest: manifest([PERM]), junitXml: oneSkip, skipCount: undefined, root: ROOT }), /归属无法核对/);
});

test('⑤ Node 22 JUnit 无 file 属性：按用例名在白名单文件源码里归属，恰好一个才算，否则 fail-closed（cc 12-09）', () => {
  const noFile = (name) => '<testcase name="' + name + '" time="0.001" classname="test"><skipped type="skipped" message="true"/></testcase>';
  const src = { [PERM]: "test('posix only acl', () => {})", [SLOTS]: "test('win scene &amp; lock', () => {}); test('shared', ()=>{})" };
  const readSource = (rel) => ({ [PERM]: src[PERM], [SLOTS]: "test('win scene & lock', () => {}); test('shared', ()=>{})" })[rel] || '';
  const xml = junit([noFile('posix only acl'), noFile('win scene &amp; lock'), noFile('not anywhere')].join('\n'));
  assert.deepEqual(skippedFilesFromJunit(xml, ROOT, { candidates: [PERM, SLOTS], readSource }), [PERM, SLOTS, '']);
  const dup = (rel) => "test('shared', ()=>{})";
  assert.deepEqual(skippedFilesFromJunit(junit(noFile('shared')), ROOT, { candidates: [PERM, SLOTS], readSource: dup }), [''], '两个文件都有同名用例 → 不归属');
  assert.deepEqual(skippedFilesFromJunit(junit(noFile('posix only acl')), ROOT), [''], '不给候选 → 照旧 fail-closed');
});
