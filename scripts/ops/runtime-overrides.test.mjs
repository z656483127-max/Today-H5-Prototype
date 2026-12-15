// scripts/ops/runtime-overrides.test.mjs —— H1 热改 override 部署侧解析/核对验收（task-24）
//
// 背景回归：instrumentation.js 启动时会把 <STORE_DATA_DIR>/admin-runtime-overrides.json 的持久化
// override 应用到 process.env；sync-demo.ps1 重启后若仍按部署解析值逐键核对 PEB env，会把
// 带 hot-override 的正常站点误判 FAIL（进程 env 不一致 → exit 1、deploy-manifest 不落）。
// 本测试用临时目录/临时 override 文件/伪 live 值验证：
//   ① allowlist 与 server/tomorrow/contracts/adminTunables.js 真模块一致（防漂移）；
//   ② 路径解析与运行时同口径（STORE_DATA_DIR / 回退 <DST>/data）；
//   ③ inspect 只吐 allowlist 的 key/value + revision；未知键/非法值忽略；损坏/版本不符 fail-closed；
//   ④ verify 对 active override 键按 live==override（hot-override）比对，其余键仍按部署值（deploy-env）；
//   ⑤ 无 override 时与既有逐键校验同口径（deploy-env 全比对）；
//   ⑥ CLI 输出单行 ASCII JSON、不泄露 baselines/history/actor/reason；失败退出码非零。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const helper = require('./runtime-overrides.cjs');
const { ADMIN_TUNABLES } = await import('../../server/tomorrow/contracts/adminTunables.js');

const helperScript = fileURLToPath(new URL('./runtime-overrides.cjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const runtimeSwitches = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts', 'ops', 'runtime-switches.json'), 'utf8'));

function tempDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SECRET_ACTOR = 'own-secret-admin-7f2a';
const SECRET_REASON = 'sensitive-reason-text-avoid-leak';

function overrideDoc(values, extra = {}) {
  return {
    version: 1,
    revision: 7,
    updatedAt: '2026-12-15T10:00:00.000Z',
    updatedBy: SECRET_ACTOR,
    baselines: { TCK_DAILY_LIMIT: '12', PUSH_JUDGE_DRYRUN: '1' },
    values,
    history: [{ revision: 7, key: 'TCK_DAILY_LIMIT', action: 'set', actor: SECRET_ACTOR, actorName: 'admin', reason: SECRET_REASON, beforeValue: '12', afterValue: '20' }],
    ...extra,
  };
}

function writeOverride(t, doc, name = 'admin-runtime-overrides.json') {
  const dir = tempDir(t, 'runtime-overrides-dir-');
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof doc === 'string' ? doc : JSON.stringify(doc, null, 2));
  return file;
}

function writeDemoEnv(t, content, name = '.env.local') {
  const dir = tempDir(t, 'runtime-overrides-dst-');
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return { dir, file };
}

const entry = (value, extra = {}) => ({ value, baseline: '12', updatedAt: '2026-12-15T10:00:00.000Z', updatedBy: SECRET_ACTOR, reason: SECRET_REASON, ...extra });
const cli = (args, input) => spawnSync(process.execPath, [helperScript, ...args], {
  encoding: 'utf8', input, env: { ...process.env },
});

test('① allowlist 与真实 adminTunables 契约一致（键/类型/默认值/范围；6 个非敏感键）', () => {
  assert.equal(helper.ALLOWLIST.length, 6);
  assert.deepEqual(helper.ALLOWLIST_KEYS, ADMIN_TUNABLES.map((tunable) => tunable.key));
  for (const tunable of ADMIN_TUNABLES) {
    const mirror = helper.ALLOWLIST.find((item) => item.key === tunable.key);
    assert.ok(mirror, 'helper 缺少 allowlist 键 ' + tunable.key);
    assert.equal(mirror.type, tunable.type, tunable.key + ' 类型漂移');
    assert.equal(mirror.default, tunable.default, tunable.key + ' 默认值漂移');
    assert.equal(mirror.min, tunable.min, tunable.key + ' min 漂移');
    assert.equal(mirror.max, tunable.max, tunable.key + ' max 漂移');
  }
  // 只有 1 个 override 键不在 66 键运行态清单内（TOMORROW_HABITS）——verify 也要覆盖它。
  const missing = helper.ALLOWLIST_KEYS.filter((key) => !Object.prototype.hasOwnProperty.call(runtimeSwitches.switches, key));
  assert.deepEqual(missing, ['TOMORROW_HABITS']);
});

