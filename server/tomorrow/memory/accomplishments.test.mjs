// R7.1 B2 新契约（2026-12-15）：它替你办成的事 **不再写进 raw facts**。
// - 旧契约 U9：task_done/file_created/reminder_delivered → subject='agent' 的事实（raw facts）→ 污染【记着的事】/画像/照见；
// - 新契约：recordAccomplishment 仅返回 {ok:true, skipped:'raw_facts_disabled', activity}，不读写 memory；
//   listAccomplishments 不再展示任何「我替你办成了…」raw fact（旧数据由 curate 归档，读口仍隐藏）；
//   about-me 读口保留（items: []）；页面接线不变。纯文案/去重键 helper 仍保留（活动/回执层可复用）。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'u9-accomplishments-r71-'));
process.env.STORE_BACKEND = 'sqlite';
process.env.STORE_DATA_DIR = path.join(dir, 'store');
process.env.P5_STORE_PATH = path.join(dir, 'p5.sqlite');
process.env.SCHEDULER_ENABLED = '0';
process.env.PUSH_VAPID_PRIVATE = 'stCQxLlu2vCZuER_t1d57e8UF30wVK6LcsZrj0zKRUc';
fs.mkdirSync(path.join(dir, 'store'), { recursive: true });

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

test('R71-01 纯文案/去重键 helper 保留（活动/回执层可复用），但不再用于 raw facts', () => {
  assert.equal(acc.accomplishmentText('task_done', '整理周报'), '我替你办成了：任务《整理周报》已经完成');
  assert.equal(acc.accomplishmentText('file_created', '季度预算.xlsx'), '我替你办成了：生成了文件《季度预算.xlsx》');
  assert.equal(acc.accomplishmentText('reminder_delivered', '吃药'), '我替你办成了：提醒《吃药》已经送达');
  assert.equal(acc.accomplishmentText('unknown_kind', 'x'), '');
  assert.equal(acc.accomplishmentText('task_done', '   '), '');
  assert.equal(acc.cleanAccomplishmentTitle('  整理\n周报  '), '整理 周报');
  assert.equal(acc.cleanAccomplishmentTitle('《季度预算》'), '季度预算');
  assert.equal(acc.cleanAccomplishmentTitle('长'.repeat(60)).length, 40);
  assert.equal(acc.accomplishmentSource('task_done', '整理周报'), '我替你办的事 · task_done · 整理周报');
  assert.deepEqual(Object.keys(acc.ACCOMPLISHMENT_KINDS), ['task_done', 'file_created', 'reminder_delivered']);
});

test('R71-02 recordAccomplishment：返回 activity 回执、不写 raw facts（记忆页/画像读口不再被污染）', () => {
  const beforeCount = factsOf().length;
  const r = acc.recordAccomplishment(actor, 'task_done', { title: '整理周报' }, { store: mem });
  assert.equal(r.ok, true);
  assert.equal(r.skipped, 'raw_facts_disabled');
  assert.equal(r.duplicate, false);
  assert.ok(r.activity && r.activity.kind === 'task_done' && r.activity.title === '整理周报' && r.activity.text.includes('整理周报'));
  assert.equal(r.factId, undefined, '不得再产生 factId');
  assert.equal(factsOf().length, beforeCount, 'raw facts 数量不变');
  assert.equal(factsOf().some((f) => /我替你办成了|我替你办的事/.test(String(f.text || '')) || f.provenance === acc.ACCOMPLISHMENT_PROVENANCE), false, '不产生 system_outcome raw fact');
  assert.deepEqual(acc.listAccomplishments(actor, { store: mem }), [], 'about-me 列表不再从 raw facts 读「我替你办成了」');
  // 入参校验仍在（不写盘也保留 invalid_input 契约）
  assert.equal(acc.recordAccomplishment(actor, 'nope', { title: 'x' }, { store: mem }).code, 'invalid_input');
  assert.equal(acc.recordAccomplishment(actor, 'task_done', { title: '  ' }, { store: mem }).code, 'invalid_input');
  assert.equal(acc.recordAccomplishment('', 'task_done', { title: 'x' }, { store: mem }).code, 'invalid_input');
});

test('R71-03 旧 raw 成就即使还在 facts 里也被读口隐藏；其它读口过滤不受影响', () => {
  // 模拟旧数据残留（不经过 curate）：直接写入一条旧 shape 的 raw fact
  const legacyActor = 'legacy-accomplishment-owner';
  const legacySaved = mem.saveAs(acc.ACCOMPLISHMENT_WRITER, legacyActor, { text: '我替你办成了：任务《旧任务》已经完成', scope: 'global', subject: 'agent', certainty: 'confirmed', type: 'fact', source: '我替你办的事 · task_done · 旧任务', provenance: acc.ACCOMPLISHMENT_PROVENANCE });
  assert.equal(legacySaved.ok, true, JSON.stringify(legacySaved));
  const legacy = legacySaved.fact;
  assert.ok(legacy && legacy.factId);
  assert.equal(acc.isAccomplishmentFact(legacy), true);
  assert.deepEqual(acc.listAccomplishments(legacyActor, { store: mem }), [], '旧 raw 成就被隐藏（不再出现在 about-me）');
});

