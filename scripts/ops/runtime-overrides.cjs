#!/usr/bin/env node
// runtime-overrides.cjs —— 管理台热改 override 的部署侧只读解析/核对（H1，2026-12-15）
//
// 背景：B3 配置中心把 6 个 allowlist 参数持久化在 <STORE_DATA_DIR>/admin-runtime-overrides.json；
// instrumentation.js 启动时由 server/tomorrow/runtimeOverrides.js 把它们应用到 process.env。
// 于是「部署环境注入的开关值（runtime-switches 清单 66 键）」与「3803 进程真实 env」会在这些键上
// 合法地不一致：sync-demo -Full 重启后如果仍按部署值逐键比对，会把带 hot-override 的正常站点误判 FAIL。
//
// 本模块只读、不写文件，供 runtime-switches.ps1 调用：
//   · inspect：解析 override 文件（缺失=无 override；损坏/不可读=ok:false fail-closed），
//     只返回 allowlist 键的 key/value + revision/updatedAt；不输出 baselines/history/actor/reason（避免敏感/审计信息落日志）。
//   · verify ：输入 expected（部署解析的 66 键）与 live（PEB 读到的进程 env），
//     对 active override 键按“live == override value (hot-override)”比对，其余键仍按部署值 (deploy-env) 比对。
//   · resolveOverridePath：由 demo .env.local 的 STORE_DATA_DIR 解析 override 文件路径（与运行时 adminOverridesPath 同口径）。
//
// 约定：
//   · allowlist 必须与 server/tomorrow/contracts/adminTunables.js 完全一致（runtime-overrides.test.mjs 直接 import 真模块核对）；
//   · 未知键/非法值一律忽略（与运行时 sanitizeState 同口径），只统计忽略数量/键名，不应用；
//   · stdout 只输出一行 ASCII JSON（PS 5.1 通过 & node 读取时不受控制台编码影响）；错误也是 ASCII code。
//   · 版本号必须为 1；损坏文件由运行时在首次写入前备份 *.corrupt-*，部署侧不写任何文件。
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const OVERRIDES_FILE = 'admin-runtime-overrides.json';
const OVERRIDES_VERSION = 1;

// 与 server/tomorrow/contracts/adminTunables.js 的 ADMIN_TUNABLES 保持一致（默认值/范围/类型）。
const ALLOWLIST = Object.freeze([
  Object.freeze({ key: 'TOMORROW_RELATION_EXTRACT', type: 'bool', default: '0' }),
  Object.freeze({ key: 'TOMORROW_PROACTIVE_SHADOW', type: 'bool', default: '0' }),
  Object.freeze({ key: 'TOMORROW_VERIFIER', type: 'bool', default: '0' }),
  Object.freeze({ key: 'TCK_DAILY_LIMIT', type: 'int', min: 1, max: 100, default: '12' }),
  Object.freeze({ key: 'PUSH_JUDGE_DRYRUN', type: 'bool', default: '1' }),
  Object.freeze({ key: 'TOMORROW_HABITS', type: 'bool', default: '0' }),
]);
const ALLOWLIST_KEYS = Object.freeze(ALLOWLIST.map((tunable) => tunable.key));

function normalizeTunableValue(tunable, raw) {
  if (!tunable || typeof tunable !== 'object') return { ok: false, code: 'unknown-key' };
  if (tunable.type === 'bool') {
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (value === true || value === 1 || value === '1' || value === 'true') return { ok: true, value: '1' };
    if (value === false || value === 0 || value === '0' || value === 'false') return { ok: true, value: '0' };
    return { ok: false, code: 'invalid-bool' };
  }
  if (tunable.type === 'int') {
    let parsed;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw) || !Number.isInteger(raw)) return { ok: false, code: 'invalid-int' };
      parsed = raw;
    } else if (typeof raw === 'string' && /^[+-]?\d+$/.test(raw.trim())) {
      parsed = Number(raw.trim());
      if (!Number.isSafeInteger(parsed)) return { ok: false, code: 'invalid-int' };
    } else {
      return { ok: false, code: 'invalid-int' };
    }
    if ((tunable.min !== undefined && parsed < tunable.min) || (tunable.max !== undefined && parsed > tunable.max)) {
      return { ok: false, code: 'out-of-range' };
    }
    return { ok: true, value: String(parsed) };
  }
  return { ok: false, code: 'unsupported-type' };
}

function unquote(value) {
  const text = String(value == null ? '' : value).trim();
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    return text.slice(1, -1);
  }
  return text;
}

