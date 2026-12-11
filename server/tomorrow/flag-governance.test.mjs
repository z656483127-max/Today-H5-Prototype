// G4 治理层 · 开关生命周期门禁（任务卡 G4 ①②）。
//
// 守什么：
//   · 77 个 feature-flag 每一条都有 stage / owner / since / reviewBy，值合法、owner 在责任人表里；
//   · stage=ga 超过 30 天没删开关代码 → 告警（ga_removal_due）；
//   · reviewBy 过期 → 告警（review_overdue）。
//
// 告警也是红：只有在合并前能拦住，日期才有意义。日常全绿（日期都留了余量）；
// 真到期那天红的是本门禁，并用机器可读 code 告诉下一任该做什么。另有反例断言证明门禁真的能抓过期
// （任务卡验收「门禁测试能抓过期」），不是只测「今天恰好没有过期」。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_GA_REMOVAL_DEADLINE_DAYS, REQUIRED_FIELDS, STAGES,
  auditRegistry, daysBetween, stageSummary, utcToday,
} from './contracts/flagGovernance.js';
import { GOVERNED_FLAGS } from './contracts/flagRollout.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'env-registry.json'), 'utf8'));
const featureFlags = registry.vars.filter((item) => item.category === 'feature-flag');
const TODAY = utcToday();
const CLI = path.join(ROOT, 'scripts', 'ops', 'flag-governance.mjs');

const plus = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
const clone = () => JSON.parse(JSON.stringify(registry));
const flagOf = (doc, name) => doc.vars.find((item) => item.name === name && item.category === 'feature-flag');

test('77 个功能开关全部有 stage/owner/since/reviewBy（结构门零错误）', (t) => {
  assert.ok(featureFlags.length >= 77, '功能开关数异常（' + featureFlags.length + '，基线 77）');
  for (const item of featureFlags) {
    for (const field of REQUIRED_FIELDS) assert.ok(item[field] != null && item[field] !== '', item.name + ' 缺 ' + field);
    assert.ok(STAGES.includes(item.stage), item.name + ' stage 非法：' + item.stage);
    assert.ok(Object.keys(registry.governance.owners).includes(item.owner), item.name + ' owner 未知：' + item.owner);
    assert.match(item.since, /^\d{4}-\d{2}-\d{2}$/, item.name + ' since');
    assert.match(item.reviewBy, /^\d{4}-\d{2}-\d{2}$/, item.name + ' reviewBy');
  }
  const report = auditRegistry(registry, { today: TODAY });
  assert.deepEqual(report.errors, [], '结构门必须零错误：' + JSON.stringify(report.errors.slice(0, 5)));
  t.diagnostic('feature-flag=' + featureFlags.length + ' · stage ' + JSON.stringify(stageSummary(registry))
    + ' · owner ' + JSON.stringify(registry.governance.owners && Object.keys(registry.governance.owners)));
});

test('今天没有到期告警：reviewBy 都在未来，ga 都没超 30 天', (t) => {
  const report = auditRegistry(registry, { today: TODAY });
  assert.deepEqual(report.alarms, [], '到期告警：' + JSON.stringify(report.alarms));
  assert.equal(report.counts.total, featureFlags.length);
  assert.equal(report.gaRemovalDeadlineDays, registry.governance.gaRemovalDeadlineDays || DEFAULT_GA_REMOVAL_DEADLINE_DAYS);
  t.diagnostic('今天=' + TODAY + ' · 最近复查日=' + featureFlags.map((item) => item.reviewBy).sort()[0]);
});

test('门禁能抓 reviewBy 过期（反例，不是只看「今天恰好没有」）', () => {
  const doc = clone();
  const target = flagOf(doc, 'TOMORROW_MEMORY_TOPICS');
  target.since = plus(TODAY, -120);
  target.reviewBy = plus(TODAY, -1);
  const report = auditRegistry(doc, { today: TODAY });
  assert.equal(report.ok, false);
  const alarm = report.alarms.find((item) => item.flag === 'TOMORROW_MEMORY_TOPICS' && item.code === 'review_overdue');
  assert.ok(alarm, '必须报 review_overdue：' + JSON.stringify(report.alarms));
  assert.equal(alarm.overdueDays, 1);
  assert.equal(alarm.owner, 'dsh');
});

test('门禁能抓 stage=ga 超 30 天没删开关代码（含 30 天边界）', () => {
  const doc = clone();
  const target = flagOf(doc, 'MEMORY_FTS');
  assert.equal(target.stage, 'ga');
  target.since = plus(TODAY, -31);
  target.reviewBy = plus(TODAY, 30);
  let report = auditRegistry(doc, { today: TODAY });
  const alarm = report.alarms.find((item) => item.flag === 'MEMORY_FTS' && item.code === 'ga_removal_due');
  assert.ok(alarm, '必须报 ga_removal_due：' + JSON.stringify(report.alarms));
  assert.equal(alarm.gaDays, 31);
  assert.equal(report.ok, false);

  target.since = plus(TODAY, -30); // 边界：正好 30 天还不告警
  target.reviewBy = plus(TODAY, 30);
  report = auditRegistry(doc, { today: TODAY });
  assert.equal(report.alarms.filter((item) => item.flag === 'MEMORY_FTS' && item.code === 'ga_removal_due').length, 0);
});