test('② resolveOverridePath：STORE_DATA_DIR（含引号/相对路径）与回退 <DST>/data 同运行时口径', (t) => {
  const store = path.join(tempDir(t, 'runtime-store-'), 'view-data');
  const a = writeDemoEnv(t, 'PORT=3803\nSTORE_DATA_DIR=' + store + '\n');
  assert.equal(helper.resolveOverridePath({ envFile: a.file }), path.join(store, 'admin-runtime-overrides.json'));
  const spaced = path.join(tempDir(t, 'runtime-store spaced-'), 'view data');
  const b = writeDemoEnv(t, 'STORE_DATA_DIR="' + spaced + '"\n');
  assert.equal(helper.resolveOverridePath({ envFile: b.file }), path.join(spaced, 'admin-runtime-overrides.json'));
  const c = writeDemoEnv(t, 'STORE_DATA_DIR=rel-data\n');
  assert.equal(helper.resolveOverridePath({ envFile: c.file }), path.join(c.dir, 'rel-data', 'admin-runtime-overrides.json'));
  const d = writeDemoEnv(t, 'PORT=3803\n');
  assert.equal(helper.resolveOverridePath({ envFile: d.file }), path.join(d.dir, 'data', 'admin-runtime-overrides.json'));
  const custom = path.join(tempDir(t, 'runtime-custom-'), 'custom.json');
  assert.equal(helper.resolveOverridePath({ overrideFile: custom }), path.resolve(custom));
  assert.throws(() => helper.resolveOverridePath({}), /envFile or overrideFile/);
});

test('③ inspect：缺失=无 override；只吐 allowlist key/value+revision；未知/非法忽略；损坏/版本不符 fail-closed', (t) => {
  const missingFile = path.join(tempDir(t, 'missing-'), 'nope.json');
  assert.deepEqual(helper.inspectOverrides({ overrideFile: missingFile }), {
    ok: true, exists: false, corrupt: false, overrideFile: missingFile,
    revision: 0, updatedAt: null, overrides: [], ignoredKeys: [], ignoredUnknownCount: 0, error: null,
  });
  const file = writeOverride(t, overrideDoc({
    TCK_DAILY_LIMIT: entry('20'),
    PUSH_JUDGE_DRYRUN: entry('0'),
    TOMORROW_VERIFIER: entry('not-a-bool'),
    TOMORROW_HABITS: entry('1'),
    EVIL_UNKNOWN_KEY: entry('1'),
    TOMORROW_RELATION_EXTRACT: 'not-an-object',
  }));
  const info = helper.inspectOverrides({ overrideFile: file });
  assert.equal(info.ok, true);
  assert.equal(info.exists, true);
  assert.equal(info.corrupt, false);
  assert.equal(info.revision, 7);
  assert.equal(info.updatedAt, '2026-12-15T10:00:00.000Z');
  assert.deepEqual(info.overrides, [
    { key: 'TCK_DAILY_LIMIT', value: '20' },
    { key: 'PUSH_JUDGE_DRYRUN', value: '0' },
    { key: 'TOMORROW_HABITS', value: '1' },
  ]);
  assert.deepEqual(info.ignoredKeys, [
    { key: 'TOMORROW_RELATION_EXTRACT', reason: 'not-an-object' },
    { key: 'TOMORROW_VERIFIER', reason: 'invalid-bool' },
  ]);
  assert.equal(info.ignoredUnknownCount, 1);
  // 不泄露审计/基线/原因等字段。
  const text = JSON.stringify(info);
  for (const secret of [SECRET_ACTOR, SECRET_REASON, 'baselines', 'history', 'EVIL_UNKNOWN_KEY']) {
    assert.equal(text.includes(secret), false, 'inspect 输出不得包含 ' + secret);
  }
  // 损坏 JSON / 版本不符 / 非对象 / 目录 → fail-closed（ok:false, corrupt:true）。
  for (const [label, doc, errorCode] of [
    ['corrupt', '{ not json', 'corrupt-json'],
    ['version', overrideDoc({}, { version: 2 }), 'version-mismatch'],
    ['array', '[]', 'invalid-state'],
    ['not-file', '', 'not-a-file'],
  ]) {
    const bad = writeOverride(t, doc, label === 'not-file' ? 'dir-as-file' : 'bad.json');
    if (label === 'not-file') fs.rmSync(bad, { recursive: true, force: true });
    if (label === 'not-file') fs.mkdirSync(bad, { recursive: true });
    else if (label === 'array') fs.writeFileSync(bad, doc);
    const parsed = helper.inspectOverrides({ overrideFile: bad });
    assert.equal(parsed.ok, false, label + ' 必须 ok:false');
    assert.equal(parsed.corrupt, true, label + ' 必须 corrupt:true');
    assert.equal(parsed.error, errorCode, label + ' error 码');
    assert.deepEqual(parsed.overrides, []);
  }
});