// 与 server/tomorrow/runtimeOverrides.js 的 adminOverridesPath 同口径：
//   STORE_DATA_DIR（demo .env.local 解析，未设为 <DST>/data；运行时 cwd 即 DST） + admin-runtime-overrides.json
function resolveOverridePath({ envFile = '', overrideFile = '' } = {}) {
  if (overrideFile) return path.resolve(String(overrideFile));
  if (!envFile) throw Error('envFile or overrideFile required');
  const envPath = path.resolve(String(envFile));
  let storeDir = '';
  try {
    const text = fs.readFileSync(envPath, 'utf8');
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      const index = line.indexOf('=');
      if (index <= 0) continue;
      if (line.slice(0, index).trim() !== 'STORE_DATA_DIR') continue;
      storeDir = unquote(line.slice(index + 1));
    }
  } catch {
    // env 文件不可读时按约定回退到 <env 所在目录>/data（与运行时 cwd 缺省一致）
  }
  if (!storeDir) storeDir = path.join(path.dirname(envPath), 'data');
  else if (!path.isAbsolute(storeDir)) storeDir = path.resolve(path.dirname(envPath), storeDir);
  return path.join(storeDir, OVERRIDES_FILE);
}

function emptyInfo(overrideFile, extra = {}) {
  return {
    ok: true,
    exists: false,
    corrupt: false,
    overrideFile,
    revision: 0,
    updatedAt: null,
    overrides: [],
    ignoredKeys: [],
    ignoredUnknownCount: 0,
    error: null,
    ...extra,
  };
}

function inspectOverrides({ overrideFile = '', envFile = '' } = {}) {
  let file;
  try {
    file = resolveOverridePath({ envFile, overrideFile });
  } catch (error) {
    return { ...emptyInfo(null), ok: false, corrupt: false, error: 'path-unresolved' };
  }
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (error) {
    if (error && error.code === 'ENOENT') return emptyInfo(file);
    return { ...emptyInfo(file), ok: false, exists: true, corrupt: true, error: 'unreadable' };
  }
  if (!stat.isFile()) return { ...emptyInfo(file), ok: false, exists: true, corrupt: true, error: 'not-a-file' };
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ...emptyInfo(file), ok: false, exists: true, corrupt: true, error: 'unreadable' };
  }
  let raw;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return { ...emptyInfo(file), ok: false, exists: true, corrupt: true, error: 'corrupt-json' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...emptyInfo(file), ok: false, exists: true, corrupt: true, error: 'invalid-state' };
  }
  if (raw.version !== OVERRIDES_VERSION) {
    return { ...emptyInfo(file), ok: false, exists: true, corrupt: true, error: 'version-mismatch' };
  }
  const values = raw.values && typeof raw.values === 'object' && !Array.isArray(raw.values) ? raw.values : {};
  const overrides = [];
  const ignoredKeys = [];
  let ignoredUnknownCount = 0;
  for (const key of Object.keys(values)) {
    if (!ALLOWLIST_KEYS.includes(key)) ignoredUnknownCount += 1;
  }
  for (const tunable of ALLOWLIST) {
    if (!Object.prototype.hasOwnProperty.call(values, tunable.key)) continue;
    const entry = values[tunable.key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      ignoredKeys.push({ key: tunable.key, reason: 'not-an-object' });
      continue;
    }
    const normalized = normalizeTunableValue(tunable, entry.value);
    if (!normalized.ok) {
      ignoredKeys.push({ key: tunable.key, reason: normalized.code });
      continue;
    }
    overrides.push({ key: tunable.key, value: normalized.value });
  }
  const revision = Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0;
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  return {
    ok: true,
    exists: true,
    corrupt: false,
    overrideFile: file,
    revision,
    updatedAt,
    overrides,
    ignoredKeys,
    ignoredUnknownCount,
    error: null,
  };
}

// expected: 部署解析的 { key: value }；live: PEB 读到的 { key: value }（缺键=空串）。
// 返回 { ok, checks, mismatches, hotKeys, overrides, revision, ... }；override 损坏/不可读时 ok:false（fail-closed）。
function verifyOverrides({ expected = {}, live = {}, overrideInfo }) {
  const info = overrideInfo || inspectOverrides({ overrideFile: (overrideInfo && overrideInfo.overrideFile) || '' });
  if (!info.ok) {
    return {
      ok: false,
      error: info.error || 'override-unavailable',
      overrideFile: info.overrideFile || null,
      revision: info.revision || 0,
      updatedAt: info.updatedAt || null,
      overrides: [],
      hotKeys: [],
      checks: [],
      mismatches: [],
      checkedKeys: 0,
    };
  }
  const expectedMap = new Map();
  for (const [key, value] of Object.entries(expected || {})) expectedMap.set(String(key), String(value == null ? '' : value));
  const overrideMap = new Map(info.overrides.map((item) => [item.key, item.value]));
  const keys = [...expectedMap.keys()];
  for (const item of info.overrides) {
    if (!expectedMap.has(item.key)) keys.push(item.key);
  }
  const checks = [];
  for (const key of keys) {
    const isOverride = overrideMap.has(key);
    const want = isOverride ? overrideMap.get(key) : expectedMap.get(key);
    const actual = Object.prototype.hasOwnProperty.call(live || {}, key) ? String(live[key] == null ? '' : live[key]) : '';
    const ok = actual === want;
    checks.push({ key, expected: want, live: actual, mode: isOverride ? 'hot-override' : 'deploy-env', ok });
  }
  const mismatches = checks.filter((check) => !check.ok);
  return {
    ok: mismatches.length === 0,
    error: null,
    overrideFile: info.overrideFile,
    revision: info.revision,
    updatedAt: info.updatedAt,
    overrides: info.overrides,
    hotKeys: info.overrides.map((item) => item.key),
    checks,
    mismatches,
    checkedKeys: checks.length,
  };
}