test('结构门反例：缺字段 / stage 非法 / owner 未知 / since 未来 / reviewBy 不晚于 since 都能抓', () => {
  const cases = [
    ['field_missing', (doc) => { delete flagOf(doc, 'TOMORROW_MEMORY_CHANGES').owner; }],
    ['stage_invalid', (doc) => { flagOf(doc, 'TOMORROW_MEMORY_CHANGES').stage = 'pilot'; }],
    ['owner_unknown', (doc) => { flagOf(doc, 'TOMORROW_MEMORY_CHANGES').owner = 'nobody'; }],
    ['since_future', (doc) => { flagOf(doc, 'TOMORROW_MEMORY_CHANGES').since = plus(TODAY, 1); }],
    ['review_not_after_since', (doc) => {
      const item = flagOf(doc, 'TOMORROW_MEMORY_CHANGES');
      item.since = plus(TODAY, -5);
      item.reviewBy = item.since;
    }],
    ['date_invalid', (doc) => { flagOf(doc, 'TOMORROW_MEMORY_CHANGES').reviewBy = '2027/01/01'; }],
  ];
  for (const [code, mutate] of cases) {
    const doc = clone();
    mutate(doc);
    const report = auditRegistry(doc, { today: TODAY });
    assert.equal(report.ok, false, code + ' 应判失败');
    assert.ok(report.errors.some((item) => item.code === code), code + ' 未抓到：' + JSON.stringify(report.errors.slice(0, 3)));
  }
});

test('本周 6 个新开关已按治理登记（owner=dsh、日期齐全、全部接入统一读取），灰度示例含 TOPICS', () => {
  const six = ['TOMORROW_PLAN_V1', 'TOMORROW_CALC_TOOLS', 'TOMORROW_MEMORY_CHANGES',
    'TOMORROW_MEMORY_TASK_LINK', 'TOMORROW_MEMORY_TOPICS', 'TOMORROW_AGENT_TASKS'];
  for (const name of six) {
    const item = flagOf(registry, name);
    assert.ok(item, name + ' 未登记');
    assert.equal(item.owner, 'dsh', name + ' owner');
    assert.ok(['experiment', 'beta'].includes(item.stage), name + ' stage 应为实验/灰度：' + item.stage);
    assert.ok(daysBetween(TODAY, item.reviewBy) > 0, name + ' reviewBy 应在未来');
    assert.ok(GOVERNED_FLAGS.includes(name), name + ' 未接入统一读取');
  }
  assert.equal(flagOf(registry, 'TOMORROW_PLAN_V1').stage, 'experiment', 'PLAN_V1 内测未开 → 实验');
  for (const name of six.filter((item) => item !== 'TOMORROW_PLAN_V1')) {
    assert.equal(flagOf(registry, name).stage, 'beta', name + ' 内测灰度');
  }
  assert.match(registry.governance.grayRelease.example, /TOMORROW_MEMORY_TOPICS/);
  assert.deepEqual([...registry.governance.grayRelease.modes], ['off', 'whitelist', 'on']);
});

test('运维巡检 CLI：真实 registry 退出 0；过期样本退出 1，--warn 只告警', () => {
  const ok = spawnSync(process.execPath, [CLI, '--json'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr || ok.stdout);
  const okJson = JSON.parse(ok.stdout);
  assert.equal(okJson.ok, true);
  assert.equal(okJson.featureFlags, featureFlags.length);
  assert.deepEqual(okJson.byStage, stageSummary(registry));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flag-gov-'));
  const file = path.join(dir, 'registry.json');
  try {
    const doc = clone();
    const target = flagOf(doc, 'TOMORROW_CALC_TOOLS');
    target.since = plus(TODAY, -90);
    target.reviewBy = plus(TODAY, -2);
    fs.writeFileSync(file, JSON.stringify(doc), 'utf8');
    const bad = spawnSync(process.execPath, [CLI, '--json', '--registry=' + file], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(bad.status, 1, '过期必须退出 1：' + bad.stdout);
    const badJson = JSON.parse(bad.stdout);
    assert.equal(badJson.ok, false);
    assert.ok(badJson.alarms.some((item) => item.flag === 'TOMORROW_CALC_TOOLS' && item.code === 'review_overdue'));
    const warn = spawnSync(process.execPath, [CLI, '--json', '--warn', '--registry=' + file], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(warn.status, 0, '--warn 只告警不失败');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('演练：把今天拨到 2027-01-10，ga 批量到期会被提前看到（不改任何文件）', () => {
  const report = auditRegistry(registry, { today: '2027-01-10' });
  assert.ok(report.alarms.length >= 1, '2027-01-10 应能看到 ga 到期：' + JSON.stringify(report.alarms));
  assert.ok(report.alarms.every((item) => ['ga_removal_due', 'review_overdue'].includes(item.code)));
  assert.ok(report.alarms.some((item) => item.code === 'ga_removal_due'));
});
