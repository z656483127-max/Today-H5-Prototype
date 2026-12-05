// env-registry.test.mjs —— 环境变量登记门：源码里出现的每个 process.env.X 必须登记在 docs/env-registry.json，
// 登记里不得有源码已不再使用的陈旧项。新增开关不登记 = 测试红（防配置发散）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));
const CATEGORIES = new Set(['feature-flag', 'secret', 'model', 'storage-path', 'tuning', 'runtime']);

function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.posix.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && !e.name.startsWith('.')) sourceFiles(rel, out); }
    else if (/\.(js|mjs|jsx)$/.test(e.name) && !/\.test\.(js|mjs)$/.test(e.name)) out.push(rel);
  }
  return out;
}
function usedNames() {
  const files = [...['server', 'lib', 'app'].flatMap((d) => sourceFiles(d)), ...['middleware.js', 'instrumentation.js', 'server.js', 'server-3803.js'].filter((f) => fs.existsSync(path.join(root, f)))];
  const names = new Set();
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]+)|\benv\.([A-Z][A-Z0-9_]{3,})|\benv\['([A-Z][A-Z0-9_]+)'\]/g)) names.add(m[1] || m[2] || m[3]);
  }
  return names;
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
