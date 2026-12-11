// U9 它替你办成的事（2026-12-11）：任务完成 / 文件生成 / 提醒送达 → 写一条 subject='agent' 的事实，
// 记忆页【关于我自己】读得到（/api/tomorrow/memory/about-me），对话注入的【关于我自己】段读同一批事实。
// 覆盖：文案与去重键、写入与读取、同题只记一条、上限、三个真实产点（任务 worker / 产物落盘 / 推送送达）、
//       失败与不确定不记、读口与页面接线。
// 隔离：mkdtemp + 静态 import 前先设 STORE_BACKEND/STORE_DATA_DIR（同 taskWorker-attempts 写法）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-accomplishments-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.SCHEDULER_ENABLED = '0';
process.env.PUSH_VAPID_PRIVATE = 'stCQxLlu2vCZuER_t1d57e8UF30wVK6LcsZrj0zKRUc';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

const { store } = await import('../../store/index.js');
const { runOne } = await import('../taskWorker.js');
const { createMemoryStore } = await import('../memory.js');
const acc = await import('./accomplishments.js');
const { persistChatArtifact } = await import('../generate/service.js');
const { createPushService, vapidKeysFromEnv } = await import('../pushService.js');
const aboutRoute = await import('../../../app/api/tomorrow/memory/about-me/route.js');
const actor = 'u9-owner';
const mem = createMemoryStore();

after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* sqlite 还开着也不影响用例结果 */ } });

const factsOf = (owner = actor) => (mem.list({ actor: owner, scope: 'global' }).items || []);
const textOf = (owner = actor) => factsOf(owner).map((f) => f.text);

test('U9-01 三种办成事的文案、来源键与主体（纯函数）', () => {
  assert.equal(acc.accomplishmentText('task_done', '整理周报'), '我替你办成了：任务《整理周报》已经完成');
  assert.equal(acc.accomplishmentText('file_created', '季度预算.xlsx'), '我替你办成了：生成了文件《季度预算.xlsx》');
  assert.equal(acc.accomplishmentText('reminder_delivered', '吃药'), '我替你办成了：提醒《吃药》已经送达');
  assert.equal(acc.accomplishmentText('unknown_kind', 'x'), '');
  assert.equal(acc.accomplishmentText('task_done', '   '), '');
  // 标题归一：空白折叠、引号去掉、超长截断 40
  assert.equal(acc.cleanAccomplishmentTitle('  整理\n周报  '), '整理 周报');
  assert.equal(acc.cleanAccomplishmentTitle('《季度预算》'), '季度预算');
  assert.equal(acc.cleanAccomplishmentTitle('长'.repeat(60)).length, 40);
  assert.equal(acc.accomplishmentSource('task_done', '整理周报'), '我替你办的事 · task_done · 整理周报');
  assert.deepEqual(Object.keys(acc.ACCOMPLISHMENT_KINDS), ['task_done', 'file_created', 'reminder_delivered']);
});

test('U9-02 记一条：落在【关于我自己】那一批事实里（主体=它自己、来源性质=我办成的、不进他的自述）', () => {
  const r = acc.recordAccomplishment(actor, 'task_done', { title: '整理周报' }, { store: mem });
  assert.equal(r.ok, true);
  const fact = mem.get(actor, r.factId).fact;
  assert.equal(fact.subject, 'agent');
  assert.equal(fact.provenance, acc.ACCOMPLISHMENT_PROVENANCE);
  assert.equal(fact.domain, '我办成的事');
  assert.equal(fact.source, '我替你办的事 · task_done · 整理周报');
  assert.equal(fact.text, '我替你办成了：任务《整理周报》已经完成');
  const listed = acc.listAccomplishments(actor, { store: mem });
  assert.deepEqual(listed.map((x) => x.kind), ['task_done']);
  assert.deepEqual(listed.map((x) => x.title), ['整理周报']);
  // 只有 agent 主体吃这条：他自己那批自述（subject=self）不受污染
  assert.ok(!factsOf().some((f) => (f.subject || 'self') === 'self' && f.text.includes('我替你办成了')));
  // 注入段的【关于我自己】读的就是这批 subject='agent' 事实（inject.js ③ 同一口径）
  assert.ok(factsOf().filter((f) => f.subject === 'agent').some((f) => f.text === fact.text));
});

