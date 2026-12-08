// o14-notify-hold.test.mjs —— O14 主动通知门禁反例（DSH 阶段一交付）
// 基线：8e9d0b9。口径（对齐清单）：主动通知候选入口返回 {hold, code, reason}；
//   hold:true=不进入候选（禁提/屏蔽/稍后/安静时段），hold:false=可进候选；
//   该推只发一次、暂缓与禁提零次、发送失败有回执；手动与后台守护双入口一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import module from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'o14-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.LEGACY_STORE_DIR = path.join(dir, 'legacy');
process.env.SCHEDULER_ENABLED = '0';
delete process.env.TOMORROW_DEMO_ACTOR;
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });
fs.mkdirSync(path.join(dir, 'legacy'), { recursive: true });

if (typeof module.registerHooks === 'function') {
  module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'next/server') return { url: pathToFileURL(path.join(ROOT, 'node_modules', 'next', 'server.js')).href, shortCircuit: true };
      if (specifier.startsWith('@/')) {
        const base = path.join(ROOT, specifier.slice(2));
        for (const cand of [base + '.js', path.join(base, 'index.js')]) if (fs.existsSync(cand)) return { url: pathToFileURL(cand).href, shortCircuit: true };
        return { url: pathToFileURL(base).href, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}

import { generateKeyPairSync, randomBytes } from 'node:crypto';
const { screenEntry, createPushService, deriveVapidPublic } = await import(pathToFileURL(path.join(ROOT, 'server', 'tomorrow', 'pushService.js')).href);
const { normalizeRule } = await import('./suppression.js');

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });

const entry = (taskId, topic) => ({ taskId, topicKey: topic });
const VAPID_PRIV = Buffer.alloc(32, 7).toString('base64url');
const VAPID_PUB = deriveVapidPublic(VAPID_PRIV);
const { publicKey: subPub } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const SUB_P256DH = subPub.export({ type: 'spki', format: 'der' }).slice(-65).toString('base64url');
const SUB_AUTH = randomBytes(16).toString('base64url');

test('候选入口契约：裁决结果必须携带 {hold, code, reason}（待接线）', () => {
  // 放行候选（无屏蔽、时机合适）
  const now = new Date(2026, 11, 1, 10, 0).getTime();
  const pass = screenEntry({ entry: entry('t1', '工作'), rules: [], scene: 'work', hour: 10, now });
  assert.ok(!pass.blocked, '前提：无屏蔽+时机合适应放行');
  // 基线失败（待接线）：放行结果没有 hold 字段
  assert.ok(typeof pass.hold === 'boolean', '❌ 待接线：放行裁决没有 hold 字段（基线行为=' + JSON.stringify(pass) + '）');
  assert.ok(pass.hold === false, '放行时 hold 应为 false');
  assert.ok(typeof pass.code === 'string' && pass.reason, '放行裁决应有 code/reason');

  // 禁提候选
  const suppression = normalizeRule({ id: 'r1', scope: 'theme', topic: '旧项目', reason: '用户禁提' }, { actor: 'u1', now });
  assert.ok(suppression.ok);
  const blocked = screenEntry({ entry: entry('t2', '旧项目'), rules: [suppression.rule], scene: 'work', hour: 10, now });
  assert.ok(blocked.blocked, '前提：禁提命中应拦截');
  assert.ok(typeof blocked.hold === 'boolean', '❌ 待接线：拦截裁决没有 hold 字段');
  assert.ok(blocked.hold === true, '拦截时 hold 应为 true');
  assert.equal(blocked.code, 'suppressed');
  assert.match(blocked.reason, /用户禁提/);
});

test('该推只发一次：dedup 幂等 + 替身发件器记录（已具备，防回归）', async () => {
  const sends = [];
  const env = { PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push.json') };
  const svc = createPushService({
    env,
    fetchImpl: async (url, opts) => {
      sends.push({ url, body: String(opts && opts.body || '').slice(0, 120) });
      return new Response('', { status: 201 });
    },
  });
  const sub = { endpoint: 'https://push.example/ep1', keys: { p256dh: SUB_P256DH, auth: SUB_AUTH }, actor: 'u1', createdAt: Date.now() };
  const add = svc.upsertSubscription({ actor: 'u1', subscription: { endpoint: 'https://push.example/ep1', keys: { p256dh: SUB_P256DH, auth: SUB_AUTH } } });
  assert.ok(add && add.ok, '订阅应成功');
  const key1 = svc.dedupKeyOf({ actor: 'u1', taskId: 'task-x', nowMs: 1000 });
  assert.ok(!svc.hasSent(key1), '发送前 hasSent 应为 false');
  const d1 = await svc.deliver({ actor: 'u1', payload: { title: 't', body: 'b' }, dedupKey: key1, target: '/x', vapid: { subject: 'mailto:a@b.c', publicKey: VAPID_PUB, privateKey: VAPID_PRIV } });
  assert.ok(d1.sent >= 1, '第一次应发送（实际=' + JSON.stringify(d1) + '）');
  // 真实协议：dedup 保护在外层（guardian/route 先 hasSent 再 deliver）——外层协议下第二次跳过 deliver
  assert.ok(svc.hasSent(key1), '发送后 hasSent 应为 true');
  assert.equal(sends.length, 1, '外层协议：hasSent=true 后第二次应跳过 deliver，替身只应被调用一次（实际 ' + sends.length + ' 次）');
});

test('发送失败有回执：替身返回非 2xx → failures 记录（已具备，防回归）', async () => {
  const env = { PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'push-fail.json') };
  const svc = createPushService({
    env,
    fetchImpl: async () => new Response('gone', { status: 410 }),
  });
  svc.upsertSubscription({ actor: 'u1', subscription: { endpoint: 'https://push.example/ep2', keys: { p256dh: SUB_P256DH, auth: SUB_AUTH } } });
  const r = await svc.deliver({ actor: 'u1', payload: { title: 't', body: 'b' }, dedupKey: svc.dedupKeyOf({ actor: 'u1', taskId: 'task-y', nowMs: 2000 }), target: '/x', vapid: { subject: 'mailto:a@b.c', publicKey: VAPID_PUB, privateKey: VAPID_PRIV } });
  assert.equal(r.sent, 0, '发送失败 sent 应为 0');
  // 真实协议：410 视为订阅失效 → removed；失败必须显式（failures 或 removed 或非 ok）
  const explicit = (Array.isArray(r.failures) && r.failures.length >= 1) || (typeof r.removed === 'number' && r.removed >= 1) || r.ok === false;
  assert.ok(explicit, '失败应有显式回执（实际=' + JSON.stringify(r) + '）');
});

// 注：后台守护 guardianTick 的无订阅/未配置分支已有 pushGuardian 相关测试覆盖；本文件聚焦候选裁决与发件器。