test('④ verify：override 键按 live==override（hot-override）比对，其余键按部署值（deploy-env）；无 override 同旧口径', (t) => {
  const expected = { ...runtimeSwitches.switches };
  const noOverride = helper.verifyOverrides({
    expected,
    live: { ...expected },
    overrideInfo: helper.inspectOverrides({ overrideFile: path.join(tempDir(t, 'none-'), 'nope.json') }),
  });
  assert.equal(noOverride.ok, true);
  assert.equal(noOverride.checkedKeys, Object.keys(expected).length);
  assert.equal(noOverride.checks.every((check) => check.mode === 'deploy-env' && check.ok), true);
  assert.deepEqual(noOverride.hotKeys, []);

  const file = writeOverride(t, overrideDoc({
    TCK_DAILY_LIMIT: entry('20'),
    PUSH_JUDGE_DRYRUN: entry('0'),
    TOMORROW_HABITS: entry('1'),
  }));
  const info = helper.inspectOverrides({ overrideFile: file });
  // 模拟 instrumentation 启动后 PEB 里的真实 env：部署值 + override 覆盖。
  const live = { ...expected, TCK_DAILY_LIMIT: '20', PUSH_JUDGE_DRYRUN: '0', TOMORROW_HABITS: '1' };
  const verdict = helper.verifyOverrides({ expected, live, overrideInfo: info });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.mismatches));
  assert.deepEqual(verdict.hotKeys, ['TCK_DAILY_LIMIT', 'PUSH_JUDGE_DRYRUN', 'TOMORROW_HABITS']);
  assert.equal(verdict.checkedKeys, Object.keys(expected).length + 1, '66 键 + override-only 的 TOMORROW_HABITS');
  const byKey = Object.fromEntries(verdict.checks.map((check) => [check.key, check]));
  assert.deepEqual(byKey.TCK_DAILY_LIMIT, { key: 'TCK_DAILY_LIMIT', expected: '20', live: '20', mode: 'hot-override', ok: true });
  assert.deepEqual(byKey.PUSH_JUDGE_DRYRUN, { key: 'PUSH_JUDGE_DRYRUN', expected: '0', live: '0', mode: 'hot-override', ok: true });
  assert.deepEqual(byKey.TOMORROW_HABITS, { key: 'TOMORROW_HABITS', expected: '1', live: '1', mode: 'hot-override', ok: true });
  assert.deepEqual(byKey.TCK_CARD, { key: 'TCK_CARD', expected: expected.TCK_CARD, live: expected.TCK_CARD, mode: 'deploy-env', ok: true });

  // 关键回归：override 键的 live 仍是部署值（override 未生效/被回退）→ mismatch 必须标 hot-override。
  const staleLive = { ...expected, TOMORROW_HABITS: '1' };
  const stale = helper.verifyOverrides({ expected, live: staleLive, overrideInfo: info });
  assert.equal(stale.ok, false);
  assert.deepEqual(stale.mismatches.map((m) => [m.key, m.mode, m.expected, m.live]), [
    ['TCK_DAILY_LIMIT', 'hot-override', '20', expected.TCK_DAILY_LIMIT],
    ['PUSH_JUDGE_DRYRUN', 'hot-override', '0', expected.PUSH_JUDGE_DRYRUN],
  ]);
  // 非 override 键不一致仍按 deploy-env 报。
  const otherLive = { ...live, TCK_CARD: expected.TCK_CARD === '1' ? '0' : '1' };
  const other = helper.verifyOverrides({ expected, live: otherLive, overrideInfo: info });
  assert.equal(other.ok, false);
  assert.deepEqual(other.mismatches.map((m) => [m.key, m.mode]), [['TCK_CARD', 'deploy-env']]);
  // 缺键按空串比对（与旧 PEB 校验一致）。
  const missingLive = { ...live };
  delete missingLive.TCK_CARD;
  const missing = helper.verifyOverrides({ expected, live: missingLive, overrideInfo: info });
  assert.equal(missing.ok, false);
  assert.equal(missing.mismatches[0].live, '');
});

test('⑤ verify 对损坏 override 文件 fail-closed（不会把未知 override 当成无 override 放行）', (t) => {
  const expected = { ...runtimeSwitches.switches };
  const file = writeOverride(t, '{ broken');
  const info = helper.inspectOverrides({ overrideFile: file });
  assert.equal(info.ok, false);
  const verdict = helper.verifyOverrides({ expected, live: { ...expected }, overrideInfo: info });
  assert.equal(verdict.ok, false);
  assert.equal(verdict.error, 'corrupt-json');
  assert.deepEqual(verdict.checks, []);
  assert.equal(verdict.checkedKeys, 0);
  // 不传 overrideInfo 且路径不可解析 → 同样 fail-closed。
  const unresolved = helper.verifyOverrides({ expected, live: { ...expected } });
  assert.equal(unresolved.ok, false);
  assert.equal(unresolved.error, 'path-unresolved');
});

