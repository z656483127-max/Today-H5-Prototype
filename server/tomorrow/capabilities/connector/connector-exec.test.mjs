// connector-exec.test.mjs —— 连接器执行接口预留（cc 指派 ③）验收：
//   CONNECTOR_EXEC_ENABLED 默认关 → fetch/act 显式"未开启"（不静默）；
//   开时未注入 fetcher → 显式"未接入"；注入后委托实现（fetch/act 形状）；
//   settings 页镜像 connectorCapability 口径不回退。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CONNECTOR_EXEC_FLAG,
  connectorExecEnabled,
  injectConnectorExec,
  connectorExecInjected,
  connectorExecDisabledError,
  connectorExecUnwiredError,
  createConnectorExec,
} from './exec.js';
import { connectorCapability } from './index.js';

test('开关语义：CONNECTOR_EXEC_ENABLED 接受 1/true，其余（含缺省）为关', () => {
  assert.equal(CONNECTOR_EXEC_FLAG, 'CONNECTOR_EXEC_ENABLED');
  assert.equal(connectorExecEnabled({ CONNECTOR_EXEC_ENABLED: '1' }), true);
  assert.equal(connectorExecEnabled({ CONNECTOR_EXEC_ENABLED: 'true' }), true);
  assert.equal(connectorExecEnabled({}), false);
  assert.equal(connectorExecEnabled({ CONNECTOR_EXEC_ENABLED: '0' }), false);
  assert.equal(connectorExecEnabled({ CONNECTOR_EXEC_ENABLED: 'yes' }), false);
});

test('默认关：未设开关 → fetch/act 显式 exec_disabled（不静默、不空成功）', async () => {
  const exec = createConnectorExec({ env: {} });
  assert.equal(exec.enabled, false);
  const f = await exec.fetch({ connectorId: 'gmail', request: {} });
  assert.equal(f.ok, false);
  assert.equal(f.code, 'connector.exec_disabled');
  assert.match(f.message, /默认关闭/);
  const a = await exec.act({ connectorId: 'gmail', action: 'sync', args: {} });
  assert.equal(a.ok, false);
  assert.equal(a.code, 'connector.exec_disabled');
  assert.match(a.message, /默认关闭/);
});

test('错误形状：disabled/unwired 均为 ok:false + code + 人话 message', () => {
  const d = connectorExecDisabledError();
  assert.equal(d.ok, false);
  assert.equal(d.code, 'connector.exec_disabled');
  const u = connectorExecUnwiredError();
  assert.equal(u.ok, false);
  assert.equal(u.code, 'connector.exec_unwired');
  assert.match(u.message, /未接入/);
});

test('开关打开但未注入 fetcher → fetch/act 显式 exec_unwired"未接入"（不静默）', async () => {
  const exec = createConnectorExec({ env: { CONNECTOR_EXEC_ENABLED: '1' } });
  assert.equal(exec.enabled, true);
  const f = await exec.fetch({ connectorId: 'gmail' });
  assert.equal(f.ok, false);
  assert.equal(f.code, 'connector.exec_unwired');
  assert.match(f.message, /未接入/);
  const a = await exec.act({ connectorId: 'gmail', action: 'sync' });
  assert.equal(a.ok, false);
  assert.equal(a.code, 'connector.exec_unwired');
  assert.match(a.message, /未接入/);
});

test('injectConnectorExec 拒绝无 fetch/act 的实现（显式 TypeError）', () => {
  assert.throws(() => injectConnectorExec({}), TypeError);
  assert.throws(() => injectConnectorExec({ fetch: 'not-a-fn', act: 1 }), TypeError);
  assert.throws(() => injectConnectorExec(null), TypeError);
});

test('扩展位可注入：注入 fetch/act 后委托实现（fetch/act 形状）', async () => {
  const seen = [];
  injectConnectorExec({
    fetch: async (input) => { seen.push(['fetch', input]); return { ok: true, data: { rows: [input] } }; },
    act: async (input) => { seen.push(['act', input]); return { ok: true, result: input.action }; },
  });
  assert.ok(connectorExecInjected(), '注入后可见');
  const exec = createConnectorExec({ env: { CONNECTOR_EXEC_ENABLED: '1' } });
  const f = await exec.fetch({ connectorId: 'gmail', request: { q: 'x' } });
  assert.equal(f.ok, true);
  assert.equal(f.data.rows[0].connectorId, 'gmail');
  assert.deepEqual(f.data.rows[0].request, { q: 'x' });
  const a = await exec.act({ connectorId: 'gmail', action: 'sync', args: { full: true } });
  assert.equal(a.ok, true);
  assert.equal(a.result, 'sync');
  assert.deepEqual(seen, [
    ['fetch', { connectorId: 'gmail', request: { q: 'x' } }],
    ['act', { connectorId: 'gmail', action: 'sync', args: { full: true } }],
  ]);
});

test('注入实现抛错 → 显式 exec_error，不向外抛', async () => {
  injectConnectorExec({ fetch: async () => { throw new Error('conn boom'); }, act: async () => { throw new Error('conn boom'); } });
  const exec = createConnectorExec({ env: { CONNECTOR_EXEC_ENABLED: '1' } });
  const f = await exec.fetch({});
  assert.equal(f.ok, false);
  assert.equal(f.code, 'connector.exec_error');
  assert.match(f.message, /conn boom/);
  const a = await exec.act({});
  assert.equal(a.ok, false);
  assert.equal(a.code, 'connector.exec_error');
});

test('settings 页镜像不回退：connectorCapability 仍 enabled:false + unavailable', async () => {
  assert.equal(connectorCapability.meta.enabled, false);
  const probe = await connectorCapability.probe();
  assert.equal(probe.ok, false);
  assert.equal(probe.code, 'unavailable');
  const run = await connectorCapability.run({ action: 'sync' });
  assert.equal(run.ok, false);
  assert.equal(run.code, 'unavailable');
});
