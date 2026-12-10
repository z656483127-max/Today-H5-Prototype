// env-registry.test.mjs —— 环境变量登记门：源码里出现的每个 process.env.X 必须登记在 docs/env-registry.json，
// 登记里不得有源码已不再使用的陈旧项。新增开关不登记 = 测试红（防配置发散）。
//
// 2026-12-06 补漏（agent-85）：原登记门只认字面量（process.env.X / env.X / env['X']），
// 挡不住 env[flag] 这类动态键——实测漏登记 TOMORROW_ASR_ENABLED / TOMORROW_TTS_ENABLED、
// TOMORROW_BRIEF_EVENING_HOUR / TOMORROW_BRIEF_MORNING_HOUR、LLM_CIRCUIT_COOLDOWN_MS /
// LLM_CIRCUIT_FAILURE_THRESHOLD，以及 TOMORROW_BILLING_<维度>_LIMIT 动态族。
//
// 现在对 env[<非字面量>] 做静态解析（解析不出的动态键 = 测试红，不再静默放行）：
//   · 字符串字面量/拼接        → 全名逐个登记；以 _ 结尾的字面量 = 键族前缀，对照 registry.patterns
//   · 单一标识符 flag/key/name → 同文件 const 初始化式 → 函数参数调用点实参 → for..of 解构数组 → .map(flag=>) 容器数组
//   · 函数调用 expr(...)       → 同仓同名函数体内字面量（如 sourceFlag/connectorFlag 里的 'TCK_SOURCE_'）
// 解析出的键名与直读字面量一样进入"必须登记/无陈旧项"两道门。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CATEGORIES = new Set(['feature-flag', 'secret', 'model', 'storage-path', 'tuning', 'runtime']);
const ENV_NAME = /^[A-Z][A-Z0-9_]{2,}$/;

function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) sourceFiles(rel, out); }
    else if (/\.(js|mjs|cjs|jsx)$/.test(e.name) && !/\.test\.(js|mjs|cjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}

const SOURCE_FILES = [
  ...['server', 'lib', 'app'].flatMap((d) => sourceFiles(d)),
  ...['middleware.js', 'instrumentation.js', 'server.js', 'server-3803.js'].filter((f) => fs.existsSync(path.join(root, f))),
];
const sources = new Map(SOURCE_FILES.map((f) => [f, fs.readFileSync(path.join(root, f), 'utf8')]));

// 去掉注释再扫描（保持字符长度/位置不变），避免把 JSDoc 里的 env[TCK_SOURCE_<ID>] 当代码。
function stripComments(src) {
  let out = '';
  let i = 0;
  let state = 'code';
  while (i < src.length) {
    const c = src[i];
    const d = src[i + 1];
    if (state === 'code') {
      if (c === '/' && d === '/') { state = 'line'; out += '  '; i += 2; continue; }
      if (c === '/' && d === '*') { state = 'block'; out += '  '; i += 2; continue; }
      if (c === "'" || c === '"' || c === '`') { state = c; out += c; i += 1; continue; }
      out += c; i += 1; continue;
    }
    if (state === 'line') { if (c === '\n') { state = 'code'; out += c; } else out += ' '; i += 1; continue; }
    if (state === 'block') { if (c === '*' && d === '/') { state = 'code'; out += '  '; i += 2; } else { out += c === '\n' ? c : ' '; i += 1; } continue; }
    if (c === '\\') { out += c + (d ?? ''); i += 2; continue; }
    if (c === state) { state = 'code'; out += c; i += 1; continue; }
    out += c; i += 1;
  }
  return out;
}

const stripped = new Map([...sources].map(([file, src]) => [file, stripComments(src)]));

function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// 抽取片段里的环境变量字面量：全名进 names；以 _ 结尾的（如 'TCK_SOURCE_'、'TOMORROW_BILLING_'）进 prefixes。
function quotedEnvKeys(snippet) {
  const names = new Set();
  const prefixes = new Set();
  for (const m of snippet.matchAll(/'([^'\\\n]+)'|"([^"\\\n]+)"/g)) {
    const value = m[1] ?? m[2];
    if (!/^[A-Z][A-Z0-9_]*$/.test(value)) continue;
    if (value.endsWith('_')) { if (value.length > 1) prefixes.add(value); }
    else if (ENV_NAME.test(value)) names.add(value);
  }
  return { names, prefixes };
}