test('⑥ CLI：inspect/verify 单行 ASCII JSON；伪 live 值经 stdin 传入；退出码 0/1；不泄露审计字段', (t) => {
  const expected = { ...runtimeSwitches.switches };
  const file = writeOverride(t, overrideDoc({ TCK_DAILY_LIMIT: entry('20'), TOMORROW_HABITS: entry('1') }));
  const inspect = cli(['inspect', '--override-file', file]);
  assert.equal(inspect.status, 0, inspect.stdout + inspect.stderr);
  assert.equal(inspect.stdout.trim().split(/\r?\n/).length, 1, 'inspect 只输出一行 JSON');
  assert.match(inspect.stdout.trim(), /^[\x20-\x7E]+$/, 'stdout 必须纯 ASCII（PS 5.1 读取安全）');
  const info = JSON.parse(inspect.stdout.trim());
  assert.equal(info.ok, true);
  assert.equal(info.revision, 7);
  assert.deepEqual(info.overrides, [{ key: 'TCK_DAILY_LIMIT', value: '20' }, { key: 'TOMORROW_HABITS', value: '1' }]);
  assert.equal(inspect.stdout.includes(SECRET_ACTOR), false);
  assert.equal(inspect.stdout.includes(SECRET_REASON), false);

  const live = { ...expected, TCK_DAILY_LIMIT: '20', TOMORROW_HABITS: '1' };
  const okRun = cli(['verify', '--override-file', file], JSON.stringify({ expected, live }));
  assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);
  assert.equal(okRun.stdout.trim().split(/\r?\n/).length, 1);
  assert.match(okRun.stdout.trim(), /^[\x20-\x7E]+$/);
  const okVerdict = JSON.parse(okRun.stdout.trim());
  assert.equal(okVerdict.ok, true);
  assert.deepEqual(okVerdict.hotKeys, ['TCK_DAILY_LIMIT', 'TOMORROW_HABITS']);
  assert.equal(okVerdict.checkedKeys, Object.keys(expected).length + 1);
  assert.equal(okRun.stdout.includes(SECRET_ACTOR), false);
  assert.equal(okRun.stdout.includes(SECRET_REASON), false);

  // 伪 live 仍为部署值 → exit 1，mismatch 标 hot-override。
  const badLive = { ...expected, TOMORROW_HABITS: '1' };
  const badRun = cli(['verify', '--override-file', file], JSON.stringify({ expected, live: badLive }));
  assert.equal(badRun.status, 1, badRun.stdout + badRun.stderr);
  const badVerdict = JSON.parse(badRun.stdout.trim());
  assert.equal(badVerdict.ok, false);
  assert.deepEqual(badVerdict.mismatches.map((m) => m.key), ['TCK_DAILY_LIMIT']);
  assert.equal(badVerdict.mismatches[0].mode, 'hot-override');

  // 损坏文件：inspect exit 1；verify 顶层 ok:false+error。
  const broken = writeOverride(t, '{ not json');
  const brokenInspect = cli(['inspect', '--override-file', broken]);
  assert.equal(brokenInspect.status, 1);
  assert.equal(JSON.parse(brokenInspect.stdout.trim()).error, 'corrupt-json');
  const brokenVerify = cli(['verify', '--override-file', broken], JSON.stringify({ expected, live: { ...expected } }));
  assert.equal(brokenVerify.status, 1);
  assert.equal(JSON.parse(brokenVerify.stdout.trim()).error, 'corrupt-json');

  // 缺失文件 = 无 override（inspect exit 0；verify 仍按部署值比对）。
  const missing = path.join(tempDir(t, 'cli-missing-'), 'nope.json');
  const missingInspect = cli(['inspect', '--override-file', missing]);
  assert.equal(missingInspect.status, 0);
  assert.equal(JSON.parse(missingInspect.stdout.trim()).exists, false);
  const missingVerify = cli(['verify', '--override-file', missing], JSON.stringify({ expected, live: { ...expected } }));
  assert.equal(missingVerify.status, 0);
  assert.equal(JSON.parse(missingVerify.stdout.trim()).checkedKeys, Object.keys(expected).length);

  // 错误参数/坏 stdin：exit 1 + ASCII JSON，不抛栈。
  const noArgs = cli(['inspect']);
  assert.equal(noArgs.status, 1);
  assert.match(noArgs.stdout.trim(), /^[\x20-\x7E]+$/);
  const badStdin = cli(['verify', '--override-file', missing], '{ not json');
  assert.equal(badStdin.status, 1);
  assert.equal(JSON.parse(badStdin.stdout.trim()).error, 'invalid-stdin');
});
