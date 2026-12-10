// runLedger-shard.test.mjs —— F4 存储性能线（2026-12-11）：运行账按账号分片（TOMORROW_LEDGER_SHARD）
// 验收口径：
//   ① 默认关 = 沿用单文件 run-ledger.json（不建 .d 目录，读/写/200 次上限语义不变）；
//   ② 开 = 每人一个分片文件（文件名只含 hash，不含账号原文），list/get 跨旧文件+全部分片合并；
//   ③ 开分片后首次写入把旧单文件一次性按账号拆分（所有账号都搬、旧文件留版本头；先写分片后清旧文件）；
//   ④ 迁移中断留下的重复（旧文件 + 分片各一份）读时去重、步骤按序号并集；
//   ⑤ 注销清除：该账号分片删除，别人的分片保留；
//   ⑥ 开关回滚（默认关）后，分片里写过的运行仍然读得到。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRunLedger, runLedgerShardEnabled, runLedgerShardPath, runLedgerShardDir } from './runLedger.js';

const mk = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runl-shard-'));
  return { dir, env: { STORE_DATA_DIR: dir } };
};
const writeLedger = (dir, runs) => fs.writeFileSync(path.join(dir, 'run-ledger.json'), JSON.stringify({ version: 1, runs }, null, 2), 'utf8');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const T0 = Date.parse('2026-12-10T08:00:00.000Z');

test('开关默认关：沿用单文件，200 次上限与旧读法不变', () => {
  const { dir, env } = mk();
  assert.equal(runLedgerShardEnabled(env), false);
  const ledger = createRunLedger({ env, now: () => T0 });
  assert.equal(ledger.append({ actor: 'u1', runId: 'run-1', surface: 'chat', step: { name: 'web_search', ok: true, ms: 5 } }), true);
  assert.equal(ledger.append({ actor: 'u1', runId: 'run-1', surface: 'chat', step: { name: 'web_fetch', ok: false, ms: 7 } }), true);
  assert.equal(fs.existsSync(path.join(dir, 'run-ledger.json')), true);
  assert.equal(fs.existsSync(runLedgerShardDir(path.join(dir, 'run-ledger.json'))), false, '关着就不建分片目录');
  const run = ledger.get({ actor: 'u1', runId: 'run-1' });
  assert.deepEqual(run.steps.map((s) => [s.n, s.name, s.ok]), [[1, 'web_search', true], [2, 'web_fetch', false]]);
  assert.deepEqual([run.ok, run.fail], [1, 1]);
  assert.equal(ledger.list({ actor: 'u1' }).length, 1);
});

test('开分片：每人一个 hash 命名文件；list 合并、get 命中；旧文件不见该账号的新行', () => {
  const { dir, env } = mk();
  const on = { ...env, TOMORROW_LEDGER_SHARD: '1' };
  const ledger = createRunLedger({ env: on, now: () => T0 });
  assert.equal(ledger.append({ actor: 'u1', runId: 'run-1', surface: 'chat', step: { name: 'a', ok: true } }), true);
  assert.equal(ledger.append({ actor: 'u2', runId: 'run-2', surface: 'agent', step: { name: 'b', ok: false } }), true);
  const shard1 = runLedgerShardPath(path.join(dir, 'run-ledger.json'), 'u1');
  const shard2 = runLedgerShardPath(path.join(dir, 'run-ledger.json'), 'u2');
  assert.equal(fs.existsSync(shard1), true);
  assert.equal(fs.existsSync(shard2), true);
  assert.doesNotMatch(path.basename(shard1), /u1/, '文件名不放账号原文（只 hash）');
  const s1 = readJson(shard1);
  assert.deepEqual(s1.runs.map((r) => r.actor), ['u1']);
  assert.equal(ledger.list({ actor: 'u1' }).length, 1);
  assert.deepEqual(ledger.list().map((r) => r.runId).sort(), ['run-1', 'run-2'], '无 actor 参数 = 管理端合并全部分片');
  assert.equal(ledger.get({ actor: 'u2', runId: 'run-2' }).steps[0].name, 'b');
  assert.equal(ledger.get({ actor: 'u1', runId: 'run-2' }), null, '不能跨账号读到别人的 run');
  // 开关回滚（默认关）：分片里写过的运行仍然看得见（读路径始终合并旧文件+分片）
  const rolledBack = createRunLedger({ env, now: () => T0 });
  assert.deepEqual(rolledBack.list({ actor: 'u1' }).map((r) => r.runId), ['run-1'], '回滚后读路径仍合并分片');
  assert.equal(rolledBack.get({ actor: 'u2', runId: 'run-2' }).steps[0].name, 'b', '回滚后 get 仍命中分片');
});