function parseCli(argv) {
  const [command, ...rest] = argv;
  const opts = { command, overrideFile: '', envFile: '', inputFile: '' };
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    let key = '';
    let value = '';
    if (token === '--override-file' || token === '--env-file' || token === '--input-file') {
      key = token;
      value = rest[i + 1];
      if (!value || value.startsWith('--')) throw Error('missing value for ' + token);
      i += 1;
    } else if (token.startsWith('--override-file=')) {
      key = '--override-file';
      value = token.slice('--override-file='.length);
    } else if (token.startsWith('--env-file=')) {
      key = '--env-file';
      value = token.slice('--env-file='.length);
    } else if (token.startsWith('--input-file=')) {
      key = '--input-file';
      value = token.slice('--input-file='.length);
    } else {
      throw Error('unknown argument: ' + token);
    }
    if (key === '--override-file') opts.overrideFile = value;
    else if (key === '--env-file') opts.envFile = value;
    else opts.inputFile = value;
  }
  return opts;
}

function readStdinJson(inputFile = '') {
  try {
    // Windows PowerShell 某些环境会在管道开端写 UTF-8 BOM；JSON.parse 不接受 BOM，先剥掉。
    const text = (inputFile ? fs.readFileSync(inputFile, 'utf8') : fs.readFileSync(0, 'utf8')).replace(/^\uFEFF/, '');
    if (!text.trim()) return { ok: false, error: 'empty-stdin' };
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: false, error: 'invalid-stdin' };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: 'invalid-stdin' };
  }
}

function runCli(argv) {
  const opts = parseCli(argv);
  if (opts.command === 'inspect') {
    if (!opts.overrideFile && !opts.envFile) throw Error('inspect requires --override-file or --env-file');
    const info = inspectOverrides({ overrideFile: opts.overrideFile, envFile: opts.envFile });
    return { result: info, exitCode: info.ok ? 0 : 1 };
  }
  if (opts.command === 'verify') {
    if (!opts.overrideFile && !opts.envFile) throw Error('verify requires --override-file or --env-file');
    const info = inspectOverrides({ overrideFile: opts.overrideFile, envFile: opts.envFile });
    if (!info.ok) {
      return {
        result: {
          ok: false, error: info.error, overrideFile: info.overrideFile, revision: info.revision || 0,
          updatedAt: info.updatedAt || null, overrides: [], hotKeys: [], checks: [], mismatches: [], checkedKeys: 0,
        },
        exitCode: 1,
      };
    }
    const input = readStdinJson(opts.inputFile);
    if (!input.ok) return { result: { ok: false, error: input.error }, exitCode: 1 };
    const expected = input.value.expected && typeof input.value.expected === 'object' && !Array.isArray(input.value.expected)
      ? input.value.expected : {};
    const live = input.value.live && typeof input.value.live === 'object' && !Array.isArray(input.value.live)
      ? input.value.live : {};
    const result = verifyOverrides({ expected, live, overrideInfo: info });
    return { result, exitCode: result.ok ? 0 : 1 };
  }
  throw Error('unknown command: ' + String(opts.command) + ' (support inspect/verify)');
}

module.exports = {
  OVERRIDES_FILE,
  OVERRIDES_VERSION,
  ALLOWLIST,
  ALLOWLIST_KEYS,
  normalizeTunableValue,
  resolveOverridePath,
  inspectOverrides,
  verifyOverrides,
  runCli,
};

if (require.main === module) {
  try {
    const { result, exitCode } = runCli(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result) + '\n');
    process.exitCode = exitCode;
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: 'bad-arguments', detail: String(error && error.message ? error.message : error).replace(/[^\x20-\x7E]/g, '?') }) + '\n');
    process.exitCode = 1;
  }
}