test('U9-03 同一件事只记一条（反复完成/送达不刷屏）；不同标题各自一条', () => {
  const before = textOf().filter((t) => t.includes('提醒《吃药》')).length;
  const first = acc.recordAccomplishment(actor, 'reminder_delivered', { title: '吃药' }, { store: mem });
  const again = acc.recordAccomplishment(actor, 'reminder_delivered', { title: '吃药' }, { store: mem });
  assert.equal(first.ok, true);
  assert.equal(again.ok, true);
  assert.equal(again.duplicate, true);
  assert.equal(again.factId, first.factId);
  assert.equal(textOf().filter((t) => t.includes('提醒《吃药》')).length, before + 1);
  const other = acc.recordAccomplishment(actor, 'reminder_delivered', { title: '开会' }, { store: mem });
  assert.equal(other.ok, true);
  assert.notEqual(other.factId, first.factId);
  assert.equal(acc.recordAccomplishment(actor, 'nope', { title: 'x' }, { store: mem }).code, 'invalid_input');
  assert.equal(acc.recordAccomplishment(actor, 'task_done', { title: '  ' }, { store: mem }).code, 'invalid_input');
  assert.equal(acc.recordAccomplishment('', 'task_done', { title: 'x' }, { store: mem }).code, 'invalid_input');
});

test('U9-04 上限：满 MAX_KEPT 就不再记（不删旧记录）', () => {
  const seeded = Array.from({ length: acc.MAX_KEPT }, (_, i) => ({
    factId: 'seed-' + i,
    text: '我替你办成了：任务《任务' + i + '》已经完成',
    source: '我替你办的事 · task_done · 任务' + i,
    subject: 'agent', provenance: acc.ACCOMPLISHMENT_PROVENANCE,
    updatedAt: new Date(2026, 0, 1, 0, i).toISOString(), createdAt: new Date(2026, 0, 1, 0, i).toISOString(),
  }));
  const items = [...seeded];
  const fakeStore = {
    list: () => ({ ok: true, items: [...items] }),
    saveAs: (writer, owner, body) => { const fact = { factId: 'new-' + items.length, ...body, actor: owner }; items.push(fact); return { ok: true, fact }; },
  };
  const r = acc.recordAccomplishment(actor, 'task_done', { title: '新任务' }, { store: fakeStore });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, 'cap');
  assert.equal(items.length, acc.MAX_KEPT, '到上限不写新记录');
  assert.equal(acc.listAccomplishments(actor, { store: fakeStore, limit: 3 }).length, 3, '只读仍然可用');
});

test('U9-05 任务完成才记：succeeded 写一条，失败/无主都不写', async () => {
  // 认领要求 owner 分区（storeForOwner 才带 ownerId），这里用最小替身走 taskWorker 的真实成功/失败分支。
  const workerStore = (row) => ({
    tasks: {
      claimQueued: () => ({ attempt: 1, lease_token: 'lease-u9', ...row }),
      finishRun: () => ({ ok: true }),
      receipts: { create: () => ({ ok: true }) },
    },
  });
  const title = '周会纪要';
  assert.equal(textOf().filter((t) => t.includes(title)).length, 0, '跑之前一条都没有');
  const done = await runOne(workerStore({ id: 'u9-task-ok', name: title, owner_id: actor }), () => ({ answer: 1 }), { taskId: 'u9-task-ok', workerId: 'u9' });
  assert.equal(done.status, 'succeeded');
  assert.ok(textOf().includes('我替你办成了：任务《周会纪要》已经完成'), '任务完成 → 记忆页有一条');

  const boom = () => { const e = new Error('handler exploded'); throw e; };
  const failed = await runOne(workerStore({ id: 'u9-task-bad', name: '做不完的事', owner_id: actor }), boom, { taskId: 'u9-task-bad', workerId: 'u9' });
  assert.notEqual(failed.status, 'succeeded');
  assert.ok(!textOf().some((t) => t.includes('做不完的事')), '失败不记「我替你办成了」');

  // 没有归属的任务不记（不知道算谁的）
  const anon = await runOne(workerStore({ id: 'u9-task-anon', name: '无主任务', owner_id: null }), () => ({ answer: 1 }), { taskId: 'u9-task-anon', workerId: 'u9' });
  assert.equal(anon.status, 'succeeded');
  assert.ok(!textOf().some((t) => t.includes('无主任务')));
});