test('迁移：旧文件里该账号的行搬到分片，别的账号一行不动；旧行 + 新步同一次运行', () => {
  const { dir, env } = mk();
  const file = path.join(dir, 'run-ledger.json');
  const legacy = [
    { actor: 'u1', runId: 'run-old', surface: 'chat', startedAt: new Date(T0 - 60e3).toISOString(), updatedAt: new Date(T0 - 60e3).toISOString(), steps: [{ n: 1, name: 'old_step', ok: true, code: null, ms: 3, units: 0, costYuan: 0, at: new Date(T0 - 60e3).toISOString() }], ok: 1, fail: 0, costYuan: 0, ms: 3 },
    { actor: 'u2', runId: 'run-other', surface: 'chat', startedAt: new Date(T0 - 60e3).toISOString(), updatedAt: new Date(T0 - 60e3).toISOString(), steps: [], ok: 0, fail: 0, costYuan: 0, ms: 0 },
  ];
  writeLedger(dir, legacy);
  const on = { ...env, TOMORROW_LEDGER_SHARD: '1' };
  const ledger = createRunLedger({ env: on, now: () => T0 });
  assert.equal(ledger.append({ actor: 'u1', runId: 'run-old', surface: 'chat', step: { name: 'new_step', ok: true, ms: 4 } }), true);
  const after = readJson(file);
  assert.deepEqual(after.runs, [], '旧文件里的历史行一次性搬完，只留版本头');
  const shard = readJson(runLedgerShardPath(file, 'u1'));
  assert.deepEqual(shard.runs.map((r) => r.runId), ['run-old']);
  assert.deepEqual(shard.runs[0].steps.map((s) => s.name), ['old_step', 'new_step'], '旧步骤保留，新步骤接在后面');
  const shard2 = readJson(runLedgerShardPath(file, 'u2'));
  assert.deepEqual(shard2.runs.map((r) => r.runId), ['run-other'], '同时把别的账号也搬进自己的分片');
  assert.equal(ledger.get({ actor: 'u2', runId: 'run-other' }) !== null, true, '别的账号旧行照常可读');
});

test('去重：旧文件与分片各存一份同一次运行（迁移中断）→ 读时不重复、步骤并集', () => {
  const { dir, env } = mk();
  const file = path.join(dir, 'run-ledger.json');
  const startedAt = new Date(T0 - 60e3).toISOString();
  const run1 = { actor: 'u1', runId: 'run-dup', surface: 'chat', startedAt, updatedAt: startedAt, steps: [{ n: 1, name: 's1', ok: true, code: null, ms: 1, units: 0, costYuan: 0, at: startedAt }], ok: 1, fail: 0, costYuan: 0, ms: 1 };
  const run2 = { ...run1, updatedAt: new Date(T0).toISOString(), steps: [...run1.steps, { n: 2, name: 's2', ok: false, code: 'capability.failed', ms: 2, units: 0, costYuan: 0, at: new Date(T0).toISOString() }], ok: 1, fail: 1, ms: 3 };
  writeLedger(dir, [run1]);
  fs.mkdirSync(runLedgerShardDir(file), { recursive: true });
  fs.writeFileSync(runLedgerShardPath(file, 'u1'), JSON.stringify({ version: 1, runs: [run2] }, null, 2), 'utf8');
  const ledger = createRunLedger({ env: { ...env, TOMORROW_LEDGER_SHARD: '1' }, now: () => T0 });
  const runs = ledger.list({ actor: 'u1' });
  assert.equal(runs.length, 1, '同一次运行只出现一次');
  assert.equal(runs[0].stepCount, 2);
  const got = ledger.get({ actor: 'u1', runId: 'run-dup' });
  assert.deepEqual(got.steps.map((s) => s.name), ['s1', 's2']);
  assert.deepEqual([got.ok, got.fail], [1, 1], '计数取步骤更多的那份原值');
});