function matchBalanced(src, openIndex, openChar, closeChar) {
  let depth = 0;
  for (let i = openIndex; i < src.length; i += 1) {
    if (src[i] === openChar) depth += 1;
    else if (src[i] === closeChar) { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function addKeys(target, extra) {
  for (const n of extra.names) target.names.add(n);
  for (const p of extra.prefixes) target.prefixes.add(p);
}

const functionCache = new Map();
// 同仓函数体里出现的环境变量字面量（用于 env[sourceFlag(x)] / const f = connectorFlag(...) 这类调用）。
function functionLiterals(name) {
  if (functionCache.has(name)) return functionCache.get(name);
  const esc = escapeRe(name);
  const patterns = [
    new RegExp('\\b(?:const|let|var)\\s+' + esc + '\\s*=\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>\\s*([^;\\n]+)'),
    new RegExp('\\b(?:const|let|var)\\s+' + esc + '\\s*=\\s*(?:async\\s*)?[A-Za-z_$][\\w$]*\\s*=>\\s*([^;\\n]+)'),
    new RegExp('\\bfunction\\s+' + esc + '\\s*\\([^)]*\\)\\s*\\{'),
  ];
  let result = null;
  for (const src of stripped.values()) {
    for (const re of patterns) {
      const m = re.exec(src);
      if (!m) continue;
      let snippet;
      if (m[0].trimStart().startsWith('function')) {
        const open = m.index + m[0].length - 1;
        const close = matchBalanced(src, open, '{', '}');
        snippet = close < 0 ? '' : src.slice(m.index, close + 1);
      } else snippet = m[1];
      const found = quotedEnvKeys(snippet);
      if (found.names.size || found.prefixes.size) { result = found; break; }
    }
    if (result) break;
  }
  functionCache.set(name, result);
  return result;
}

// 函数参数 key/name/flag 的动态键：找同文件包含该形参的函数，收集所有调用点实参里的字面量。
function callSiteLiterals(src, ident, index) {
  const out = { names: new Set(), prefixes: new Set() };
  for (const m of src.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/g)) {
    const params = m[2].split(',').map((s) => s.trim());
    if (!params.includes(ident)) continue;
    const open = m.index + m[0].length - 1;
    const close = matchBalanced(src, open, '{', '}');
    if (close < 0 || index < m.index || index > close) continue;
    for (const c of src.matchAll(new RegExp('\\b' + escapeRe(m[1]) + '\\s*\\(', 'g'))) {
      const pOpen = c.index + c[0].length - 1;
      const pClose = matchBalanced(src, pOpen, '(', ')');
      if (pClose > 0) addKeys(out, quotedEnvKeys(src.slice(pOpen + 1, pClose)));
    }
    if (out.names.size || out.prefixes.size) return out;
  }
  return null;
}

// for (const [name, key, file] of jsonDomains) —— 解构键来自同文件模块级数组的字面量列。
function destructuredArrayLiterals(src, ident, index) {
  for (const m of src.matchAll(/for\s*\(\s*const\s*\[([^\]]*)\]\s+of\s+([A-Za-z_$][\w$]*)\s*\)/g)) {
    if (!m[1].split(',').map((s) => s.trim()).includes(ident) || m.index > index) continue;
    const pOpen = src.indexOf('(', m.index);
    const pClose = matchBalanced(src, pOpen, '(', ')');
    if (pClose < 0) continue;
    const braceOpen = src.indexOf('{', pClose);
    const braceClose = matchBalanced(src, braceOpen, '{', '}');
    if (braceOpen < 0 || braceClose < 0 || !(braceOpen < index && index < braceClose)) continue;
    const decl = new RegExp('\\b(?:const|let|var)\\s+' + escapeRe(m[2]) + '\\s*=\\s*\\[([\\s\\S]*?)\\];').exec(src);
    if (decl) return quotedEnvKeys(decl[1]);
  }
  return null;
}

// flags.map(flag => ...) —— 容器数组（const flags = [...]）的字面量就是动态键全集。
function mappedArrayLiterals(src, ident, index) {
  for (const m of src.matchAll(new RegExp('([A-Za-z_$][\\w$]*)\\s*\\.\\s*(?:map|forEach)\\s*\\(\\s*' + escapeRe(ident) + '\\s*=>', 'g'))) {
    const callOpen = src.indexOf('(', m.index + m[1].length + 1);
    const callClose = matchBalanced(src, callOpen, '(', ')');
    if (callOpen < 0 || callClose < 0 || !(callOpen < index && index < callClose)) continue;
    const decl = new RegExp('\\b(?:const|let|var)\\s+' + escapeRe(m[1]) + '\\s*=\\s*\\[([\\s\\S]*?)\\];').exec(src);
    if (decl) return quotedEnvKeys(decl[1]);
  }
  return null;
}

function resolveDynamic(file, expr, index) {
  const src = stripped.get(file);
  const direct = quotedEnvKeys(expr);
  if (direct.names.size || direct.prefixes.size) return direct;
  const ident = /^[A-Za-z_$][\w$]*$/.test(expr) ? expr : null;
  if (ident) {
    for (const m of src.matchAll(new RegExp('\\b(?:const|let|var)\\s+' + escapeRe(ident) + '\\s*=\\s*([\\s\\S]*?);', 'g'))) {
      const init = m[1];
      const found = quotedEnvKeys(init);
      if (found.names.size || found.prefixes.size) return found;
      const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(init);
      if (call) { const viaFn = functionLiterals(call[1]); if (viaFn) return viaFn; }
    }
    return callSiteLiterals(src, ident, index) || destructuredArrayLiterals(src, ident, index) || mappedArrayLiterals(src, ident, index);
  }
  const call = /^([A-Za-z_$][\w$]*)\s*\(/.exec(expr);
  return call ? functionLiterals(call[1]) : null;
}

// 直读字面量（原门禁口径 + 带空格的 env[ 'X' ] / process.env['X']，避免换个写法就绕过）。
function directNames(src) {
  const names = new Set();
  for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)|\benv\.([A-Z][A-Z0-9_]+)|\benv\[\s*'([A-Z][A-Z0-9_]+)'\s*\]|\bprocess\.env\[\s*'([A-Z][A-Z0-9_]+)'\s*\]/g)) {
    names.add(m[1] || m[2] || m[3] || m[4]);
  }
  return names;
}

