// bench12 补充六维验收（2026-12-11）：结构、确定性分数、与 bench12 合并后的 12/12、向后兼容。
// 说明：runExtraSuites 起独立子进程跑守卫层回放（不调模型、不联网）；本测试只跑离线，不依赖本机 3803。
import test from 'node:test';
import assert from 'node:assert/strict';
import { runExtraSuites, summarizeExtra, EXTRA_DIMENSION_IDS, EXTRA_SCHEMA, EXTRA_METHOD_VERSION } from './bench12-extra.mjs';
import { score, DIMENSIONS } from './bench12.mjs';

const report = runExtraSuites({ live: null });
const byId = report.dims;

// 6 条冻结映射用例：把 bench12.v1 的既有 6 维点亮，用于验证「11/12 标签」与最终 12/12。
const MAPPED6 = {
  cases: [
    { scene: 'task_create', pass: true },
    { scene: 'task_reschedule', pass: true },
    { scene: 'agent_dispatch', pass: true },
    { scene: 'memory_search', pass: true },
    { scene: 'card_clean', pass: true },
    { scene: 'trap_guard', pass: true },
  ],
};

test('报告结构：6 个补充维度齐全、schema/方法版本/时间戳正确', () => {
  assert.equal(report.schema, EXTRA_SCHEMA);
  assert.equal(report.method, EXTRA_METHOD_VERSION);
  assert.match(report.at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(report.live, null, '离线运行不应有 live');
  assert.deepEqual(Object.keys(byId).sort(), [...EXTRA_DIMENSION_IDS].sort());
  for (const id of EXTRA_DIMENSION_IDS) {
    assert.ok(Array.isArray(byId[id].cases) && byId[id].cases.length > 0, id + ' 没有用例');
    assert.equal(byId[id].total, byId[id].cases.length, id + ' total 与 cases 数不一致');
    assert.equal(byId[id].pass, byId[id].cases.filter((c) => c.pass).length, id + ' pass 计数不一致');
  }
});

test('离线确定性分数：email 5/10、克制 8/8、速度 3/3、连接 5/10、隐私 8/8、公开审计 8/8', () => {
  const expected = {
    email: [5, 10],
    restraint: [8, 8],
    speed: [3, 3],
    connected_apps: [5, 10],
    privacy: [8, 8],
    published_metrics: [8, 8],
  };
  for (const [id, [pass, total]] of Object.entries(expected)) {
    assert.equal(byId[id].pass, pass, id + ' pass 漂移（能力变化时更新基线）');
    assert.equal(byId[id].total, total, id + ' total 漂移');
  }
  assert.equal(summarizeExtra(report).length, 6);
  assert.equal(summarizeExtra(report).find((r) => r.id === 'email').score, 50);
  assert.equal(summarizeExtra(report).find((r) => r.id === 'connected_apps').score, 50);
});

test('每条用例都有可复核 evidence/source；离线时不出现真机来源，真机项记 skipped', () => {
  for (const [id, dim] of Object.entries(byId)) {
    if (dim.skipped) assert.ok(dim.skipped.every((s) => s.reason === 'live-not-requested'), id + ' 离线 skipped 原因不对');
    for (const c of dim.cases) {
      assert.equal(c.dim, id, c.id + ' 维度归属不对');
      assert.equal(typeof c.pass, 'boolean', c.id + ' pass 必须是布尔');
      assert.ok(c.source && !c.source.startsWith('live('), c.id + ' 离线用例不应标真机来源');
      assert.ok(c.evidence !== undefined && c.evidence !== null, c.id + ' 缺 evidence');
    }
  }
});

test('与 bench12 合并：6 维既有 + 6 维补充 = 12/12，无加权平均 91.7%', () => {
  const out = score({ evalReport: MAPPED6, extra: report });
  assert.equal(out.coverage, '12/12');
  assert.equal(out.mean, 91.7);
  assert.equal(out.dims.length, 12);
  const email = out.dims.find((d) => d.id === 'email');
  assert.equal(email.score, 50);
  assert.equal(email.status, '已测');
  const connected = out.dims.find((d) => d.id === 'connected_apps');
  assert.equal(connected.score, 50);
  const published = out.dims.find((d) => d.id === 'published_metrics');
  assert.equal(published.score, 100, '有客观公开审计证据时，公开维度照实出分');
  const speed = out.dims.find((d) => d.id === 'speed');
  assert.deepEqual(speed.sources, ['bench12-extra(守卫层回放)']);
  assert.ok(out.extra && out.extra.method === EXTRA_METHOD_VERSION);
});

test('向后兼容：不传 extra 时仍是 v1 口径（6/12、主观维度不打分）', () => {
  const before = score({ evalReport: MAPPED6 });
  assert.equal(before.coverage, '6/12');
  assert.equal(before.mean, 100);
  const published = before.dims.find((d) => d.id === 'published_metrics');
  assert.equal(published.score, null);
  assert.equal(published.status, '主观维度不打分');
  const empty = score({});
  assert.equal(empty.coverage, '0/12');
  assert.equal(empty.mean, null);
  assert.equal(empty.dims.length, DIMENSIONS.length);
});

test('未知维度/非布尔用例不污染总分', () => {
  const dirty = {
    ...report,
    dims: {
      ...report.dims,
      bogus_dim: { pass: 0, total: 1, cases: [{ id: 'x', pass: false, evidence: 'x', source: 'x' }] },
      email: { ...report.dims.email, cases: [...report.dims.email.cases, { id: 'bad', pass: 'yes', evidence: 'x', source: 'x' }] },
    },
  };
  const out = score({ evalReport: MAPPED6, extra: dirty });
  assert.equal(out.coverage, '12/12');
  assert.equal(out.dims.find((d) => d.id === 'email').total, 10, '非布尔 pass 不应进分母');
  assert.equal(out.dims.find((d) => d.id === 'bogus_dim'), undefined);
});
