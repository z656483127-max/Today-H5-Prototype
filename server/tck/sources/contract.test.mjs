import '../../../scripts/test-isolated-store.mjs';
// 信息源契约（预留，对齐 Today connectorId / 事件对象核心字段）：默认不改变既有采集；注册+开关后才进；
// 校验/过期/去重/未连接跳过/失败留痕；应用层前缀表与契约同表。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONNECTOR_IDS, KIND_LABEL, validateFact, normalizeFacts, connectorSource, connectorFlag } from './contract.mjs';
import { collectFacts, sourcesFor, registerConnector, unregisterConnector } from './index.mjs';
import { CONNECTOR_KIND_LABEL, classifyFacts } from '../../tomorrow/application/tckCards.js';

const NOW = Date.parse('2026-12-06T10:00:00Z');
const ev = (over = {}) => ({ id: 'e1', kind: 'event', text: '周三 15:00 和华东团队对数据', occurredAt: '2026-12-06T08:00:00Z', ...over });

test('契约：连接器 ID 照 Today 枚举；前缀表应用层与契约一致', () => {
  for (const id of ['gmail', 'google_calendar', 'apple_calendar', 'notion', 'slack']) assert.ok(CONNECTOR_IDS.includes(id));
  assert.deepEqual(CONNECTOR_KIND_LABEL, KIND_LABEL);
  assert.equal(connectorFlag('google_calendar'), 'TCK_SOURCE_GOOGLE_CALENDAR');
  assert.throws(() => connectorSource('wechat', {}), /未知连接器/);
});

test('契约：素材校验（必填/kind/时间）、过期丢弃、identityKey 去重留最新', () => {
  assert.equal(validateFact({ ...ev(), source: 'google_calendar' }).ok, true);
  assert.equal(validateFact({ ...ev({ kind: 'weird' }), source: 'x' }).reason, 'bad_kind');
  assert.equal(validateFact({ ...ev({ text: ' ' }), source: 'x' }).reason, 'empty_text');
  assert.equal(validateFact({ ...ev({ occurredAt: 'no' }), source: 'x' }).reason, 'bad_occurred_at');
  assert.equal(validateFact({ ...ev({ freshUntil: '2026-12-01T00:00:00Z' }), source: 'x' }, { now: NOW }).reason, 'stale');
  const { facts, dropped } = normalizeFacts([
    { ...ev({ id: 'a', identityKey: 'k' }), source: 's' },
    { ...ev({ id: 'b', identityKey: 'k', occurredAt: '2026-12-06T09:00:00Z' }), source: 's' },
    { ...ev({ id: 'c', kind: 'nope' }), source: 's' },
  ], { now: NOW });
  assert.deepEqual(facts.map((f) => f.id), ['b']);
  assert.deepEqual(dropped, { duplicate: 1, bad_kind: 1 });
});

test('注册表：默认源集合不变；注册但开关关不进；开关开+未连接 → 跳过留痕；连接 → 校验后进素材', async () => {
  const env0 = {};
  const before = sourcesFor(env0).map((s) => s.name);
  let status = 'disconnected';
  registerConnector('google_calendar', { status: async () => status, fetch: async () => [ev(), ev({ id: 'bad', kind: 'nope' })] });
  try {
    assert.deepEqual(sourcesFor(env0).map((s) => s.name), before, '开关关：与既有源集合逐字一致');
    const env = { TCK_SOURCE_GOOGLE_CALENDAR: '1', STORE_DATA_DIR: '/nonexistent-tck-contract' };
    const off = connectorSource('google_calendar', { fetch: async () => [] });
    assert.equal(off.enabled({}), false);
    let r = await collectFacts({ actor: 'u1', now: new Date(NOW), env, stores: {} });
    const run = r.sourceRuns.find((x) => x.name === 'google_calendar');
    assert.equal(run.skipped, true); assert.equal(run.reason, 'disconnected');
    status = 'active';
    r = await collectFacts({ actor: 'u1', now: new Date(NOW), env, stores: {} });
    const run2 = r.sourceRuns.find((x) => x.name === 'google_calendar');
    assert.equal(run2.count, 1); assert.deepEqual(run2.dropped, { bad_kind: 1 });
    const f = r.facts.find((x) => x.source === 'google_calendar');
    assert.equal(f.id, 'google_calendar:e1');
    const [c] = classifyFacts([f], { now: NOW });
    assert.equal(c.text, '日程：周三 15:00 和华东团队对数据', '进选题时标来源，不冒充用户原话');
    assert.equal(classifyFacts([{ ...f, freshUntil: '2026-12-05T00:00:00Z' }], { now: NOW }).length, 0, '过了新鲜度不进');
  } finally { unregisterConnector('google_calendar'); }
});

test('标签契约：四轴与判断层 AXES 逐字一致；规整（非法→unknown、全 unknown→null）；规则标签只打有依据的轴', async () => {
  const { AXES } = await import('../../tomorrow/judge/classify/index.js');
  const { LABEL_AXES, normalizeLabels, ruleLabels } = await import('./contract.mjs');
  assert.deepEqual(JSON.parse(JSON.stringify(LABEL_AXES)), JSON.parse(JSON.stringify(AXES)));
  assert.deepEqual(normalizeLabels({ domain: 'work', urgency: 'soon' }), { domain: 'work', kind: 'unknown', intent: 'unknown', urgency: 'unknown', by: 'rule' });
  assert.equal(normalizeLabels({ domain: 'x' }), null);
  assert.deepEqual(ruleLabels({ kind: 'task', meta: { dueAt: new Date(NOW + 3 * 86400e3).toISOString() } }, { now: NOW }),
    { domain: 'unknown', kind: 'task', intent: 'act', urgency: 'week', by: 'rule' });
  assert.equal(ruleLabels({ kind: 'qa', text: '明天要交报价' }, { now: NOW }), null, '不按文字猜');
  assert.equal(ruleLabels({ kind: 'memory' }).intent, 'record');
  const v = validateFact({ ...ev(), source: 's', labels: { domain: 'work', urgency: 'today', by: 'model' } });
  assert.equal(v.fact.labels.by, 'model');
});