// 环境变量使用全集 = 直读字面量 + 动态键静态解析结果。site 记录保留下来供新增/回归断言用。
let cachedAnalysis;
function analysis() {
  if (cachedAnalysis) return cachedAnalysis;
  const names = new Set();
  const prefixes = new Set();
  for (const src of stripped.values()) for (const n of directNames(src)) names.add(n);
  const sites = [];
  const unresolved = [];
  const seen = new Map();
  for (const [file, src] of stripped) {
    for (const m of src.matchAll(/(?:process\.)?env\[([^\]]*)\]/g)) {
      const expr = m[1].trim();
      if (!expr || /^'[A-Z][A-Z0-9_]*'$/.test(expr) || /^"[A-Z][A-Z0-9_]*"$/.test(expr)) continue; // 字面量归直读门
      if (/[<>;]/.test(expr)) continue; // 注释占位/非表达式（如 env[TCK_SOURCE_<ID>]）
      const key = file + '\u0000' + expr;
      const existing = seen.get(key);
      if (existing) { existing.count += 1; continue; }
      const site = { file, expr, count: 1, index: m.index, resolved: null };
      seen.set(key, site);
      sites.push(site);
    }
  }
  for (const site of sites) {
    const resolved = resolveDynamic(site.file, site.expr, site.index);
    site.resolved = resolved;
    if (!resolved || (!resolved.names.size && !resolved.prefixes.size)) { unresolved.push(site); continue; }
    for (const n of resolved.names) names.add(n);
    for (const p of resolved.prefixes) prefixes.add(p);
  }
  cachedAnalysis = { names, prefixes, sites, unresolved };
  return cachedAnalysis;
}

function usedNames() {
  return analysis().names;
}

const registry = JSON.parse(fs.readFileSync(path.join(root, 'docs/env-registry.json'), 'utf8'));
const byName = new Map(registry.vars.map((v) => [v.name, v]));

test('源码中使用的每个环境变量都已登记（新增开关必须登记）', () => {
  const missing = [...usedNames()].filter((n) => !byName.has(n)).sort();
  assert.deepEqual(missing, [], '未登记的环境变量：' + missing.join(', '));
});

test('登记无陈旧项：登记的变量源码里仍在使用', () => {
  const used = usedNames();
  const stale = registry.vars.map((v) => v.name).filter((n) => !used.has(n)).sort();
  assert.deepEqual(stale, [], '登记了但源码已不用：' + stale.join(', '));
});

test('登记结构合法：名字唯一有序、类别在枚举内、secret 不带默认值、feature-flag 必有 default', () => {
  const names = registry.vars.map((v) => v.name);
  assert.equal(new Set(names).size, names.length, '名字重复');
  assert.deepEqual(names, [...names].sort(), '登记须按名字排序');
  for (const v of registry.vars) {
    assert.ok(CATEGORIES.has(v.category), v.name + ' 类别非法：' + v.category);
    if (v.category === 'secret') assert.equal(v.default, null, v.name + ' 是密钥，不得登记默认值');
    if (v.category === 'feature-flag') assert.ok(typeof v.default === 'string', v.name + ' 是功能开关，必须登记 default');
  }
});