test('U9-06 文件真落盘才记：生成了文件《…》', () => {
  const root = path.join(dir, 'artifacts');
  const made = persistChatArtifact({
    owner: actor, source: 'chat', mime: 'text/plain', filename: '季度预算.txt',
    bytes: Buffer.from('budget'), nowMs: Date.now(), root,
  });
  assert.equal(made.ok, true);
  assert.ok(textOf().includes('我替你办成了：生成了文件《季度预算.txt》'));
});

test('U9-07 提醒真送达才记：推送端 2xx 记一条；410 与没订阅都不记', async () => {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const keys = vapidKeysFromEnv();
  const vapid = { subject: 'mailto:a@b.c', publicKey: keys.publicKey, privateKey: keys.privateKey };
  const svc = createPushService({
    env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs.json') },
    fetchImpl: async () => ({ status: 201 }),
  });
  svc.upsertSubscription({ actor, subscription: { endpoint: 'https://push.example/u9', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } } });
  const sent = await svc.deliver({ actor, payload: { title: '吃药' }, target: '/x', dedupKey: 'push|u9|a|today', vapid });
  assert.equal(sent.sent, 1);
  assert.ok(textOf().includes('我替你办成了：提醒《吃药》已经送达'), '送达 → 记忆页有一条');

  // 410（订阅失效）不记
  const goneSvc = createPushService({ env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs2.json') }, fetchImpl: async () => ({ status: 410 }) });
  goneSvc.upsertSubscription({ actor: 'u9-gone', subscription: { endpoint: 'https://push.example/gone', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } } });
  const gone = await goneSvc.deliver({ actor: 'u9-gone', payload: { title: '失效提醒' }, target: '/x', dedupKey: 'push|gone|a|today', vapid });
  assert.equal(gone.removed, 1);
  assert.ok(!textOf('u9-gone').some((t) => t.includes('失效提醒')));

  // 没订阅不记
  const none = await svc.deliver({ actor: 'nobody-u9', payload: { title: '没人订阅' }, target: '/x', dedupKey: 'push|nobody|a|today', vapid });
  assert.equal(none.reason, 'no_subscriptions');
  assert.ok(!textOf('nobody-u9').some((t) => t.includes('没人订阅')));
});

test('U9-08 记忆页读口 about-me：登录后读到自己那批，参数与未登录都收口', async () => {
  const okRes = aboutRoute.GET(new Request('http://example.test/api/tomorrow/memory/about-me?limit=2'), {}, {
    ownerSession: () => ({ ok: true, actor, headers: {} }),
    aboutMe: (owner, opts) => acc.listAccomplishments(owner, { store: mem, limit: opts.limit }),
  });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.object, 'memoryAboutMe');
  assert.ok(Array.isArray(body.items));
  assert.ok(body.items.length >= 1 && body.items.length <= 2);
  assert.ok(body.items.every((it) => it.factId && it.text && it.kind && it.title));
  for (const item of body.items) assert.ok(['task_done', 'file_created', 'reminder_delivered'].includes(item.kind));
  const denied = aboutRoute.GET(new Request('http://example.test/api/tomorrow/memory/about-me'), {}, {
    ownerSession: () => ({ ok: false, response: Response.json({ object: 'error', code: 'auth.required' }, { status: 401 }) }),
  });
  assert.equal(denied.status, 401);
});

test('U9-09 记忆页接线：【关于我自己】段真的挂在记忆页上，读的是 about-me 读口', () => {
  const page = fs.readFileSync(new URL('../../../app/(shell)/memory/page.jsx', import.meta.url), 'utf8');
  assert.match(page, /import AgentDoings from '@\/components\/tomorrow\/AgentDoings'/);
  assert.match(page, /<AgentDoings \/>/);
  const component = fs.readFileSync(new URL('../../../components/tomorrow/AgentDoings.jsx', import.meta.url), 'utf8');
  assert.match(component, /【关于我自己】/);
  assert.match(component, /memoryAboutMe\(/);
  const client = fs.readFileSync(new URL('../../../lib/tomorrowClient.js', import.meta.url), 'utf8');
  assert.match(client, /\/api\/tomorrow\/memory\/about-me/);
});