test('R71-04 三个真实产点（任务完成 / 文件落盘 / 推送送达）都不再写 raw facts', async () => {
  const workerStore = (row) => ({ tasks: { claimQueued: () => ({ attempt: 1, lease_token: 'lease-u9', ...row }), finishRun: () => ({ ok: true }), receipts: { create: () => ({ ok: true }) } } });
  const done = await runOne(workerStore({ id: 'u9-task-r71', name: '周会纪要', owner_id: actor }), () => ({ answer: 1 }), { taskId: 'u9-task-r71', workerId: 'u9' });
  assert.equal(done.status, 'succeeded', '任务仍正常完成（记录成就不影响主流程）');
  assert.equal(textOf().some((t) => t.includes('周会纪要') || t.includes('我替你办成了')), false, '任务完成不再写「我替你办成了」fact');
  const boom = () => { throw new Error('handler exploded'); };
  const failed = await runOne(workerStore({ id: 'u9-task-bad', name: '做不完的事', owner_id: actor }), boom, { taskId: 'u9-task-bad', workerId: 'u9' });
  assert.notEqual(failed.status, 'succeeded');

  const root = path.join(dir, 'artifacts');
  const made = persistChatArtifact({ owner: actor, source: 'chat', mime: 'text/plain', filename: '季度预算.txt', bytes: Buffer.from('budget'), nowMs: Date.now(), root });
  assert.equal(made.ok, true, '产物仍正常落盘');
  assert.equal(textOf().some((t) => t.includes('季度预算') || t.includes('我替你办成了')), false, '文件落盘不再写 raw fact');

  const ecdh = crypto.createECDH('prime256v1'); ecdh.generateKeys();
  const keys = vapidKeysFromEnv();
  const vapid = { subject: 'mailto:a@b.c', publicKey: keys.publicKey, privateKey: keys.privateKey };
  const svc = createPushService({ env: { ...process.env, PUSH_SUBSCRIPTIONS_PATH: path.join(dir, 'subs.json') }, fetchImpl: async () => ({ status: 201 }) });
  svc.upsertSubscription({ actor, subscription: { endpoint: 'https://push.example/u9', keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } } });
  const sent = await svc.deliver({ actor, payload: { title: '吃药' }, target: '/x', dedupKey: 'push|u9|a|today', vapid });
  assert.equal(sent.sent, 1, '推送仍正常送达');
  assert.equal(textOf().some((t) => t.includes('提醒《吃药》') || t.includes('我替你办成了')), false, '送达不再写 raw fact');
});

test('R71-05 about-me 读口保留且诚实为空；页面接线仍在；未登录 401', async () => {
  const okRes = aboutRoute.GET(new Request('http://example.test/api/tomorrow/memory/about-me?limit=2'), {}, {
    ownerSession: () => ({ ok: true, actor, headers: {} }),
    aboutMe: (owner, opts) => acc.listAccomplishments(owner, { store: mem, limit: opts.limit }),
  });
  assert.equal(okRes.status, 200);
  const body = await okRes.json();
  assert.equal(body.object, 'memoryAboutMe');
  assert.deepEqual(body.items, [], '新契约：raw facts 不再承载成就 → 诚实空');
  const denied = aboutRoute.GET(new Request('http://example.test/api/tomorrow/memory/about-me'), {}, {
    ownerSession: () => ({ ok: false, response: Response.json({ object: 'error', code: 'auth.required' }, { status: 401 }) }),
  });
  assert.equal(denied.status, 401);
});

test('R71-06 记忆页【关于我自己】段接线保留（组件在；读口由 about-me 提供；空态由组件处理）', () => {
  const page = fs.readFileSync(new URL('../../../app/(shell)/memory/page.jsx', import.meta.url), 'utf8');
  assert.match(page, /import AgentDoings from '@\/components\/tomorrow\/AgentDoings'/);
  assert.match(page, /<AgentDoings \/>/);
  const component = fs.readFileSync(new URL('../../../components/tomorrow/AgentDoings.jsx', import.meta.url), 'utf8');
  assert.match(component, /【关于我自己】/);
  assert.match(component, /memoryAboutMe\(/);
  const client = fs.readFileSync(new URL('../../../lib/tomorrowClient.js', import.meta.url), 'utf8');
  assert.match(client, /\/api\/tomorrow\/memory\/about-me/);
});

test('U9 owner activity requires a matching terminal receipt and registered owner artifact',async()=>{
  const { ownerActivity } = await import('../application/tasks.js');
  const at=Date.now()-10000;
  const task={id:'task',status:'succeeded',name:'周报',attempt:2};
  const file={owner:actor,hash:'a'.repeat(64),title:'清单',createdAt:at};
  const calls=[];
  const tasks={list:()=>[task,{...task,id:'other'},{...task,id:'failed',status:'failed'}],
    receipts:{listByTask:id=>{
      calls.push(id);
      return [{taskId:id,status:'succeeded',attempt:id==='task'?2:1,createdAt:new Date(at+1).toISOString()}];
    }}};
  const artifacts=owner=>{
    assert.equal(owner,actor);
    return {ok:true,items:[file,file,{...file,title:'不可见',owner:'foreign',hash:'b'.repeat(64)}]};
  };
  const rows=ownerActivity(actor,{tasks,artifacts});
  assert.deepEqual(calls,['task','other']);
  assert.deepEqual(rows.map(r=>r.title),['周报','清单']);
  assert.deepEqual(rows.map(r=>r.kind),['task_done','file_created']);
  assert.deepEqual(ownerActivity(actor,{tasks,artifacts,limit:1}),[rows[0]]);
  assert.equal(JSON.stringify(rows).includes(file.hash),false);
  assert.throws(()=>ownerActivity(actor,{tasks,artifacts:()=>({ok:false})}));
});

test('U9 unavailable activity is retryable, never an empty success',async()=>{
  const res=aboutRoute.GET(new Request('http://example.test/api/tomorrow/memory/about-me'),{},{
    ownerSession:()=>({ok:true,actor,headers:{}}),aboutMe:()=>{throw Error('private diagnostics');}
  });
  assert.equal(res.status,503);
  assert.equal((await res.json()).code,'activity.unavailable');
  assert.match(res.headers.get('cache-control'),/no-store/);
});