test('三项拼接计划开关已登记且默认关闭', () => {
  for (const n of ['TASK_RETRY_BACKOFF', 'TOMORROW_PROMPT_PREFIX_CACHE', 'TOMORROW_CHAT_HANDOFF']) {
    assert.equal(byName.get(n)?.category, 'feature-flag', n);
    assert.equal(byName.get(n)?.default, '0', n);
  }
});

// 动态拼名的开关族（源码里不以字面出现，如 TCK_SOURCE_<连接器ID>）登记在 patterns：
// 前缀必须在源码中以字符串字面出现，且每个 pattern 必须有 default / description。
test('动态开关族已登记（patterns）：TCK_SOURCE_<ID> 默认关', async () => {
  const patterns = registry.patterns || [];
  const tck = patterns.find((p) => p.prefix === 'TCK_SOURCE_');
  assert.ok(tck, 'TCK_SOURCE_ 前缀未登记');
  assert.equal(tck.category, 'feature-flag');
  assert.equal(tck.default, '0');
  const { CONNECTOR_IDS, connectorFlag } = await import('../tck/sources/contract.mjs');
  for (const id of CONNECTOR_IDS) assert.ok(connectorFlag(id).startsWith(tck.prefix), id);
  for (const p of patterns) {
    assert.ok(CATEGORIES.has(p.category) && typeof p.description === 'string' && p.description, p.prefix);
    const hit = ['server', 'lib', 'app'].flatMap((d) => sourceFiles(d)).some((f) => fs.readFileSync(path.join(root, f), 'utf8').includes("'" + p.prefix + "'"));
    assert.ok(hit, p.prefix + ' 源码已不用（陈旧）');
  }
});

// 新增（agent-85）：动态键扫描门。env[flag] 里的 flag 静态解析 → 解析出的键必须已登记；
// 解析不出的动态键直接红（不允许 env[<任意表达式>] 静默绕过登记）。
test('动态键扫描：env[<非字面量>] 可静态解析出的键必须已登记（挡 env[flag] 绕过登记门）', () => {
  const { sites, unresolved, names, prefixes } = analysis();
  assert.ok(sites.length >= 10, '动态键扫描命中数异常（扫描器可能失效，命中 ' + sites.length + ' 处）');
  assert.deepEqual(
    unresolved.map((s) => s.file + ' :: env[' + s.expr + ']'),
    [],
    '存在无法静态解析的动态 env 键（请改写为可解析的字面量/数组/开关族，或显式登记后再放行）',
  );
  const registered = new Set((registry.patterns || []).map((p) => p.prefix));
  const missingPrefixes = [...prefixes].filter((p) => !registered.has(p)).sort();
  assert.deepEqual(missingPrefixes, [], '动态键族前缀未登记 patterns：' + missingPrefixes.join(', '));
  const missing = [...names].filter((n) => !byName.has(n)).sort();
  assert.deepEqual(missing, [], '动态键解析出但未登记的环境变量：' + missing.join(', '));
});

// 回归锚点：这 4 处是实测漏登记的位置，锁住解析结果（改名/改写法必须同步改登记，不能悄悄回到漏登记）。
test('动态键回归锚点：语音开关 / 简报小时 / 熔断阈值 / 账单限额族可解析且已登记', () => {
  const { sites } = analysis();
  const site = (file, expr) => sites.find((s) => s.file === file && s.expr === expr)?.resolved;
  assert.deepEqual([...site('server/tomorrow/judge/voiceCapability.js', 'flag').names].sort(),
    ['TOMORROW_ASR_ENABLED', 'TOMORROW_TTS_ENABLED']);
  assert.deepEqual([...site('server/tomorrow/application/briefJobs.js', 'key').names].sort(),
    ['TOMORROW_BRIEF_EVENING_HOUR', 'TOMORROW_BRIEF_MORNING_HOUR']);
  assert.deepEqual([...site('lib/llm.js', 'name').names].sort(),
    ['LLM_CIRCUIT_COOLDOWN_MS', 'LLM_CIRCUIT_FAILURE_THRESHOLD', 'LLM_COMPLETE_TIMEOUT_MS', 'LLM_STREAM_TIMEOUT_MS']);
  assert.deepEqual([...site('server/tomorrow/billingLedger.js', "'TOMORROW_BILLING_' + dimension.toUpperCase() + '_LIMIT'").prefixes],
    ['TOMORROW_BILLING_']);
});
