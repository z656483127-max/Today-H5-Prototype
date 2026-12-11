// A3 SQLite/JSON 双轨空表盘点（infoflow 归属存储 B1/A3，agent-163 2026-12-09）：
// 机器可读清单 docs/plan/dual-track-tables-20261209.json + 人读文档 双轨存储与空表盘点-20261209.md。
// 本测试防清单腐化：迁移里的每张表都必须被盘点（新增表不分类 = 红），状态/建议/计数/文档覆盖逐项核对。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const manifestPath = path.join(ROOT, 'docs', 'plan', 'dual-track-tables-20261209.json');
const docPath = path.join(ROOT, 'docs', 'plan', '双轨存储与空表盘点-20261209.md');
const migrationsDir = path.join(ROOT, 'server', 'data', 'migrations');

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const manifest = readJson(manifestPath);
const doc = fs.readFileSync(docPath, 'utf8');

const migrationTables = () => {
  const tables = new Map();
  for (const file of fs.readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort()) {
    const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?([A-Za-z0-9_]+)/gi;
    let match;
    while ((match = re.exec(sql))) {
      if (!tables.has(match[1])) tables.set(match[1], []);
      tables.get(match[1]).push(file);
    }
  }
  return tables;
};

const STATUSES = new Set(['in_use', 'wired_empty', 'reserved_empty', 'legacy_global', 'legacy_archive']);
const RECOMMENDATIONS = new Set(['keep', 'decide', 'delete-or-owner', 'delete-with-fixtures']);
const STATUS_TO_RECOMMENDATION = {
  in_use: 'keep', wired_empty: 'keep', reserved_empty: 'decide',
  legacy_global: 'delete-or-owner', legacy_archive: 'delete-with-fixtures',
};

<<<<<<< HEAD
test('清单覆盖全部迁移表：48 张逐表盘点，无遗漏、无重复、无幽灵表', () => {
=======
test('清单覆盖全部迁移表：50 张逐表盘点，无遗漏、无重复、无幽灵表', () => {
>>>>>>> origin/master
  const tables = migrationTables();
  const listed = manifest.tables.map((row) => row.table);
  assert.equal(new Set(listed).size, listed.length, '清单有重复表');
  assert.deepEqual([...tables.keys()].sort(), [...listed].sort());
<<<<<<< HEAD
  assert.equal(listed.length, 48);
=======
  assert.equal(listed.length, 50);
>>>>>>> origin/master
  for (const row of manifest.tables) {
    assert.ok(Array.isArray(row.migrations) && row.migrations.length, row.table + ' 缺迁移来源');
    for (const file of row.migrations) assert.ok(tables.get(row.table).includes(file), row.table + ' 迁移不符 ' + file);
  }
});

test('逐表字段与状态/建议枚举合法；建议与状态一一对应；每表有依据', () => {
  for (const row of manifest.tables) {
    assert.ok(STATUSES.has(row.status), row.table + ' 状态非法: ' + row.status);
    assert.ok(RECOMMENDATIONS.has(row.recommendation), row.table + ' 建议非法');
    assert.equal(row.recommendation, STATUS_TO_RECOMMENDATION[row.status], row.table + ' 状态/建议不一致');
    assert.equal(typeof row.note, 'string');
    assert.ok(row.note.trim().length >= 8, row.table + ' 缺依据');
    assert.ok(row.jsonAuthority === null || typeof row.jsonAuthority === 'string', row.table + ' jsonAuthority 非法');
  }
});

<<<<<<< HEAD
test('分类计数与摘要一致：27 张 0 行 = 14 预留 + 12 已接线 + 1 遗留空表', () => {
  const tally = manifest.tables.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {});
  for (const [status, count] of Object.entries(tally)) assert.equal(manifest.summary[status], count, status);
  assert.equal(manifest.summary.tables, 48);
  const empty = manifest.tables.filter((row) => row.observedRows === 0);
  assert.equal(empty.length, 27);
  assert.equal(manifest.summary.observedEmpty, 27);
  const emptyStatuses = empty.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {});
  assert.deepEqual(emptyStatuses, { reserved_empty: 14, wired_empty: 12, legacy_global: 1 });
=======
test('分类计数与摘要一致：29 张 0 行 = 15 预留 + 13 已接线 + 1 遗留空表', () => {
  const tally = manifest.tables.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {});
  for (const [status, count] of Object.entries(tally)) assert.equal(manifest.summary[status], count, status);
  assert.equal(manifest.summary.tables, 50);
  const empty = manifest.tables.filter((row) => row.observedRows === 0);
  assert.equal(empty.length, 29);
  assert.equal(manifest.summary.observedEmpty, 29);
  const emptyStatuses = empty.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {});
  assert.deepEqual(emptyStatuses, { reserved_empty: 15, wired_empty: 13, legacy_global: 1 });
>>>>>>> origin/master
  assert.equal(empty.filter((row) => row.status === 'legacy_global').map((row) => row.table).join(','), 'feedbacks');
  assert.equal(manifest.tables.filter((row) => row.status === 'legacy_archive').map((row) => row.table).join(','), 'events');
});

test('文档覆盖：每张表在文档中出现，且结论数字与清单一致', () => {
  for (const row of manifest.tables) assert.ok(doc.includes(row.table), row.table + ' 未写进文档');
<<<<<<< HEAD
  assert.ok(doc.includes('48 张表里 27 张为 0 行'), '结论缺 48/27 口径');
=======
  assert.ok(doc.includes('50 张表里 29 张为 0 行'), '结论缺 50/29 口径');
>>>>>>> origin/master
  assert.ok(doc.includes('44_drop_legacy_tables.sql'), '文档缺删除落地方式');
  for (const status of STATUSES) {
    const count = manifest.summary[status] || 0;
    if (count) assert.ok(doc.includes('| ' + status + ' | ' + count + ' |'), status + ' 分类计数未写进文档');
  }
});

test('图例完整：五种状态与四种建议都有含义说明', () => {
  for (const status of STATUSES) assert.ok(manifest.statusLegend[status], '缺状态图例 ' + status);
  for (const recommendation of RECOMMENDATIONS) assert.ok(manifest.recommendationLegend[recommendation], '缺建议图例 ' + recommendation);
});