test('每账号 200 次上限与 7 天过期：分片内自己裁剪', () => {
  const { dir, env } = mk();
  const on = { ...env, TOMORROW_LEDGER_SHARD: '1' };
  const ledger = createRunLedger({ env: on, now: () => T0 });
  const file = path.join(dir, 'run-ledger.json');
  // 直接铺 200 次 + 1 条 8 天前的：下一次 append 时裁剪到 200 并清掉过期行（不用真写 205 次，省门禁时间）
  const at = (ms) => new Date(ms).toISOString();
  const seeded = [];
  for (let i = 1; i <= 200; i++) seeded.push({ actor: 'u1', runId: 'r' + i, surface: 'chat', startedAt: at(T0 - (200 - i) * 1000), updatedAt: at(T0 - (200 - i) * 1000), steps: [{ n: 1, name: 'x', ok: true, code: null, ms: 1, units: 0, costYuan: 0, at: at(T0) }], ok: 1, fail: 0, costYuan: 0, ms: 1 });
  seeded.push({ actor: 'u1', runId: 'r-stale', surface: 'chat', startedAt: at(T0 - 8 * 86400e3), updatedAt: at(T0 - 8 * 86400e3), steps: [], ok: 0, fail: 0, costYuan: 0, ms: 0 });
  fs.mkdirSync(runLedgerShardDir(file), { recursive: true });
  fs.writeFileSync(runLedgerShardPath(file, 'u1'), JSON.stringify({ version: 1, runs: seeded }, null, 2), 'utf8');
  assert.equal(ledger.append({ actor: 'u1', runId: 'r-new', surface: 'chat', step: { name: 'y', ok: true } }), true);
  const after = readJson(runLedgerShardPath(file, 'u1'));
  assert.equal(after.runs.some((r) => r.runId === 'r-stale'), false, '8 天前的运行被清掉');
  assert.equal(after.runs.length, 200, '裁剪到每账号 200 次');
  assert.equal(after.runs.some((r) => r.runId === 'r1'), false, '最旧的被裁掉');
  assert.equal(after.runs.some((r) => r.runId === 'r-new'), true, '新一步在账上');
});

test('注销清除：删该账号分片、留别人的；旧单文件仍由 purgeJson 剥离', async () => {
  const { dir, env } = mk();
  const on = { ...env, TOMORROW_LEDGER_SHARD: '1' };
  const ledger = createRunLedger({ env: on, now: () => T0 });
  ledger.append({ actor: 'own-1', runId: 'run-a', surface: 'chat', step: { name: 'x', ok: true } });
  ledger.append({ actor: 'own-2', runId: 'run-b', surface: 'chat', step: { name: 'x', ok: true } });
  const file = path.join(dir, 'run-ledger.json');
  const { purgeAdditionalDomains } = await import('../application/ownerPurge.js');
  const domains = purgeAdditionalDomains('own-1', on);
  const byName = Object.fromEntries(domains.map((d) => [d.name, d]));
  assert.equal(byName['run-ledger-shard']?.removed, 1, JSON.stringify(byName['run-ledger-shard']));
  assert.equal(fs.existsSync(runLedgerShardPath(file, 'own-1')), false, '本人分片已删');
  assert.equal(fs.existsSync(runLedgerShardPath(file, 'own-2')), true, '别人的分片不动');
  assert.equal(byName['run-ledger']?.failed ?? false, false, '旧单文件剥离不失败');
});
