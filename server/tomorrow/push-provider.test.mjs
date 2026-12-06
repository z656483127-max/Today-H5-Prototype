// push-provider.test.mjs —— 原生推送 provider 接口预留（cc 指派 ②）验收：
//   默认通道 vapid（行为不变）；PUSH_PROVIDER=apns|fcm 扩展位未注入 → 显式"未实现"错误（不静默、零副作用）；
//   扩展位可注入（registerPushProvider 后 deliver 委托 provider.send）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createPushService,
  PUSH_PROVIDER_KINDS,
  RESERVED_PUSH_PROVIDERS,
  registerPushProvider,
  registeredPushProvider,
  listRegisteredPushProviders,
  resolvePushProvider,
  pushProviderUnimplementedError,
} from './pushService.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'push-provider-'));
const subsPath = path.join(tmpDir, 'push-subscriptions.json');
const baseEnv = { PUSH_SUBSCRIPTIONS_PATH: subsPath };

test('provider 枚举：PUSH_PROVIDER_KINDS=vapid|apns|fcm，RESERVED_PUSH_PROVIDERS=apns|fcm（冻结）', () => {
  assert.deepEqual(PUSH_PROVIDER_KINDS, ['vapid', 'apns', 'fcm']);
  assert.deepEqual(RESERVED_PUSH_PROVIDERS, ['apns', 'fcm']);
  assert.ok(Object.isFrozen(RESERVED_PUSH_PROVIDERS));
});

test('默认通道是 vapid：resolvePushProvider 返回既有 vapid 服务，deliver 行为不变', async () => {
  const resolved = resolvePushProvider({ env: baseEnv });
  assert.equal(resolved.kind, 'vapid');
  assert.equal(typeof resolved.provider.deliver, 'function');
  // 无订阅 → 既有 no_subscriptions 跳过语义（默认路径零回退）
  const r = await createPushService({ env: baseEnv }).deliver({ actor: 'a', payload: { title: 't' }, target: 'u', dedupKey: 'k-default', category: 'pushNow' });
  assert.equal(r.ok, true);
  assert.equal(r.reason, 'no_subscriptions');
});

test('未实现错误形状：ok:false + code + 人话 message（含通道名）', () => {
  const err = pushProviderUnimplementedError('apns');
  assert.equal(err.ok, false);
  assert.equal(err.code, 'push.unimplemented');
  assert.match(err.message, /apns/);
  assert.match(err.message, /未实现/);
});

test('apns/fcm 扩展位：未注入 → ensureConfigured/deliver 显式未实现，不静默、不落盘', async () => {
  for (const provider of ['apns', 'fcm']) {
    const svc = createPushService({ env: { ...baseEnv, PUSH_PROVIDER: provider } });
    const cfg = svc.ensureConfigured();
    assert.equal(cfg.ok, false, provider + ' ensureConfigured 必须显式失败');
    assert.equal(cfg.code, 'push.unimplemented');
    assert.match(cfg.message, new RegExp(provider));
    const r = await svc.deliver({ actor: 'a', payload: { title: 't' }, target: 'u', dedupKey: 'k-' + provider, category: 'pushNow' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'push.unimplemented');
    assert.match(r.message, new RegExp(provider));
  }
  assert.equal(fs.existsSync(subsPath), false, '未实现通道不得产生订阅文件（零副作用）');
});

test('registerPushProvider 校验 send 方法：缺 send → 显式 TypeError', () => {
  assert.throws(() => registerPushProvider('invalid-1', {}), TypeError);
  assert.throws(() => registerPushProvider('invalid-2', { payload: 1 }), TypeError);
  assert.throws(() => registerPushProvider('invalid-3', null), TypeError);
});

test('扩展位可注入：注入 send 后 deliver 委托 provider（send/payload 形状）', async () => {
  const seen = [];
  registerPushProvider('apns', {
    send: async (args) => { seen.push(args); return { ok: true, sent: 2, removed: 0, failures: [], provider: 'apns' }; },
  });
  assert.equal(typeof registeredPushProvider('apns').send, 'function');
  assert.ok(listRegisteredPushProviders().includes('apns'));
  const svc = createPushService({ env: { ...baseEnv, PUSH_PROVIDER: 'apns' } });
  assert.equal(svc.ensureConfigured().ok, true);
  const r = await svc.deliver({
    actor: 'a', payload: { title: 't', body: 'b' }, target: 'u', dedupKey: 'k-apns', category: 'pushBrief', nowMs: 12345,
  });
  assert.deepEqual(r, { ok: true, sent: 2, removed: 0, failures: [], provider: 'apns' });
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].payload, { title: 't', body: 'b' });
  assert.equal(seen[0].actor, 'a');
  assert.equal(seen[0].target, 'u');
  assert.equal(seen[0].dedupKey, 'k-apns');
  assert.equal(seen[0].category, 'pushBrief');
  assert.equal(seen[0].nowMs, 12345);
  assert.equal(fs.existsSync(subsPath), false, '注入通道也不走 vapid 订阅文件');
});

test('注入 provider 抛错 → 显式 push.provider_error，不向外抛', async () => {
  registerPushProvider('fcm', { send: async () => { throw new Error('fcm boom'); } });
  const svc = createPushService({ env: { ...baseEnv, PUSH_PROVIDER: 'fcm' } });
  const r = await svc.deliver({ actor: 'a', payload: {}, target: 'u', dedupKey: 'k-fcm', category: 'pushNow' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'push.provider_error');
  assert.match(r.message, /fcm boom/);
});

test('注入 provider 返回非法结果 → 显式 push.provider_error', async () => {
  registerPushProvider('fcm-bad', { send: async () => 'garbage' });
  const svc = createPushService({ env: { ...baseEnv, PUSH_PROVIDER: 'fcm-bad' } });
  const r = await svc.deliver({ actor: 'a', payload: {}, target: 'u', dedupKey: 'k-fcm-bad', category: 'pushNow' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'push.provider_error');
  assert.match(r.message, /非法结果/);
});
